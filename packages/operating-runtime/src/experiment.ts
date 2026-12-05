import {
  runtimeInterventionSchema,
  type RuntimeIntervention,
  type ScenarioBranchResult,
  type ScenarioComparison,
  type StatDistribution,
  type StoreLayout,
} from '@yh/contracts';
import { sha256Hex } from '@yh/twin-state';
import { advanceRuntime, dispatchCommand, restoreFromCheckpoint, validateIntervention } from './engine';
import { projectRuntimeView } from './projection';
import type { RuntimeCheckpoint } from './state';

/**
 * YH-TwinOps v3.2 隔离分叉 What-If 推演引擎（SPEC §11）。
 * - 使用与在线运行完全相同的 OperatingRuntime 内核
 * - 配对复制（默认 5 次）共享相同的 keyed PRNG 外生顾客到达/购物篮采样
 * - 严格剥离尚未发生的隐藏未来异常计划，不泄露未来真值，绝不修改 live 状态
 */

export interface WhatIfSimulationRequest {
  horizonMin?: number;
  seed?: number;
  replications?: number;
  targetType: 'CHECKOUT' | 'STOCK';
  targetId: string;
  actions: RuntimeIntervention[];
}

function summarizeDist(values: number[]): StatDistribution {
  if (values.length === 0) return { mean: 0, std: 0, min: 0, max: 0 };
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  return {
    mean: Number(mean.toFixed(2)),
    std: Number(Math.sqrt(variance).toFixed(2)),
    min: Number(Math.min(...values).toFixed(2)),
    max: Number(Math.max(...values).toFixed(2)),
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export function simulateWhatIf(
  checkpoint: RuntimeCheckpoint,
  layout: StoreLayout,
  request: WhatIfSimulationRequest,
): ScenarioComparison {
  const horizonMin = Math.max(10, Math.min(120, Math.round(request.horizonMin ?? 30)));
  const replications = Math.max(1, Math.min(10, Math.round(request.replications ?? 5)));
  const baseSeed = request.seed ?? checkpoint.state.config.seed;

  if (request.actions.length === 0 || request.actions.length > 3) {
    throw new Error('候选方案数量必须在 1 到 3 个之间');
  }
  const actions = request.actions.map((a) => runtimeInterventionSchema.parse(a));

  const baselineState = restoreFromCheckpoint(checkpoint);
  const baselineView = projectRuntimeView(baselineState, layout);

  // 检查必要观测是否在线（盲区不瞎算）
  const targetFeedOnline =
    request.targetType === 'CHECKOUT'
      ? (baselineState.feeds.find((f) => f.scopeId === request.targetId)?.online ?? true)
      : (baselineState.feeds.find((f) => f.domain === 'STOCK')?.online ?? true);

  const branches: ScenarioBranchResult[] = actions.map((action, idx) => {
    const branchId = `branch-${idx + 1}-${action.kind.toLowerCase()}`;

    if (!targetFeedOnline) {
      return {
        branchId,
        label: action.label,
        intervention: action,
        ok: false,
        rejectedReason: `目标 ${request.targetId} 采集源当前离线（UNKNOWN），缺乏有效观测证据，拒绝基于缺失数据做干预推演`,
        extraStaffHours: 0,
        extraCostCny: null,
        timeline: [],
        assumptions: { horizonMin, replications, targetFeedOnline: false },
      };
    }

    const validation = validateIntervention(baselineState, action);
    if (!validation.ok) {
      return {
        branchId,
        label: action.label,
        intervention: action,
        ok: false,
        rejectedReason: validation.reason ?? '资源或约束校验未通过',
        extraStaffHours: validation.extraStaffHours,
        extraCostCny: validation.extraCostCny,
        timeline: [],
        assumptions: { horizonMin, replications, rejectedBy: 'validateIntervention' },
      };
    }

    const avgWaits: number[] = [];
    const p95Waits: number[] = [];
    const maxBacklogs: number[] = [];
    const endBacklogs: number[] = [];
    const completedCheckoutsList: number[] = [];
    const abandonedList: number[] = [];
    const stockoutMinutesList: number[] = [];
    const unmetDemandList: number[] = [];
    const endShelfList: number[] = [];
    const endBackroomList: number[] = [];
    const recoveryMins: number[] = [];
    let representativeTimeline: ScenarioBranchResult['timeline'] = [];

    for (let r = 0; r < replications; r += 1) {
      const fork = restoreFromCheckpoint(checkpoint);
      // 隔离运行身份与配对种子（确保同次复制 r 中 A/B/C 收到相同的外生需求）
      fork.runId = `${checkpoint.state.runId}-sim-${r}`;
      fork.config = { ...fork.config, seed: baseSeed + r * 9973 };
      fork.executionMode = 'RUNNING';
      // 剥离历史事件缓冲以加速隔离推演（分叉本身已是深拷贝且不读 recentEvents）
      fork.recentEvents = [];
      // 剥离尚未开始的隐藏计划异常（避免把隐藏未来泄露为已知条件），保留已经 ACTIVE 的异常继续演化
      fork.incidents = fork.incidents.filter((inc) => inc.status !== 'SCHEDULED' || inc.source === 'MANUAL');

      const startSimMin = fork.simMinute;
      const startCo =
        request.targetType === 'CHECKOUT'
          ? fork.checkouts.find((c) => c.zoneId === request.targetId)
          : undefined;
      const startTx = startCo?.transactionsToday ?? 0;
      const startAband = startCo?.abandonedToday ?? 0;
      const startStock = request.targetType === 'STOCK' ? fork.stocks[request.targetId] : undefined;
      const startUnmet = startStock?.unmetDemandTotal ?? fork.daily.unmetDemandTotal;

      // 应用候选动作（KEEP_CURRENT 不发写动作）
      if (action.kind !== 'KEEP_CURRENT') {
        const applied = dispatchCommand(fork, layout, {
          commandId: `sim-cmd-${branchId}-${r}`,
          runId: fork.runId,
          type: 'APPLY_APPROVED_ACTION',
          payload: {
            planId: `sim-plan-${branchId}-${r}`,
            approvedBy: 'what-if-sandbox',
            intervention: action,
          },
        });
        if (applied.status !== 'ACCEPTED') {
          return {
            branchId,
            label: action.label,
            intervention: action,
            ok: false,
            rejectedReason: applied.reason ?? '分叉动作应用失败',
            extraStaffHours: validation.extraStaffHours,
            extraCostCny: validation.extraCostCny,
            timeline: [],
            assumptions: { horizonMin, replications },
          };
        }
        Object.assign(fork, applied.state);
      }

      let curState = fork;
      let maxQ = startCo?.queueVisitIds.length ?? 0;
      let stockoutMins = 0;
      let recoveredAt: number | null = null;
      const observedWaits: number[] = [];
      const timeline: ScenarioBranchResult['timeline'] = [
        {
          tMin: 0,
          queueLength: startCo?.queueVisitIds.length ?? 0,
          shelfAvailable: startStock ? startStock.shelfAvailable : null,
          unmetDemand: 0,
        },
      ];

      for (let t = 1; t <= horizonMin; t += 1) {
        const stepped = advanceRuntime(curState, layout, 1, { checkConservation: false, mutateInPlace: true });
        curState = stepped.state;

        if (request.targetType === 'CHECKOUT') {
          const co = curState.checkouts.find((c) => c.zoneId === request.targetId);
          const qLen = co?.queueVisitIds.length ?? 0;
          if (qLen > maxQ) maxQ = qLen;
          if (recoveredAt === null && qLen < 8 && t >= 2) {
            recoveredAt = t;
          }
          if (co) {
            for (const w of co.recentCompletedWaits) {
              if (w.simMinute === curState.simMinute) observedWaits.push(w.waitMin);
            }
          }
          timeline.push({
            tMin: t,
            queueLength: qLen,
            shelfAvailable: null,
            unmetDemand: curState.daily.unmetDemandTotal - startUnmet,
          });
        } else {
          const st = curState.stocks[request.targetId];
          const shelf = st?.shelfAvailable ?? 0;
          if (shelf === 0) stockoutMins += 1;
          if (recoveredAt === null && shelf > 0 && (st?.recentUnmet5m ?? 0) === 0 && t >= 2) {
            recoveredAt = t;
          }
          timeline.push({
            tMin: t,
            queueLength: 0,
            shelfAvailable: st ? st.shelfAvailable : null,
            unmetDemand: (st?.unmetDemandTotal ?? 0) - startUnmet,
          });
        }
      }

      if (r === 0) representativeTimeline = timeline;

      const endCo =
        request.targetType === 'CHECKOUT'
          ? curState.checkouts.find((c) => c.zoneId === request.targetId)
          : undefined;
      const endStock = request.targetType === 'STOCK' ? curState.stocks[request.targetId] : undefined;

      // 包含仍在排队者的当前等待，避免仅统计已完成者造成的截断偏差
      if (endCo) {
        for (const vid of endCo.queueVisitIds) {
          const sh = curState.activeShoppers.find((s) => s.visitId === vid);
          if (sh && sh.queuedAtSimMinute !== null) {
            observedWaits.push(Math.max(0, curState.simMinute - sh.queuedAtSimMinute));
          }
        }
      }

      const avgW =
        observedWaits.length > 0 ? observedWaits.reduce((a, b) => a + b, 0) / observedWaits.length : 0;
      avgWaits.push(avgW);
      p95Waits.push(percentile(observedWaits, 95));
      maxBacklogs.push(maxQ);
      endBacklogs.push(endCo?.queueVisitIds.length ?? 0);
      completedCheckoutsList.push(Math.max(0, (endCo?.transactionsToday ?? 0) - startTx));
      abandonedList.push(Math.max(0, (endCo?.abandonedToday ?? 0) - startAband));
      stockoutMinutesList.push(stockoutMins);
      unmetDemandList.push(Math.max(0, (endStock?.unmetDemandTotal ?? curState.daily.unmetDemandTotal) - startUnmet));
      endShelfList.push(endStock?.shelfAvailable ?? 0);
      endBackroomList.push(endStock?.backroomAvailable ?? 0);
      if (recoveredAt !== null) recoveryMins.push(recoveredAt);
      void startSimMin;
    }

    const meanRecovery =
      recoveryMins.length > 0 ? Number((recoveryMins.reduce((a, b) => a + b, 0) / recoveryMins.length).toFixed(1)) : null;

    return {
      branchId,
      label: action.label,
      intervention: action,
      ok: true,
      metrics: {
        avgWaitMin: summarizeDist(avgWaits),
        p95WaitMin: summarizeDist(p95Waits),
        maxBacklog: summarizeDist(maxBacklogs),
        endBacklog: summarizeDist(endBacklogs),
        completedCheckouts: summarizeDist(completedCheckoutsList),
        abandonedCount: summarizeDist(abandonedList),
        stockoutMinutes: summarizeDist(stockoutMinutesList),
        unmetDemand: summarizeDist(unmetDemandList),
        endShelfAvailable: summarizeDist(endShelfList),
        endBackroomAvailable: summarizeDist(endBackroomList),
        recoveryMin: meanRecovery,
      },
      extraStaffHours: validation.extraStaffHours,
      extraCostCny: validation.extraCostCny,
      timeline: representativeTimeline,
      assumptions: {
        horizonMin,
        replications,
        seed: baseSeed,
        pairedExogenousDemand: true,
        excludesHiddenFutureIncidents: true,
        teachingKernelForecast: true,
        ...(validation.effectiveQty !== undefined ? { effectiveReplenishQty: validation.effectiveQty } : {}),
      },
    };
  });

  const digest = sha256Hex(
    JSON.stringify({
      runId: baselineView.ref.runId,
      revision: baselineView.ref.revision,
      targetType: request.targetType,
      targetId: request.targetId,
      horizonMin,
      seed: baseSeed,
      replications,
      actions,
    }),
  ).slice(0, 14);

  return {
    resultId: `simres-${digest}`,
    runId: baselineView.ref.runId,
    baselineRef: baselineView.ref,
    modelVersion: baselineState.config.modelVersion,
    seed: baseSeed,
    horizonMin,
    replications,
    synthetic: true,
    targetType: request.targetType,
    targetId: request.targetId,
    branches,
    note: `基于冻结基线 ${baselineView.ref.simAt}（rev ${baselineView.ref.revision}）执行 ${replications} 次配对分叉推演（horizon ${horizonMin} 分钟，合成教学内核，均值±标准差/范围不作为统计置信区间）`,
  };
}
