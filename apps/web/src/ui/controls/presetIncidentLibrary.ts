/**
 * 预置异常情景库纯逻辑：
 * - 将典型门店运维故障映射为真实 `@yh/operating-runtime` 内核外生故障命令（无虚构 KPI）
 * - 计算 3D 数字孪生自动联动参数（视角聚焦、数据图层、对象选中、空间故障信标坐标与实时指标）
 * - 根据实时 `RuntimeView` 自动同步/清理已解除的异常信标
 */
import type { IncidentType, RuntimeView } from '@yh/contracts';
import type { CameraView } from '../../scene/sceneCamera';
import type { Selection, ViewLayer } from '../../state';

export type PresetFaultScenarioId =
  | 'cold-chain-c05'
  | 'online-order-surge-25'
  | 'warehouse-amr-offline'
  | 'produce-peak-crowding';

export type PresetFaultSeverity = 'CRITICAL' | 'WARNING';

export type PresetFaultCategory = '冷链设备' | '履约高峰' | '仓储物流' | '客流拥堵';

export interface PresetFaultTargetHint {
  readonly incidentType: IncidentType;
  /** 期望匹配的业务对象（分区 ID / 货架 ID / 采集源 scopeId），运行时按实际布局与实时态做安全解析。 */
  readonly preferredTargetId: string;
  /** 可选 SKU 过滤，用于精确定位多 SKU 货架中的重点单品。 */
  readonly preferredSku?: string;
  readonly durationMin: number;
  readonly intensity: number;
}

export interface PresetTwinSyncTarget {
  readonly cameraView: CameraView;
  readonly layer: ViewLayer;
  readonly selection: Selection;
  readonly beaconPosition: readonly [number, number, number];
  readonly beaconZoneLabel: string;
  readonly ringRadiusM: number;
}

export interface PresetFaultScenario {
  readonly id: PresetFaultScenarioId;
  readonly code: string;
  readonly title: string;
  readonly shortLabel: string;
  readonly category: PresetFaultCategory;
  readonly severity: PresetFaultSeverity;
  readonly summary: string;
  /** 如实披露底层营业内核的因果映射机制（合成教学约束）。 */
  readonly kernelMappingNote: string;
  /** 注入后自动推进的模拟分钟数，使故障在 3D 孪生、告警与指标中即时显现。 */
  readonly developStepMin: number;
  readonly actions: readonly PresetFaultTargetHint[];
  readonly twinSync: PresetTwinSyncTarget;
  readonly agentPrompt: string;
  readonly legacyFallbackKind: 'produce-traffic' | 'checkout-arrivals';
}

export interface ResolvedFaultCommand {
  readonly incidentType: IncidentType;
  readonly targetId: string;
  readonly durationMin: number;
  readonly intensity: number;
}

export interface ResolvedPresetFaultPlan {
  readonly preset: PresetFaultScenario;
  /** 尚未在内核中生效、需要立刻下发 `INJECT_INCIDENT` 的命令。 */
  readonly commandsToInject: readonly ResolvedFaultCommand[];
  /** 已在内核处于 SCHEDULED / ACTIVE 或离线状态的目标，避免重复注入被拒。 */
  readonly alreadyActiveTargets: readonly ResolvedFaultCommand[];
  /** 所有目标均已处于激活态。 */
  readonly allActive: boolean;
}

export interface ActiveTwinFaultOverlay {
  readonly id: PresetFaultScenarioId;
  readonly code: string;
  readonly title: string;
  readonly shortLabel: string;
  readonly category: PresetFaultCategory;
  readonly severity: PresetFaultSeverity;
  readonly beaconPosition: readonly [number, number, number];
  readonly beaconZoneLabel: string;
  readonly ringRadiusM: number;
  readonly liveMetric: string;
  readonly activeIncidentIds: readonly string[];
  readonly offlineFeedScopes: readonly string[];
  readonly kernelActive: boolean;
  readonly twinSync: PresetTwinSyncTarget;
  readonly agentPrompt: string;
}

