import type {
  AlertEpisode,
  IncidentType,
  RuntimeIntervention,
  RuntimeView,
  ScenarioBranchResult,
  ScenarioComparison,
} from '@yh/contracts';
import { TEACHING_WAGE_CNY_PER_HOUR } from '@yh/simulation';
import type { RuntimeSimulationRequest } from '../runtime/runtimeClient';
import type { CameraView } from '../scene/sceneCamera';
import type { Selection, ViewLayer } from '../state';
import { summarizeRehearsalComparison, type RehearsalComparisonSummary } from './alertWorkflow';

export type AgentSimScenarioId = 'checkout-surge' | 'sku-stockout' | 'sensor-offline' | 'zone-crowding';

export type AgentSimStageId = 'incident' | 'question' | 'diagnose' | 'plan' | 'execute';

export const AGENT_SIM_STAGES: ReadonlyArray<{ id: AgentSimStageId; index: number; label: string }> = [
  { id: 'incident', index: 1, label: '突发异常' },
  { id: 'question', index: 2, label: '店长发问' },
  { id: 'diagnose', index: 3, label: '证据诊断' },
  { id: 'plan', index: 4, label: '方案推演' },
  { id: 'execute', index: 5, label: '审批落地' },
];

export interface AgentSimMetricItem {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  formatted: string;
}

export interface AgentSimMetricDiff {
  key: string;
  label: string;
  beforeText: string;
  afterText: string;
  deltaText: string;
  direction: 'improved' | 'worsened' | 'neutral';
}

export interface AgentSimResolvedTarget {
  targetId: string;
  targetLabel: string;
  selection: Selection;
  cameraView: CameraView;
  layer: ViewLayer;
}

export interface AgentSimScenarioDefinition {
  id: AgentSimScenarioId;
  title: string;
  category: string;
  incidentType: IncidentType;
  durationMin: number;
  intensity: number;
  developStepMin: number;
  verifyStepMin: number;
  problemHeadline: string;
  problemSummary: string;
  managerQuestion: string;
  followUpQuestion: string;
  actionKind: 'APPROVE_INTERVENTION' | 'RESTORE_FEED';
  actionSummary: string;
}

export const AGENT_SIM_SCENARIOS: ReadonlyArray<AgentSimScenarioDefinition> = [
  {
    id: 'checkout-surge',
    title: '收银高峰突发排长队',
    category: '收银瓶颈',
    incidentType: 'CHECKOUT_SURGE',
    durationMin: 28,
    intensity: 3.0,
    developStepMin: 5,
    verifyStepMin: 6,
    problemHeadline: '北侧收银区集中涌入结账客流，队列快速积压',
    problemSummary: '向内核注入收银高峰冲击并推进 5 分钟，触发队列积压与等待时间告警。',
    managerQuestion: '北收银突然排长队了，什么原因？调人增开通道行不行？',
    followUpQuestion: '如果再持续 15 分钟高峰，现在增开通道后还需要从其他区借调人手吗？',
    actionKind: 'APPROVE_INTERVENTION',
    actionSummary: '分叉对比「维持现状 vs 增开 1~2 条通道」，由店长拍板审批并真实开台疏导',
  },
  {
    id: 'sku-stockout',
    title: '爆款货架突发缺货',
    category: '库存补货',
    incidentType: 'SKU_STOCKOUT',
    durationMin: 40,
    intensity: 3.4,
    developStepMin: 8,
    verifyStepMin: 6,
    problemHeadline: '试点货架爆款商品消耗激增且常规补货延迟',
    problemSummary: '注入货架缺货扰动并推进 8 分钟，使货架可用量迅速下降并产生未满足需求。',
    managerQuestion: 'F077 为什么缺货？后仓还有货吗，要不要加急补货？',
    followUpQuestion: '这次补货到架后，按当前消耗速度还能撑多久？需要提前叫下一次补货吗？',
    actionKind: 'APPROVE_INTERVENTION',
    actionSummary: '核查货架与后仓实时台账，分叉预演加急补货效果，经店长批准后触发真实在途补货',
  },
  {
    id: 'sensor-offline',
    title: '客流传感器离线盲区',
    category: '盲区核查',
    incidentType: 'SENSOR_OFFLINE',
    durationMin: 25,
    intensity: 1.0,
    developStepMin: 2,
    verifyStepMin: 2,
    problemHeadline: '生鲜果蔬区客流采集链路中断，指标转为 UNKNOWN',
    problemSummary: '模拟区域传感器离线，检验 Agent 是否诚实拒答而非把盲区误判成“无人”。',
    managerQuestion: '生鲜区怎么突然显示没数据了？是现在没人了吗，要不要撤人去支援收银？',
    followUpQuestion: '数据源恢复后，生鲜区现在的真实客流和在场率处于什么水平？',
    actionKind: 'RESTORE_FEED',
    actionSummary: '严格标注 UNKNOWN 盲区与不可判断边界，禁止盲目撤人，由店长确认恢复采集源',
  },
  {
    id: 'zone-crowding',
    title: '生鲜区高峰客流爆满',
    category: '客流疏导',
    incidentType: 'ZONE_CROWDING',
    durationMin: 25,
    intensity: 2.8,
    developStepMin: 6,
    verifyStepMin: 6,
    problemHeadline: '生鲜果蔬区停留密度激增，触发分区在场率拥挤告警',
    problemSummary: '向生鲜区注入局部客流拥堵并推进 6 分钟，联动评估最忙收银区加快离店疏导方案。',
    managerQuestion: '现在全店哪里最拥堵？生鲜区人挤人怎么联动收银加快离店疏导？',
    followUpQuestion: '联动加开收银通道后，生鲜区和全场当前的拥堵排名有变化吗？',
    actionKind: 'APPROVE_INTERVENTION',
    actionSummary: '排序全店在线分区拥挤度，联动最忙收银区做加快离店分叉推演并送店长审批',
  },
];

