import { describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_RESPONSE_POLICY, parseStoreLayout, type StoreLayout } from '@yh/contracts';
import {
  advanceRuntime,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
  verifyConservation,
} from './index';

function buildPolicyTestLayout(): StoreLayout {
  return parseStoreLayout({
    storeId: 'yh-policy-test',
    name: 'YH Agent 策略测试布局',
    synthetic: true,
    widthM: 130,
    depthM: 100,
    zones: [
      { zoneId: 'zone-entrance', name: '入口通道', zoneType: 'ENTRANCE', polygonM: [[0, 0], [10, 0], [10, 10], [0, 10]] },
      { zoneId: 'zone-produce', name: '果蔬区', zoneType: 'PRODUCE', polygonM: [[10, 0], [45, 0], [45, 30], [10, 30]] },
      { zoneId: 'zone-packaged', name: '包装食品区', zoneType: 'GROCERY', polygonM: [[45, 0], [85, 0], [85, 35], [45, 35]] },
      { zoneId: 'zone-household', name: '日化家清区', zoneType: 'HOUSEHOLD', polygonM: [[85, 0], [115, 0], [115, 35], [85, 35]] },
      { zoneId: 'zone-daily', name: '乳品冷藏区', zoneType: 'DAIRY', polygonM: [[10, 35], [45, 35], [45, 65], [10, 65]] },
      { zoneId: 'zone-frozen', name: '冷冻食品区', zoneType: 'FROZEN', polygonM: [[45, 35], [85, 35], [85, 65], [45, 65]] },
      { zoneId: 'zone-checkout_n', name: '北侧收银区', zoneType: 'CHECKOUT', polygonM: [[10, 70], [45, 70], [45, 85], [10, 85]] },
      { zoneId: 'zone-checkout_m', name: '中侧收银区', zoneType: 'CHECKOUT', polygonM: [[50, 70], [80, 70], [80, 85], [50, 85]] },
      { zoneId: 'zone-checkout_s', name: '南侧收银区', zoneType: 'CHECKOUT', polygonM: [[85, 70], [115, 70], [115, 85], [85, 85]] },
      { zoneId: 'zone-backroom', name: '后仓区', zoneType: 'BACKROOM', polygonM: [[0, 86], [130, 86], [130, 100], [0, 100]] },
    ],
    fixtures: [
      { fixtureId: 'F077', zoneId: 'zone-packaged', fixtureType: 'GONDOLA', assetId: 'gondola', x: 60, y: 0, z: 15, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['packaged'] },
      { fixtureId: 'F107', zoneId: 'zone-household', fixtureType: 'GONDOLA', assetId: 'gondola', x: 95, y: 0, z: 15, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['household'] },
      { fixtureId: 'F029', zoneId: 'zone-produce', fixtureType: 'PRODUCE_ISLAND', assetId: 'island', x: 25, y: 0, z: 15, rotationY: 0, widthM: 4, depthM: 2, heightM: 1, fixed: false, categoryIds: ['produce'] },
      { fixtureId: 'F050', zoneId: 'zone-frozen', fixtureType: 'FREEZER', assetId: 'freezer', x: 60, y: 0, z: 48, rotationY: 0, widthM: 4, depthM: 1.8, heightM: 1.2, fixed: false, categoryIds: ['frozen'] },
      { fixtureId: 'F074', zoneId: 'zone-daily', fixtureType: 'FREEZER', assetId: 'chiller', x: 25, y: 0, z: 48, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['dairy'] },
      { fixtureId: 'C-N', zoneId: 'zone-checkout_n', fixtureType: 'CHECKOUT', assetId: 'checkout', x: 25, y: 0, z: 75, rotationY: 0, widthM: 12, depthM: 3, heightM: 1.2, fixed: true, capacity: 5, categoryIds: [] },
      { fixtureId: 'C-M', zoneId: 'zone-checkout_m', fixtureType: 'CHECKOUT', assetId: 'checkout', x: 65, y: 0, z: 75, rotationY: 0, widthM: 10, depthM: 3, heightM: 1.2, fixed: true, capacity: 4, categoryIds: [] },
      { fixtureId: 'C-S', zoneId: 'zone-checkout_s', fixtureType: 'CHECKOUT', assetId: 'checkout', x: 100, y: 0, z: 75, rotationY: 0, widthM: 10, depthM: 3, heightM: 1.2, fixed: true, capacity: 4, categoryIds: [] },
    ],
  });
}