export const PRESET_FAULT_SCENARIOS: readonly PresetFaultScenario[] = [
  {
    id: 'cold-chain-c05',
    code: 'C05-COLD',
    title: '冷链门 C05 故障',
    shortLabel: '冷链门 C05 异常',
    category: '冷链设备',
    severity: 'CRITICAL',
    summary: '冷冻冷藏区 C05 门磁与温控采集链路异常掉线，伴随 F050 冷冻岛柜常规补货受阻，需立即核查温控与货品损耗风险。',
    kernelMappingNote: '映射内核：冷冻区采集源离线（SENSOR_OFFLINE → DATA_GAP）+ F050 冷冻岛柜补货延迟（SKU_STOCKOUT）',
    developStepMin: 3,
    actions: [
      {
        incidentType: 'SENSOR_OFFLINE',
        preferredTargetId: 'zone-frozen',
        durationMin: 25,
        intensity: 1.0,
      },
      {
        incidentType: 'SKU_STOCKOUT',
        preferredTargetId: 'F050',
        preferredSku: 'YH-DEMO-012',
        durationMin: 35,
        intensity: 3.1,
      },
    ],
    twinSync: {
      cameraView: 'coldChain',
      layer: 'coverage',
      selection: { kind: 'zone', id: 'zone-frozen' },
      beaconPosition: [-14, 0.08, -25],
      beaconZoneLabel: '冷冻冷藏区 · C05 门控',
      ringRadiusM: 4.8,
    },
    agentPrompt:
      '店长刚触发「冷链门 C05 故障」情景：请立即排查冷冻冷藏区（zone-frozen）采集链路中断（DATA_GAP）与 F050 冷冻岛柜库存风险，给出应急巡检、链路恢复与补货处置方案。',
    legacyFallbackKind: 'produce-traffic',
  },
  {
    id: 'online-order-surge-25',
    code: 'O2O-+25%',
    title: '突发性线上订单激增 25%',
    shortLabel: '线上订单激增 +25%',
    category: '履约高峰',
    severity: 'CRITICAL',
    summary: '即时零售订单瞬时激增 25%，引发北侧收银/打包核销台排队拉长与果蔬前置拣货通道拥堵，需迅速增援开台与分流。',
    kernelMappingNote: '映射内核：北侧收银区排队冲击（CHECKOUT_SURGE ×2.6）+ 果蔬拣货区客流集中（ZONE_CROWDING ×2.3）',
    developStepMin: 6,
    actions: [
      {
        incidentType: 'CHECKOUT_SURGE',
        preferredTargetId: 'zone-checkout_n',
        durationMin: 28,
        intensity: 2.6,
      },
      {
        incidentType: 'ZONE_CROWDING',
        preferredTargetId: 'zone-produce',
        durationMin: 25,
        intensity: 2.3,
      },
    ],
    twinSync: {
      cameraView: 'checkout',
      layer: 'queue',
      selection: { kind: 'zone', id: 'zone-checkout_n' },
      beaconPosition: [10, 0.08, 38],
      beaconZoneLabel: '北收银 / 线上履约打包区',
      ringRadiusM: 5.5,
    },
    agentPrompt:
      '门店出现「突发性线上订单激增 25%」情景：北侧收银与履约打包台队列快速攀升且果蔬拣货区拥堵，请诊断当前排队等待与客流压力，并给出增开收银通道的仿真预演方案。',
    legacyFallbackKind: 'checkout-arrivals',
  },
  {
    id: 'warehouse-amr-offline',
    code: 'AMR-LINK',
    title: '仓库补货机器人通信中断',
    shortLabel: '补货机器人通信中断',
    category: '仓储物流',
    severity: 'WARNING',
    summary: '后仓至卖场 AMR 补货机器人调度通信中断，常规自动补货停滞，热销试点架 F077 与 F074 加速消耗进入缺货预警。',
    kernelMappingNote: '映射内核：自动补货停滞导致 F077 包装食品架与 F074 冷藏乳品架缺货加速（SKU_STOCKOUT ×3.5 / ×3.1）',
    developStepMin: 8,
    actions: [
      {
        incidentType: 'SKU_STOCKOUT',
        preferredTargetId: 'F077',
        preferredSku: 'YH-DEMO-001',
        durationMin: 40,
        intensity: 3.5,
      },
      {
        incidentType: 'SKU_STOCKOUT',
        preferredTargetId: 'F074',
        preferredSku: 'YH-DEMO-014',
        durationMin: 35,
        intensity: 3.1,
      },
    ],
    twinSync: {
      cameraView: 'backroom',
      layer: 'stock',
      selection: { kind: 'fixture', id: 'F077' },
      beaconPosition: [-12, 0.08, -32],
      beaconZoneLabel: '后仓 AMR 对接通道 · F077 补货线',
      ringRadiusM: 5.2,
    },
    agentPrompt:
      '发生「仓库补货机器人通信中断」故障：后仓自动补货链路停滞，请评估 F077 包装食品架与 F074 冷藏乳品架的实时缺货与未满足需求风险，并预演人工加急补货方案。',
    legacyFallbackKind: 'produce-traffic',
  },
  {
    id: 'produce-peak-crowding',
    code: 'PROD-CRWD',
    title: '生鲜果蔬区客流骤增拥堵',
    shortLabel: '果蔬区客流拥堵',
    category: '客流拥堵',
    severity: 'WARNING',
    summary: '限时促销叠加高峰采买导致果蔬区（zone-produce）瞬时停留密度逼近容量红线，通道通行效率下降。',
    kernelMappingNote: '映射内核：果蔬区访问与停留激增（ZONE_CROWDING ×2.7，持续 25 分钟）',
    developStepMin: 5,
    actions: [
      {
        incidentType: 'ZONE_CROWDING',
        preferredTargetId: 'zone-produce',
        durationMin: 25,
        intensity: 2.7,
      },
    ],
    twinSync: {
      cameraView: 'F029',
      layer: 'traffic',
      selection: { kind: 'zone', id: 'zone-produce' },
      beaconPosition: [-45, 0.08, 18],
      beaconZoneLabel: '生鲜果蔬区 · F029 通道',
      ringRadiusM: 5.4,
    },
    agentPrompt:
      '生鲜果蔬区出现「客流骤增拥堵」情景：请核查 zone-produce 实时在场人数、容量占比与周边动线压力，给出疏导与促销限流建议。',
    legacyFallbackKind: 'produce-traffic',
  },
] as const;

