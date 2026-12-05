import type {
  AlertEpisode,
  RuntimeIntervention,
  RuntimeView,
  ScenarioBranchResult,
  ScenarioComparison,
} from '@yh/contracts';
import { TEACHING_WAGE_CNY_PER_HOUR } from '@yh/simulation';
import type { RuntimeSimulationRequest } from '../runtime/runtimeClient';

export type RehearsalHorizonMin = 15 | 30 | 45;

export const REHEARSAL_HORIZONS: readonly RehearsalHorizonMin[] = [15, 30, 45];

export interface AlertRemediationPreset {
  id: string;
  title: string;
  description: string;
  targetType: 'CHECKOUT' | 'STOCK';
  targetId: string;
  defaultHorizonMin: RehearsalHorizonMin;
  intervention: RuntimeIntervention;
  /** 当告警本身尚无直接内核干预（如分区拥堵）时，透明披露联动预演口径 */
  indirectNote?: string;
}

export interface AlertWorkflowCandidate {
  episode: AlertEpisode;
  isCritical: boolean;
  isAcknowledged: boolean;
  canRehearse: boolean;
  blockedReason: string | null;
  presets: AlertRemediationPreset[];
}

export interface MetricDeltaItem {
  key: string;
  label: string;
  unit: string;
  baselineMean: number;
  remediationMean: number;
  baselineStd: number;
  remediationStd: number;
  delta: number;
  deltaPct: number | null;
  direction: 'improved' | 'worsened' | 'neutral';
  formattedBaseline: string;
  formattedRemediation: string;
  formattedDelta: string;
}

export interface RehearsalComparisonSummary {
  resultId: string;
  targetType: 'CHECKOUT' | 'STOCK';
  targetId: string;
  baseline: ScenarioBranchResult;
  remediation: ScenarioBranchResult;
  verdict: 'improved' | 'marginal' | 'rejected' | 'worsened';
  verdictLabel: string;
  verdictDetail: string;
  deltas: MetricDeltaItem[];
  baselineRecoveryMin: number | null;
  remediationRecoveryMin: number | null;
  extraStaffHours: number;
  extraCostCny: number | null;
  isStale: boolean;
  revisionLag: number;
}

function isTargetFeedOnline(runtimeView: RuntimeView, targetType: 'CHECKOUT' | 'STOCK', targetId: string): boolean {
  if (targetType === 'CHECKOUT') {
    const feed = runtimeView.feedHealth.find((f) => f.scopeId === targetId);
    return feed ? feed.online : true;
  }
  const stockFeed = runtimeView.feedHealth.find((f) => f.domain === 'STOCK');
  return stockFeed ? stockFeed.online : true;
}

function buildCheckoutPresets(
  checkoutZoneId: string,
  runtimeView: RuntimeView,
  indirectNote?: string,
): AlertRemediationPreset[] {
  const checkout = runtimeView.checkoutStates.find((c) => c.zoneId === checkoutZoneId);
  const shortName = checkout ? checkout.name.split(' / ')[0] ?? checkout.name : checkoutZoneId;
  const remainingLanes = checkout ? Math.max(0, checkout.totalLanes - checkout.openLanes) : 2;
  const freeStaff = checkout?.qualifiedAvailableStaff ?? 0;
  const capacityHint = checkout
    ? `当前开台 ${checkout.openLanes}/${checkout.totalLanes} · 空闲合格收银员 ${freeStaff} 人`
    : '按当前运行态资源约束校验';

  const presets: AlertRemediationPreset[] = [
    {
      id: `open-1-${checkoutZoneId}`,
      title: `增开 1 条收银通道（30 分钟）`,
      description: `向 ${shortName} 增派 1 名合格员工支援收银；${capacityHint}`,
      targetType: 'CHECKOUT',
      targetId: checkoutZoneId,
      defaultHorizonMin: 30,
      intervention: {
        kind: 'OPEN_LANE_WITH_STAFF',
        label: `纠偏：${shortName} 增开 1 条收银通道（30 分钟）`,
        checkoutZoneId,
        extraLanes: 1,
        durationMin: 30,
        staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
      },
      ...(indirectNote ? { indirectNote } : {}),
    },
  ];

  if (remainingLanes >= 2 || checkout === undefined) {
    presets.push({
      id: `open-2-${checkoutZoneId}`,
      title: `增开 2 条收银通道（30 分钟）`,
      description: `高峰强力疏导，向 ${shortName} 增派 2 名合格员工；${capacityHint}`,
      targetType: 'CHECKOUT',
      targetId: checkoutZoneId,
      defaultHorizonMin: 30,
      intervention: {
        kind: 'OPEN_LANE_WITH_STAFF',
        label: `纠偏：${shortName} 增开 2 条收银通道（30 分钟）`,
        checkoutZoneId,
        extraLanes: 2,
        durationMin: 30,
        staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
      },
      ...(indirectNote ? { indirectNote } : {}),
    });
  }

  return presets;
}

