import { randomUUID } from 'node:crypto';
import {
  RUNTIME_MODEL_VERSION,
  parseStoreLayout,
  type RunConfig,
  type RuntimeCommand,
  type RuntimeEvent,
  type RuntimeIntervention,
  type RuntimeMode,
  type RuntimeView,
  type ScenarioComparison,
  type StoreLayout,
} from '@yh/contracts';
import {
  advanceRuntime,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
  replayToMinute,
  restoreFromCheckpoint,
  simulateWhatIf,
  validateIntervention,
  type RuntimeInternalState,
  type WhatIfSimulationRequest,
} from '@yh/operating-runtime';
import { createRuntimeRepository, type RuntimeRepository } from './repository';

/**
 * YH-TwinOps v3.2 单进程权威运行调度器与会话管理器（SPEC §3.2 / §12 / §13）。
 * - 维护活跃 run 的唯一权威内存状态 + 持久化 checkpoint/JSONL 日志
 * - 单调墙钟驱动倍率推进（每批最多 5 模拟分钟，避免阻塞事件循环）
 * - SSE 推送最新 RuntimeView，支持进程重启按 checkpoint 恢复（停机期间虚拟时间冻结，不补算）
 * - 审批执行桥接：验证有效窗口（5 模拟分钟）与资源约束，以幂等命令注入运行内核
 */

const SCHEDULER_INTERVAL_MS = 250;
const MAX_TICKS_PER_STEP = 5;
const PERIODIC_CHECKPOINT_INTERVAL_MIN = 15;
export const APPROVAL_VALIDITY_WINDOW_MIN = 5;

export interface CreateRunInput {
  layout: StoreLayout;
  mode?: RuntimeMode;
  seed?: number;
  speed?: number;
  autoLoop?: boolean;
  startPaused?: boolean;
  startAt?: string;
  profileId?: string;
  warmupMinutes?: number;
}

interface ManagedRun {
  runId: string;
  layout: StoreLayout;
  state: RuntimeInternalState;
  debtSimMin: number;
  lastWallMs: number;
  effectiveSpeed: number;
  subscribers: Set<(view: RuntimeView) => void>;
}