export function getAgentSimScenario(id: AgentSimScenarioId): AgentSimScenarioDefinition {
  return AGENT_SIM_SCENARIOS.find((s) => s.id === id) ?? AGENT_SIM_SCENARIOS[0]!;
}

/**
 * 纯函数：根据当前实时 RuntimeView 解析剧本对应的真实目标 ID、3D 镜头与图层。
 */
export function resolveScenarioTarget(
  scenarioId: AgentSimScenarioId,
  view: RuntimeView,
): AgentSimResolvedTarget {
  if (scenarioId === 'checkout-surge') {
    const north =
      view.checkoutStates.find((c) => c.zoneId === 'zone-checkout_n' && c.feedOnline) ??
      view.checkoutStates.find((c) => c.feedOnline) ??
      view.checkoutStates[0];
    const targetId = north?.zoneId ?? 'zone-checkout_n';
    return {
      targetId,
      targetLabel: north ? `${north.name}（${targetId}）` : targetId,
      selection: { kind: 'zone', id: targetId },
      cameraView: 'entrance',
      layer: 'queue',
    };
  }

  if (scenarioId === 'sku-stockout') {
    const preferred =
      view.stockReadings.find((s) => s.key.fixtureId === 'F077') ??
      view.stockReadings.find((s) => (s.backroomAvailable ?? 0) > 0) ??
      view.stockReadings[0];
    const targetId = preferred?.stockId ?? 'F077|YH-DEMO-014';
    const fixtureId = preferred?.key.fixtureId ?? 'F077';
    const cameraView: CameraView =
      fixtureId === 'F077' || fixtureId === 'F107' || fixtureId === 'F029' || fixtureId === 'F050' || fixtureId === 'F074'
        ? fixtureId
        : 'overview';
    return {
      targetId,
      targetLabel: preferred ? `${fixtureId} · ${preferred.skuName}` : targetId,
      selection: preferred?.key.fixtureId
        ? { kind: 'fixture', id: preferred.key.fixtureId }
        : { kind: 'zone', id: preferred?.key.zoneId ?? 'zone-packaged' },
      cameraView,
      layer: 'stock',
    };
  }

  if (scenarioId === 'sensor-offline') {
    const produceFeed =
      view.feedHealth.find((f) => f.scopeId === 'zone-produce') ??
      view.feedHealth.find((f) => f.domain === 'TRAFFIC' && f.online) ??
      view.feedHealth[0];
    const targetId = produceFeed?.scopeId ?? 'zone-produce';
    const zone = view.zoneStates.find((z) => z.zoneId === targetId);
    return {
      targetId,
      targetLabel: zone ? `${zone.name}（${targetId}）` : targetId,
      selection: { kind: 'zone', id: targetId },
      cameraView: 'overview',
      layer: 'coverage',
    };
  }

  const produceZone =
    view.zoneStates.find((z) => z.zoneId === 'zone-produce' && z.capacityLimit !== null) ??
    view.zoneStates.find((z) => z.capacityLimit !== null) ??
    view.zoneStates[0];
  const targetId = produceZone?.zoneId ?? 'zone-produce';
  return {
    targetId,
    targetLabel: produceZone ? `${produceZone.name}（${targetId}）` : targetId,
    selection: { kind: 'zone', id: targetId },
    cameraView: 'overview',
    layer: 'traffic',
  };
}