function buildStockPresets(stockId: string, runtimeView: RuntimeView): AlertRemediationPreset[] {
  const reading = runtimeView.stockReadings.find((s) => s.stockId === stockId);
  const skuLabel = reading
    ? `${reading.key.fixtureId ?? reading.key.zoneId} · ${reading.skuName}`
    : stockId;
  const backroom = reading?.backroomAvailable;
  const backroomHint =
    backroom === null || backroom === undefined
      ? '后仓库存未知'
      : backroom === 0
        ? '当前后仓可用 0（内核将按库存约束如实拒绝）'
        : `当前后仓可用 ${backroom} ${reading?.unit ?? '件'}`;

  const standardQty = backroom !== null && backroom !== undefined && backroom > 0 ? Math.min(12, backroom) : 12;
  const fullQty = backroom !== null && backroom !== undefined && backroom > 0 ? Math.min(24, backroom) : 24;

  const presets: AlertRemediationPreset[] = [
    {
      id: `replenish-std-${stockId}`,
      title: `紧急补货 ${standardQty} ${reading?.unit ?? '件'}`,
      description: `从后仓加急补货至 ${skuLabel}；${backroomHint}`,
      targetType: 'STOCK',
      targetId: stockId,
      defaultHorizonMin: 30,
      intervention: {
        kind: 'REPLENISH_SHELF',
        label: `纠偏：${skuLabel} 紧急补货 ${standardQty} ${reading?.unit ?? '件'}`,
        stockId,
        quantity: standardQty,
        expedited: true,
      },
    },
  ];

  if (fullQty > standardQty) {
    presets.push({
      id: `replenish-full-${stockId}`,
      title: `满架加急补货 ${fullQty} ${reading?.unit ?? '件'}`,
      description: `足额补齐 ${skuLabel} 货架陈列；${backroomHint}`,
      targetType: 'STOCK',
      targetId: stockId,
      defaultHorizonMin: 30,
      intervention: {
        kind: 'REPLENISH_SHELF',
        label: `纠偏：${skuLabel} 紧急补货 ${fullQty} ${reading?.unit ?? '件'}`,
        stockId,
        quantity: fullQty,
        expedited: true,
      },
    });
  }

  return presets;
}

function pickBusiestOnlineCheckout(runtimeView: RuntimeView): string | null {
  const candidates = runtimeView.checkoutStates
    .filter((c) => c.feedOnline)
    .sort((a, b) => (b.queueLength ?? -1) - (a.queueLength ?? -1));
  return candidates[0]?.zoneId ?? null;
}

/**
 * 纯函数：评估单条运行态告警在“异常处理工作流”中的临时仿真预演资格及预定纠偏方案。
 */
