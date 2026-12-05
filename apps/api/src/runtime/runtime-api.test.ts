import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseStoreLayout, type RuntimeView, type ScenarioComparison } from '@yh/contracts';
import { buildApp } from '../main';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yh-rt-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

const TEST_LAYOUT = parseStoreLayout({
  storeId: 'yh-concept-001',
  name: 'API 测试门店',
  synthetic: true,
  widthM: 130,
  depthM: 100,
  zones: [
    { zoneId: 'zone-entrance', name: '入口', zoneType: 'ENTRANCE', polygonM: [[0, 0], [10, 0], [10, 10], [0, 10]] },
    { zoneId: 'zone-produce', name: '果蔬区', zoneType: 'PRODUCE', polygonM: [[10, 0], [45, 0], [45, 30], [10, 30]] },
    { zoneId: 'zone-packaged', name: '包装食品区', zoneType: 'GROCERY', polygonM: [[45, 0], [85, 0], [85, 35], [45, 35]] },
    { zoneId: 'zone-checkout_n', name: '北侧收银区', zoneType: 'CHECKOUT', polygonM: [[10, 70], [45, 70], [45, 85], [10, 85]] },
    { zoneId: 'zone-backroom', name: '后仓', zoneType: 'BACKROOM', polygonM: [[0, 86], [130, 86], [130, 100], [0, 100]] },
  ],
  fixtures: [
    { fixtureId: 'F077', zoneId: 'zone-packaged', fixtureType: 'GONDOLA', assetId: 'gondola', x: 60, y: 0, z: 15, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['packaged'] },
    { fixtureId: 'C-N', zoneId: 'zone-checkout_n', fixtureType: 'CHECKOUT', assetId: 'checkout', x: 25, y: 0, z: 75, rotationY: 0, widthM: 12, depthM: 3, heightM: 1.2, fixed: true, capacity: 5, categoryIds: [] },
  ],
});

