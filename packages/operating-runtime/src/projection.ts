import {
  DEFAULT_AGENT_RESPONSE_POLICY,
  METRICS,
  type Alert,
  type RenderShopperSample,
  type RuntimeCheckoutView,
  type RuntimeDailySummary,
  type RuntimeIncidentPublic,
  type RuntimeRef,
  type RuntimeStockReading,
  type RuntimeTaskView,
  type RuntimeView,
  type RuntimeZoneView,
  type StoreLayout,
  type TwinSignal,
  type Zone,
} from '@yh/contracts';
import { projectTwinState, sha256Hex } from '@yh/twin-state';
import { ZONE_DEMAND_PROFILES, isHolidayProfile, isSingleDayLoopProfile } from './config';
import {
  getShanghaiClockParts,
  simTimeIso,
  type RuntimeInternalState,
  type ShopperEntity,
} from './state';

/**
 * YH-TwinOps v3.2 观测信号适配与有界 UI 投影。
 * - 将内核内部状态转换为 TwinSignal（遵守 UNKNOWN=null，不伪造 0）
 * - 生成 3D 有界视觉采样 RenderShopperSample（严格定位在合法区域与收银 FIFO 排队带内）
 * - 生成统一 RuntimeView 供 3D、经营看板与 Agent 共享同一 revision
 */

export interface ProjectViewOptions {
  effectiveSpeed?: number;
  focusedZoneId?: string | null;
  maxRenderSamples?: number;
}

interface Box2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
}