export function getPresetFaultScenario(id: PresetFaultScenarioId): PresetFaultScenario {
  const found = PRESET_FAULT_SCENARIOS.find((item) => item.id === id);
  if (!found) {
    throw new Error(`Unknown preset fault scenario: ${id}`);
  }
  return found;
}

function resolveActionTargetId(action: PresetFaultTargetHint, view: RuntimeView): string | null {
  switch (action.incidentType) {
    case 'CHECKOUT_SURGE': {
      const exact = view.checkoutStates.find((c) => c.zoneId === action.preferredTargetId);
      return exact?.zoneId ?? view.checkoutStates[0]?.zoneId ?? null;
    }
    case 'SKU_STOCKOUT': {
      const exactSku = view.stockReadings.find(
        (s) =>
          (s.key.fixtureId === action.preferredTargetId || s.stockId === action.preferredTargetId) &&
          (!action.preferredSku || s.key.sku === action.preferredSku),
      );
      if (exactSku) return exactSku.stockId;
      const byFixture = view.stockReadings.find(
        (s) => s.key.fixtureId === action.preferredTargetId || s.stockId === action.preferredTargetId,
      );
      return byFixture?.stockId ?? view.stockReadings[0]?.stockId ?? null;
    }
    case 'ZONE_CROWDING': {
      const exact = view.zoneStates.find(
        (z) => z.zoneId === action.preferredTargetId && z.capacityLimit !== null,
      );
      if (exact) return exact.zoneId;
      return view.zoneStates.find((z) => z.capacityLimit !== null)?.zoneId ?? null;
    }
    case 'SENSOR_OFFLINE': {
      const exact = view.feedHealth.find((f) => f.scopeId === action.preferredTargetId);
      if (exact) return exact.scopeId;
      return (
        view.feedHealth.find((f) => f.domain === 'TRAFFIC')?.scopeId ??
        view.feedHealth[0]?.scopeId ??
        null
      );
    }
  }
}

