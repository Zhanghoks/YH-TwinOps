/**
 * Agent 模拟参数面板纯逻辑：预设策略方案、策略比对与基于真实 RuntimeView 的阈值影响评估（零虚构数据）。
 */
import {
  DEFAULT_AGENT_RESPONSE_POLICY,
  type AgentResponsePolicy,
  type RuntimeView,
} from '@yh/contracts';

export type AgentPolicyPresetId = 'conservative' | 'balanced' | 'proactive';

export interface AgentPolicyPreset {
  readonly id: AgentPolicyPresetId;
  readonly label: string;
  readonly badge: string;
  readonly description: string;
  readonly policy: AgentResponsePolicy;
}

export const AGENT_POLICY_PRESETS: readonly AgentPolicyPreset[] = [
  {
    id: 'conservative',
    label: '保守审慎',
    badge: '仅预警',
    description: '高阈值减少误报，关闭自主开台，仅由店长人工审批执行。',
    policy: {
      autoResponseEnabled: false,
      stockReorderRatio: 0.3,
      expeditedReplenish: false,
      checkoutWarnQueue: 10,
      checkoutAutoOpenQueue: 12,
      zoneCrowdingWarnRatio: 0.9,
    },
  },
  {
    id: 'balanced',
    label: '均衡托管',
    badge: '半自动',
    description: '货架低于 50% 提前补货，收银排满 8 人自动支援开台。',
    policy: {
      autoResponseEnabled: true,
      stockReorderRatio: 0.5,
      expeditedReplenish: false,
      checkoutWarnQueue: 8,
      checkoutAutoOpenQueue: 8,
      zoneCrowdingWarnRatio: 0.8,
    },
  },
  {
    id: 'proactive',
    label: '敏捷主动',
    badge: '防堵防缺',
    description: '80% 高水位加急 3 分钟补货，4 人排队即自动开台，55% 客流提前导流。',
    policy: {
      autoResponseEnabled: true,
      stockReorderRatio: 0.8,
      expeditedReplenish: true,
      checkoutWarnQueue: 5,
      checkoutAutoOpenQueue: 4,
      zoneCrowdingWarnRatio: 0.55,
    },
  },
];

export function clampAgentPolicyPatch(
  base: AgentResponsePolicy,
  patch: Partial<AgentResponsePolicy>,
): AgentResponsePolicy {
  const next: AgentResponsePolicy = {
    autoResponseEnabled: patch.autoResponseEnabled ?? base.autoResponseEnabled,
    stockReorderRatio: Number(
      Math.max(0.2, Math.min(0.9, patch.stockReorderRatio ?? base.stockReorderRatio)).toFixed(2),
    ),
    expeditedReplenish: patch.expeditedReplenish ?? base.expeditedReplenish,
    checkoutWarnQueue: Math.max(3, Math.min(15, Math.round(patch.checkoutWarnQueue ?? base.checkoutWarnQueue))),
    checkoutAutoOpenQueue: Math.max(
      2,
      Math.min(18, Math.round(patch.checkoutAutoOpenQueue ?? base.checkoutAutoOpenQueue)),
    ),
    zoneCrowdingWarnRatio: Number(
      Math.max(0.5, Math.min(1.0, patch.zoneCrowdingWarnRatio ?? base.zoneCrowdingWarnRatio)).toFixed(2),
    ),
  };
  return next;
}

export function policiesEqual(a: AgentResponsePolicy, b: AgentResponsePolicy): boolean {
  return (
    a.autoResponseEnabled === b.autoResponseEnabled &&
    Math.abs(a.stockReorderRatio - b.stockReorderRatio) < 0.005 &&
    a.expeditedReplenish === b.expeditedReplenish &&
    a.checkoutWarnQueue === b.checkoutWarnQueue &&
    a.checkoutAutoOpenQueue === b.checkoutAutoOpenQueue &&
    Math.abs(a.zoneCrowdingWarnRatio - b.zoneCrowdingWarnRatio) < 0.005
  );
}

