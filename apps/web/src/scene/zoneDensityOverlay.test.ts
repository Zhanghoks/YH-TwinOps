import { describe, expect, it } from 'vitest';
import { parseStoreLayout, type StoreLayout } from '@yh/contracts';
import {
  advanceRuntime,
  createRunConfig,
  createRuntimeState,
  projectRuntimeView,
} from '@yh/operating-runtime';
import {
  buildZoneDensityOverlayModel,
  computeDensityHeat,
  computeInstantaneousDensity,
  sampleDensityColor,
} from './zoneDensityOverlay';

function buildTestLayout(): StoreLayout {
  return parseStoreLayout({
    storeId: 'yh-density-test',
    name: '瞬时密度覆盖层测试布局',
    synthetic: true,
    widthM: 100,
    depthM: 80,
    zones: [
      { zoneId: 'zone-produce', name: '蔬果 / PRODUCE', zoneType: 'PRODUCE', polygonM: [[-45, -20], [-20, -20], [-20, 5], [-45, 5]] },
      { zoneId: 'zone-packaged', name: '包装食品 / PACKAGED', zoneType: 'GROCERY', polygonM: [[-15, -20], [15, -20], [15, 5], [-15, 5]] },
      { zoneId: 'zone-rest', name: '顾客休息区', zoneType: 'SERVICE', polygonM: [[-45, 10], [-15, 10], [-15, 30], [-45, 30]] },
      { zoneId: 'zone-checkout_n', name: '收银 01', zoneType: 'CHECKOUT', polygonM: [[-10, 18], [25, 18], [25, 32], [-10, 32]] },
      { zoneId: 'zone-backroom', name: '后仓区', zoneType: 'BACKROOM', polygonM: [[-45, -38], [45, -38], [45, -24], [-45, -24]] },
    ],
    fixtures: [],
  });
}

describe('zoneDensityOverlay pure math & thermal color ramp', () => {
  const layout = buildTestLayout();

  it('computes instantaneous density in people per 100m² and preserves null for offline feeds', () => {
    expect(computeInstantaneousDensity(50, 500)).toBe(10);
    expect(computeInstantaneousDensity(18, 120)).toBe(15);
    expect(computeInstantaneousDensity(0, 400)).toBe(0);
    expect(computeInstantaneousDensity(null, 400)).toBeNull();
  });

  it('transitions smoothly from cool teal/green at low density to vivid crimson at congestion', () => {
    const low = sampleDensityColor(0.12);
    const moderate = sampleDensityColor(0.56);
    const busy = sampleDensityColor(0.82);
    const congested = sampleDensityColor(1.08);
    const offline = sampleDensityColor(0, true);

    expect(low.tier).toBe('low');
    expect(low.tierLabel).toBe('低密');
    expect(moderate.tier).toBe('moderate');
    expect(busy.tier).toBe('busy');
    expect(busy.tierLabel).toBe('偏忙');
    expect(congested.tier).toBe('congested');
    expect(congested.tierLabel).toBe('拥堵');
    expect(offline.tier).toBe('unknown');
    expect(offline.tierLabel).toBe('离线');

    // Opacity monotonically increases as congestion intensifies
    expect(low.opacity).toBeLessThan(moderate.opacity);
    expect(moderate.opacity).toBeLessThan(busy.opacity);
    expect(busy.opacity).toBeLessThan(congested.opacity);
    expect(congested.fillHex).not.toBe(low.fillHex);
  });

  it('builds real-time sorted zone density overlay from live simulation data and respects offline feeds', () => {
    const cfg = createRunConfig(layout, { seed: 7, mode: 'NORMAL' });
    let { state } = createRuntimeState(layout, cfg, 'run-density-1');
    state = advanceRuntime(state, layout, 30).state;
    const baseView = projectRuntimeView(state, layout);

    const view = {
      ...baseView,
      zoneStates: [
        {
          zoneId: 'zone-produce',
          name: '蔬果 / PRODUCE',
          zoneType: 'PRODUCE' as const,
          occupancy: 86,
          capacityLimit: 72,
          occupancyRatio: 1.194,
          entriesToday: 240,
          recentEntries15m: 60,
          revenueCentsToday: 600000,
          recentRevenueCents15m: 120000,
          averageDwellMin: 6,
          feedOnline: true,
          stockAlertCount: 0,
        },
        {
          zoneId: 'zone-packaged',
          name: '包装食品 / PACKAGED',
          zoneType: 'GROCERY' as const,
          occupancy: null,
          capacityLimit: 76,
          occupancyRatio: null,
          entriesToday: 120,
          recentEntries15m: 0,
          revenueCentsToday: 200000,
          recentRevenueCents15m: 0,
          averageDwellMin: 5,
          feedOnline: false,
          stockAlertCount: 0,
        },
        {
          zoneId: 'zone-rest',
          name: '顾客休息区',
          zoneType: 'SERVICE' as const,
          occupancy: 4,
          capacityLimit: 38,
          occupancyRatio: 0.105,
          entriesToday: 20,
          recentEntries15m: 4,
          revenueCentsToday: 0,
          recentRevenueCents15m: 0,
          averageDwellMin: 3,
          feedOnline: true,
          stockAlertCount: 0,
        },
      ],
      renderSamples: Array.from({ length: 42 }, (_, i) => ({
        visitId: `v-${i}`,
        zoneId: 'zone-produce',
        phase: 'SHOPPING' as const,
        x: -36 + (i % 6) * 1.2,
        z: -10 + Math.floor(i / 6) * 1.2,
        yaw: 0,
        walking: true,
        hasBasket: true,
        variantSeed: i,
      })),
    };

    const model = buildZoneDensityOverlayModel(layout, view, view.twinSnapshot);

    // Backroom is excluded from customer density overlay
    expect(model.byZoneId.has('zone-backroom')).toBe(false);

    // Most congested zone (produce) sorts to the top
    expect(model.zones[0]!.zoneId).toBe('zone-produce');
    expect(model.zones[0]!.tier).toBe('congested');
    expect(model.zones[0]!.densityPer100Sqm).toBeCloseTo((86 / 625) * 100, 1);
    expect(model.summary.congestedCount).toBe(1);
    expect(model.summary.peakZoneId).toBe('zone-produce');

    // Sparse rest zone remains calm low density
    const rest = model.byZoneId.get('zone-rest')!;
    expect(rest.tier).toBe('low');
    expect(rest.densityPer100Sqm).toBeCloseTo((4 / 600) * 100, 1);

    // Offline zone stays strictly unknown (never faking 0)
    const packaged = model.byZoneId.get('zone-packaged')!;
    expect(packaged.tier).toBe('unknown');
    expect(packaged.densityPer100Sqm).toBeNull();
    expect(model.summary.unknownCount).toBeGreaterThanOrEqual(1);
  });

  it('prevents empty visual zones from falsely crossing into congested heat', () => {
    const heat = computeDensityHeat(20, 1.1, 0.8, false);
    expect(heat).toBeLessThan(0.76);
    expect(sampleDensityColor(heat).tier).not.toBe('congested');
  });
});