export function evaluateAlertWorkflowCandidate(
  episode: AlertEpisode,
  runtimeView: RuntimeView,
): AlertWorkflowCandidate {
  const isCritical = episode.severity === 'CRITICAL';
  const isAcknowledged = episode.status === 'ACKNOWLEDGED';

  if (episode.rule === 'DATA_GAP' || episode.severity === 'UNKNOWN') {
    return {
      episode,
      isCritical,
      isAcknowledged,
      canRehearse: false,
      blockedReason: '采集源处于离线盲区（UNKNOWN），必须先恢复数据源，禁止基于缺失数据做纠偏仿真。',
      presets: [],
    };
  }

  if (episode.severity === 'INFO') {
    return {
      episode,
      isCritical: false,
      isAcknowledged,
      canRehearse: false,
      blockedReason: '信息级告警无需触发纠偏预演。',
      presets: [],
    };
  }

  let presets: AlertRemediationPreset[] = [];
  if (episode.rule === 'QUEUE_HIGH') {
    if (!isTargetFeedOnline(runtimeView, 'CHECKOUT', episode.targetId)) {
      return {
        episode,
        isCritical,
        isAcknowledged,
        canRehearse: false,
        blockedReason: `目标收银区 ${episode.targetId} 采集源已离线，需恢复观测后再进行预演。`,
        presets: [],
      };
    }
    presets = buildCheckoutPresets(episode.targetId, runtimeView);
  } else if (episode.rule === 'SHELF_STOCKOUT') {
    if (!isTargetFeedOnline(runtimeView, 'STOCK', episode.targetId)) {
      return {
        episode,
        isCritical,
        isAcknowledged,
        canRehearse: false,
        blockedReason: '库存采集源已离线，需恢复观测后再进行补货预演。',
        presets: [],
      };
    }
    presets = buildStockPresets(episode.targetId, runtimeView);
  } else if (episode.rule === 'ZONE_CROWDING') {
    const busiestCheckoutId = pickBusiestOnlineCheckout(runtimeView);
    if (!busiestCheckoutId) {
      return {
        episode,
        isCritical,
        isAcknowledged,
        canRehearse: false,
        blockedReason: '当前无在线收银区可执行联动分流预演。',
        presets: [],
      };
    }
    presets = buildCheckoutPresets(
      busiestCheckoutId,
      runtimeView,
      '说明：运行内核暂未内置直接分区限流动作，此处以最繁忙收银区增开通道做联动加快离店预演，不虚构分区拥挤度直降数值。',
    );
  } else {
    return {
      episode,
      isCritical,
      isAcknowledged,
      canRehearse: false,
      blockedReason: `规则 ${episode.rule} 暂无预设纠偏动作。`,
      presets: [],
    };
  }

  if (!isAcknowledged) {
    return {
      episode,
      isCritical,
      isAcknowledged: false,
      canRehearse: false,
      blockedReason: '请先对该告警执行「确认已读（ACK）」，再触发临时仿真预演。',
      presets,
    };
  }

  return {
    episode,
    isCritical,
    isAcknowledged: true,
    canRehearse: presets.length > 0,
    blockedReason: presets.length > 0 ? null : '当前无可用预定纠偏方案。',
    presets,
  };
}

function candidateRank(c: AlertWorkflowCandidate): number {
  if (c.isAcknowledged && c.isCritical && c.canRehearse) return 0;
  if (c.isAcknowledged && c.canRehearse) return 1;
  if (!c.isAcknowledged && c.isCritical && c.presets.length > 0) return 2;
  if (!c.isAcknowledged && c.presets.length > 0) return 3;
  return 4;
}

/**
 * 纯函数：按优先级提取当前活跃告警的异常处置工作流候选项（已 ACK 的 CRITICAL 告警置顶）。
 */
export function selectWorkflowCandidates(runtimeView: RuntimeView): AlertWorkflowCandidate[] {
  return runtimeView.alertEpisodes
    .filter((ep) => ep.status !== 'RESOLVED')
    .map((ep) => evaluateAlertWorkflowCandidate(ep, runtimeView))
    .sort((a, b) => {
      const rankDiff = candidateRank(a) - candidateRank(b);
      if (rankDiff !== 0) return rankDiff;
      return b.episode.lastSeenAt.localeCompare(a.episode.lastSeenAt);
    });
}

/**
 * 纯函数：构建「维持现状 vs 执行预定纠偏方案」的双分支临时分叉预演请求。
 */
