import { describe, expect, it } from 'vitest';
import type { AlertEpisode, RuntimeView, ScenarioBranchResult, ScenarioComparison } from '@yh/contracts';
import {
  advanceRuntime,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
  simulateWhatIf,
} from '@yh/operating-runtime';
import { layout as baselineLayout } from '../data';
import { generatePlanningLayout } from '../scene/planningLayout';
import {
  buildRehearsalAgentPrompt,
  buildRehearsalRequest,
  evaluateAlertWorkflowCandidate,
  selectWorkflowCandidates,
  summarizeRehearsalComparison,
} from './alertWorkflow';

function makeEpisode(overrides: Partial<AlertEpisode> = {}): AlertEpisode {
  return {
    episodeId: 'ep-1',
    runId: 'run-test',
    rule: 'QUEUE_HIGH',
    severity: 'CRITICAL',
    status: 'ACKNOWLEDGED',
    targetId: 'zone-checkout_n',
    zoneId: 'zone-checkout_n',
    metric: 'queue_length',
    reason: '北收银台排队长度 22 人（当前开台 2/6）',
    suggestedRole: '收银主管',
    firstSeenAt: '2026-11-13T09:00:00.000Z',
    lastSeenAt: '2026-11-13T09:10:00.000Z',
    resolvedAt: null,
    peakValue: 24,
    currentValue: 22,
    evidenceIds: ['sig-1'],
    relatedIncidentId: 'inc-1',
    relatedPlanIds: [],
    ...overrides,
  };
}

function createFixtureRuntimeView(options?: {
  episodes?: AlertEpisode[];
  offlineScope?: string;
  stockBackroom?: number;
}): { view: RuntimeView; state: ReturnType<typeof createRuntimeState>['state']; layout: typeof baselineLayout } {
  const layout = generatePlanningLayout(baselineLayout).layout;
  const cfg = createRunConfig(layout, {
    mode: 'NORMAL',
    seed: 42,
    startAt: '2026-11-13T02:00:00.000Z', // 10:00 Asia/Shanghai (OPEN)
  });
  let state = createRuntimeState(layout, cfg, 'run-workflow-test').state;
  state = advanceRuntime(state, layout, 3).state;
  if (options?.offlineScope) {
    state = {
      ...state,
      feeds: state.feeds.map((f) =>
        f.scopeId === options.offlineScope ? { ...f, online: false, offlineSinceSimMinute: state.simMinute } : f,
      ),
    };
  }
  const view = projectRuntimeView(state, layout);
  if (options?.stockBackroom !== undefined) {
    view.stockReadings = view.stockReadings.map((s, i) =>
      i === 0 ? { ...s, shelfAvailable: 0, backroomAvailable: options.stockBackroom! } : s,
    );
  }
  if (options?.episodes) {
    view.alertEpisodes = options.episodes;
  }
  return { view, state, layout };
}

function makeBranch(overrides: Partial<ScenarioBranchResult>): ScenarioBranchResult {
  return {
    branchId: 'branch-1-keep_current',
    label: '维持现状',
    intervention: { kind: 'KEEP_CURRENT', label: '维持现状' },
    ok: true,
    metrics: {
      avgWaitMin: { mean: 8.4, std: 0.9, min: 7.2, max: 9.6 },
      p95WaitMin: { mean: 14.2, std: 1.4, min: 12.1, max: 16.0 },
      maxBacklog: { mean: 22, std: 2.1, min: 19, max: 25 },
      endBacklog: { mean: 16, std: 1.8, min: 13, max: 18 },
      completedCheckouts: { mean: 48, std: 3.1, min: 44, max: 52 },
      abandonedCount: { mean: 4.2, std: 0.8, min: 3, max: 5 },
      stockoutMinutes: { mean: 0, std: 0, min: 0, max: 0 },
      unmetDemand: { mean: 0, std: 0, min: 0, max: 0 },
      endShelfAvailable: { mean: 0, std: 0, min: 0, max: 0 },
      endBackroomAvailable: { mean: 0, std: 0, min: 0, max: 0 },
      recoveryMin: null,
    },
    extraStaffHours: 0,
    extraCostCny: 0,
    timeline: [
      { tMin: 0, queueLength: 20, shelfAvailable: null, unmetDemand: 0 },
      { tMin: 15, queueLength: 18, shelfAvailable: null, unmetDemand: 0 },
      { tMin: 30, queueLength: 16, shelfAvailable: null, unmetDemand: 0 },
    ],
    assumptions: {},
    ...overrides,
  };
}