describe('AgentResponsePolicy dynamic threshold control', () => {
  const layout = buildPolicyTestLayout();

  it('initializes with default policy and exposes it in RuntimeView', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    const state = createRuntimeState(layout, cfg, 'run-pol-init').state;
    const view = projectRuntimeView(state, layout);
    expect(view.agentPolicy).toEqual(DEFAULT_AGENT_RESPONSE_POLICY);
  });

  it('raising stockReorderRatio & enabling expeditedReplenish immediately dispatches conserved 3-min replenishment tasks', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    let state = createRuntimeState(layout, cfg, 'run-pol-stock').state;
    // 推进 45 分钟让部分热销货架自然消耗至 60%~85% 水位
    state = advanceRuntime(state, layout, 45).state;

    const res = dispatchCommand(state, layout, {
      commandId: 'pol-stock-1',
      runId: 'run-pol-stock',
      type: 'UPDATE_AGENT_POLICY',
      payload: {
        autoResponseEnabled: true,
        stockReorderRatio: 0.9,
        expeditedReplenish: true,
      },
    });
    expect(res.status).toBe('ACCEPTED');
    expect(res.events.some((e) => e.type === 'AgentPolicyUpdated')).toBe(true);
    const runningRep = res.state.tasks.filter((t) => t.kind === 'REPLENISH' && t.status === 'RUNNING');
    expect(runningRep.length).toBeGreaterThan(0);
    // 加急通道应为 3 分钟耗时且带 Agent 标记
    const agentTask = runningRep.find((t) => t.note.includes('Agent 加急补货'));
    expect(agentTask).toBeDefined();
    expect(agentTask!.expectedEndSimMinute - agentTask!.startSimMinute).toBe(3);
    expect(verifyConservation(res.state).ok).toBe(true);

    // 推进 4 分钟后应全部完成上架且守恒通过
    const after = advanceRuntime(res.state, layout, 4);
    expect(after.events.some((e) => e.type === 'ReplenishmentCompleted')).toBe(true);
    expect(verifyConservation(after.state).ok).toBe(true);
  });

  it('auto-opens checkout lane when autoResponseEnabled is true and queue reaches threshold, and does not when false', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    let state = createRuntimeState(layout, cfg, 'run-pol-co').state;
    state = advanceRuntime(state, layout, 60).state;
    state = dispatchCommand(state, layout, {
      commandId: 'pol-co-surge',
      runId: 'run-pol-co',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'CHECKOUT_SURGE', targetId: 'zone-checkout_n', durationMin: 25, intensity: 3.0 },
    }).state;
    state = advanceRuntime(state, layout, 15).state;

    const beforeNorth = state.checkouts.find((c) => c.zoneId === 'zone-checkout_n')!;
    const openBefore = beforeNorth.lanes.filter((l) => l.status !== 'CLOSED').length;
    expect(beforeNorth.queueVisitIds.length).toBeGreaterThanOrEqual(4);

    // 关闭自主执行时，即便下调阈值也不自动开台
    const manualOnly = dispatchCommand(state, layout, {
      commandId: 'pol-co-manual',
      runId: 'run-pol-co',
      type: 'UPDATE_AGENT_POLICY',
      payload: {
        autoResponseEnabled: false,
        checkoutWarnQueue: 4,
        checkoutAutoOpenQueue: 4,
      },
    });
    expect(manualOnly.status).toBe('ACCEPTED');
    const northManual = manualOnly.state.checkouts.find((c) => c.zoneId === 'zone-checkout_n')!;
    expect(northManual.lanes.filter((l) => l.status !== 'CLOSED').length).toBe(openBefore);
    // 但排队预警已即时生效
    expect(
      manualOnly.state.alertEpisodes.some(
        (ep) => ep.rule === 'QUEUE_HIGH' && ep.targetId === 'zone-checkout_n' && ep.status === 'OPEN',
      ),
    ).toBe(true);

    // 开启自主执行后，立即增开支援通道且通过全部守恒校验
    const autoOn = dispatchCommand(manualOnly.state, layout, {
      commandId: 'pol-co-auto',
      runId: 'run-pol-co',
      type: 'UPDATE_AGENT_POLICY',
      payload: {
        autoResponseEnabled: true,
        checkoutAutoOpenQueue: 4,
      },
    });
    expect(autoOn.status).toBe('ACCEPTED');
    expect(autoOn.events.some((e) => e.type === 'LaneOpened')).toBe(true);
    expect(autoOn.events.some((e) => e.type === 'AgentAutoResponseTriggered')).toBe(true);
    const northAuto = autoOn.state.checkouts.find((c) => c.zoneId === 'zone-checkout_n')!;
    expect(northAuto.lanes.filter((l) => l.status !== 'CLOSED').length).toBe(openBefore + 1);
    expect(verifyConservation(autoOn.state).ok).toBe(true);

    // 推进 25 分钟租约到期后，支援通道自动排水归还且守恒
    const afterLease = advanceRuntime(autoOn.state, layout, 25);
    expect(afterLease.events.some((e) => e.type === 'LaneClosed')).toBe(true);
    expect(verifyConservation(afterLease.state).ok).toBe(true);
  });

  it('rejects out-of-range threshold patches', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    const state = createRuntimeState(layout, cfg, 'run-pol-bad').state;
    const res = dispatchCommand(state, layout, {
      commandId: 'pol-bad-1',
      runId: 'run-pol-bad',
      type: 'UPDATE_AGENT_POLICY',
      payload: { stockReorderRatio: 1.5 },
    });
    expect(res.status).toBe('REJECTED');
  });
});