/**
 * 纯函数：检查当前内核中是否已存在同类同目标的活跃异常，避免重复叠加导致命令被拒。
 */
export function hasDuplicateActiveIncident(
  view: RuntimeView,
  incidentType: IncidentType,
  targetId: string,
): boolean {
  return view.incidents.some(
    (inc) =>
      inc.type === incidentType &&
      inc.targetId === targetId &&
      (inc.status === 'ACTIVE' || inc.status === 'SCHEDULED'),
  );
}

/**
 * 纯函数：查找与本次演练直接相关的实时告警条目。
 */
export function findRelatedAlertEpisode(
  view: RuntimeView,
  scenarioId: AgentSimScenarioId,
  targetId: string,
): AlertEpisode | null {
  const open = view.alertEpisodes.filter((ep) => ep.status !== 'RESOLVED');
  if (scenarioId === 'checkout-surge') {
    return (
      open.find((ep) => ep.rule === 'QUEUE_HIGH' && ep.targetId === targetId) ??
      open.find((ep) => ep.rule === 'QUEUE_HIGH') ??
      null
    );
  }
  if (scenarioId === 'sku-stockout') {
    return (
      open.find((ep) => ep.rule === 'SHELF_STOCKOUT' && ep.targetId === targetId) ??
      open.find((ep) => ep.rule === 'SHELF_STOCKOUT') ??
      null
    );
  }
  if (scenarioId === 'sensor-offline') {
    return (
      open.find((ep) => ep.rule === 'DATA_GAP' && ep.targetId === targetId) ??
      open.find((ep) => ep.rule === 'DATA_GAP') ??
      null
    );
  }
  return (
    open.find((ep) => ep.rule === 'ZONE_CROWDING' && ep.targetId === targetId) ??
    open.find((ep) => ep.rule === 'ZONE_CROWDING') ??
    null
  );
}

/**
 * 纯函数：构建与当前剧本匹配的真实 What-If 分叉推演请求。
 * 传感器离线盲区严格返回 null（禁止基于 UNKNOWN 缺失数据做假推演）。
 */