function isCommandActiveInView(cmd: ResolvedFaultCommand, view: RuntimeView): boolean {
  const hasIncident = view.incidents.some(
    (inc) =>
      inc.type === cmd.incidentType &&
      inc.targetId === cmd.targetId &&
      (inc.status === 'SCHEDULED' || inc.status === 'ACTIVE'),
  );
  if (hasIncident) return true;
  if (cmd.incidentType === 'SENSOR_OFFLINE') {
    const feed = view.feedHealth.find((f) => f.scopeId === cmd.targetId);
    if (feed && !feed.online) return true;
  }
  return false;
}

/**
 * 解析预置异常情景对应的真实内核命令，过滤已激活目标避免重复注入报错。
 */
export function resolvePresetFaultInjectionPlan(
  presetId: PresetFaultScenarioId,
  view: RuntimeView,
): ResolvedPresetFaultPlan {
  const preset = getPresetFaultScenario(presetId);
  const commandsToInject: ResolvedFaultCommand[] = [];
  const alreadyActiveTargets: ResolvedFaultCommand[] = [];

  for (const action of preset.actions) {
    const targetId = resolveActionTargetId(action, view);
    if (!targetId) continue;
    const cmd: ResolvedFaultCommand = {
      incidentType: action.incidentType,
      targetId,
      durationMin: action.durationMin,
      intensity: action.intensity,
    };
    if (isCommandActiveInView(cmd, view)) {
      alreadyActiveTargets.push(cmd);
    } else {
      commandsToInject.push(cmd);
    }
  }

  return {
    preset,
    commandsToInject,
    alreadyActiveTargets,
    allActive: commandsToInject.length === 0 && alreadyActiveTargets.length > 0,
  };
}

/**
 * 根据实时 `RuntimeView` 构造零虚构的 3D 信标与列表指标读数。
 */
export function buildPresetFaultLiveMetric(
  preset: PresetFaultScenario,
  view: RuntimeView | null,
): string {
  if (!view) {
    return '静态演示模式（无实时营业内核）';
  }
  switch (preset.id) {
    case 'cold-chain-c05': {
      const feed = view.feedHealth.find((f) => f.scopeId === 'zone-frozen');
      const f050 = view.stockReadings.find(
        (s) => s.key.fixtureId === 'F050' && s.key.sku === 'YH-DEMO-012',
      );
      const feedLabel = feed && !feed.online ? '冷链采集离线 (UNKNOWN)' : '冷链采集在线';
      const stockLabel =
        f050 && f050.shelfAvailable !== null
          ? f050.displayCapacity !== null
            ? `F050 余量 ${f050.shelfAvailable}/${f050.displayCapacity} 件`
            : `F050 余量 ${f050.shelfAvailable} 件`
          : 'F050 库存 UNKNOWN';
      return `${feedLabel} · ${stockLabel}`;
    }
    case 'online-order-surge-25': {
      const checkout = view.checkoutStates.find((c) => c.zoneId === 'zone-checkout_n') ?? view.checkoutStates[0];
      const produce = view.zoneStates.find((z) => z.zoneId === 'zone-produce');
      const queuePart =
        checkout && checkout.feedOnline && checkout.queueLength !== null
          ? `北收银队列 ${checkout.queueLength} 人（开 ${checkout.openLanes}/${checkout.totalLanes} 台）`
          : '北收银队列 UNKNOWN';
      const producePart =
        produce && produce.feedOnline && produce.occupancy !== null
          ? `果蔬在场 ${produce.occupancy} 人`
          : '';
      return producePart ? `${queuePart} · ${producePart}` : queuePart;
    }
    case 'warehouse-amr-offline': {
      const f077 = view.stockReadings.find(
        (s) => s.key.fixtureId === 'F077' && s.key.sku === 'YH-DEMO-001',
      );
      const f074 = view.stockReadings.find(
        (s) => s.key.fixtureId === 'F074' && s.key.sku === 'YH-DEMO-014',
      );
      const formatShelf = (label: string, reading: typeof f077): string => {
        if (!reading || reading.shelfAvailable === null) return `${label} UNKNOWN`;
        return reading.displayCapacity !== null
          ? `${label} ${reading.shelfAvailable}/${reading.displayCapacity} 件`
          : `${label} ${reading.shelfAvailable} 件`;
      };
      const p1 = formatShelf('F077', f077);
      const p2 = f074 ? formatShelf('F074', f074) : '';
      const unmet = (f077?.unmetDemandTotal ?? 0) + (f074?.unmetDemandTotal ?? 0);
      return `${p1}${p2 ? ` · ${p2}` : ''}${unmet > 0 ? ` · 缺货损失 ${unmet} 件` : ''}`;
    }
    case 'produce-peak-crowding': {
      const produce = view.zoneStates.find((z) => z.zoneId === 'zone-produce');
      if (!produce || !produce.feedOnline || produce.occupancy === null) {
        return '果蔬区客流 UNKNOWN';
      }
      if (produce.capacityLimit !== null && produce.capacityLimit > 0) {
        const pct = Math.round((produce.occupancy / produce.capacityLimit) * 100);
        return `果蔬区在场 ${produce.occupancy}/${produce.capacityLimit} 人（${pct}%）`;
      }
      return `果蔬区在场 ${produce.occupancy} 人`;
    }
  }
}