export function detectActiveAgentPreset(policy: AgentResponsePolicy): AgentPolicyPresetId | 'custom' {
  for (const preset of AGENT_POLICY_PRESETS) {
    if (policiesEqual(policy, preset.policy)) {
      return preset.id;
    }
  }
  return 'custom';
}

export function isDefaultAgentPolicy(policy: AgentResponsePolicy): boolean {
  return policiesEqual(policy, DEFAULT_AGENT_RESPONSE_POLICY);
}

export interface AgentPolicyLiveImpact {
  readonly lowStockCount: number;
  readonly trackedStockCount: number;
  readonly activeReplenishTasks: number;
  readonly activeCheckoutSupports: number;
  readonly maxQueueLength: number | null;
  readonly banksOverWarn: number;
  readonly banksOverAutoOpen: number;
  readonly availableCashiers: number;
  readonly peakZoneOccupancyPct: number | null;
  readonly zonesOverCrowdWarn: number;
  readonly activeCrowdingAlerts: number;
}

export function computeAgentPolicyLiveImpact(
  runtimeView: RuntimeView | null,
  policy: AgentResponsePolicy,
): AgentPolicyLiveImpact {
  if (!runtimeView) {
    return {
      lowStockCount: 0,
      trackedStockCount: 0,
      activeReplenishTasks: 0,
      activeCheckoutSupports: 0,
      maxQueueLength: null,
      banksOverWarn: 0,
      banksOverAutoOpen: 0,
      availableCashiers: 0,
      peakZoneOccupancyPct: null,
      zonesOverCrowdWarn: 0,
      activeCrowdingAlerts: 0,
    };
  }

  const lowStockCount = runtimeView.stockReadings.filter(
    (s) => s.status === 'LOW' || s.status === 'SHELF_OUT_BACKROOM_OK' || s.status === 'STORE_OUT',
  ).length;
  const activeReplenishTasks = runtimeView.activeTasks.filter(
    (t) => t.kind === 'REPLENISH' && t.status === 'RUNNING',
  ).length;
  const activeCheckoutSupports = runtimeView.activeTasks.filter(
    (t) => t.kind === 'CHECKOUT_SUPPORT' && (t.status === 'RUNNING' || t.status === 'SCHEDULED'),
  ).length;

  let maxQueueLength: number | null = null;
  let banksOverWarn = 0;
  let banksOverAutoOpen = 0;
  for (const co of runtimeView.checkoutStates) {
    if (co.queueLength === null) continue;
    if (maxQueueLength === null || co.queueLength > maxQueueLength) {
      maxQueueLength = co.queueLength;
    }
    if (co.queueLength >= policy.checkoutWarnQueue) banksOverWarn += 1;
    if (co.queueLength >= policy.checkoutAutoOpenQueue) banksOverAutoOpen += 1;
  }

  let peakZoneOccupancyPct: number | null = null;
  let zonesOverCrowdWarn = 0;
  for (const z of runtimeView.zoneStates) {
    if (z.occupancyRatio === null || z.capacityLimit === null) continue;
    const pct = Math.round(z.occupancyRatio * 100);
    if (peakZoneOccupancyPct === null || pct > peakZoneOccupancyPct) {
      peakZoneOccupancyPct = pct;
    }
    if (z.occupancyRatio >= policy.zoneCrowdingWarnRatio) {
      zonesOverCrowdWarn += 1;
    }
  }

  const activeCrowdingAlerts = runtimeView.alertEpisodes.filter(
    (ep) => ep.rule === 'ZONE_CROWDING' && ep.status !== 'RESOLVED',
  ).length;

  return {
    lowStockCount,
    trackedStockCount: runtimeView.stockReadings.length,
    activeReplenishTasks,
    activeCheckoutSupports,
    maxQueueLength,
    banksOverWarn,
    banksOverAutoOpen,
    availableCashiers: runtimeView.checkoutStates[0]?.qualifiedAvailableStaff ?? 0,
    peakZoneOccupancyPct,
    zonesOverCrowdWarn,
    activeCrowdingAlerts,
  };
}