describe('YH-TwinOps v3.2 Runtime API + Trusted Approvals + Agent', () => {
  it('AT-18 & AT-19: creates run, steps deterministically, replays history, and recovers after restart', async () => {
    const dir = makeTempDir();
    const { app, close } = await buildApp({ dataDir: dir, listen: false, enableRuntimeScheduler: false });

    const created = await app.inject({
      method: 'POST',
      url: '/api/runtime/runs',
      payload: { layout: TEST_LAYOUT, mode: 'NORMAL', seed: 42, startPaused: true },
    });
    expect(created.statusCode).toBe(201);
    const v0 = created.json() as RuntimeView;
    const runId = v0.ref.runId;

    // Step 20 minutes
    const stepRes = await app.inject({
      method: 'POST',
      url: `/api/runtime/runs/${runId}/commands`,
      payload: { commandId: 'step-20', runId, type: 'STEP', payload: { minutes: 20 } },
    });
    expect(stepRes.statusCode).toBe(200);
    const v20 = (stepRes.json() as { view: RuntimeView }).view;
    expect(v20.dailyKpis.entrants).toBeGreaterThan(0);

    // Duplicate command is idempotent
    const dupRes = await app.inject({
      method: 'POST',
      url: `/api/runtime/runs/${runId}/commands`,
      payload: { commandId: 'step-20', runId, type: 'STEP', payload: { minutes: 20 } },
    });
    expect((dupRes.json() as { status: string }).status).toBe('DUPLICATE');

    // Replay at minute 10 without mutating live minute 20
    const replayRes = await app.inject({
      method: 'GET',
      url: `/api/runtime/runs/${runId}/history?simMinute=10`,
    });
    expect(replayRes.statusCode).toBe(200);
    const replayBody = replayRes.json() as { readonly: boolean; view: RuntimeView };
    expect(replayBody.readonly).toBe(true);
    expect(replayBody.view.minuteOfDay).toBe(490);

    // Live view still at minute 20
    const liveAfterReplay = await app.inject({ method: 'GET', url: `/api/runtime/runs/${runId}` });
    expect((liveAfterReplay.json() as RuntimeView).minuteOfDay).toBe(500);

    await close();

    // Restart server from same dataDir and verify checkpoint recovery
    const restarted = await buildApp({ dataDir: dir, listen: false, enableRuntimeScheduler: false });
    const recovered = await restarted.app.inject({ method: 'GET', url: `/api/runtime/runs/${runId}` });
    expect(recovered.statusCode).toBe(200);
    const vRec = recovered.json() as RuntimeView;
    expect(vRec.minuteOfDay).toBe(500);
    expect(vRec.dailyKpis.entrants).toBe(v20.dailyKpis.entrants);
    await restarted.close();
  });

  it('AT-22 & AT-24 & AT-25 & AT-27: runtime agent Q&A, trusted simulation, approval execution, and validity window expiry', async () => {
    const dir = makeTempDir();
    const { app, close } = await buildApp({ dataDir: dir, listen: false, enableRuntimeScheduler: false });

    const created = await app.inject({
      method: 'POST',
      url: '/api/runtime/runs',
      payload: { layout: TEST_LAYOUT, mode: 'NORMAL', seed: 42, startPaused: true },
    });
    const runId = (created.json() as RuntimeView).ref.runId;

    await app.inject({
      method: 'POST',
      url: `/api/runtime/runs/${runId}/commands`,
      payload: { commandId: 's1', runId, type: 'STEP', payload: { minutes: 15 } },
    });

    // Runtime-mode Agent Q&A reads server state
    const askRes = await app.inject({
      method: 'POST',
      url: '/api/agent/ask',
      payload: { mode: 'runtime', runId, question: 'F077 哪些商品库存情况如何？' },
    });
    expect(askRes.statusCode).toBe(200);
    const answerBody = askRes.json() as { answer: string; toolCalls: { tool: string }[] };
    expect(answerBody.toolCalls.some((t) => t.tool === 'get_stock_context')).toBe(true);
    expect(answerBody.answer).toContain('示意薯片袋');

    // Run trusted checkout simulation (1 legal + 1 illegal branch)
    const simRes = await app.inject({
      method: 'POST',
      url: `/api/runtime/runs/${runId}/simulations`,
      payload: {
        targetType: 'CHECKOUT',
        targetId: 'zone-checkout_n',
        horizonMin: 20,
        replications: 2,
        actions: [
          { kind: 'KEEP_CURRENT', label: 'A 保持现状' },
          { kind: 'OPEN_LANE_WITH_STAFF', label: 'B 增开 1 条通道', checkoutZoneId: 'zone-checkout_n', extraLanes: 1, durationMin: 15 },
          { kind: 'OPEN_LANE_WITH_STAFF', label: 'C 超限增开 3 条', checkoutZoneId: 'zone-checkout_n', extraLanes: 3, durationMin: 15 },
        ],
      },
    });
    expect(simRes.statusCode).toBe(201);
    const comp = simRes.json() as ScenarioComparison;
    const validBranch = comp.branches[1]!;
    const illegalBranch = comp.branches[2]!;
    expect(validBranch.ok).toBe(true);
    expect(illegalBranch.ok).toBe(false);

    // Proposing rejected branch must be rejected (400)
    const badProp = await app.inject({
      method: 'POST',
      url: '/api/approvals',
      payload: { runId, resultId: comp.resultId, branchId: illegalBranch.branchId },
    });
    expect(badProp.statusCode).toBe(400);

    // Propose valid branch
    const prop = await app.inject({
      method: 'POST',
      url: '/api/approvals',
      payload: { runId, resultId: comp.resultId, branchId: validBranch.branchId },
    });
    expect(prop.statusCode).toBe(201);
    const planId = (prop.json() as { planId: string }).planId;

    // Approve immediately -> schedules task in live runtime
    const dec = await app.inject({
      method: 'POST',
      url: `/api/approvals/${planId}/decision`,
      payload: { decision: 'APPROVED', decidedBy: '教学店长' },
    });
    expect(dec.statusCode).toBe(200);

    // Step 2 min -> lane actually opens in live runtime!
    const after = await app.inject({
      method: 'POST',
      url: `/api/runtime/runs/${runId}/commands`,
      payload: { commandId: 's2', runId, type: 'STEP', payload: { minutes: 2 } },
    });
    const viewAfter = (after.json() as { view: RuntimeView }).view;
    expect(viewAfter.checkoutStates[0]?.openLanes).toBe(4);

    // Propose another plan, advance 10 minutes past validity window, verify 409 expired rejection
    const prop2 = await app.inject({
      method: 'POST',
      url: '/api/approvals',
      payload: { planId: 'plan-expire-test', runId, resultId: comp.resultId, branchId: validBranch.branchId },
    });
    expect(prop2.statusCode).toBe(201);
    await app.inject({
      method: 'POST',
      url: `/api/runtime/runs/${runId}/commands`,
      payload: { commandId: 's3', runId, type: 'STEP', payload: { minutes: 10 } },
    });
    const decExpired = await app.inject({
      method: 'POST',
      url: '/api/approvals/plan-expire-test/decision',
      payload: { decision: 'APPROVED', decidedBy: '教学店长' },
    });
    expect(decExpired.statusCode).toBe(409);

    await close();
  });
});