/**
 * 将已注入的预置情景与实时 `RuntimeView` 对齐，生成可直接交给 3D 场景与控制条的信标数据。
 */
export function deriveActiveTwinFaultOverlays(
  trackedIds: readonly PresetFaultScenarioId[],
  view: RuntimeView | null,
): ActiveTwinFaultOverlay[] {
  const uniqueIds = Array.from(new Set(trackedIds));
  return uniqueIds.map((id) => {
    const preset = getPresetFaultScenario(id);
    const activeIncidentIds: string[] = [];
    const offlineFeedScopes: string[] = [];

    if (view) {
      for (const action of preset.actions) {
        const targetId = resolveActionTargetId(action, view);
        if (!targetId) continue;
        for (const inc of view.incidents) {
          if (
            inc.type === action.incidentType &&
            inc.targetId === targetId &&
            (inc.status === 'SCHEDULED' || inc.status === 'ACTIVE')
          ) {
            if (!activeIncidentIds.includes(inc.incidentId)) {
              activeIncidentIds.push(inc.incidentId);
            }
          }
        }
        if (action.incidentType === 'SENSOR_OFFLINE') {
          const feed = view.feedHealth.find((f) => f.scopeId === targetId);
          if (feed && !feed.online && !offlineFeedScopes.includes(feed.scopeId)) {
            offlineFeedScopes.push(feed.scopeId);
          }
        }
      }
    }

    return {
      id: preset.id,
      code: preset.code,
      title: preset.title,
      shortLabel: preset.shortLabel,
      category: preset.category,
      severity: preset.severity,
      beaconPosition: preset.twinSync.beaconPosition,
      beaconZoneLabel: preset.twinSync.beaconZoneLabel,
      ringRadiusM: preset.twinSync.ringRadiusM,
      liveMetric: buildPresetFaultLiveMetric(preset, view),
      activeIncidentIds,
      offlineFeedScopes,
      kernelActive: view === null ? true : activeIncidentIds.length > 0 || offlineFeedScopes.length > 0,
      twinSync: preset.twinSync,
      agentPrompt: preset.agentPrompt,
    };
  });
}

/**
 * 当内核中该预置情景的所有关联异常均已结束且采集源恢复在线时，自动从跟踪列表中移除。
 */
export function pruneResolvedTrackedPresetIds(
  trackedIds: readonly PresetFaultScenarioId[],
  view: RuntimeView | null,
): PresetFaultScenarioId[] {
  if (!view) return [...trackedIds];
  return deriveActiveTwinFaultOverlays(trackedIds, view)
    .filter((overlay) => overlay.kernelActive)
    .map((overlay) => overlay.id);
}