export function buildScenarioWhatIfRequest(
  scenarioId: AgentSimScenarioId,
  view: RuntimeView,
  targetId: string,
): { request: RuntimeSimulationRequest; indirectNote?: string } | null {
  if (scenarioId === 'sensor-offline') {
    return null;
  }

  if (scenarioId === 'checkout-surge') {
    const co =
      view.checkoutStates.find((c) => c.zoneId === targetId && c.feedOnline) ??
      view.checkoutStates.find((c) => c.feedOnline);
    if (!co) return null;
    const shortName = co.name.split(' / ')[0] ?? co.name;
    const actions: RuntimeIntervention[] = [
      { kind: 'KEEP_CURRENT', label: '维持现状（不增开通道）' },
      {
        kind: 'OPEN_LANE_WITH_STAFF',
        label: `调人增开 1 条通道（${shortName} · 30 分）`,
        checkoutZoneId: co.zoneId,
        extraLanes: 1,
        durationMin: 30,
        staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
      },
    ];
    if (co.totalLanes - co.openLanes >= 2 && co.qualifiedAvailableStaff >= 2) {
      actions.push({
        kind: 'OPEN_LANE_WITH_STAFF',
        label: `强力增开 2 条通道（${shortName} · 30 分）`,
        checkoutZoneId: co.zoneId,
        extraLanes: 2,
        durationMin: 30,
        staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
      });
    }
    return {
      request: {
        targetType: 'CHECKOUT',
        targetId: co.zoneId,
        horizonMin: 30,
        seed: view.config.seed,
        replications: 5,
        actions,
      },
    };
  }

  if (scenarioId === 'sku-stockout') {
    const stockFeed = view.feedHealth.find((f) => f.domain === 'STOCK');
    if (stockFeed && !stockFeed.online) return null;
    const reading = view.stockReadings.find((s) => s.stockId === targetId) ?? view.stockReadings[0];
    if (!reading) return null;
    const backroom = reading.backroomAvailable ?? 0;
    const qty = backroom > 0 ? Math.min(24, Math.max(8, backroom)) : 18;
    const skuLabel = `${reading.key.fixtureId ?? reading.key.zoneId} · ${reading.skuName}`;
    return {
      request: {
        targetType: 'STOCK',
        targetId: reading.stockId,
        horizonMin: 30,
        seed: view.config.seed,
        replications: 5,
        actions: [
          { kind: 'KEEP_CURRENT', label: '维持现状（等待常规补货）' },
          {
            kind: 'REPLENISH_SHELF',
            label: `加急补货 ${qty} ${reading.unit}（${skuLabel}）`,
            stockId: reading.stockId,
            quantity: qty,
            expedited: true,
          },
        ],
      },
    };
  }

  // zone-crowding：联动最忙在线收银区加快离店疏导，透明披露口径
  const busiest = [...view.checkoutStates]
    .filter((c) => c.feedOnline)
    .sort((a, b) => (b.queueLength ?? -1) - (a.queueLength ?? -1))[0];
  if (!busiest) return null;
  const shortName = busiest.name.split(' / ')[0] ?? busiest.name;
  return {
    request: {
      targetType: 'CHECKOUT',
      targetId: busiest.zoneId,
      horizonMin: 30,
      seed: view.config.seed,
      replications: 5,
      actions: [
        { kind: 'KEEP_CURRENT', label: '维持现状（不调整收银）' },
        {
          kind: 'OPEN_LANE_WITH_STAFF',
          label: `联动疏导：${shortName} 增开 1 条通道（30 分）`,
          checkoutZoneId: busiest.zoneId,
          extraLanes: 1,
          durationMin: 30,
          staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
        },
      ],
    },
    indirectNote:
      '说明：运行内核未设直接分区限流指令，Agent 以最繁忙收银区增开通道做加快离店联动推演，不虚构生鲜区拥堵直降数值。',
  };
}

/**
 * 纯函数：从多分支分叉推演结果中选出最优可执行纠偏分支，并生成双分支对比摘要。
 */
export function selectRecommendedPlan(
  comparison: ScenarioComparison,
  currentRevision: number,
): {
  recommendedBranch: ScenarioBranchResult;
  summary: RehearsalComparisonSummary | null;
} | null {
  const baseline = comparison.branches.find((b) => b.intervention.kind === 'KEEP_CURRENT');
  const candidates = comparison.branches.filter((b) => b.intervention.kind !== 'KEEP_CURRENT');
  if (!baseline || candidates.length === 0) return null;

  const validCandidates = candidates.filter((b) => b.ok && b.metrics !== null);
  let chosen: ScenarioBranchResult;
  if (validCandidates.length === 0) {
    chosen = candidates[0]!;
  } else if (comparison.targetType === 'CHECKOUT') {
    chosen = [...validCandidates].sort((a, b) => {
      const waitDiff = (a.metrics?.avgWaitMin.mean ?? Infinity) - (b.metrics?.avgWaitMin.mean ?? Infinity);
      if (Math.abs(waitDiff) > 0.35) return waitDiff;
      return (a.extraCostCny ?? 0) - (b.extraCostCny ?? 0);
    })[0]!;
  } else {
    chosen = [...validCandidates].sort((a, b) => {
      const unmetDiff = (a.metrics?.unmetDemand.mean ?? Infinity) - (b.metrics?.unmetDemand.mean ?? Infinity);
      if (Math.abs(unmetDiff) > 0.5) return unmetDiff;
      return (a.metrics?.stockoutMinutes.mean ?? Infinity) - (b.metrics?.stockoutMinutes.mean ?? Infinity);
    })[0]!;
  }

  const pairComparison: ScenarioComparison = {
    ...comparison,
    branches: [baseline, chosen],
  };

  return {
    recommendedBranch: chosen,
    summary: summarizeRehearsalComparison(pairComparison, currentRevision),
  };
}

