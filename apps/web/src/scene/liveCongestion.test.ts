import { describe, expect, it } from 'vitest';
import { parseStoreLayout, type RuntimeView, type StoreLayout } from '@yh/contracts';
import {
  createRunConfig,
  createRuntimeState,
  projectRuntimeView,
} from '@yh/operating-runtime';
import {
  aggregateLiveCrowdByZone,
  evaluateLiveZoneCongestion,
  findDensestClusterCenter,
} from './liveCongestion';

function buildTestLayout(): StoreLayout {
  return parseStoreLayout({
    storeId: 'yh-congestion-test',
    name: '拥堵视觉一致性测试布局',
    synthetic: true,
    widthM: 100,
    depthM: 80,
    zones: [
      { zoneId: 'zone-produce', name: '蔬果 / PRODUCE', zoneType: 'PRODUCE', polygonM: [[-45, -20], [-10, -20], [-10, 20], [-45, 20]] },
      { zoneId: 'zone-rest', name: '顾客休息区', zoneType: 'SERVICE', polygonM: [[-45, 22], [-15, 22], [-15, 38], [-45, 38]] },
      { zoneId: 'zone-packaged', name: '包装食品 / PACKAGED', zoneType: 'GROCERY', polygonM: [[-5, -20], [35, -20], [35, 20], [-5, 20]] },
      { zoneId: 'zone-checkout_n', name: '收银 01', zoneType: 'CHECKOUT', polygonM: [[-10, 24], [30, 24], [30, 38], [-10, 38]] },
    ],
    fixtures: [],
  });
}

function makeMockRuntimeView(layout: StoreLayout, overrides: Partial<RuntimeView>): RuntimeView {
  const cfg = createRunConfig(layout, { seed: 1, mode: 'NORMAL' });
  const { state } = createRuntimeState(layout, cfg, 'run-congestion-test');
  const base = projectRuntimeView(state, layout);
  return {
    ...base,
    agentPolicy: {
      ...base.agentPolicy,
      zoneCrowdingWarnRatio: 0.8,
    },
    ...overrides,
  };
}

describe('liveCongestion real-time visual alignment', () => {
  const layout = buildTestLayout();

  it('locks cluster center directly onto where shoppers physically gather instead of empty zone center', () => {
    const points = [
      // Dense crowd gathered around (-38, 12)
      { x: -39, z: 11 },
      { x: -38, z: 12 },
      { x: -37.5, z: 12.5 },
      { x: -38.5, z: 11.8 },
      { x: -37.8, z: 11.2 },
      { x: -38.2, z: 12.4 },
      // Two distant outliers near (-15, -15)
      { x: -15, z: -15 },
      { x: -14, z: -14 },
    ];
    const cluster = findDensestClusterCenter(points, [-27.5, 0]);
    expect(cluster.x).toBeLessThan(-35);
    expect(cluster.z).toBeGreaterThan(9);
  });

  it('marks genuinely crowded zones critical at their live cluster and never flags sparse zones as congested', () => {
    const produceSamples = Array.from({ length: 48 }, (_, i) => ({
      visitId: `v-p-${i}`,
      zoneId: 'zone-produce',
      phase: 'SHOPPING' as const,
      x: -36 + (i % 6) * 1.1,
      z: 6 + Math.floor(i / 6) * 1.1,
      yaw: 0,
      walking: true,
      hasBasket: true,
      variantSeed: i,
    }));
    const restSamples = Array.from({ length: 6 }, (_, i) => ({
      visitId: `v-r-${i}`,
      zoneId: 'zone-rest',
      phase: 'SHOPPING' as const,
      x: -38 + i * 3.5,
      z: 30,
      yaw: 0,
      walking: false,
      hasBasket: false,
      variantSeed: i + 100,
    }));

    const view = makeMockRuntimeView(layout, {
      zoneStates: [
        {
          zoneId: 'zone-produce',
          name: '蔬果 / PRODUCE',
          zoneType: 'PRODUCE',
          occupancy: 82,
          capacityLimit: 72,
          occupancyRatio: 1.139,
          entriesToday: 200,
          recentEntries15m: 50,
          revenueCentsToday: 500000,
          recentRevenueCents15m: 90000,
          averageDwellMin: 6,
          feedOnline: true,
          stockAlertCount: 0,
        },
        {
          zoneId: 'zone-rest',
          name: '顾客休息区',
          zoneType: 'SERVICE',
          occupancy: 6,
          capacityLimit: 38,
          occupancyRatio: 0.158,
          entriesToday: 30,
          recentEntries15m: 5,
          revenueCentsToday: 0,
          recentRevenueCents15m: 0,
          averageDwellMin: 4,
          feedOnline: true,
          stockAlertCount: 0,
        },
      ],
      renderSamples: [...produceSamples, ...restSamples],
    });

    const results = evaluateLiveZoneCongestion(view, layout);
    const produce = results.find((r) => r.zoneId === 'zone-produce')!;
    const rest = results.find((r) => r.zoneId === 'zone-rest')!;

    expect(produce.severity).toBe('critical');
    expect(produce.visibleCount).toBe(48);
    expect(produce.clusterCenter[0]).toBeLessThan(-28);
    expect(produce.clusterCenter[1]).toBeGreaterThan(4);

    expect(rest.severity).toBe('normal');
    expect(rest.visibleCount).toBe(6);
    expect(results[0]!.zoneId).toBe('zone-produce');
  });

  it('re-evaluates congestion in real time when live 3D avatars move into a different zone', () => {
    const view = makeMockRuntimeView(layout, {
      zoneStates: [
        {
          zoneId: 'zone-produce',
          name: '蔬果 / PRODUCE',
          zoneType: 'PRODUCE',
          occupancy: 20,
          capacityLimit: 72,
          occupancyRatio: 0.278,
          entriesToday: 100,
          recentEntries15m: 15,
          revenueCentsToday: 200000,
          recentRevenueCents15m: 30000,
          averageDwellMin: 5,
          feedOnline: true,
          stockAlertCount: 0,
        },
        {
          zoneId: 'zone-packaged',
          name: '包装食品 / PACKAGED',
          zoneType: 'GROCERY',
          occupancy: 78,
          capacityLimit: 76,
          occupancyRatio: 1.026,
          entriesToday: 180,
          recentEntries15m: 45,
          revenueCentsToday: 400000,
          recentRevenueCents15m: 80000,
          averageDwellMin: 5,
          feedOnline: true,
          stockAlertCount: 0,
        },
      ],
    });

    // Live 3D points physically located inside zone-packaged around (18, 5)
    const liveCrowd = aggregateLiveCrowdByZone(
      Array.from({ length: 40 }, (_, i) => ({
        zoneId: 'zone-packaged',
        x: 15 + (i % 5) * 1.2,
        z: 2 + Math.floor(i / 5) * 1.1,
        phase: 'SHOPPING',
      })),
      layout,
    );

    const results = evaluateLiveZoneCongestion(view, layout, liveCrowd);
    expect(results[0]!.zoneId).toBe('zone-packaged');
    expect(results[0]!.severity).toBe('critical');
    expect(results[0]!.clusterCenter[0]).toBeGreaterThan(10);
  });
});