function zoneBounds(zone: Zone): Box2D {
  const poly = zone.polygonM;
  if (!poly || poly.length === 0) {
    return { minX: 10, maxX: 20, minZ: 10, maxZ: 20, cx: 15, cz: 15 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
}

function stableHash32(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 在区域内为购物者找到一个不与货架重叠的合法位置（确定性哈希 + 网格回退）。
 */
function pickSafeZonePosition(
  visitId: string,
  simMinute: number,
  zone: Zone,
  layout: StoreLayout,
): { x: number; z: number; yaw: number } {
  const box = zoneBounds(zone);
  const pad = 1.0;
  const xMin = Math.min(box.cx, box.minX + pad);
  const xMax = Math.max(box.cx, box.maxX - pad);
  const zMin = Math.min(box.cz, box.minZ + pad);
  const zMax = Math.max(box.cz, box.maxZ - pad);

  const fixtures = layout.fixtures.filter((f) => f.zoneId === zone.zoneId);
  const clearance = 0.55;

  const isFree = (x: number, z: number): boolean => {
    for (const f of fixtures) {
      const halfW = f.widthM / 2 + clearance;
      const halfD = f.depthM / 2 + clearance;
      const rot = f.rotationY ?? 0;
      const cos = Math.cos(-rot);
      const sin = Math.sin(-rot);
      const dx = x - f.x;
      const dz = z - f.z;
      const lx = dx * cos - dz * sin;
      const lz = dx * sin + dz * cos;
      if (Math.abs(lx) < halfW && Math.abs(lz) < halfD) {
        return false;
      }
    }
    return true;
  };

  // 每 3 分钟缓步移动至新采样点，让 3D 顾客在同一通道有连贯的逛架停留节奏
  const bucket = Math.floor(simMinute / 3);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const h1 = stableHash32(`${visitId}|${zone.zoneId}|${bucket}|x|${attempt}`) / 4294967296;
    const h2 = stableHash32(`${visitId}|${zone.zoneId}|${bucket}|z|${attempt}`) / 4294967296;
    const x = xMin + h1 * Math.max(0.5, xMax - xMin);
    const z = zMin + h2 * Math.max(0.5, zMax - zMin);
    if (isFree(x, z)) {
      const yaw = (stableHash32(`${visitId}|${bucket}|yaw`) / 4294967296) * Math.PI * 2;
      return { x: Number(x.toFixed(2)), z: Number(z.toFixed(2)), yaw: Number(yaw.toFixed(2)) };
    }
  }
  // 网格扫描回退：避免所有失败点堆叠到分区正中心
  const cols = 6;
  const rows = 6;
  const startOffset = stableHash32(`${visitId}|${zone.zoneId}|grid`) % (cols * rows);
  for (let k = 0; k < cols * rows; k += 1) {
    const idx = (startOffset + k) % (cols * rows);
    const cx = idx % cols;
    const rz = Math.floor(idx / cols);
    const x = xMin + ((cx + 0.5) / cols) * Math.max(0.5, xMax - xMin);
    const z = zMin + ((rz + 0.5) / rows) * Math.max(0.5, zMax - zMin);
    if (isFree(x, z)) {
      const yaw = (stableHash32(`${visitId}|${bucket}|yaw`) / 4294967296) * Math.PI * 2;
      return { x: Number(x.toFixed(2)), z: Number(z.toFixed(2)), yaw: Number(yaw.toFixed(2)) };
    }
  }
  return { x: Number(box.cx.toFixed(2)), z: Number(box.cz.toFixed(2)), yaw: 0 };
}

/**
 * 为收银区在服与排队顾客生成不重叠的 FIFO 队列坐标，并返回物理排队带容量上限。
 * 当布局包含多台并排收银台（如 130×100m 规划图）时，精确落在台间真实结账通道内（自北向南排队结账）。
 */
function buildCheckoutPositions(
  zone: Zone,
  openLanes: number,
  totalLanes: number,
  layout: StoreLayout,
): {
  lanePos: (laneIndex: number) => { x: number; z: number; yaw: number };
  queuePos: (queueIdx: number) => { x: number; z: number; yaw: number } | null;
  visualQueueCap: number;
} {
  const box = zoneBounds(zone);
  const w = Math.max(4, box.maxX - box.minX);
  const d = Math.max(4, box.maxZ - box.minZ);
  const horizontal = w >= d;
  const lanes = Math.max(1, totalLanes);
  const effectiveOpen = Math.max(1, openLanes);
  const rowsPerLane = 6;
  const visualQueueCap = Math.min(36, effectiveOpen * rowsPerLane);

  const zoneCounters = layout.fixtures
    .filter((f) => f.zoneId === zone.zoneId && f.fixtureType === 'CHECKOUT')
    .sort((a, b) => a.x - b.x);

  // 多台并排收银台（典型宽度 ~1.5m，台长 ~5.5m 南北向，间距 2.5m）：
  // 顾客沿台间 1.0m 净宽通道居中（counter.x + 1.25）自北向南排队，避开 z=34.6 冲动消费陈列台与 z=43.1 护栏
  const hasIndividualCounters = horizontal && zoneCounters.length >= 2;
  const isReference130x100 = layout.widthM === 130 && layout.depthM === 100;
  const impulseTableXs = isReference130x100 ? [2.5, 13.2, 23.9, 34.6, 45.3, 56.0] : [];

  const lanePos = (laneIndex: number): { x: number; z: number; yaw: number } => {
    if (hasIndividualCounters) {
      const counter = zoneCounters[Math.min(laneIndex, zoneCounters.length - 1)]!;
      const aisleX = counter.x + counter.widthM * 0.5 + 0.5;
      const serviceZ = counter.z + 0.45;
      return {
        x: Number(aisleX.toFixed(2)),
        z: Number(serviceZ.toFixed(2)),
        yaw: 0, // 面朝南（+Z）结账出口方向
      };
    }
    const frac = (laneIndex + 0.5) / lanes;
    if (horizontal) {
      return {
        x: Number((box.minX + 1.0 + frac * (w - 2.0)).toFixed(2)),
        z: Number((box.minZ + 1.2).toFixed(2)),
        yaw: 0,
      };
    }
    return {
      x: Number((box.minX + 1.2).toFixed(2)),
      z: Number((box.minZ + 1.0 + frac * (d - 2.0)).toFixed(2)),
      yaw: Math.PI / 2,
    };
  };

  const queuePos = (queueIdx: number): { x: number; z: number; yaw: number } | null => {
    if (queueIdx >= visualQueueCap) return null;
    const laneSlot = queueIdx % effectiveOpen;
    const depthSlot = Math.floor(queueIdx / effectiveOpen);
    const step = 1.18;
    if (hasIndividualCounters) {
      const counter = zoneCounters[Math.min(laneSlot, zoneCounters.length - 1)]!;
      const aisleX = counter.x + counter.widthM * 0.5 + 0.5;
      // 队列从结账位北侧向卖场主通道整齐排开（1.18m 步距防止购物车顶穿前人）
      let z = counter.z - 1.15 - depthSlot * step;
      // 若通道正好对准 z=34.6 的收银前冲动陈列台（半宽 1.65m + 余量），跨过陈列台到北侧主通道继续排开
      const hitsImpulseTable = impulseTableXs.some((tx) => Math.abs(aisleX - tx) < 2.25);
      if (hitsImpulseTable && z <= 35.65) {
        z -= 1.65;
      }
      return {
        x: Number(aisleX.toFixed(2)),
        z: Number(z.toFixed(2)),
        yaw: 0, // 排队面向南侧收银台与收银员
      };
    }
    const frac = (laneSlot + 0.5) / effectiveOpen;
    if (horizontal) {
      const x = box.minX + 1.0 + frac * (w - 2.0);
      const z = Math.min(box.maxZ - 0.6, box.minZ + 2.2 + depthSlot * step);
      return { x: Number(x.toFixed(2)), z: Number(z.toFixed(2)), yaw: Math.PI };
    }
    const z = box.minZ + 1.0 + frac * (d - 2.0);
    const x = Math.min(box.maxX - 0.6, box.minX + 2.2 + depthSlot * step);
    return { x: Number(x.toFixed(2)), z: Number(z.toFixed(2)), yaw: -Math.PI / 2 };
  };

  return { lanePos, queuePos, visualQueueCap };
}

/**
 * 为当前时刻生成符合 @yh/contracts 的 TwinSignal 批次。
 * 离线采集源绝不发 0 冒充现场无人，而是发布 UNKNOWN (value: null) + equipment_online: 0。
 */
export function emitRuntimeSignals(state: RuntimeInternalState, layout: StoreLayout): TwinSignal[] {
  const simAt = simTimeIso(state.config.startAt, state.simMinute);
  const validUntil = simTimeIso(state.config.startAt, state.simMinute + 5);
  const signals: TwinSignal[] = [];
  const prefix = `rt-${state.runId}-${state.simMinute}`;
  const scenarioId = `run:${state.runId}:${state.config.mode}`;

  const isFeedOnline = (scopeId: string, domain: 'TRAFFIC' | 'QUEUE' | 'STOCK'): boolean => {
    const f = state.feeds.find((x) => x.scopeId === scopeId || (domain === 'STOCK' && x.domain === 'STOCK'));
    return f ? f.online : true;
  };

  // 1. 区域客流与销售信号
  for (const zone of layout.zones) {
    if (zone.zoneType === 'CHECKOUT' || zone.zoneType === 'BACKROOM' || zone.zoneType === 'RECEIVING' || zone.zoneType === 'STAFF') {
      continue;
    }
    const online = isFeedOnline(zone.zoneId, 'TRAFFIC');
    const occ = state.activeShoppers.filter((s) => s.currentZoneId === zone.zoneId).length;
    const zCtr = state.zoneCounters[zone.zoneId];
    const recentRev15m = zCtr ? zCtr.recentRevenueCents.reduce((a, b) => a + b.cents, 0) : 0;

    if (online) {
      signals.push({
        id: `${prefix}-${zone.zoneId}-traffic`,
        storeId: layout.storeId,
        zoneId: zone.zoneId,
        domain: 'TRAFFIC',
        metric: METRICS.trafficCount,
        unit: '人',
        value: occ,
        kind: 'OBSERVED',
        synthetic: true,
        sourceId: `sim-traffic-${zone.zoneId}`,
        observedAt: simAt,
        ingestedAt: simAt,
        validUntil,
        coverage: 1,
        modelVersion: state.config.modelVersion,
        scenarioId,
        evidenceIds: [`evt-${state.runId}-${state.seq}`],
      });
    } else {
      signals.push({
        id: `${prefix}-${zone.zoneId}-traffic-unknown`,
        storeId: layout.storeId,
        zoneId: zone.zoneId,
        domain: 'TRAFFIC',
        metric: METRICS.trafficCount,
        unit: '人',
        value: null,
        kind: 'UNKNOWN',
        synthetic: true,
        sourceId: `sim-traffic-${zone.zoneId}`,
        observedAt: simAt,
        ingestedAt: simAt,
        coverage: 0,
        evidenceIds: [`feed-offline-${zone.zoneId}`],
      });
      signals.push({
        id: `${prefix}-${zone.zoneId}-equip-offline`,
        storeId: layout.storeId,
        zoneId: zone.zoneId,
        domain: 'EQUIPMENT',
        metric: METRICS.equipmentOnline,
        unit: 'state',
        value: 0,
        kind: 'OBSERVED',
        synthetic: true,
        sourceId: `sim-health-${zone.zoneId}`,
        observedAt: simAt,
        ingestedAt: simAt,
        validUntil,
        coverage: 1,
        evidenceIds: [`feed-offline-${zone.zoneId}`],
      });
    }

    // POS 销售（15 分钟滚动金额，单位元）
    signals.push({
      id: `${prefix}-${zone.zoneId}-sales`,
      storeId: layout.storeId,
      zoneId: zone.zoneId,
      domain: 'POS',
      metric: METRICS.salesAmount,
      unit: '元',
      value: Number((recentRev15m / 100).toFixed(2)),
      kind: 'OBSERVED',
      synthetic: true,
      sourceId: 'sim-pos-ledger',
      observedAt: simAt,
      ingestedAt: simAt,
      validUntil,
      coverage: 1,
      modelVersion: state.config.modelVersion,
      scenarioId,
      evidenceIds: [`pos-${state.runId}-${state.simMinute}`],
    });
  }

  // 2. 收银区信号
  const freeQualifiedCashiers = state.staff.filter(
    (s) => s.checkoutQualified && s.assignedCheckoutZoneId === null && s.assignedTaskId === null,
  ).length;

  for (const co of state.checkouts) {
    const online = isFeedOnline(co.zoneId, 'QUEUE');
    const openLanes = co.lanes.filter((l) => l.status !== 'CLOSED').length;
    const arrivals15m = co.recentArrivals.reduce((a, b) => a + b.count, 0);
    const arrivalRate = Number((arrivals15m / 15).toFixed(2));
    const avgWait =
      co.recentCompletedWaits.length > 0
        ? Number(
            (co.recentCompletedWaits.reduce((a, b) => a + b.waitMin, 0) / co.recentCompletedWaits.length).toFixed(1),
          )
        : 0;
    const estWait =
      openLanes > 0
        ? Number((co.queueVisitIds.length / Math.max(0.2, openLanes * co.serviceRatePerLanePerMin)).toFixed(1))
        : 30;

    if (online) {
      signals.push(
        {
          id: `${prefix}-${co.zoneId}-queue`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'QUEUE',
          metric: METRICS.queueLength,
          unit: '人',
          value: co.queueVisitIds.length,
          kind: 'OBSERVED',
          synthetic: true,
          sourceId: `sim-checkout-${co.zoneId}`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          modelVersion: state.config.modelVersion,
          scenarioId,
          evidenceIds: [`co-${co.zoneId}-${state.simMinute}`],
        },
        {
          id: `${prefix}-${co.zoneId}-wait`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'QUEUE',
          metric: METRICS.queueWaitMin,
          unit: '分',
          value: co.queueVisitIds.length > 0 ? Math.max(avgWait, estWait) : avgWait,
          kind: 'ESTIMATED',
          confidence: 0.85,
          synthetic: true,
          sourceId: `sim-checkout-${co.zoneId}`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          modelVersion: state.config.modelVersion,
          scenarioId,
          evidenceIds: [`co-${co.zoneId}-${state.simMinute}`],
        },
        {
          id: `${prefix}-${co.zoneId}-arrivals`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'QUEUE',
          metric: METRICS.checkoutArrivalsPerMin,
          unit: '人/分',
          value: arrivalRate,
          kind: 'OBSERVED',
          synthetic: true,
          sourceId: `sim-checkout-${co.zoneId}`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          evidenceIds: [`co-${co.zoneId}-${state.simMinute}`],
        },
        {
          id: `${prefix}-${co.zoneId}-service-rate`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'QUEUE',
          metric: METRICS.checkoutServiceRate,
          unit: '人/分/通道',
          value: co.serviceRatePerLanePerMin,
          kind: 'OBSERVED',
          synthetic: true,
          sourceId: `sim-checkout-${co.zoneId}`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          evidenceIds: [`co-${co.zoneId}-${state.simMinute}`],
        },
        {
          id: `${prefix}-${co.zoneId}-lanes`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'STAFF',
          metric: METRICS.checkoutLanesOpen,
          unit: '条',
          value: openLanes,
          kind: 'OBSERVED',
          synthetic: true,
          sourceId: `sim-staff-roster`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          evidenceIds: [`co-${co.zoneId}-${state.simMinute}`],
        },
        {
          id: `${prefix}-${co.zoneId}-qualified`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'STAFF',
          metric: METRICS.checkoutQualifiedStaff,
          unit: '人',
          value: openLanes + freeQualifiedCashiers,
          kind: 'OBSERVED',
          synthetic: true,
          sourceId: `sim-staff-roster`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          evidenceIds: [`roster-${state.simMinute}`],
        },
      );
    } else {
      signals.push(
        {
          id: `${prefix}-${co.zoneId}-queue-unknown`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'QUEUE',
          metric: METRICS.queueLength,
          unit: '人',
          value: null,
          kind: 'UNKNOWN',
          synthetic: true,
          sourceId: `sim-checkout-${co.zoneId}`,
          observedAt: simAt,
          ingestedAt: simAt,
          coverage: 0,
          evidenceIds: [`feed-offline-${co.zoneId}`],
        },
        {
          id: `${prefix}-${co.zoneId}-equip-offline`,
          storeId: layout.storeId,
          zoneId: co.zoneId,
          domain: 'EQUIPMENT',
          metric: METRICS.equipmentOnline,
          unit: 'state',
          value: 0,
          kind: 'OBSERVED',
          synthetic: true,
          sourceId: `sim-health-${co.zoneId}`,
          observedAt: simAt,
          ingestedAt: simAt,
          validUntil,
          coverage: 1,
          evidenceIds: [`feed-offline-${co.zoneId}`],
        },
      );
    }
  }

  return signals;
}

/**
 * 构建统一 RuntimeView（供 3D、经营看板、商品详情与 Agent 共用同一 revision）。
 */
export function projectRuntimeView(
  state: RuntimeInternalState,
  layout: StoreLayout,
  options: ProjectViewOptions = {},
): RuntimeView {
  const simAt = simTimeIso(state.config.startAt, state.simMinute);
  const clock = getShanghaiClockParts(simAt);
  const signals = emitRuntimeSignals(state, layout);

  const snapshotId = `snap-${state.runId.slice(0, 10)}-r${state.revision}-${sha256Hex(`${state.runId}|${state.revision}|${state.simMinute}`).slice(0, 8)}`;
  const ref: RuntimeRef = {
    runId: state.runId,
    revision: state.revision,
    simAt,
    layoutRevision: state.config.layoutRevision,
    modelVersion: state.config.modelVersion,
    snapshotId,
  };

  // 使用 projectTwinState 投影，但关闭其旧无迟滞告警规则，避免与运行时 AlertEpisode 重复告警
  const rawTwinSnapshot = projectTwinState(signals, layout, simAt, {
    staleAfterMin: 10,
    alertRules: () => [],
  });

  // 从活跃 AlertEpisode 投影到 TwinSnapshot.alerts（保持旧 UI 兼容，零重复）
  const activeAlerts: Alert[] = state.alertEpisodes
    .filter((ep) => ep.status !== 'RESOLVED')
    .map((ep) => ({
      alertId: ep.episodeId,
      severity: ep.severity,
      zoneId: ep.zoneId,
      metric: ep.metric,
      rule: ep.rule,
      reason: ep.reason,
      evidenceIds: ep.evidenceIds.length > 0 ? ep.evidenceIds : [ep.episodeId],
      raisedAt: ep.firstSeenAt,
      suggestedRole: ep.suggestedRole,
    }));

  const twinSnapshot = {
    ...rawTwinSnapshot,
    snapshotId,
    alerts: activeAlerts,
  };

  // 库存读数
  const policy = state.agentPolicy ?? DEFAULT_AGENT_RESPONSE_POLICY;
  const useBaseReorder =
    !policy.autoResponseEnabled &&
    Math.abs(policy.stockReorderRatio - DEFAULT_AGENT_RESPONSE_POLICY.stockReorderRatio) < 0.001;
  const stockFeed = state.feeds.find((f) => f.domain === 'STOCK');
  const stockOnline = !stockFeed || stockFeed.online;
  const stockReadings: RuntimeStockReading[] = Object.keys(state.stocks)
    .sort()
    .map((stockId) => {
      const s = state.stocks[stockId]!;
      const effectiveReorderPoint = useBaseReorder
        ? s.reorderPoint
        : Math.max(1, Math.round(s.targetShelf * policy.stockReorderRatio));
      const activeTask = state.tasks.find(
        (t) => t.kind === 'REPLENISH' && t.stockId === stockId && (t.status === 'SCHEDULED' || t.status === 'RUNNING'),
      );
      let status: RuntimeStockReading['status'] = 'NORMAL';
      if (!stockOnline) {
        status = 'UNKNOWN';
      } else if (s.shelfAvailable === 0 && s.backroomAvailable === 0) {
        status = 'STORE_OUT';
      } else if (s.shelfAvailable === 0) {
        status = 'SHELF_OUT_BACKROOM_OK';
      } else if (s.shelfAvailable <= effectiveReorderPoint) {
        status = 'LOW';
      }
      return {
        stockId,
        key: s.key,
        skuName: s.skuName,
        unit: s.unit,
        unitPriceCents: s.unitPriceCents,
        shelfAvailable: stockOnline ? s.shelfAvailable : null,
        backroomAvailable: stockOnline ? s.backroomAvailable : null,
        reservedInBasket: stockOnline ? s.reservedInBasket : null,
        replenishmentInTransit: stockOnline ? s.replenishmentInTransit : null,
        displayCapacity: s.displayCapacity,
        reorderPoint: effectiveReorderPoint,
        unmetDemandTotal: s.unmetDemandTotal,
        recentUnmet5m: s.recentUnmet5m,
        soldTotal: s.soldTotal,
        status,
        observedAt: stockOnline ? simAt : null,
        sourceId: 'sim-stock-ledger',
        kind: stockOnline ? 'OBSERVED' : 'UNKNOWN',
        synthetic: true,
        activeReplenishmentTaskId: activeTask?.taskId ?? null,
      };
    });

  // 收银区视图 + 队列渲染几何
  const freeQualifiedCashiers = state.staff.filter(
    (s) => s.checkoutQualified && s.assignedCheckoutZoneId === null && s.assignedTaskId === null,
  ).length;

  const zoneById = new Map(layout.zones.map((z) => [z.zoneId, z]));
  const checkoutRenderHelpers = new Map<string, ReturnType<typeof buildCheckoutPositions>>();

  const checkoutStates: RuntimeCheckoutView[] = state.checkouts.map((co) => {
    const feed = state.feeds.find((f) => f.scopeId === co.zoneId);
    const feedOnline = !feed || feed.online;
    const openLanes = co.lanes.filter((l) => l.status !== 'CLOSED').length;
    const inServiceCount = co.lanes.filter((l) => l.servingVisitId !== null).length;
    const assignedStaffIds = co.lanes.map((l) => l.staffId).filter((id): id is string => id !== null);
    const arrivals15m = co.recentArrivals.reduce((a, b) => a + b.count, 0);
    const arrivalRatePerMin = Number((arrivals15m / 15).toFixed(2));
    const avgCompletedWaitMin =
      co.recentCompletedWaits.length > 0
        ? Number((co.recentCompletedWaits.reduce((a, b) => a + b.waitMin, 0) / co.recentCompletedWaits.length).toFixed(1))
        : 0;
    let longestCurrentWaitMin = 0;
    for (const vid of co.queueVisitIds) {
      const sh = state.activeShoppers.find((s) => s.visitId === vid);
      if (sh && sh.queuedAtSimMinute !== null) {
        const w = state.simMinute - sh.queuedAtSimMinute;
        if (w > longestCurrentWaitMin) longestCurrentWaitMin = w;
      }
    }
    const estimatedWaitMin =
      openLanes > 0
        ? Number((co.queueVisitIds.length / Math.max(0.2, openLanes * co.serviceRatePerLanePerMin)).toFixed(1))
        : null;

    const zone = zoneById.get(co.zoneId);
    let overflowCount = 0;
    if (zone) {
      const helper = buildCheckoutPositions(zone, openLanes, co.totalLanes, layout);
      checkoutRenderHelpers.set(co.zoneId, helper);
      overflowCount = feedOnline ? Math.max(0, co.queueVisitIds.length - helper.visualQueueCap) : 0;
    }

    return {
      zoneId: co.zoneId,
      name: co.name,
      totalLanes: co.totalLanes,
      openLanes,
      inServiceCount,
      queueLength: feedOnline ? co.queueVisitIds.length : null,
      avgCompletedWaitMin: feedOnline ? avgCompletedWaitMin : null,
      longestCurrentWaitMin: feedOnline ? longestCurrentWaitMin : null,
      estimatedWaitMin: feedOnline ? estimatedWaitMin : null,
      arrivalRatePerMin: feedOnline ? arrivalRatePerMin : null,
      serviceRatePerLanePerMin: co.serviceRatePerLanePerMin,
      qualifiedAvailableStaff: freeQualifiedCashiers,
      assignedStaffIds,
      transactionsToday: co.transactionsToday,
      abandonedToday: co.abandonedToday,
      feedOnline,
      overflowCount,
    };
  });

  // 分区视图
  const zoneStates: RuntimeZoneView[] = layout.zones.map((z) => {
    const feed = state.feeds.find((f) => f.scopeId === z.zoneId);
    const feedOnline = !feed || feed.online;
    const occ = state.activeShoppers.filter((s) => s.currentZoneId === z.zoneId).length;
    const cap = ZONE_DEMAND_PROFILES[z.zoneId]?.capacityLimit ?? null;
    const zCtr = state.zoneCounters[z.zoneId];
    const recentEntries15m = zCtr ? zCtr.recentEntries.reduce((a, b) => a + b.count, 0) : 0;
    const recentRevenueCents15m = zCtr ? zCtr.recentRevenueCents.reduce((a, b) => a + b.cents, 0) : 0;
    const averageDwellMin =
      zCtr && zCtr.dwellCount > 0 ? Number((zCtr.dwellSumMin / zCtr.dwellCount).toFixed(1)) : (ZONE_DEMAND_PROFILES[z.zoneId]?.dwellMin ?? 0);
    const stockAlertCount = stockReadings.filter(
      (sr) => sr.key.zoneId === z.zoneId && (sr.status === 'SHELF_OUT_BACKROOM_OK' || sr.status === 'STORE_OUT'),
    ).length;

    return {
      zoneId: z.zoneId,
      name: z.name,
      zoneType: z.zoneType,
      occupancy: feedOnline ? occ : null,
      capacityLimit: cap,
      occupancyRatio: feedOnline && cap !== null && cap > 0 ? Number((occ / cap).toFixed(3)) : null,
      entriesToday: zCtr?.entriesToday ?? 0,
      recentEntries15m: feedOnline ? recentEntries15m : null,
      revenueCentsToday: zCtr?.revenueCentsToday ?? 0,
      recentRevenueCents15m,
      averageDwellMin,
      feedOnline,
      stockAlertCount,
    };
  });

  // 3D 渲染样本（常规单日 380、节假日爆满 480、原教学基线 120、聚焦 260；绝不为离线区域虚构样本）
  const isSingleDay = isSingleDayLoopProfile(state.config.profileId);
  const defaultBudget = isHolidayProfile(state.config.profileId)
    ? 480
    : isSingleDay
      ? 380
      : 120;
  const maxBudget = options.maxRenderSamples ?? (options.focusedZoneId ? Math.max(260, defaultBudget) : defaultBudget);
  const renderSamples: RenderShopperSample[] = [];
  const sampledVisitIds = new Set<string>();

  // 优先采样在服与排队的收银区顾客（可见 FIFO 队列），单日限制收银总配额 ≤21%，确保约 79%+ 可视顾客留在卖场各区
  const checkoutTotalCap = isSingleDay ? Math.max(36, Math.floor(maxBudget * 0.21)) : maxBudget;
  const perCheckoutCap = state.checkouts.length > 0 ? Math.max(12, Math.floor(checkoutTotalCap / state.checkouts.length)) : checkoutTotalCap;
  const renderedQueuedByCheckout = new Map<string, number>();
  for (const co of state.checkouts) {
    const feed = state.feeds.find((f) => f.scopeId === co.zoneId);
    if (feed && !feed.online) continue;
    const helper = checkoutRenderHelpers.get(co.zoneId);
    if (!helper) continue;

    let sampledForBank = 0;
    let renderedQueued = 0;
    for (const lane of co.lanes) {
      if (lane.servingVisitId && renderSamples.length < maxBudget && sampledForBank < perCheckoutCap) {
        const sh = state.activeShoppers.find((s) => s.visitId === lane.servingVisitId);
        if (sh) {
          const pos = helper.lanePos(lane.laneIndex);
          renderSamples.push({
            visitId: sh.visitId,
            zoneId: co.zoneId,
            phase: 'IN_SERVICE',
            x: pos.x,
            z: pos.z,
            yaw: pos.yaw,
            walking: false,
            hasBasket: sh.basket.length > 0,
            checkoutZoneId: co.zoneId,
            laneIndex: lane.laneIndex,
            variantSeed: sh.variantSeed,
          });
          sampledVisitIds.add(sh.visitId);
          sampledForBank += 1;
        }
      }
    }

    for (let qIdx = 0; qIdx < co.queueVisitIds.length && renderSamples.length < maxBudget && sampledForBank < perCheckoutCap; qIdx += 1) {
      const pos = helper.queuePos(qIdx);
      if (!pos) break;
      const vid = co.queueVisitIds[qIdx]!;
      const sh = state.activeShoppers.find((s) => s.visitId === vid);
      if (!sh) continue;
      renderSamples.push({
        visitId: sh.visitId,
        zoneId: co.zoneId,
        phase: 'QUEUED',
        x: pos.x,
        z: pos.z,
        yaw: pos.yaw,
        walking: false,
        hasBasket: sh.basket.length > 0,
        checkoutZoneId: co.zoneId,
        queueIndex: qIdx,
        variantSeed: sh.variantSeed,
      });
      sampledVisitIds.add(sh.visitId);
      sampledForBank += 1;
      renderedQueued += 1;
    }
    renderedQueuedByCheckout.set(co.zoneId, renderedQueued);
  }

  // 严格按「实际渲染的排队人数」回写 overflowCount，保证 3D 可见排队人数 + 队尾溢出 === 实时总排队长度
  for (const coView of checkoutStates) {
    if (!coView.feedOnline || coView.queueLength === null) {
      coView.overflowCount = 0;
      continue;
    }
    const renderedQueued = renderedQueuedByCheckout.get(coView.zoneId) ?? 0;
    coView.overflowCount = Math.max(0, coView.queueLength - renderedQueued);
  }

  // 剩余预算按「真实在场人数比例」分配，确保人越多的拥堵分区在 3D 画面里肉眼可见地越密集、清闲分区保持宽敞
  const onlineRetailByZone = new Map<string, ShopperEntity[]>();
  for (const sh of state.activeShoppers) {
    if (sampledVisitIds.has(sh.visitId)) continue;
    if (sh.phase === 'QUEUED' || sh.phase === 'IN_SERVICE') continue;
    const feed = state.feeds.find((f) => f.scopeId === sh.currentZoneId);
    if (feed && !feed.online) continue;
    let bucket = onlineRetailByZone.get(sh.currentZoneId);
    if (!bucket) {
      bucket = [];
      onlineRetailByZone.set(sh.currentZoneId, bucket);
    }
    bucket.push(sh);
  }
  for (const list of onlineRetailByZone.values()) {
    list.sort((a, b) => stableHash32(a.visitId) - stableHash32(b.visitId));
  }

  const orderedZoneIds = Array.from(onlineRetailByZone.keys()).sort((a, b) => {
    if (options.focusedZoneId && a === options.focusedZoneId) return -1;
    if (options.focusedZoneId && b === options.focusedZoneId) return 1;
    const lenDiff = (onlineRetailByZone.get(b)?.length ?? 0) - (onlineRetailByZone.get(a)?.length ?? 0);
    return lenDiff !== 0 ? lenDiff : a.localeCompare(b);
  });

  // 按真实在场人数（叠加拥堵优先级）分配 3D 采样权重，彻底消除「数据说堵但画面均匀稀疏」的视觉错位
  const zoneDemandWeights = new Map<string, number>();
  let totalDemandWeight = 0;
  for (const zId of orderedZoneIds) {
    const count = onlineRetailByZone.get(zId)?.length ?? 0;
    const cap = ZONE_DEMAND_PROFILES[zId]?.capacityLimit ?? 40;
    const crowdingBoost = count / Math.max(1, cap) >= 0.8 ? 1.28 : 1.0;
    const w = count * crowdingBoost;
    zoneDemandWeights.set(zId, w);
    totalDemandWeight += w;
  }

  const chosenRetail: ShopperEntity[] = [];
  const cursors = new Map<string, number>();
  const retailBudget = Math.max(0, maxBudget - renderSamples.length);

  // Pass 1: 保底展示每个有客流分区的真实顾客（不超过实际人数），其余预算严格按真实人数比例分配
  const minFloor = isHolidayProfile(state.config.profileId) ? 5 : 3;
  for (const zId of orderedZoneIds) {
    if (chosenRetail.length >= retailBudget) break;
    const list = onlineRetailByZone.get(zId)!;
    const share =
      totalDemandWeight > 0
        ? Math.round(((zoneDemandWeights.get(zId) ?? 0) / totalDemandWeight) * retailBudget)
        : list.length;
    const target =
      options.focusedZoneId && zId === options.focusedZoneId
        ? Math.max(share, Math.floor(retailBudget * 0.3))
        : Math.max(Math.min(list.length, minFloor), share);
    const cap = Math.min(list.length, target);
    for (let k = 0; k < cap && chosenRetail.length < retailBudget; k += 1) {
      chosenRetail.push(list[k]!);
    }
    cursors.set(zId, cap);
  }

  // Pass 2: 如有剩余预算，优先补给真实人数最多的拥堵分区，直至全店画面饱和或全部顾客均已渲染
  let progressed = true;
  while (chosenRetail.length < retailBudget && progressed) {
    progressed = false;
    for (const zId of orderedZoneIds) {
      if (chosenRetail.length >= retailBudget) break;
      const list = onlineRetailByZone.get(zId)!;
      const cur = cursors.get(zId) ?? 0;
      if (cur < list.length) {
        chosenRetail.push(list[cur]!);
        cursors.set(zId, cur + 1);
        progressed = true;
      }
    }
  }

  for (const sh of chosenRetail) {
    if (renderSamples.length >= maxBudget) break;
    const zone = zoneById.get(sh.currentZoneId);
    if (!zone) continue;
    const pos = pickSafeZonePosition(sh.visitId, state.simMinute, zone, layout);
    renderSamples.push({
      visitId: sh.visitId,
      zoneId: sh.currentZoneId,
      phase: sh.phase,
      x: pos.x,
      z: pos.z,
      yaw: pos.yaw,
      walking: sh.phase === 'SHOPPING' || sh.phase === 'ENTERING' || sh.phase === 'EXITING',
      hasBasket: sh.basket.length > 0,
      variantSeed: sh.variantSeed,
    });
  }

  // 在场总人数仅汇总在线区域的观测（若有离线区域，则如实标为 null 或仅已知覆盖；此处若有任一流量采集源离线，则 observedInStore 为已知在线区和，但若全部离线则为 null）
  const anyTrafficOnline = state.feeds.some((f) => f.domain !== 'STOCK' && f.online);
  const allTrafficOnline = state.feeds.filter((f) => f.domain !== 'STOCK').every((f) => f.online);
  const observedInStore = !anyTrafficOnline
    ? null
    : allTrafficOnline
      ? state.activeShoppers.length
      : zoneStates.reduce((acc, z) => acc + (z.occupancy ?? 0), 0);

  const dailyKpis: RuntimeDailySummary = {
    dayIndex: state.dayIndex,
    businessDate: state.businessDate,
    weekdayType: clock.weekdayType,
    entrants: state.daily.entrants,
    exited: state.daily.exited,
    inStore: state.activeShoppers.length,
    transactions: state.daily.transactions,
    abandonedCheckouts: state.daily.abandonedCheckouts,
    revenueCents: state.daily.revenueCents,
    basketCents: state.daily.transactions > 0 ? Math.round(state.daily.revenueCents / state.daily.transactions) : null,
    txPerEntrantRatio: state.daily.entrants > 0 ? Number((state.daily.transactions / state.daily.entrants).toFixed(4)) : 0,
    cohortConversion:
      state.daily.exitedTotal > 0 ? Number((state.daily.exitedBuyers / state.daily.exitedTotal).toFixed(4)) : null,
    unmetDemandTotal: state.daily.unmetDemandTotal,
  };

  // 公开异常列表：不泄露尚未开始的自动/脚本隐藏计划（MANUAL 可显示 SCHEDULED，表示已排队待下一 tick 生效）
  const incidents: RuntimeIncidentPublic[] = state.incidents
    .filter((inc) => inc.status !== 'SCHEDULED' || inc.source === 'MANUAL')
    .map((inc) => ({
      incidentId: inc.incidentId,
      type: inc.type,
      targetId: inc.targetId,
      status: inc.status,
      source: inc.source,
      startedAt: inc.startedSimMinute !== null ? simTimeIso(state.config.startAt, inc.startedSimMinute) : null,
      effectEndedAt: inc.effectEndedSimMinute !== null ? simTimeIso(state.config.startAt, inc.effectEndedSimMinute) : null,
      resolvedAt: inc.resolvedSimMinute !== null ? simTimeIso(state.config.startAt, inc.resolvedSimMinute) : null,
      summary: inc.summary,
      ...(inc.skippedReason ? { skippedReason: inc.skippedReason } : {}),
    }));

  const activeTasks: RuntimeTaskView[] = state.tasks
    .slice(-30)
    .map((t) => ({
      taskId: t.taskId,
      kind: t.kind,
      planId: t.planId,
      targetId: t.targetId,
      sku: t.sku,
      quantity: t.quantity,
      staffId: t.staffId,
      sourceZoneId: t.sourceZoneId,
      status: t.status,
      scheduledAt: simTimeIso(state.config.startAt, t.scheduledSimMinute),
      startedAt: t.status === 'SCHEDULED' ? null : simTimeIso(state.config.startAt, t.startSimMinute),
      expectedEndAt: simTimeIso(state.config.startAt, t.expectedEndSimMinute),
      completedAt: t.completedSimMinute !== null ? simTimeIso(state.config.startAt, t.completedSimMinute) : null,
      note: t.note,
    }));

  return {
    schemaVersion: 1,
    synthetic: true,
    ref,
    config: state.config,
    agentPolicy: { ...policy },
    executionMode: state.executionMode,
    speed: state.speed,
    effectiveSpeed: options.effectiveSpeed ?? (state.executionMode === 'RUNNING' ? state.speed : 0),
    dayIndex: state.dayIndex,
    businessDate: state.businessDate,
    weekdayLabel: clock.weekdayLabel,
    minuteOfDay: clock.minuteOfDay,
    phase: state.phase,
    dailyKpis,
    completedDays: state.completedDays,
    hourlySeries: state.hourlyBuckets,
    zoneStates,
    checkoutStates,
    stockReadings,
    stockCoverage: {
      trackedCount: stockReadings.length,
      fixtureTrackedCount: stockReadings.filter((s) => s.key.scope === 'FIXTURE').length,
      zonePoolTrackedCount: stockReadings.filter((s) => s.key.scope === 'ZONE_POOL').length,
      shelfOutCount: stockReadings.filter((s) => s.status === 'SHELF_OUT_BACKROOM_OK').length,
      storeOutCount: stockReadings.filter((s) => s.status === 'STORE_OUT').length,
      unknownCount: stockReadings.filter((s) => s.status === 'UNKNOWN').length,
    },
    alerts: activeAlerts,
    alertEpisodes: [
      ...state.alertEpisodes.filter((ep) => ep.status !== 'RESOLVED'),
      ...state.alertEpisodes.filter((ep) => ep.status === 'RESOLVED').slice(-20),
    ],
    incidents,
    activeTasks,
    actionTrackers: state.actionTrackers.slice(-20),
    recentEvents: state.recentEvents.filter((e) => e.publicVisible).slice(-80),
    feedHealth: state.feeds.map((f) => ({
      scopeId: f.scopeId,
      domain: f.domain,
      online: f.online,
      offlineSince: f.offlineSinceSimMinute !== null ? simTimeIso(state.config.startAt, f.offlineSinceSimMinute) : null,
    })),
    renderSamples,
    renderSampleBudget: {
      observedInStore,
      sampledCount: renderSamples.length,
      maxBudget,
    },
    twinSnapshot,
    signals,
  };
}