describe('alertWorkflow pure helpers', () => {
  it('blocks rehearsal on OPEN critical alerts until user ACKs them', () => {
    const { view } = createFixtureRuntimeView();
    const openEp = makeEpisode({ status: 'OPEN', severity: 'CRITICAL' });
    const candidate = evaluateAlertWorkflowCandidate(openEp, view);

    expect(candidate.isCritical).toBe(true);
    expect(candidate.isAcknowledged).toBe(false);
    expect(candidate.canRehearse).toBe(false);
    expect(candidate.blockedReason).toContain('ACK');
    expect(candidate.presets.length).toBeGreaterThan(0);
  });

  it('unlocks predetermined remediation presets for ACKNOWLEDGED CRITICAL QUEUE_HIGH alert', () => {
    const { view } = createFixtureRuntimeView();
    const ackEp = makeEpisode({ status: 'ACKNOWLEDGED', severity: 'CRITICAL' });
    const candidate = evaluateAlertWorkflowCandidate(ackEp, view);

    expect(candidate.canRehearse).toBe(true);
    expect(candidate.blockedReason).toBeNull();
    expect(candidate.presets[0]?.targetType).toBe('CHECKOUT');
    expect(candidate.presets[0]?.intervention.kind).toBe('OPEN_LANE_WITH_STAFF');
  });

  it('blocks rehearsal when target feed is offline (DATA_GAP or offline checkout)', () => {
    const { view } = createFixtureRuntimeView({ offlineScope: 'zone-checkout_n' });
    const ackQueue = makeEpisode({ status: 'ACKNOWLEDGED', severity: 'CRITICAL', targetId: 'zone-checkout_n' });
    const queueCandidate = evaluateAlertWorkflowCandidate(ackQueue, view);
    expect(queueCandidate.canRehearse).toBe(false);
    expect(queueCandidate.blockedReason).toContain('离线');

    const dataGap = makeEpisode({
      rule: 'DATA_GAP',
      severity: 'UNKNOWN',
      status: 'ACKNOWLEDGED',
      targetId: 'zone-produce',
    });
    const gapCandidate = evaluateAlertWorkflowCandidate(dataGap, view);
    expect(gapCandidate.canRehearse).toBe(false);
    expect(gapCandidate.blockedReason).toContain('UNKNOWN');
  });

  it('sorts ACKNOWLEDGED CRITICAL alerts ahead of WARNING and OPEN alerts', () => {
    const openCrit = makeEpisode({ episodeId: 'ep-open-crit', status: 'OPEN', severity: 'CRITICAL' });
    const ackWarn = makeEpisode({ episodeId: 'ep-ack-warn', status: 'ACKNOWLEDGED', severity: 'WARNING' });
    const ackCrit = makeEpisode({ episodeId: 'ep-ack-crit', status: 'ACKNOWLEDGED', severity: 'CRITICAL' });
    const resolved = makeEpisode({ episodeId: 'ep-resolved', status: 'RESOLVED', severity: 'CRITICAL' });

    const { view } = createFixtureRuntimeView({ episodes: [openCrit, ackWarn, resolved, ackCrit] });
    const ordered = selectWorkflowCandidates(view);

    expect(ordered.map((c) => c.episode.episodeId)).toEqual(['ep-ack-crit', 'ep-ack-warn', 'ep-open-crit']);
  });

  it('builds a valid 2-branch rehearsal request and executes cleanly on real @yh/operating-runtime without mutating live state', () => {
    const { state, layout } = createFixtureRuntimeView();
    // Inject a checkout surge and advance a few minutes to create realistic queue pressure
    const injected = dispatchCommand(state, layout, {
      commandId: 'cmd-surge-test',
      runId: state.runId,
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'CHECKOUT_SURGE', targetId: 'zone-checkout_n', durationMin: 25, intensity: 3.0 },
    });
    const progressed = advanceRuntime(injected.state, layout, 6).state;
    const revBefore = progressed.revision;
    const simMinuteBefore = progressed.simMinute;
    const view = projectRuntimeView(progressed, layout);

    const ep = makeEpisode({ status: 'ACKNOWLEDGED', severity: 'CRITICAL', targetId: 'zone-checkout_n' });
    const candidate = evaluateAlertWorkflowCandidate(ep, view);
    expect(candidate.canRehearse).toBe(true);
    const preset = candidate.presets[0]!;
    const req = buildRehearsalRequest(preset, view, { horizonMin: 20, replications: 2 });

    expect(req.actions).toHaveLength(2);
    expect(req.actions[0]?.kind).toBe('KEEP_CURRENT');
    expect(req.actions[1]?.kind).toBe('OPEN_LANE_WITH_STAFF');

    const comparison = simulateWhatIf(createCheckpoint(progressed), layout, req);
    expect(comparison.branches).toHaveLength(2);
    expect(progressed.revision).toBe(revBefore);
    expect(progressed.simMinute).toBe(simMinuteBefore);

    const summary = summarizeRehearsalComparison(comparison, view.ref.revision);
    expect(summary).not.toBeNull();
    expect(summary?.isStale).toBe(false);
    expect(summary?.deltas.length).toBeGreaterThan(0);
  });

  it('computes accurate deltas, verdict, staleness, and rejected constraint handling', () => {
    const baseline = makeBranch({});
    const improved = makeBranch({
      branchId: 'branch-2-open_lane_with_staff',
      label: '纠偏：北收银增开 1 条通道',
      intervention: {
        kind: 'OPEN_LANE_WITH_STAFF',
        label: '纠偏：北收银增开 1 条通道',
        checkoutZoneId: 'zone-checkout_n',
        extraLanes: 1,
        durationMin: 30,
      },
      metrics: {
        ...baseline.metrics!,
        avgWaitMin: { mean: 4.2, std: 0.5, min: 3.6, max: 4.9 },
        maxBacklog: { mean: 14, std: 1.5, min: 12, max: 16 },
        endBacklog: { mean: 5, std: 1.1, min: 4, max: 7 },
        abandonedCount: { mean: 1.2, std: 0.4, min: 1, max: 2 },
        completedCheckouts: { mean: 56, std: 2.5, min: 52, max: 59 },
        recoveryMin: 11,
      },
      extraStaffHours: 0.5,
      extraCostCny: 22.5,
    });

    const comparison: ScenarioComparison = {
      resultId: 'simres-abc123',
      runId: 'run-test',
      baselineRef: {
        runId: 'run-test',
        revision: 12,
        simAt: '2026-11-13T09:10:00.000Z',
        layoutRevision: 'dense-v1',
        modelVersion: 'yh-live-runtime-3.2.0',
        snapshotId: 'snap-12',
      },
      modelVersion: 'yh-live-runtime-3.2.0',
      seed: 42,
      horizonMin: 30,
      replications: 5,
      synthetic: true,
      targetType: 'CHECKOUT',
      targetId: 'zone-checkout_n',
      branches: [baseline, improved],
      note: '测试配对推演',
    };

    const summary = summarizeRehearsalComparison(comparison, 15)!;
    expect(summary.verdict).toBe('improved');
    expect(summary.isStale).toBe(true);
    expect(summary.revisionLag).toBe(3);
    const waitDelta = summary.deltas.find((d) => d.key === 'avgWaitMin')!;
    expect(waitDelta.delta).toBe(-4.2);
    expect(waitDelta.deltaPct).toBe(-50);
    expect(waitDelta.direction).toBe('improved');

    const ep = makeEpisode();
    const prompt = buildRehearsalAgentPrompt(
      ep,
      {
        id: 'p1',
        title: '增开 1 条收银通道（30 分钟）',
        description: '',
        targetType: 'CHECKOUT',
        targetId: 'zone-checkout_n',
        defaultHorizonMin: 30,
        intervention: improved.intervention,
      },
      summary,
    );
    expect(prompt).toContain('simres-abc123');
    expect(prompt).toContain('平均等待时长');

    // Rejected constraint branch
    const rejectedComparison: ScenarioComparison = {
      ...comparison,
      branches: [
        baseline,
        {
          ...improved,
          ok: false,
          metrics: undefined,
          rejectedReason: '合格空闲收银员不足（当前空闲 0 人）',
        },
      ],
    };
    const rejectedSummary = summarizeRehearsalComparison(rejectedComparison, 12)!;
    expect(rejectedSummary.verdict).toBe('rejected');
    expect(rejectedSummary.verdictDetail).toContain('空闲 0 人');
    expect(rejectedSummary.deltas).toHaveLength(0);
  });
});