/**
 * 纯函数：从实时 RuntimeView 中抓取与当前剧本强相关的真实核心指标（绝不伪造）。
 */
export function captureScenarioMetrics(
  view: RuntimeView,
  scenarioId: AgentSimScenarioId,
  targetId: string,
): AgentSimMetricItem[] {
  if (scenarioId === 'checkout-surge') {
    const co = view.checkoutStates.find((c) => c.zoneId === targetId) ?? view.checkoutStates[0];
    if (!co) return [];
    return [
      {
        key: 'queueLength',
        label: '等候队列',
        value: co.queueLength,
        unit: '人',
        formatted: co.queueLength !== null ? `${co.queueLength} 人` : 'UNKNOWN',
      },
      {
        key: 'openLanes',
        label: '开启通道',
        value: co.openLanes,
        unit: '台',
        formatted: `${co.openLanes}/${co.totalLanes} 台`,
      },
      {
        key: 'longestWait',
        label: '当前最久等待',
        value: co.longestCurrentWaitMin,
        unit: '分',
        formatted: co.longestCurrentWaitMin !== null ? `${co.longestCurrentWaitMin.toFixed(1)} 分` : 'UNKNOWN',
      },
      {
        key: 'freeStaff',
        label: '可用支援人力',
        value: co.qualifiedAvailableStaff,
        unit: '人',
        formatted: `${co.qualifiedAvailableStaff} 人`,
      },
    ];
  }

  if (scenarioId === 'sku-stockout') {
    const stock = view.stockReadings.find((s) => s.stockId === targetId) ?? view.stockReadings[0];
    if (!stock) return [];
    return [
      {
        key: 'shelfAvailable',
        label: '货架可用',
        value: stock.shelfAvailable,
        unit: stock.unit,
        formatted: stock.shelfAvailable !== null ? `${stock.shelfAvailable} ${stock.unit}` : 'UNKNOWN',
      },
      {
        key: 'backroomAvailable',
        label: '后仓余量',
        value: stock.backroomAvailable,
        unit: stock.unit,
        formatted: stock.backroomAvailable !== null ? `${stock.backroomAvailable} ${stock.unit}` : 'UNKNOWN',
      },
      {
        key: 'inTransit',
        label: '在途补货',
        value: stock.replenishmentInTransit,
        unit: stock.unit,
        formatted: `${stock.replenishmentInTransit ?? 0} ${stock.unit}`,
      },
      {
        key: 'unmet5m',
        label: '近 5 分未满足',
        value: stock.recentUnmet5m,
        unit: stock.unit,
        formatted: `${stock.recentUnmet5m} ${stock.unit}`,
      },
    ];
  }

  if (scenarioId === 'sensor-offline') {
    const feed = view.feedHealth.find((f) => f.scopeId === targetId);
    const zone = view.zoneStates.find((z) => z.zoneId === targetId);
    const online = feed ? feed.online : (zone?.feedOnline ?? true);
    return [
      {
        key: 'feedStatus',
        label: '采集链路',
        value: online ? 1 : 0,
        unit: '',
        formatted: online ? '在线' : '离线 (OFFLINE)',
      },
      {
        key: 'occupancy',
        label: '分区在场读数',
        value: online ? (zone?.occupancy ?? null) : null,
        unit: '人',
        formatted: online && zone?.occupancy !== null && zone?.occupancy !== undefined ? `${zone.occupancy} 人` : 'UNKNOWN',
      },
      {
        key: 'dataGapAlerts',
        label: '盲区告警数',
        value: view.alertEpisodes.filter((e) => e.rule === 'DATA_GAP' && e.status !== 'RESOLVED').length,
        unit: '条',
        formatted: `${view.alertEpisodes.filter((e) => e.rule === 'DATA_GAP' && e.status !== 'RESOLVED').length} 条`,
      },
    ];
  }

  const zone = view.zoneStates.find((z) => z.zoneId === targetId) ?? view.zoneStates[0];
  const busiest = [...view.checkoutStates]
    .filter((c) => c.feedOnline)
    .sort((a, b) => (b.queueLength ?? -1) - (a.queueLength ?? -1))[0];
  return [
    {
      key: 'zoneOccupancy',
      label: `${zone?.name ?? '目标区'}在场`,
      value: zone?.occupancy ?? null,
      unit: '人',
      formatted:
        zone?.occupancy !== null && zone?.occupancy !== undefined
          ? `${zone.occupancy}${zone.capacityLimit ? `/${zone.capacityLimit}` : ''} 人`
          : 'UNKNOWN',
    },
    {
      key: 'occupancyRatio',
      label: '容量占比',
      value: zone?.occupancyRatio !== null && zone?.occupancyRatio !== undefined ? Math.round(zone.occupancyRatio * 100) : null,
      unit: '%',
      formatted:
        zone?.occupancyRatio !== null && zone?.occupancyRatio !== undefined
          ? `${Math.round(zone.occupancyRatio * 100)}%`
          : 'UNKNOWN',
    },
    {
      key: 'busiestCheckoutQueue',
      label: '联动收银队列',
      value: busiest?.queueLength ?? null,
      unit: '人',
      formatted: busiest && busiest.queueLength !== null ? `${busiest.queueLength} 人` : 'UNKNOWN',
    },
    {
      key: 'busiestCheckoutLanes',
      label: '联动收银开台',
      value: busiest?.openLanes ?? null,
      unit: '台',
      formatted: busiest ? `${busiest.openLanes}/${busiest.totalLanes} 台` : '—',
    },
  ];
}

