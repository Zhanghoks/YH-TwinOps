import { describe, expect, it } from 'vitest';
import { parseStoreLayout, type StoreLayout } from '@yh/contracts';
import {
  advanceRuntime,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
} from '@yh/operating-runtime';
import { buildLiveAgentResponse3DModel } from './agentResponse3d';

function buildLayout(): StoreLayout {
  return parseStoreLayout({
    storeId: 'yh-3d-agent-test',
    name: 'YH 3D Agent 测试布局',
    synthetic: true,
    widthM: 130,
    depthM: 100,
    zones: [
      { zoneId: 'zone-entrance', name: '入口通道', zoneType: 'ENTRANCE', polygonM: [[-60, 38], [-45, 38], [-45, 48], [-60, 48]] },
      { zoneId: 'zone-produce', name: '果蔬区', zoneType: 'PRODUCE', polygonM: [[-55, -20], [-20, -20], [-20, 15], [-55, 15]] },
      { zoneId: 'zone-packaged', name: '包装食品区', zoneType: 'GROCERY', polygonM: [[-15, -20], [20, -20], [20, 20], [-15, 20]] },
      { zoneId: 'zone-checkout_n', name: '北侧收银区', zoneType: 'CHECKOUT', polygonM: [[-45, 34], [-10, 34], [-10, 44], [-45, 44]] },
      { zoneId: 'zone-backroom', name: '后仓区', zoneType: 'BACKROOM', polygonM: [[-60, -48], [60, -48], [60, -30], [-60, -30]] },
    ],
    fixtures: [
      { fixtureId: 'F077', zoneId: 'zone-packaged', fixtureType: 'GONDOLA', assetId: 'gondola', x: 4, y: 0, z: 2, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['packaged'] },
      { fixtureId: 'F029', zoneId: 'zone-produce', fixtureType: 'PRODUCE_ISLAND', assetId: 'island', x: -34, y: 0, z: -2, rotationY: 0, widthM: 4, depthM: 2, heightM: 1, fixed: false, categoryIds: ['produce'] },
      { fixtureId: 'C-N-1', zoneId: 'zone-checkout_n', fixtureType: 'CHECKOUT', assetId: 'checkout', x: -35, y: 0, z: 38, rotationY: 0, widthM: 2, depthM: 4, heightM: 1.2, fixed: true, capacity: 2, categoryIds: [] },
      { fixtureId: 'C-N-2', zoneId: 'zone-checkout_n', fixtureType: 'CHECKOUT', assetId: 'checkout', x: -28, y: 0, z: 38, rotationY: 0, widthM: 2, depthM: 4, heightM: 1.2, fixed: true, capacity: 2, categoryIds: [] },
    ],
  });
}

describe('buildLiveAgentResponse3DModel', () => {
  const layout = buildLayout();

  it('returns empty model when runtimeView is null', () => {
    const model = buildLiveAgentResponse3DModel(null, layout);
    expect(model.totalActiveCount).toBe(0);
    expect(model.replenishRoutes).toEqual([]);
    expect(model.checkoutSupports).toEqual([]);
    expect(model.crowdingRings).toEqual([]);
  });

  it('projects active replenishment routes and checkout support beacons with valid coordinates', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    let state = createRuntimeState(layout, cfg, 'run-3d-resp').state;
    state = advanceRuntime(state, layout, 45).state;
    state = dispatchCommand(state, layout, {
      commandId: 'c-surge',
      runId: 'run-3d-resp',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'CHECKOUT_SURGE', targetId: 'zone-checkout_n', durationMin: 20, intensity: 3.0 },
    }).state;
    state = advanceRuntime(state, layout, 12).state;

    const updated = dispatchCommand(state, layout, {
      commandId: 'c-policy',
      runId: 'run-3d-resp',
      type: 'UPDATE_AGENT_POLICY',
      payload: {
        autoResponseEnabled: true,
        stockReorderRatio: 0.9,
        expeditedReplenish: true,
        checkoutAutoOpenQueue: 3,
      },
    }).state;

    const view = projectRuntimeView(updated, layout);
    const model = buildLiveAgentResponse3DModel(view, layout);

    expect(model.replenishRoutes.length).toBeGreaterThan(0);
    const firstRoute = model.replenishRoutes[0]!;
    expect(firstRoute.waypoints.length).toBeGreaterThanOrEqual(2);
    expect(firstRoute.progressRatio).toBeGreaterThanOrEqual(0.16);
    expect(firstRoute.progressRatio).toBeLessThanOrEqual(0.94);
    expect(firstRoute.expedited).toBe(true);
    expect(firstRoute.label).toContain('Agent 加急补货');

    expect(model.checkoutSupports.length).toBeGreaterThan(0);
    expect(model.checkoutSupports[0]!.zoneId).toBe('zone-checkout_n');
    expect(model.totalActiveCount).toBe(
      model.replenishRoutes.length + model.checkoutSupports.length + model.crowdingRings.length,
    );
  });
});