export function buildRehearsalRequest(
  preset: AlertRemediationPreset,
  runtimeView: RuntimeView,
  options?: { horizonMin?: number; replications?: number },
): RuntimeSimulationRequest {
  const horizonMin = Math.max(10, Math.min(120, Math.round(options?.horizonMin ?? preset.defaultHorizonMin)));
  const replications = Math.max(1, Math.min(10, Math.round(options?.replications ?? 5)));
  const keepLabel =
    preset.targetType === 'STOCK' ? '维持现状（等待常规补货）' : '维持现状（不调整开台）';

  return {
    targetType: preset.targetType,
    targetId: preset.targetId,
    horizonMin,
    seed: runtimeView.config.seed,
    replications,
    actions: [
      { kind: 'KEEP_CURRENT', label: keepLabel },
      preset.intervention,
    ],
  };
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function buildDeltaItem(input: {
  key: string;
  label: string;
  unit: string;
  baselineMean: number;
  baselineStd: number;
  remediationMean: number;
  remediationStd: number;
  better: 'lower' | 'higher' | 'neutral';
}): MetricDeltaItem {
  const delta = round2(input.remediationMean - input.baselineMean);
  const deltaPct =
    Math.abs(input.baselineMean) >= 0.05
      ? round2((delta / Math.abs(input.baselineMean)) * 100)
      : null;

  let direction: MetricDeltaItem['direction'] = 'neutral';
  if (Math.abs(delta) >= 0.05 && input.better !== 'neutral') {
    const isLower = delta < 0;
    direction =
      (input.better === 'lower' && isLower) || (input.better === 'higher' && !isLower)
        ? 'improved'
        : 'worsened';
  }

  const sign = delta > 0 ? '+' : '';
  const pctSuffix = deltaPct !== null && Math.abs(delta) >= 0.05 ? ` (${sign}${Math.round(deltaPct)}%)` : '';
  const formattedDelta =
    Math.abs(delta) < 0.05 ? '持平' : `${sign}${formatNumber(delta)} ${input.unit}${pctSuffix}`;

  return {
    key: input.key,
    label: input.label,
    unit: input.unit,
    baselineMean: input.baselineMean,
    remediationMean: input.remediationMean,
    baselineStd: input.baselineStd,
    remediationStd: input.remediationStd,
    delta,
    deltaPct,
    direction,
    formattedBaseline: `${formatNumber(input.baselineMean)} ${input.unit}`,
    formattedRemediation: `${formatNumber(input.remediationMean)} ${input.unit}`,
    formattedDelta,
  };
}

/**
 * 纯函数：将 `ScenarioComparison` 双分支结果提炼为“维持现状 vs 执行预定纠偏方案”的结构化指标变化摘要。
 */
export function summarizeRehearsalComparison(
  comparison: ScenarioComparison,
  currentRevision: number,
): RehearsalComparisonSummary | null {
  const baseline = comparison.branches.find((b) => b.intervention.kind === 'KEEP_CURRENT');
  const remediation = comparison.branches.find((b) => b.intervention.kind !== 'KEEP_CURRENT');
  if (!baseline || !remediation) return null;

  const revisionLag = Math.max(0, currentRevision - comparison.baselineRef.revision);
  const isStale = revisionLag > 0;

  if (!remediation.ok || !baseline.ok || !baseline.metrics || !remediation.metrics) {
    const reason =
      remediation.rejectedReason ??
      baseline.rejectedReason ??
      '当前门店资源或采集源约束不满足该纠偏方案。';
    return {
      resultId: comparison.resultId,
      targetType: comparison.targetType,
      targetId: comparison.targetId,
      baseline,
      remediation,
      verdict: 'rejected',
      verdictLabel: '约束校验未通过',
      verdictDetail: reason,
      deltas: [],
      baselineRecoveryMin: baseline.metrics?.recoveryMin ?? null,
      remediationRecoveryMin: null,
      extraStaffHours: remediation.extraStaffHours,
      extraCostCny: remediation.extraCostCny,
      isStale,
      revisionLag,
    };
  }

  const bm = baseline.metrics;
  const rm = remediation.metrics;

  const deltas: MetricDeltaItem[] =
    comparison.targetType === 'CHECKOUT'
      ? [
          buildDeltaItem({
            key: 'avgWaitMin',
            label: '平均等待时长',
            unit: '分',
            baselineMean: bm.avgWaitMin.mean,
            baselineStd: bm.avgWaitMin.std,
            remediationMean: rm.avgWaitMin.mean,
            remediationStd: rm.avgWaitMin.std,
            better: 'lower',
          }),
          buildDeltaItem({
            key: 'maxBacklog',
            label: '窗口最大积压',
            unit: '人',
            baselineMean: bm.maxBacklog.mean,
            baselineStd: bm.maxBacklog.std,
            remediationMean: rm.maxBacklog.mean,
            remediationStd: rm.maxBacklog.std,
            better: 'lower',
          }),
          buildDeltaItem({
            key: 'endBacklog',
            label: '期末排队人数',
            unit: '人',
            baselineMean: bm.endBacklog.mean,
            baselineStd: bm.endBacklog.std,
            remediationMean: rm.endBacklog.mean,
            remediationStd: rm.endBacklog.std,
            better: 'lower',
          }),
          buildDeltaItem({
            key: 'abandonedCount',
            label: '排队弃单流失',
            unit: '人',
            baselineMean: bm.abandonedCount.mean,
            baselineStd: bm.abandonedCount.std,
            remediationMean: rm.abandonedCount.mean,
            remediationStd: rm.abandonedCount.std,
            better: 'lower',
          }),
          buildDeltaItem({
            key: 'completedCheckouts',
            label: '窗口成交笔数',
            unit: '单',
            baselineMean: bm.completedCheckouts.mean,
            baselineStd: bm.completedCheckouts.std,
            remediationMean: rm.completedCheckouts.mean,
            remediationStd: rm.completedCheckouts.std,
            better: 'higher',
          }),
        ]
      : [
          buildDeltaItem({
            key: 'stockoutMinutes',
            label: '缺货持续时长',
            unit: '分',
            baselineMean: bm.stockoutMinutes.mean,
            baselineStd: bm.stockoutMinutes.std,
            remediationMean: rm.stockoutMinutes.mean,
            remediationStd: rm.stockoutMinutes.std,
            better: 'lower',
          }),
          buildDeltaItem({
            key: 'unmetDemand',
            label: '未满足需求',
            unit: '件',
            baselineMean: bm.unmetDemand.mean,
            baselineStd: bm.unmetDemand.std,
            remediationMean: rm.unmetDemand.mean,
            remediationStd: rm.unmetDemand.std,
            better: 'lower',
          }),
          buildDeltaItem({
            key: 'endShelfAvailable',
            label: '期末货架可用',
            unit: '件',
            baselineMean: bm.endShelfAvailable.mean,
            baselineStd: bm.endShelfAvailable.std,
            remediationMean: rm.endShelfAvailable.mean,
            remediationStd: rm.endShelfAvailable.std,
            better: 'higher',
          }),
          buildDeltaItem({
            key: 'endBackroomAvailable',
            label: '期末后仓余量',
            unit: '件',
            baselineMean: bm.endBackroomAvailable.mean,
            baselineStd: bm.endBackroomAvailable.std,
            remediationMean: rm.endBackroomAvailable.mean,
            remediationStd: rm.endBackroomAvailable.std,
            better: 'neutral',
          }),
        ];

  const improvedCount = deltas.filter((d) => d.direction === 'improved').length;
  const worsenedCount = deltas.filter((d) => d.direction === 'worsened').length;
  const primaryDelta = deltas[0];

  let verdict: RehearsalComparisonSummary['verdict'];
  let verdictLabel: string;
  let verdictDetail: string;

  if (improvedCount > 0 && worsenedCount === 0) {
    verdict = 'improved';
    verdictLabel = '预期改善明显';
    verdictDetail = primaryDelta
      ? `${primaryDelta.label}预计变化 ${primaryDelta.formattedDelta}，可作为送审参考（合成教学推演）。`
      : '核心运行指标较维持现状改善，可作为送审参考。';
  } else if (improvedCount > worsenedCount) {
    verdict = 'marginal';
    verdictLabel = '部分指标改善';
    verdictDetail = '多数核心指标较维持现状有所改善，请结合额外人力与后仓消耗综合权衡。';
  } else if (worsenedCount > improvedCount) {
    verdict = 'worsened';
    verdictLabel = '未见正向收益';
    verdictDetail = '当前窗口内该方案未带来净改善，建议暂缓提交或换选其他处置方案。';
  } else {
    verdict = 'marginal';
    verdictLabel = '与现状接近';
    verdictDetail = '在当前预演窗口与配对随机需求下，纠偏前后主要指标差异较小。';
  }

  return {
    resultId: comparison.resultId,
    targetType: comparison.targetType,
    targetId: comparison.targetId,
    baseline,
    remediation,
    verdict,
    verdictLabel,
    verdictDetail,
    deltas,
    baselineRecoveryMin: bm.recoveryMin,
    remediationRecoveryMin: rm.recoveryMin,
    extraStaffHours: remediation.extraStaffHours,
    extraCostCny: remediation.extraCostCny,
    isStale,
    revisionLag,
  };
}

/**
 * 纯函数：生成携带预演证据与指标差值的 Agent 诊断提示词。
 */
export function buildRehearsalAgentPrompt(
  episode: AlertEpisode,
  preset: AlertRemediationPreset,
  summary: RehearsalComparisonSummary,
): string {
  if (summary.verdict === 'rejected') {
    return `我已确认告警「${episode.reason}」（${episode.targetId}），并对「${preset.title}」做了临时仿真预演（${summary.resultId}），但内核因约束拒绝：${summary.verdictDetail}。请结合当前门店状态给出可行的替代处置建议。`;
  }
  const highlights = summary.deltas
    .slice(0, 3)
    .map((d) => `${d.label}：${d.formattedBaseline} → ${d.formattedRemediation}（${d.formattedDelta}）`)
    .join('；');
  return `我已确认告警「${episode.reason}」（${episode.targetId}），并完成了「维持现状 vs ${preset.title}」的临时仿真预演（结果 ${summary.resultId}）。主要预测变化：${highlights}。请评估是否值得立即送店长审批，并指出潜在风险。`;
}