export interface RuntimeManager {
  listRuns(): { runId: string; mode: RuntimeMode; phase: string; dayIndex: number; businessDate: string; simMinute: number; revision: number; executionMode: string }[];
  getActiveRunId(): string | null;
  createRun(input: CreateRunInput): RuntimeView;
  getView(runId: string, focusedZoneId?: string | null): RuntimeView | null;
  getLayout(runId: string): StoreLayout | null;
  dispatch(runId: string, rawCommand: unknown): { status: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED'; reason?: string; view?: RuntimeView };
  queryEvents(runId: string, filter?: { fromSeq?: number; limit?: number; type?: string; targetId?: string }): RuntimeEvent[] | null;
  replayAt(runId: string, target: { simMinute?: number; atIso?: string }): { ok: true; view: RuntimeView } | { ok: false; error: string };
  runSimulation(runId: string, req: WhatIfSimulationRequest): { ok: true; comparison: ScenarioComparison } | { ok: false; error: string };
  getSimulation(runId: string, resultId: string): ScenarioComparison | null;
  subscribe(runId: string, listener: (view: RuntimeView) => void): (() => void) | null;
  applyApprovedPlan(input: {
    runId: string;
    planId: string;
    resultId?: string;
    approvedBy: string;
    intervention: RuntimeIntervention;
    validUntilSimMinute?: number;
  }): { ok: true; view: RuntimeView } | { ok: false; statusCode: number; error: string };
  cancelApprovedPlan(runId: string, planId: string, reason?: string): { ok: true; view: RuntimeView } | { ok: false; statusCode: number; error: string };
  stop(): void;
}

export function createRuntimeManager(dataDir: string, options: { enableScheduler?: boolean } = {}): RuntimeManager {
  const repo: RuntimeRepository = createRuntimeRepository(dataDir);
  const runs = new Map<string, ManagedRun>();
  let activeRunId: string | null = null;

  // 启动恢复：加载已持久化运行，虚拟时间冻结于最后 checkpoint（不按墙钟补算）
  for (const runId of repo.listRuns()) {
    try {
      const layout = repo.loadRunLayout(runId);
      const cp = repo.loadLatestCheckpoint(runId);
      if (layout && cp) {
        if (cp.modelVersion !== RUNTIME_MODEL_VERSION) {
          continue;
        }
        const restored = restoreFromCheckpoint(cp);
        // 启动恢复后默认保留在 PAUSED，或交由前端用户继续，避免后台无人观察时悄悄跑飞多天
        restored.executionMode = 'PAUSED';
        runs.set(runId, {
          runId,
          layout,
          state: restored,
          debtSimMin: 0,
          lastWallMs: Date.now(),
          effectiveSpeed: 0,
          subscribers: new Set(),
        });
        activeRunId = runId;
      }
    } catch (err) {
      console.error(`恢复运行 ${runId} 失败，已隔离跳过:`, err);
    }
  }

  const broadcast = (run: ManagedRun): void => {
    if (run.subscribers.size === 0) return;
    const view = projectRuntimeView(run.state, run.layout, { effectiveSpeed: run.effectiveSpeed });
    for (const listener of run.subscribers) {
      try {
        listener(view);
      } catch {
        // 单个 SSE 客户端断连不影响内核与其他订阅者
      }
    }
  };

  const persistTick = (run: ManagedRun, events: RuntimeEvent[], forceCheckpoint = false): boolean => {
    try {
      repo.appendEvents(run.runId, events);
      const shouldPeriodic =
        forceCheckpoint ||
        run.state.simMinute % PERIODIC_CHECKPOINT_INTERVAL_MIN === 0 ||
        events.some((e) => e.type === 'BusinessDayClosed' || e.type === 'ActionApproved' || e.type === 'ActionApplied');
      if (shouldPeriodic) {
        repo.saveCheckpoint(run.runId, createCheckpoint(run.state), true);
      } else {
        repo.saveCheckpoint(run.runId, createCheckpoint(run.state), false);
      }
      return true;
    } catch (err) {
      console.error(`运行 ${run.runId} 持久化失败，已暂停以保护最近可信 revision:`, err);
      run.state.executionMode = 'ERROR';
      run.effectiveSpeed = 0;
      return false;
    }
  };

  const schedulerTick = (): void => {
    const nowMs = Date.now();
    for (const run of runs.values()) {
      const dtSec = Math.max(0, Math.min(2, (nowMs - run.lastWallMs) / 1000));
      run.lastWallMs = nowMs;
      if (run.state.executionMode !== 'RUNNING') {
        run.debtSimMin = 0;
        run.effectiveSpeed = 0;
        continue;
      }
      run.debtSimMin += (dtSec * run.state.speed) / 60;
      const ticks = Math.min(MAX_TICKS_PER_STEP, Math.floor(run.debtSimMin));
      if (ticks <= 0) continue;

      const t0 = Date.now();
      try {
        const res = advanceRuntime(run.state, run.layout, ticks);
        run.debtSimMin = Math.max(0, run.debtSimMin - ticks);
        run.state = res.state;
        const elapsedSec = Math.max(0.001, (Date.now() - t0) / 1000);
        // 诚实披露实际推进倍率（超负荷时如实减速）
        const achievedSpeed = Math.round((ticks * 60) / Math.max(dtSec, elapsedSec));
        run.effectiveSpeed = Math.min(run.state.speed, Math.max(1, achievedSpeed));
        persistTick(run, res.events, false);
        broadcast(run);
      } catch (err) {
        console.error(`运行 ${run.runId} 推进异常，已进入 ERROR 状态:`, err);
        run.state.executionMode = 'ERROR';
        run.effectiveSpeed = 0;
        broadcast(run);
      }
    }
  };

  const timer =
    options.enableScheduler !== false
      ? setInterval(schedulerTick, SCHEDULER_INTERVAL_MS)
      : null;

  return {
    listRuns: () =>
      [...runs.values()].map((r) => ({
        runId: r.runId,
        mode: r.state.config.mode,
        phase: r.state.phase,
        dayIndex: r.state.dayIndex,
        businessDate: r.state.businessDate,
        simMinute: r.state.simMinute,
        revision: r.state.revision,
        executionMode: r.state.executionMode,
      })),

    getActiveRunId: () => activeRunId,

    createRun: (input) => {
      const layout = parseStoreLayout(input.layout);
      const runId = `run-${randomUUID().slice(0, 8)}`;
      const config: RunConfig = createRunConfig(layout, {
        mode: input.mode ?? 'AUTO_INCIDENTS',
        seed: input.seed ?? 42,
        autoLoop: input.autoLoop ?? true,
        ...(input.startAt ? { startAt: input.startAt } : {}),
        ...(input.profileId ? { profileId: input.profileId } : {}),
      });
      const init = createRuntimeState(layout, config, runId);
      const warmupMin = Math.max(0, Math.min(360, Math.floor(input.warmupMinutes ?? 0)));
      const initialEvents: RuntimeEvent[] = [...init.events];
      let startState = init.state;

      // 保存 0 分钟初始 checkpoint 以支持历史回放
      repo.saveRunLayout(runId, layout);
      repo.saveCheckpoint(runId, createCheckpoint(startState), true);

      if (warmupMin > 0) {
        const warmed = advanceRuntime(startState, layout, warmupMin);
        startState = warmed.state;
        initialEvents.push(...warmed.events);
      }

      startState.speed = input.speed ?? 1;
      startState.executionMode = input.startPaused ? 'PAUSED' : 'RUNNING';

      // 暂停旧活动 run，避免多 run 后台竞争 CPU
      if (activeRunId && runs.has(activeRunId)) {
        const prev = runs.get(activeRunId)!;
        prev.state.executionMode = 'PAUSED';
        prev.effectiveSpeed = 0;
      }

      const managed: ManagedRun = {
        runId,
        layout,
        state: startState,
        debtSimMin: 0,
        lastWallMs: Date.now(),
        effectiveSpeed: startState.executionMode === 'RUNNING' ? startState.speed : 0,
        subscribers: new Set(),
      };
      runs.set(runId, managed);
      activeRunId = runId;

      persistTick(managed, initialEvents, true);
      return projectRuntimeView(managed.state, managed.layout, { effectiveSpeed: managed.effectiveSpeed });
    },

    getView: (runId, focusedZoneId = null) => {
      const run = runs.get(runId);
      if (!run) return null;
      return projectRuntimeView(run.state, run.layout, {
        effectiveSpeed: run.effectiveSpeed,
        focusedZoneId,
      });
    },

    getLayout: (runId) => runs.get(runId)?.layout ?? null,

    dispatch: (runId, rawCommand) => {
      const run = runs.get(runId);
      if (!run) return { status: 'REJECTED', reason: `未找到运行 ${runId}` };
      const simMinBefore = run.state.simMinute;
      const res = dispatchCommand(run.state, run.layout, rawCommand);
      if (res.status === 'REJECTED') {
        return { status: 'REJECTED', reason: res.reason };
      }
      if (res.status === 'DUPLICATE') {
        return {
          status: 'DUPLICATE',
          reason: res.reason,
          view: projectRuntimeView(run.state, run.layout, { effectiveSpeed: run.effectiveSpeed }),
        };
      }

      run.state = res.state;
      run.lastWallMs = Date.now();
      if (run.state.executionMode !== 'RUNNING') {
        run.debtSimMin = 0;
        run.effectiveSpeed = 0;
      } else {
        run.effectiveSpeed = run.state.speed;
      }
      const typedCmd = rawCommand as RuntimeCommand;
      repo.appendCommand(runId, { atSimMinute: simMinBefore, command: typedCmd });
      const forceCp =
        typedCmd.type === 'APPLY_APPROVED_ACTION' ||
        typedCmd.type === 'INJECT_INCIDENT' ||
        typedCmd.type === 'END_INCIDENT' ||
        typedCmd.type === 'RESTORE_FEED';
      persistTick(run, res.events, forceCp);
      broadcast(run);

      return {
        status: 'ACCEPTED',
        view: projectRuntimeView(run.state, run.layout, { effectiveSpeed: run.effectiveSpeed }),
      };
    },

    queryEvents: (runId, filter = {}) => {
      const run = runs.get(runId);
      if (!run) return null;
      const fromSeq = filter.fromSeq ?? 0;
      const limit = Math.max(1, Math.min(200, filter.limit ?? 50));
      const all = repo.loadEvents(runId, { fromSeq, limit: 500, publicOnly: true });
      return all
        .filter((e) => (filter.type ? e.type === filter.type : true))
        .filter((e) => (filter.targetId ? JSON.stringify(e.payload).includes(filter.targetId) : true))
        .slice(-limit);
    },

    replayAt: (runId, target) => {
      const run = runs.get(runId);
      if (!run) return { ok: false, error: `未找到运行 ${runId}` };
      let targetSimMin = target.simMinute;
      if (targetSimMin === undefined && target.atIso) {
        const diffMs = Date.parse(target.atIso) - Date.parse(run.state.config.startAt);
        if (Number.isNaN(diffMs)) return { ok: false, error: `非法时间戳：${target.atIso}` };
        targetSimMin = Math.round(diffMs / 60_000);
      }
      if (targetSimMin === undefined || targetSimMin < 0 || targetSimMin > run.state.simMinute) {
        return {
          ok: false,
          error: `回放时刻超出当前已运行范围（有效范围 0..${run.state.simMinute} 模拟分钟）`,
        };
      }
      const cp = repo.loadCheckpointAtOrBefore(runId, targetSimMin);
      if (!cp) {
        return { ok: false, error: '未找到可用于该时刻的基线 checkpoint' };
      }
      const cmds = repo.loadCommands(runId);
      const replayedState = replayToMinute(cp, run.layout, cmds, targetSimMin);
      return {
        ok: true,
        view: projectRuntimeView(replayedState, run.layout, { effectiveSpeed: 0 }),
      };
    },

    runSimulation: (runId, req) => {
      const run = runs.get(runId);
      if (!run) return { ok: false, error: `未找到运行 ${runId}` };
      try {
        const cp = createCheckpoint(run.state);
        const comparison = simulateWhatIf(cp, run.layout, req);
        repo.saveSimulation(runId, comparison);
        return { ok: true, comparison };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    getSimulation: (runId, resultId) => {
      if (!runs.has(runId)) return null;
      return repo.loadSimulation(runId, resultId);
    },

    subscribe: (runId, listener) => {
      const run = runs.get(runId);
      if (!run) return null;
      run.subscribers.add(listener);
      return () => {
        run.subscribers.delete(listener);
      };
    },

    applyApprovedPlan: (input) => {
      const run = runs.get(input.runId);
      if (!run) {
        return { ok: false, statusCode: 409, error: `运行 ${input.runId} 不存在或已重置，拒绝跨 run 执行草案` };
      }
      if (input.validUntilSimMinute !== undefined && run.state.simMinute > input.validUntilSimMinute) {
        return {
          ok: false,
          statusCode: 409,
          error: `该审批草案已超过 ${APPROVAL_VALIDITY_WINDOW_MIN} 模拟分钟有效窗口（当前 ${run.state.simMinute}m > 截止 ${input.validUntilSimMinute}m），请基于最新快照重新仿真再送审`,
        };
      }
      const precheck = validateIntervention(run.state, input.intervention);
      if (!precheck.ok) {
        return { ok: false, statusCode: 409, error: precheck.reason ?? '当前资源约束不满足，无法执行' };
      }
      const cmdId = `cmd-approve-${input.planId}`;
      const res = dispatchCommand(run.state, run.layout, {
        commandId: cmdId,
        runId: input.runId,
        type: 'APPLY_APPROVED_ACTION',
        payload: {
          planId: input.planId,
          resultId: input.resultId,
          approvedBy: input.approvedBy,
          intervention: input.intervention,
        },
      });
      if (res.status === 'REJECTED') {
        return { ok: false, statusCode: 409, error: res.reason ?? '运行内核拒绝应用该方案' };
      }
      if (res.status === 'ACCEPTED') {
        const simMinBefore = run.state.simMinute;
        run.state = res.state;
        repo.appendCommand(input.runId, {
          atSimMinute: simMinBefore,
          command: {
            commandId: cmdId,
            runId: input.runId,
            type: 'APPLY_APPROVED_ACTION',
            payload: {
              planId: input.planId,
              resultId: input.resultId,
              approvedBy: input.approvedBy,
              intervention: input.intervention,
            },
          },
        });
        persistTick(run, res.events, true);
        broadcast(run);
      }
      return {
        ok: true,
        view: projectRuntimeView(run.state, run.layout, { effectiveSpeed: run.effectiveSpeed }),
      };
    },

    cancelApprovedPlan: (runId, planId, reason = '店长取消任务') => {
      const run = runs.get(runId);
      if (!run) return { ok: false, statusCode: 409, error: `运行 ${runId} 不存在` };
      const cmdId = `cmd-cancel-${planId}-${Date.now()}`;
      const res = dispatchCommand(run.state, run.layout, {
        commandId: cmdId,
        runId,
        type: 'CANCEL_PENDING_ACTION',
        payload: { planId, reason },
      });
      if (res.status === 'REJECTED') {
        return { ok: false, statusCode: 409, error: res.reason ?? '无法取消该动作' };
      }
      if (res.status === 'ACCEPTED') {
        const simMinBefore = run.state.simMinute;
        run.state = res.state;
        repo.appendCommand(runId, {
          atSimMinute: simMinBefore,
          command: { commandId: cmdId, runId, type: 'CANCEL_PENDING_ACTION', payload: { planId, reason } },
        });
        persistTick(run, res.events, true);
        broadcast(run);
      }
      return {
        ok: true,
        view: projectRuntimeView(run.state, run.layout, { effectiveSpeed: run.effectiveSpeed }),
      };
    },

    stop: () => {
      if (timer) clearInterval(timer);
      for (const run of runs.values()) {
        try {
          repo.saveCheckpoint(run.runId, createCheckpoint(run.state), false);
        } catch {
          // ignore on shutdown
        }
      }
    },
  };
}
