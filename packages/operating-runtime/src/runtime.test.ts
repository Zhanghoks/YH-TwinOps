import { describe, expect, it } from 'vitest';
import { parseStoreLayout, type StoreLayout } from '@yh/contracts';
import {
  SINGLE_DAY_HOLIDAY_PROFILE_ID,
  SINGLE_DAY_NORMAL_PROFILE_ID,
  advanceRuntime,
  canonicalStateHash,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
  replayToMinute,
  simulateWhatIf,
  verifyConservation,
} from './index';

function buildTestLayout(): StoreLayout {
  return parseStoreLayout({
    storeId: 'yh-concept-001',
    name: 'YH 测试布局',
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

describe('@yh/operating-runtime v3.2 kernel', () => {
  const layout = buildTestLayout();

  it('AT-01: identical config & seed produce identical canonicalStateHash regardless of runId', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    const runA = advanceRuntime(createRuntimeState(layout, cfg, 'run-alpha').state, layout, 120);
    const runB = advanceRuntime(createRuntimeState(layout, cfg, 'run-beta').state, layout, 120);

    expect(canonicalStateHash(runA.state)).toBe(canonicalStateHash(runB.state));
    expect(runA.state.daily.revenueCents).toBe(runB.state.daily.revenueCents);
    expect(runA.state.daily.transactions).toBe(runB.state.daily.transactions);
  });

  it('AT-02 & AT-06 & AT-08 & AT-09: full normal day conserves shoppers, POS integer cents, and stock ledger', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    const initial = createRuntimeState(layout, cfg, 'run-normal-day').state;
    // 08:00 -> 23:00 (900 min) covers full OPEN + DRAINING + CLOSED
    const res = advanceRuntime(initial, layout, 900);

    expect(res.state.phase).toBe('CLOSED');
    expect(res.state.activeShoppers.length).toBe(0);
    expect(res.state.completedDays.length).toBe(1);
    const day1 = res.state.completedDays[0]!;
    expect(day1.entrants).toBeGreaterThan(500);
    expect(day1.transactions).toBeGreaterThan(100);
    expect(day1.revenueCents).toBeGreaterThan(0);
    expect(day1.entrants).toBe(day1.exited);
    expect(verifyConservation(res.state).ok).toBe(true);
  });

  it('AT-03: pause/step/speed changes preserve exact determinism per tick', () => {
    const cfg = createRunConfig(layout, { seed: 108, mode: 'NORMAL' });
    const continuous = advanceRuntime(createRuntimeState(layout, cfg, 'run-c').state, layout, 30).state;

    let stepped = createRuntimeState(layout, cfg, 'run-s').state;
    stepped = dispatchCommand(stepped, layout, { commandId: 'c1', runId: 'run-s', type: 'PAUSE', payload: {} }).state;
    expect(stepped.executionMode).toBe('PAUSED');
    stepped = dispatchCommand(stepped, layout, { commandId: 'c2', runId: 'run-s', type: 'SET_SPEED', payload: { speed: 360 } }).state;
    for (let i = 0; i < 30; i += 1) {
      stepped = dispatchCommand(stepped, layout, { commandId: `step-${i}`, runId: 'run-s', type: 'STEP', payload: { minutes: 1 } }).state;
    }
    expect(stepped.executionMode).toBe('PAUSED');
    expect(canonicalStateHash(stepped)).toBe(canonicalStateHash(continuous));
  });

  it('AT-04 & AT-05: 7-day continuous multi-day soak passes conservation with overnight deliveries and bounded state', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'AUTO_INCIDENTS', autoLoop: true });
    let state = createRuntimeState(layout, cfg, 'run-7day').state;
    const totalMinutes = 7 * 24 * 60;
    let deliveryReceivedCount = 0;

    for (let m = 0; m < totalMinutes; m += 60) {
      const res = advanceRuntime(state, layout, 60);
      state = res.state;
      deliveryReceivedCount += res.events.filter((e) => e.type === 'DeliveryReceived').length;
    }

    expect(state.completedDays.length).toBeGreaterThanOrEqual(6);
    expect(deliveryReceivedCount).toBeGreaterThanOrEqual(6);
    expect(state.activeShoppers.length).toBeLessThanOrEqual(2000);
    expect(verifyConservation(state).ok).toBe(true);
  });

  it('AT-10 & AT-13 & AT-26: SKU_STOCKOUT depletes F077 shelf via real picks -> unmet demand -> approved replenish restores shelf', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    let state = createRuntimeState(layout, cfg, 'run-stockout').state;
    const f077ChipsId = 'yh-concept-001|FIXTURE|F077|YH-DEMO-001';
    expect(state.stocks[f077ChipsId]).toBeDefined();

    // Inject stockout incident on F077 YH-DEMO-001
    const inj = dispatchCommand(state, layout, {
      commandId: 'inj-stock',
      runId: 'run-stockout',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'SKU_STOCKOUT', targetId: f077ChipsId, durationMin: 60, intensity: 4.5 },
    });
    expect(inj.status).toBe('ACCEPTED');
    state = inj.state;

    // Advance until shelf hits 0 and unmet demand occurs
    state = advanceRuntime(state, layout, 55).state;
    const depleted = state.stocks[f077ChipsId]!;
    expect(depleted.shelfAvailable).toBe(0);
    expect(depleted.unmetDemandTotal).toBeGreaterThan(0);
    expect(depleted.backroomAvailable).toBeGreaterThan(0);

    const viewBefore = projectRuntimeView(state, layout);
    const readingBefore = viewBefore.stockReadings.find((r) => r.stockId === f077ChipsId);
    expect(readingBefore?.status).toBe('SHELF_OUT_BACKROOM_OK');

    // Run forked what-if comparison for replenishment
    const cp = createCheckpoint(state);
    const liveHashBeforeSim = canonicalStateHash(state);
    const comp = simulateWhatIf(cp, layout, {
      targetType: 'STOCK',
      targetId: f077ChipsId,
      horizonMin: 20,
      replications: 3,
      actions: [
        { kind: 'KEEP_CURRENT', label: 'A 保持现状' },
        { kind: 'REPLENISH_SHELF', label: 'B 加急补货 24 件', stockId: f077ChipsId, quantity: 24, expedited: true },
      ],
    });
    expect(canonicalStateHash(state)).toBe(liveHashBeforeSim); // AT-23: zero mutation
    expect(comp.branches[1]?.ok).toBe(true);
    expect(comp.branches[1]?.metrics?.endShelfAvailable.mean).toBeGreaterThan(0);

    // Approve & execute expedited replenishment
    const apply = dispatchCommand(state, layout, {
      commandId: 'apply-rep-1',
      runId: 'run-stockout',
      type: 'APPLY_APPROVED_ACTION',
      payload: {
        planId: 'plan-rep-1',
        resultId: comp.resultId,
        approvedBy: '教学店长',
        intervention: { kind: 'REPLENISH_SHELF', label: 'B 加急补货 24 件', stockId: f077ChipsId, quantity: 24, expedited: true },
      },
    });
    expect(apply.status).toBe('ACCEPTED');
    expect(apply.state.stocks[f077ChipsId]!.replenishmentInTransit).toBeGreaterThan(0);

    // Advance 5 minutes so 3-min expedited task completes
    const afterRep = advanceRuntime(apply.state, layout, 5);
    expect(afterRep.state.stocks[f077ChipsId]!.shelfAvailable).toBeGreaterThan(0);
    expect(afterRep.events.some((e) => e.type === 'ReplenishmentCompleted')).toBe(true);
    expect(verifyConservation(afterRep.state).ok).toBe(true);
  });

  it('AT-12 & AT-23 & AT-24 & AT-25 & AT-27: CHECKOUT_SURGE -> alert -> what-if & reject illegal -> approve -> lane open & lease expiry -> idempotency', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    let state = createRuntimeState(layout, cfg, 'run-checkout').state;
    // Warm up 60 min to 09:00 then inject surge
    state = advanceRuntime(state, layout, 60).state;
    const inj = dispatchCommand(state, layout, {
      commandId: 'inj-surge',
      runId: 'run-checkout',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'CHECKOUT_SURGE', targetId: 'zone-checkout_n', durationMin: 30, intensity: 3.0 },
    });
    expect(inj.status).toBe('ACCEPTED');
    state = advanceRuntime(inj.state, layout, 20).state;

    const north = state.checkouts.find((c) => c.zoneId === 'zone-checkout_n')!;
    expect(north.queueVisitIds.length).toBeGreaterThanOrEqual(8);
    expect(state.alertEpisodes.some((ep) => ep.rule === 'QUEUE_HIGH' && ep.targetId === 'zone-checkout_n' && ep.status === 'OPEN')).toBe(true);

    // AT-23 & AT-24: Forked what-if with valid + illegal candidates (3 extra lanes exceeds available free lanes/staff)
    const cp = createCheckpoint(state);
    const comp = simulateWhatIf(cp, layout, {
      targetType: 'CHECKOUT',
      targetId: 'zone-checkout_n',
      horizonMin: 30,
      replications: 3,
      actions: [
        { kind: 'KEEP_CURRENT', label: 'A 保持现状' },
        { kind: 'OPEN_LANE_WITH_STAFF', label: 'B 增开 1 条通道', checkoutZoneId: 'zone-checkout_n', extraLanes: 1, durationMin: 30 },
        { kind: 'OPEN_LANE_WITH_STAFF', label: 'C 越限增开 3 条通道', checkoutZoneId: 'zone-checkout_n', extraLanes: 3, durationMin: 30 },
      ],
    });
    expect(comp.branches[0]?.ok).toBe(true);
    expect(comp.branches[1]?.ok).toBe(true);
    expect(comp.branches[2]?.ok).toBe(false);
    expect(comp.branches[2]?.rejectedReason).toBeTruthy();

    // AT-25: Apply valid action + AT-27 duplicate command/plan idempotency
    const cmd = {
      commandId: 'apply-co-1',
      runId: 'run-checkout',
      type: 'APPLY_APPROVED_ACTION' as const,
      payload: {
        planId: 'plan-co-1',
        resultId: comp.resultId,
        approvedBy: '教学店长',
        intervention: { kind: 'OPEN_LANE_WITH_STAFF' as const, label: 'B 增开 1 条通道', checkoutZoneId: 'zone-checkout_n', extraLanes: 1, durationMin: 15 },
      },
    };
    const app1 = dispatchCommand(state, layout, cmd);
    expect(app1.status).toBe('ACCEPTED');
    const dupCmd = dispatchCommand(app1.state, layout, cmd);
    expect(dupCmd.status).toBe('DUPLICATE');
    const dupPlan = dispatchCommand(app1.state, layout, { ...cmd, commandId: 'apply-co-2' });
    expect(dupPlan.status).toBe('REJECTED');

    // Advance 2 min -> lane opens
    const opened = advanceRuntime(app1.state, layout, 2);
    expect(opened.events.some((e) => e.type === 'LaneOpened')).toBe(true);
    expect(opened.state.checkouts.find((c) => c.zoneId === 'zone-checkout_n')!.lanes.filter((l) => l.status !== 'CLOSED').length).toBe(4);

    // Advance 20 min -> lease expires and lane closes back to 3
    const expired = advanceRuntime(opened.state, layout, 20);
    expect(expired.events.some((e) => e.type === 'LaneClosed')).toBe(true);
    expect(expired.state.checkouts.find((c) => c.zoneId === 'zone-checkout_n')!.lanes.filter((l) => l.status !== 'CLOSED').length).toBe(3);
    expect(verifyConservation(expired.state).ok).toBe(true);
  });

  it('AT-15 & AT-16: SENSOR_OFFLINE yields UNKNOWN (null, never 0), freezes ops alerts, and recovers on RESTORE_FEED', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'NORMAL' });
    let state = advanceRuntime(createRuntimeState(layout, cfg, 'run-offline').state, layout, 30).state;

    const inj = dispatchCommand(state, layout, {
      commandId: 'inj-off',
      runId: 'run-offline',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'SENSOR_OFFLINE', targetId: 'zone-produce', durationMin: 20 },
    });
    state = advanceRuntime(inj.state, layout, 2).state;

    const viewOffline = projectRuntimeView(state, layout);
    const produceZone = viewOffline.zoneStates.find((z) => z.zoneId === 'zone-produce')!;
    expect(produceZone.feedOnline).toBe(false);
    expect(produceZone.occupancy).toBeNull();
    expect(viewOffline.alertEpisodes.some((e) => e.rule === 'DATA_GAP' && e.targetId === 'zone-produce' && e.status === 'OPEN')).toBe(true);
    // Internal simulation continues
    expect(state.activeShoppers.length).toBeGreaterThan(0);
    // Render samples must not fabricate shoppers in offline zone
    expect(viewOffline.renderSamples.some((s) => s.zoneId === 'zone-produce')).toBe(false);

    // Ack does not resolve alert
    const ep = state.alertEpisodes.find((e) => e.rule === 'DATA_GAP' && e.targetId === 'zone-produce')!;
    const acked = dispatchCommand(state, layout, { commandId: 'ack-1', runId: 'run-offline', type: 'ACK_ALERT', payload: { episodeId: ep.episodeId } });
    expect(acked.state.alertEpisodes.find((e) => e.episodeId === ep.episodeId)?.status).toBe('ACKNOWLEDGED');

    // Restore feed -> online and DATA_GAP resolved
    const restored = dispatchCommand(acked.state, layout, { commandId: 'res-1', runId: 'run-offline', type: 'RESTORE_FEED', payload: { scopeId: 'zone-produce' } });
    const viewOnline = projectRuntimeView(restored.state, layout);
    expect(viewOnline.zoneStates.find((z) => z.zoneId === 'zone-produce')?.feedOnline).toBe(true);
    expect(viewOnline.zoneStates.find((z) => z.zoneId === 'zone-produce')?.occupancy).not.toBeNull();
    expect(viewOnline.alertEpisodes.find((e) => e.episodeId === ep.episodeId)?.status).toBe('RESOLVED');
  });

  it('AT-18: replayToMinute reconstructs exact canonicalStateHash without mutating live state', () => {
    const cfg = createRunConfig(layout, { seed: 42, mode: 'SCRIPTED_DEMO' });
    const init = createRuntimeState(layout, cfg, 'run-replay').state;
    const cp0 = createCheckpoint(init);
    const mid = advanceRuntime(init, layout, 45).state;
    const midHash = canonicalStateHash(mid);
    const later = advanceRuntime(mid, layout, 45).state;

    const replayed = replayToMinute(cp0, layout, [], 45);
    expect(canonicalStateHash(replayed)).toBe(midHash);
    expect(later.simMinute).toBe(90); // live state unaffected
  });

  it('single-day loop profile rolls directly from closing drain to 08:00 OPEN without overnight dead hours', () => {
    const cfg = createRunConfig(layout, {
      seed: 42,
      mode: 'NORMAL',
      autoLoop: true,
      profileId: SINGLE_DAY_NORMAL_PROFILE_ID,
    });
    const init = createRuntimeState(layout, cfg, 'run-dayloop-normal').state;
    // 840 min (08:00->22:00) + 50 min drain = 890 min; single-day loop should settle day 1 and roll straight into day 2 OPEN
    const res = advanceRuntime(init, layout, 895);

    expect(res.state.completedDays.length).toBe(1);
    expect(res.state.dayIndex).toBe(2);
    expect(res.state.phase).toBe('OPEN');
    expect(res.events.some((e) => e.type === 'BusinessDayClosed')).toBe(true);
    expect(res.events.some((e) => e.type === 'DeliveryReceived')).toBe(true);
    expect(res.events.some((e) => e.type === 'StoreOpened')).toBe(true);
    expect(verifyConservation(res.state).ok).toBe(true);
  });

  it('holiday special profile produces stronger footfall, larger baskets, and preserves full conservation', () => {
    const normalCfg = createRunConfig(layout, {
      seed: 42,
      mode: 'NORMAL',
      autoLoop: true,
      profileId: SINGLE_DAY_NORMAL_PROFILE_ID,
    });
    const holidayCfg = createRunConfig(layout, {
      seed: 42,
      mode: 'AUTO_INCIDENTS',
      autoLoop: true,
      profileId: SINGLE_DAY_HOLIDAY_PROFILE_ID,
    });

    const normalRes = advanceRuntime(createRuntimeState(layout, normalCfg, 'run-cmp-normal').state, layout, 240);
    const holidayRes = advanceRuntime(createRuntimeState(layout, holidayCfg, 'run-cmp-holiday').state, layout, 240);

    expect(holidayRes.state.daily.entrants).toBeGreaterThan(normalRes.state.daily.entrants * 1.45);
    expect(holidayRes.state.daily.revenueCents).toBeGreaterThan(normalRes.state.daily.revenueCents * 1.35);
    expect(holidayRes.state.incidents.some((i) => i.summary.includes('节假日高峰'))).toBe(true);
    expect(verifyConservation(normalRes.state).ok).toBe(true);
    expect(verifyConservation(holidayRes.state).ok).toBe(true);
  });
});