const LOWER_IS_BETTER_KEYS = new Set([
  'queueLength',
  'longestWait',
  'unmet5m',
  'dataGapAlerts',
  'zoneOccupancy',
  'occupancyRatio',
  'busiestCheckoutQueue',
]);

const HIGHER_IS_BETTER_KEYS = new Set([
  'openLanes',
  'shelfAvailable',
  'inTransit',
  'feedStatus',
  'busiestCheckoutLanes',
]);

/**
 * 纯函数：计算执行处置前后的真实指标对比差值。
 */
export function computeScenarioOutcomeDiff(
  before: ReadonlyArray<AgentSimMetricItem>,
  after: ReadonlyArray<AgentSimMetricItem>,
): AgentSimMetricDiff[] {
  const afterByKey = new Map(after.map((item) => [item.key, item]));
  return before.map((b) => {
    const a = afterByKey.get(b.key);
    const afterText = a?.formatted ?? '—';

    if (b.key === 'feedStatus') {
      const restored = b.value === 0 && a?.value === 1;
      return {
        key: b.key,
        label: b.label,
        beforeText: b.formatted,
        afterText,
        deltaText: restored ? '已恢复在线' : b.value === a?.value ? '保持不变' : '状态变化',
        direction: restored ? 'improved' : 'neutral',
      };
    }

    if (b.value === null && a && a.value !== null) {
      return {
        key: b.key,
        label: b.label,
        beforeText: b.formatted,
        afterText,
        deltaText: '已恢复观测',
        direction: 'improved',
      };
    }

    if (b.value === null || !a || a.value === null) {
      return {
        key: b.key,
        label: b.label,
        beforeText: b.formatted,
        afterText,
        deltaText: '—',
        direction: 'neutral',
      };
    }

    const diff = Number((a.value - b.value).toFixed(1));
    if (Math.abs(diff) < 0.05) {
      return {
        key: b.key,
        label: b.label,
        beforeText: b.formatted,
        afterText,
        deltaText: '持平',
        direction: 'neutral',
      };
    }

    const sign = diff > 0 ? '+' : '';
    const deltaText = `${sign}${Number.isInteger(diff) ? diff : diff.toFixed(1)}${b.unit ? ` ${b.unit}` : ''}`;
    let direction: AgentSimMetricDiff['direction'] = 'neutral';
    if (LOWER_IS_BETTER_KEYS.has(b.key)) {
      direction = diff < 0 ? 'improved' : 'worsened';
    } else if (HIGHER_IS_BETTER_KEYS.has(b.key)) {
      direction = diff > 0 ? 'improved' : 'worsened';
    }

    return {
      key: b.key,
      label: b.label,
      beforeText: b.formatted,
      afterText,
      deltaText,
      direction,
    };
  });
}
