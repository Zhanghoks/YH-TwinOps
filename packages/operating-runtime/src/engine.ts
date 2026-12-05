import {
  DEFAULT_AGENT_RESPONSE_POLICY,
  runtimeCommandSchema,
  stockKeyId,
  type AgentResponsePolicy,
  type AlertEpisode,
  type IncidentType,
  type RunConfig,
  type RuntimeCommand,
  type RuntimeDailySummary,
  type RuntimeEvent,
  type RuntimeIntervention,
  type StockState,
  type StoreLayout,
} from '@yh/contracts';
import {
  HOURLY_ENTRANT_CURVE,
  TEACHING_STAFF_WAGE_CNY_PER_HOUR,
  ZONE_DEMAND_PROFILES,
  getIntradayZoneMultiplier,
  isHolidayProfile,
  isSingleDayLoopProfile,
  orderRouteZonesClockwise,
  preferredCheckoutForZone,
} from './config';
import { createKeyedRng, type KeyedRng } from './rng';
import {
  MAX_ACTIVE_SHOPPERS,
  MAX_RECENT_EVENTS,
  buildInitialState,
  cloneInternalState,
  createEmptyHourlyBuckets,
  createEmptyZoneCounters,
  getShanghaiClockParts,
  simTimeIso,
  verifyConservation,
  type CheckoutZoneRuntime,
  type IncidentEntity,
  type RuntimeCheckpoint,
  type RuntimeInternalState,
  type ShopperEntity,
  type StaffEntity,
  type TaskEntity,
} from './state';

/**
 * YH-TwinOps v3.2 确定性事件驱动营业内核。
 * - 纯函数推进（不依赖 Date.now / Math.random / setTimeout / DOM / FS）
 * - 每 tick = 1 模拟分钟，支持多日跨夜自动循环与守恒校验
 * - 异常只改变因果业务因素，绝不直接改写 KPI
 */

function resolveAgentPolicy(state: RuntimeInternalState): AgentResponsePolicy {
  return state.agentPolicy ?? DEFAULT_AGENT_RESPONSE_POLICY;
}

function getEffectiveReorderPoint(stock: StockState, policy: AgentResponsePolicy): number {
  const isDefaultStockRule =
    !policy.autoResponseEnabled &&
    Math.abs(policy.stockReorderRatio - DEFAULT_AGENT_RESPONSE_POLICY.stockReorderRatio) < 0.001;
  if (isDefaultStockRule) {
    return stock.reorderPoint;
  }
  return Math.max(1, Math.round(stock.targetShelf * policy.stockReorderRatio));
}

function getQueueThresholds(policy: AgentResponsePolicy): { warn: number; crit: number } {
  const warn = policy.checkoutWarnQueue;
  return { warn, crit: Math.max(warn + 5, 15) };
}

function getCrowdingThresholds(policy: AgentResponsePolicy): { warn: number; crit: number } {
  const warn = policy.zoneCrowdingWarnRatio;
  return { warn, crit: Number(Math.min(1.15, warn + 0.2).toFixed(2)) };
}

export interface AdvanceResult {
  state: RuntimeInternalState;
  events: RuntimeEvent[];
}

export interface DispatchResult {
  status: 'ACCEPTED' | 'DUPLICATE' | 'REJECTED';
  reason?: string;
  state: RuntimeInternalState;
  events: RuntimeEvent[];
}

function appendEvent(
  state: RuntimeInternalState,
  batch: RuntimeEvent[],
  type: RuntimeEvent['type'],
  payload: Record<string, unknown>,
  opts: { publicVisible?: boolean; causeEventId?: string; incidentId?: string; commandId?: string } = {},
): RuntimeEvent {
  state.seq += 1;
  const event: RuntimeEvent = {
    schemaVersion: 1,
    eventId: `evt-${state.runId}-${state.seq}`,
    runId: state.runId,
    seq: state.seq,
    at: simTimeIso(state.config.startAt, state.simMinute),
    simMinute: state.simMinute,
    type,
    payload,
    publicVisible: opts.publicVisible ?? true,
    ...(opts.causeEventId ? { causeEventId: opts.causeEventId } : {}),
    ...(opts.incidentId ? { incidentId: opts.incidentId } : {}),
    ...(opts.commandId ? { commandId: opts.commandId } : {}),
    synthetic: true,
  };
  batch.push(event);
  state.recentEvents.push(event);
  if (state.recentEvents.length > MAX_RECENT_EVENTS) {
    state.recentEvents.splice(0, state.recentEvents.length - MAX_RECENT_EVENTS);
  }
  return event;
}

function defaultStockoutTarget(state: RuntimeInternalState): string | undefined {
  const f077Preferred = Object.keys(state.stocks).find(
    (id) => state.stocks[id]?.key.fixtureId === 'F077' && state.stocks[id]?.key.sku === 'YH-DEMO-001',
  );
  if (f077Preferred) return f077Preferred;
  return Object.keys(state.stocks).sort()[0];
}

function defaultCheckoutTarget(state: RuntimeInternalState): string | undefined {
  const north = state.checkouts.find((c) => c.zoneId === 'zone-checkout_n');
  return north?.zoneId ?? state.checkouts[0]?.zoneId;
}

function defaultCrowdingTarget(layout: StoreLayout): string | undefined {
  const produce = layout.zones.find((z) => z.zoneId === 'zone-produce');
  if (produce) return produce.zoneId;
  return layout.zones.find((z) => ZONE_DEMAND_PROFILES[z.zoneId] !== undefined)?.zoneId;
}

function defaultSensorTarget(state: RuntimeInternalState): string | undefined {
  const produceFeed = state.feeds.find((f) => f.scopeId === 'zone-produce');
  return produceFeed?.scopeId ?? state.feeds[0]?.scopeId;
}

/**
 * 为指定营业日规划异常（AUTO_INCIDENTS / SCRIPTED_DEMO），使用独立 incidents PRNG 域。
 */
function scheduleDayIncidents(
  state: RuntimeInternalState,
  layout: StoreLayout,
  dayStartSimMinute: number,
  rng: KeyedRng,
  batch: RuntimeEvent[],
): void {
  const { mode } = state.config;
  if (mode === 'NORMAL') return;

  const checkoutTarget = defaultCheckoutTarget(state);
  const stockTarget = defaultStockoutTarget(state);
  const crowdTarget = defaultCrowdingTarget(layout);
  const sensorTarget = defaultSensorTarget(state);

  const enqueueIncident = (
    type: IncidentType,
    targetId: string | undefined,
    offsetFromMidnightMin: number,
    durationMin: number,
    intensity: number,
    source: 'AUTO' | 'SCRIPTED',
    summary: string,
  ): void => {
    const startClock = getShanghaiClockParts(simTimeIso(state.config.startAt, dayStartSimMinute));
    const scheduledMin = dayStartSimMinute + (offsetFromMidnightMin - startClock.minuteOfDay);
    if (scheduledMin < state.simMinute) return;
    const id = `inc-d${state.dayIndex}-${state.nextIncidentCounter}`;
    state.nextIncidentCounter += 1;

    if (!targetId) {
      const skipped: IncidentEntity = {
        incidentId: id,
        type,
        targetId: 'UNKNOWN',
        status: 'SKIPPED',
        source,
        scheduledStartMin: scheduledMin,
        durationMin,
        intensity,
        startedSimMinute: null,
        effectEndedSimMinute: null,
        resolvedSimMinute: null,
        summary,
        skippedReason: '目标对象在当前布局中不存在',
      };
      state.incidents.push(skipped);
      appendEvent(state, batch, 'IncidentSkipped', { incidentId: id, type, reason: skipped.skippedReason }, { publicVisible: true, incidentId: id });
      return;
    }

    const inc: IncidentEntity = {
      incidentId: id,
      type,
      targetId,
      status: 'SCHEDULED',
      source,
      scheduledStartMin: scheduledMin,
      durationMin,
      intensity,
      startedSimMinute: null,
      effectEndedSimMinute: null,
      resolvedSimMinute: null,
      summary,
    };
    state.incidents.push(inc);
    appendEvent(
      state,
      batch,
      'IncidentScheduled',
      { incidentId: id, type, targetId, scheduledStartMin: scheduledMin, durationMin, source },
      { publicVisible: false, incidentId: id },
    );
  };

  if (mode === 'SCRIPTED_DEMO') {
    // SPEC §7.4 固定教学答辩脚本（第 1 天为主演示日，跨日仍可按同模板复现）
    enqueueIncident('CHECKOUT_SURGE', checkoutTarget, 10 * 60, 28, 2.4, 'SCRIPTED', '教学脚本：北侧收银区午间前集中结账冲击');
    enqueueIncident('SKU_STOCKOUT', stockTarget, 14 * 60, 45, 3.2, 'SCRIPTED', '教学脚本：F077 示意薯片袋需求突增且常规补货延迟');
    enqueueIncident('ZONE_CROWDING', crowdTarget, 17 * 60, 25, 2.5, 'SCRIPTED', '教学脚本：生鲜区晚高峰集中停留');
    enqueueIncident('SENSOR_OFFLINE', sensorTarget, 19 * 60, 20, 1.0, 'SCRIPTED', '教学脚本：生鲜区客流采集源离线演练');
    return;
  }

  if (isHolidayProfile(state.config.profileId)) {
    // 节假日特殊情景：真实感节日三波运营压力（早市大客流收银高峰、午后爆款热销补货压力、晚间家庭聚餐生鲜拥堵）
    enqueueIncident('CHECKOUT_SURGE', checkoutTarget, 10 * 60 + 15, 32, 2.5, 'AUTO', '节假日高峰：上午家庭采买集中结账冲击');
    enqueueIncident('SKU_STOCKOUT', stockTarget, 14 * 60 + 20, 40, 3.1, 'AUTO', '节假日高峰：热销零食礼盒需求激增与补货压力');
    enqueueIncident('ZONE_CROWDING', crowdTarget, 17 * 60 + 30, 30, 2.4, 'AUTO', '节假日高峰：晚间聚餐采买生鲜区客流集中');
    return;
  }

  // AUTO_INCIDENTS: 每天 0-3 个异常（seed 确定性决定；保证包含正常日与异常日，且不靠近闭店清场）
  const countRoll = rng.float(state.dayIndex, 'incidents', 'day-count', 0);
  const count = state.dayIndex === 1 ? 2 : countRoll < 0.2 ? 0 : countRoll < 0.6 ? 1 : countRoll < 0.9 ? 2 : 3;
  const templates: { type: IncidentType; targetId: string | undefined; minOffset: number; maxOffset: number; durationMin: number; intensity: number; summary: string }[] = [
    { type: 'CHECKOUT_SURGE', targetId: checkoutTarget, minOffset: 9 * 60 + 30, maxOffset: 19 * 60 + 30, durationMin: 24, intensity: 2.3, summary: '自动异常：收银高峰客流集中' },
    { type: 'SKU_STOCKOUT', targetId: stockTarget, minOffset: 10 * 60 + 30, maxOffset: 18 * 60 + 30, durationMin: 40, intensity: 3.0, summary: '自动异常：热门试点 SKU 需求突增与补货延迟' },
    { type: 'ZONE_CROWDING', targetId: crowdTarget, minOffset: 11 * 60, maxOffset: 19 * 60, durationMin: 22, intensity: 2.3, summary: '自动异常：生鲜区局部客流集中停留' },
    { type: 'SENSOR_OFFLINE', targetId: sensorTarget, minOffset: 13 * 60, maxOffset: 20 * 60, durationMin: 15, intensity: 1.0, summary: '自动异常：区域客流采集链路短时中断' },
  ];

  const chosenTypes = new Set<IncidentType>();
  for (let i = 0; i < count; i += 1) {
    const candidates = templates.filter((t) => !chosenTypes.has(t.type) && t.targetId !== undefined);
    if (candidates.length === 0) break;
    const pickIdx = rng.int(state.dayIndex, 'incidents', `pick-${i}`, 0, candidates.length - 1, i);
    const picked = candidates[pickIdx]!;
    chosenTypes.add(picked.type);
    const startOffset =
      state.dayIndex === 1 && i === 0
        ? 9 * 60 + 45
        : rng.int(state.dayIndex, 'incidents', `time-${picked.type}`, picked.minOffset, picked.maxOffset, i);
    enqueueIncident(picked.type, picked.targetId, startOffset, picked.durationMin, picked.intensity, 'AUTO', picked.summary);
  }
}

function scheduleOvernightDelivery(state: RuntimeInternalState, dayStartSimMinute: number, batch: RuntimeEvent[]): void {
  const clock = getShanghaiClockParts(simTimeIso(state.config.startAt, dayStartSimMinute));
  const preopenOffset = Math.max(0, state.config.openMinute - 60 - clock.minuteOfDay);
  const arrivalSimMinute = dayStartSimMinute + preopenOffset;
  const items: { stockId: string; qty: number }[] = [];
  for (const stockId of Object.keys(state.stocks).sort()) {
    const stock = state.stocks[stockId]!;
    const meta = state.stockMeta[stockId];
    if (!meta) continue;
    const targetPool = stock.targetShelf * 3;
    const currentPool = stock.shelfAvailable + stock.backroomAvailable + stock.replenishmentInTransit;
    const need = Math.max(0, Math.min(meta.dailyDeliveryQty, targetPool - currentPool));
    if (need > 0) {
      items.push({ stockId, qty: need });
    }
  }
  if (items.length === 0) return;
  const deliveryId = `deliv-d${state.dayIndex}`;
  state.deliveries.push({
    deliveryId,
    dayIndex: state.dayIndex,
    arrivalSimMinute,
    items,
    received: false,
  });
  appendEvent(state, batch, 'DeliveryScheduled', { deliveryId, dayIndex: state.dayIndex, arrivalSimMinute, skuCount: items.length });
}

export function createRuntimeState(layout: StoreLayout, config: RunConfig, runId: string): AdvanceResult {
  const state = buildInitialState(layout, config, runId);
  const batch: RuntimeEvent[] = [];
  const rng = createKeyedRng(config.seed);

  appendEvent(state, batch, 'BusinessDayStarted', {
    dayIndex: state.dayIndex,
    businessDate: state.businessDate,
    phase: state.phase,
  });
  if (state.phase === 'OPEN') {
    appendEvent(state, batch, 'StoreOpened', { dayIndex: state.dayIndex, businessDate: state.businessDate });
  }
  scheduleDayIncidents(state, layout, 0, rng, batch);
  state.revision += 1;
  return { state, events: batch };
}

function activeIncidentsOfType(state: RuntimeInternalState, type: IncidentType): IncidentEntity[] {
  return state.incidents.filter((i) => i.type === type && i.status === 'ACTIVE');
}

function getZoneStockIds(state: RuntimeInternalState, zoneId: string): string[] {
  return Object.keys(state.stocks)
    .filter((id) => state.stocks[id]?.key.zoneId === zoneId)
    .sort();
}

function findAvailableStaff(
  state: RuntimeInternalState,
  qualification: 'checkout' | 'replenish',
  options?: { routineOnly?: boolean },
): StaffEntity | undefined {
  const free = state.staff.filter(
    (s) =>
      s.assignedTaskId === null &&
      s.assignedCheckoutZoneId === null &&
      (qualification === 'checkout' ? s.checkoutQualified : s.replenishQualified) &&
      (!options?.routineOnly || s.role === 'REPLENISHER'),
  );
  if (qualification === 'replenish') {
    return free.find((s) => s.role === 'REPLENISHER') ?? free[0];
  }
  return free.find((s) => s.role === 'CASHIER') ?? free[0];
}

function getCheckoutAvailableFreeLanes(co: CheckoutZoneRuntime): number {
  return co.lanes.filter((l) => l.status === 'CLOSED').length;
}

export function validateIntervention(
  state: RuntimeInternalState,
  intervention: RuntimeIntervention,
): { ok: boolean; reason?: string; extraStaffHours: number; extraCostCny: number | null; effectiveQty?: number } {
  if (intervention.kind === 'KEEP_CURRENT') {
    return { ok: true, extraStaffHours: 0, extraCostCny: 0 };
  }

  if (intervention.kind === 'OPEN_LANE_WITH_STAFF') {
    const co = state.checkouts.find((c) => c.zoneId === intervention.checkoutZoneId);
    if (!co) {
      return { ok: false, reason: `未找到收银区 ${intervention.checkoutZoneId}`, extraStaffHours: 0, extraCostCny: null };
    }
    const freeLanes = getCheckoutAvailableFreeLanes(co);
    if (freeLanes < intervention.extraLanes) {
      return {
        ok: false,
        reason: `${co.name} 仅剩 ${freeLanes} 条空闲通道（共 ${co.totalLanes} 条），无法增开 ${intervention.extraLanes} 条`,
        extraStaffHours: 0,
        extraCostCny: null,
      };
    }
    const freeCashiers = state.staff.filter(
      (s) => s.checkoutQualified && s.assignedCheckoutZoneId === null && s.assignedTaskId === null,
    );
    if (freeCashiers.length < intervention.extraLanes) {
      return {
        ok: false,
        reason: `当前可调配且具备收银资质的空闲员工仅 ${freeCashiers.length} 名，不足以增开 ${intervention.extraLanes} 条通道`,
        extraStaffHours: 0,
        extraCostCny: null,
      };
    }
    const wage = intervention.staffWageCnyPerHour ?? TEACHING_STAFF_WAGE_CNY_PER_HOUR;
    const extraStaffHours = Number(((intervention.extraLanes * intervention.durationMin) / 60).toFixed(2));
    const extraCostCny = Number((extraStaffHours * wage).toFixed(2));
    if (intervention.maxExtraCostCny !== undefined && extraCostCny > intervention.maxExtraCostCny) {
      return {
        ok: false,
        reason: `预计人工成本 ¥${extraCostCny.toFixed(2)} 超出预算上限 ¥${intervention.maxExtraCostCny.toFixed(2)}`,
        extraStaffHours,
        extraCostCny,
      };
    }
    return { ok: true, extraStaffHours, extraCostCny };
  }

  // REPLENISH_SHELF
  const stock = state.stocks[intervention.stockId];
  if (!stock) {
    return { ok: false, reason: `未找到受跟踪库存项 ${intervention.stockId}`, extraStaffHours: 0, extraCostCny: null };
  }
  const stockFeed = state.feeds.find((f) => f.domain === 'STOCK');
  if (stockFeed && !stockFeed.online) {
    return { ok: false, reason: '库存采集源离线（UNKNOWN），禁止在无盘点证据下直接发起补货，请先恢复或盘点', extraStaffHours: 0, extraCostCny: null };
  }
  if (stock.backroomAvailable <= 0) {
    return { ok: false, reason: `${stock.skuName} 后仓可用库存为 0，无法补货（需等待收货到店）`, extraStaffHours: 0, extraCostCny: null };
  }
  const maxShelfRoom = stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : intervention.quantity;
  if (maxShelfRoom <= 0) {
    return { ok: false, reason: `${stock.skuName} 当前货架已达陈列上限（${stock.displayCapacity} 件）`, extraStaffHours: 0, extraCostCny: null };
  }
  const existingTask = state.tasks.find(
    (t) => t.kind === 'REPLENISH' && t.stockId === intervention.stockId && (t.status === 'SCHEDULED' || t.status === 'RUNNING'),
  );
  if (existingTask && !intervention.expedited) {
    return { ok: false, reason: `${stock.skuName} 已有进行中的补货任务（${existingTask.taskId}）`, extraStaffHours: 0, extraCostCny: null };
  }
  const freeReplenishers = state.staff.filter(
    (s) => s.replenishQualified && s.assignedTaskId === null && s.assignedCheckoutZoneId === null,
  );
  if (freeReplenishers.length === 0 && !existingTask) {
    return { ok: false, reason: '当前无空闲且具补货资质的员工可执行补货任务', extraStaffHours: 0, extraCostCny: null };
  }
  const effectiveQty = Math.min(intervention.quantity, stock.backroomAvailable, maxShelfRoom);
  const taskMin = intervention.expedited ? 3 : 6;
  const extraStaffHours = Number((taskMin / 60).toFixed(2));
  const extraCostCny = Number((extraStaffHours * TEACHING_STAFF_WAGE_CNY_PER_HOUR).toFixed(2));
  return { ok: true, extraStaffHours, extraCostCny, effectiveQty };
}

function captureActionMetrics(state: RuntimeInternalState, intervention: RuntimeIntervention) {
  const simAt = simTimeIso(state.config.startAt, state.simMinute);
  if (intervention.kind === 'OPEN_LANE_WITH_STAFF') {
    const co = state.checkouts.find((c) => c.zoneId === intervention.checkoutZoneId);
    const feed = state.feeds.find((f) => f.scopeId === intervention.checkoutZoneId);
    return {
      simAt,
      queueLength: co && (!feed || feed.online) ? co.queueVisitIds.length : null,
      shelfAvailable: null,
      unmetDemandTotal: state.daily.unmetDemandTotal,
    };
  }
  if (intervention.kind === 'REPLENISH_SHELF') {
    const stock = state.stocks[intervention.stockId];
    const stockFeed = state.feeds.find((f) => f.domain === 'STOCK');
    return {
      simAt,
      queueLength: null,
      shelfAvailable: stock && (!stockFeed || stockFeed.online) ? stock.shelfAvailable : null,
      unmetDemandTotal: stock ? stock.unmetDemandTotal : state.daily.unmetDemandTotal,
    };
  }
  return {
    simAt,
    queueLength: null,
    shelfAvailable: null,
    unmetDemandTotal: state.daily.unmetDemandTotal,
  };
}

function applyActionIntervention(
  state: RuntimeInternalState,
  planId: string,
  resultId: string | null,
  approvedBy: string,
  intervention: RuntimeIntervention,
  commandId: string,
  batch: RuntimeEvent[],
): { ok: boolean; reason?: string } {
  if (state.appliedPlanIds.includes(planId)) {
    return { ok: false, reason: `方案 ${planId} 已应用，幂等拦截重复执行` };
  }
  const check = validateIntervention(state, intervention);
  if (!check.ok) {
    appendEvent(
      state,
      batch,
      'ActionRejected',
      { planId, reason: check.reason ?? '校验失败', intervention },
      { commandId },
    );
    return { ok: false, reason: check.reason };
  }

  state.appliedPlanIds.push(planId);
  const simAt = simTimeIso(state.config.startAt, state.simMinute);
  const baselineMetrics = captureActionMetrics(state, intervention);

  appendEvent(state, batch, 'ActionApproved', { planId, resultId, approvedBy, intervention }, { commandId });

  if (intervention.kind === 'KEEP_CURRENT') {
    state.actionTrackers.push({
      planId,
      resultId,
      label: intervention.label,
      intervention,
      approvedAt: simAt,
      approvedBy,
      executionStatus: 'COMPLETED',
      baselineMetrics,
      followUpMetrics: {},
      note: '保持现状方案已确认记录',
    });
    appendEvent(state, batch, 'ActionCompleted', { planId }, { commandId });
    return { ok: true };
  }

  if (intervention.kind === 'OPEN_LANE_WITH_STAFF') {
    const co = state.checkouts.find((c) => c.zoneId === intervention.checkoutZoneId)!;
    const assignedStaff: StaffEntity[] = [];
    for (let k = 0; k < intervention.extraLanes; k += 1) {
      const staffMember = findAvailableStaff(state, 'checkout');
      if (!staffMember) break;
      const taskId = `task-${state.nextTaskCounter}`;
      state.nextTaskCounter += 1;
      staffMember.assignedTaskId = taskId;
      assignedStaff.push(staffMember);

      const task: TaskEntity = {
        taskId,
        kind: 'CHECKOUT_SUPPORT',
        planId,
        targetId: co.zoneId,
        stockId: null,
        sku: null,
        quantity: 1,
        reservedQty: 0,
        staffId: staffMember.staffId,
        sourceZoneId: staffMember.homeZoneId,
        status: 'SCHEDULED',
        scheduledSimMinute: state.simMinute,
        startSimMinute: state.simMinute + 1,
        expectedEndSimMinute: state.simMinute + 1 + intervention.durationMin,
        completedSimMinute: null,
        extraLanes: 1,
        leaseDurationMin: intervention.durationMin,
        note: `调配 ${staffMember.staffId} 增开 ${co.name} 通道（租约 ${intervention.durationMin} 分钟）`,
      };
      state.tasks.push(task);
      appendEvent(
        state,
        batch,
        'TaskScheduled',
        { taskId, planId, kind: task.kind, targetId: co.zoneId, staffId: staffMember.staffId, startSimMinute: task.startSimMinute },
        { commandId },
      );
    }

    state.actionTrackers.push({
      planId,
      resultId,
      label: intervention.label,
      intervention,
      approvedAt: simAt,
      approvedBy,
      executionStatus: 'SCHEDULED',
      baselineMetrics,
      followUpMetrics: {},
      note: `已指派 ${assignedStaff.map((s) => s.staffId).join(', ')} 支援 ${co.name}，1 分钟准备后开台`,
    });
    appendEvent(
      state,
      batch,
      'ActionScheduled',
      { planId, targetId: co.zoneId, extraLanes: assignedStaff.length, durationMin: intervention.durationMin },
      { commandId },
    );
    return { ok: true };
  }

  // REPLENISH_SHELF
  const stock = state.stocks[intervention.stockId]!;
  const qty = check.effectiveQty ?? Math.min(intervention.quantity, stock.backroomAvailable);

  // 如果已有同一 SKU 常规任务在运行且本次是加急补货，先安全取消原任务并返还预留，再发起加急任务
  const existingTask = state.tasks.find(
    (t) => t.kind === 'REPLENISH' && t.stockId === intervention.stockId && (t.status === 'SCHEDULED' || t.status === 'RUNNING'),
  );
  if (existingTask && intervention.expedited) {
    stock.replenishmentInTransit -= existingTask.reservedQty;
    stock.backroomAvailable += existingTask.reservedQty;
    existingTask.reservedQty = 0;
    existingTask.status = 'CANCELLED';
    existingTask.completedSimMinute = state.simMinute;
    const prevStaff = state.staff.find((s) => s.staffId === existingTask.staffId);
    if (prevStaff && prevStaff.assignedTaskId === existingTask.taskId) {
      prevStaff.assignedTaskId = null;
    }
  }

  const staffMember = findAvailableStaff(state, 'replenish');
  if (!staffMember) {
    appendEvent(state, batch, 'ActionRejected', { planId, reason: '无空闲补货员工' }, { commandId });
    return { ok: false, reason: '无空闲补货员工' };
  }

  const maxRoom = stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : qty;
  const reserveQty = Math.min(qty, stock.backroomAvailable, maxRoom);
  if (reserveQty <= 0) {
    return { ok: false, reason: '后仓库存或货架余量不足' };
  }

  // 立即预留后仓库存到在途（严格守恒）
  stock.backroomAvailable -= reserveQty;
  stock.replenishmentInTransit += reserveQty;

  const taskId = `task-${state.nextTaskCounter}`;
  state.nextTaskCounter += 1;
  staffMember.assignedTaskId = taskId;
  const durationMin = intervention.expedited ? 3 : 6;
  const task: TaskEntity = {
    taskId,
    kind: 'REPLENISH',
    planId,
    targetId: stock.key.fixtureId ?? stock.key.zoneId,
    stockId: intervention.stockId,
    sku: stock.key.sku,
    quantity: reserveQty,
    reservedQty: reserveQty,
    staffId: staffMember.staffId,
    sourceZoneId: staffMember.homeZoneId,
    status: 'RUNNING',
    scheduledSimMinute: state.simMinute,
    startSimMinute: state.simMinute,
    expectedEndSimMinute: state.simMinute + durationMin,
    completedSimMinute: null,
    extraLanes: 0,
    leaseDurationMin: null,
    note: `${intervention.expedited ? '加急' : '常规'}补货 ${stock.skuName} ${reserveQty}${stock.unit}（后仓→在途→货架，预计 ${durationMin} 分钟）`,
  };
  state.tasks.push(task);

  appendEvent(
    state,
    batch,
    'ReplenishmentRequested',
    { taskId, planId, stockId: intervention.stockId, sku: stock.key.sku, quantity: reserveQty, expedited: intervention.expedited },
    { commandId },
  );
  appendEvent(
    state,
    batch,
    'ReplenishmentStarted',
    { taskId, planId, stockId: intervention.stockId, sku: stock.key.sku, quantity: reserveQty, staffId: staffMember.staffId },
    { commandId },
  );
  appendEvent(state, batch, 'ActionApplied', { planId, taskId, stockId: intervention.stockId, quantity: reserveQty }, { commandId });

  state.actionTrackers.push({
    planId,
    resultId,
    label: intervention.label,
    intervention,
    approvedAt: simAt,
    approvedBy,
    executionStatus: 'RUNNING',
    baselineMetrics,
    followUpMetrics: {},
    note: task.note,
  });
  return { ok: true };
}

function advanceSingleTick(state: RuntimeInternalState, layout: StoreLayout, rng: KeyedRng, batch: RuntimeEvent[]): void {
  state.simMinute += 1;
  const simAt = simTimeIso(state.config.startAt, state.simMinute);
  const clock = getShanghaiClockParts(simAt);

  // 1. 日界线切换（00:00 跨日）
  if (clock.businessDate !== state.businessDate) {
    state.dayIndex += 1;
    state.businessDate = clock.businessDate;
    state.daily = {
      entrants: 0,
      exited: 0,
      transactions: 0,
      abandonedCheckouts: 0,
      revenueCents: 0,
      unmetDemandTotal: 0,
      exitedBuyers: 0,
      exitedTotal: 0,
    };
    state.hourlyBuckets = createEmptyHourlyBuckets(state.config.openMinute, state.config.closeMinute);
    state.zoneCounters = createEmptyZoneCounters(layout);
    for (const co of state.checkouts) {
      co.transactionsToday = 0;
      co.abandonedToday = 0;
    }
    appendEvent(state, batch, 'BusinessDayStarted', {
      dayIndex: state.dayIndex,
      businessDate: state.businessDate,
      weekdayLabel: clock.weekdayLabel,
    });
    scheduleOvernightDelivery(state, state.simMinute, batch);
    scheduleDayIncidents(state, layout, state.simMinute, rng, batch);
  }

  // 2. 营业阶段转换
  if (state.phase === 'CLOSED' && clock.minuteOfDay >= state.config.openMinute - 60 && clock.minuteOfDay < state.config.openMinute) {
    state.phase = 'PREOPEN';
  }
  if ((state.phase === 'PREOPEN' || state.phase === 'CLOSED') && clock.minuteOfDay >= state.config.openMinute && clock.minuteOfDay < state.config.closeMinute) {
    state.phase = 'OPEN';
    appendEvent(state, batch, 'StoreOpened', { dayIndex: state.dayIndex, businessDate: state.businessDate });
  }
  if (state.phase === 'OPEN' && clock.minuteOfDay >= state.config.closeMinute) {
    state.phase = 'DRAINING';
    appendEvent(state, batch, 'StoreClosing', {
      dayIndex: state.dayIndex,
      businessDate: state.businessDate,
      remainingShoppers: state.activeShoppers.length,
    });
  }

  // 3. 计划收货到店（PREOPEN / 定时收货，唯一合法增加 receivedTotal 的路径）
  for (const delivery of state.deliveries) {
    if (!delivery.received && state.simMinute >= delivery.arrivalSimMinute) {
      delivery.received = true;
      let totalReceived = 0;
      for (const item of delivery.items) {
        const stock = state.stocks[item.stockId];
        if (!stock) continue;
        stock.receivedTotal += item.qty;
        // 优先补到货架目标（受 displayCapacity 约束），其余进入后仓
        const shelfRoom = stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : stock.targetShelf;
        const toShelf = Math.min(item.qty, Math.max(0, stock.targetShelf - stock.shelfAvailable), shelfRoom);
        const toBackroom = item.qty - toShelf;
        stock.shelfAvailable += toShelf;
        stock.backroomAvailable += toBackroom;
        totalReceived += item.qty;
      }
      appendEvent(state, batch, 'DeliveryReceived', {
        deliveryId: delivery.deliveryId,
        dayIndex: delivery.dayIndex,
        totalReceivedQty: totalReceived,
        skuCount: delivery.items.length,
      });
    }
  }

  // 4. 异常生命周期推进（仅作用于外生因果因素）
  const activeCount = () => state.incidents.filter((i) => i.status === 'ACTIVE').length;
  for (const inc of state.incidents) {
    if (inc.status === 'SCHEDULED' && state.simMinute >= inc.scheduledStartMin) {
      const cooldownKey = `${inc.type}|${inc.targetId}`;
      const cooldownUntil = state.incidentCooldowns[cooldownKey] ?? -1;
      const isTooLateForCustomerIncident =
        inc.type !== 'SENSOR_OFFLINE' &&
        (state.phase !== 'OPEN' || clock.minuteOfDay >= state.config.closeMinute - 20);

      if (inc.source !== 'MANUAL' && (activeCount() >= 2 || state.simMinute < cooldownUntil || isTooLateForCustomerIncident)) {
        inc.status = 'SKIPPED';
        inc.skippedReason = isTooLateForCustomerIncident
          ? '临近闭店或非营业阶段，跳过顾客类异常'
          : activeCount() >= 2
            ? '并发异常已达上限（2）'
            : '同类同目标仍处于 60 分钟冷却期';
        appendEvent(
          state,
          batch,
          'IncidentSkipped',
          { incidentId: inc.incidentId, type: inc.type, targetId: inc.targetId, reason: inc.skippedReason },
          { incidentId: inc.incidentId },
        );
        continue;
      }

      inc.status = 'ACTIVE';
      inc.startedSimMinute = state.simMinute;
      state.incidentCooldowns[cooldownKey] = state.simMinute + inc.durationMin + 60;
      appendEvent(
        state,
        batch,
        'IncidentStarted',
        { incidentId: inc.incidentId, type: inc.type, targetId: inc.targetId, source: inc.source, summary: inc.summary },
        { incidentId: inc.incidentId },
      );

      if (inc.type === 'SENSOR_OFFLINE') {
        const feed = state.feeds.find((f) => f.scopeId === inc.targetId);
        if (feed && feed.online) {
          feed.online = false;
          feed.offlineSinceSimMinute = state.simMinute;
          appendEvent(state, batch, 'FeedOffline', { scopeId: feed.scopeId, domain: feed.domain }, { incidentId: inc.incidentId });
        }
      }
    } else if (inc.status === 'ACTIVE' && inc.startedSimMinute !== null && state.simMinute >= inc.startedSimMinute + inc.durationMin) {
      inc.status = 'EFFECT_ENDED';
      inc.effectEndedSimMinute = state.simMinute;
      appendEvent(
        state,
        batch,
        'IncidentEffectEnded',
        { incidentId: inc.incidentId, type: inc.type, targetId: inc.targetId },
        { incidentId: inc.incidentId },
      );
      if (inc.type === 'SENSOR_OFFLINE') {
        const feed = state.feeds.find((f) => f.scopeId === inc.targetId);
        if (feed && !feed.online) {
          feed.online = true;
          feed.offlineSinceSimMinute = null;
          feed.lastObservedSimMinute = state.simMinute;
          appendEvent(state, batch, 'FeedRestored', { scopeId: feed.scopeId, domain: feed.domain }, { incidentId: inc.incidentId });
        }
      }
    }
  }

  // 5. 推进已排期的员工任务（收银通道支援开台 + 补货任务完成）
  for (const task of state.tasks) {
    if (task.kind === 'CHECKOUT_SUPPORT' && task.status === 'SCHEDULED' && state.simMinute >= task.startSimMinute) {
      const co = state.checkouts.find((c) => c.zoneId === task.targetId);
      const staffMember = state.staff.find((s) => s.staffId === task.staffId);
      const freeLane = co?.lanes.find((l) => l.status === 'CLOSED');
      if (co && staffMember && freeLane) {
        freeLane.status = 'OPEN';
        freeLane.staffId = staffMember.staffId;
        freeLane.leaseUntilSimMinute = task.expectedEndSimMinute;
        freeLane.leasePlanId = task.planId;
        staffMember.assignedCheckoutZoneId = co.zoneId;
        staffMember.assignedLaneIndex = freeLane.laneIndex;
        task.status = 'RUNNING';
        appendEvent(state, batch, 'LaneOpened', {
          zoneId: co.zoneId,
          laneIndex: freeLane.laneIndex,
          staffId: staffMember.staffId,
          planId: task.planId,
          leaseUntilSimMinute: freeLane.leaseUntilSimMinute,
        });
        if (task.planId) {
          const tracker = state.actionTrackers.find((a) => a.planId === task.planId);
          if (tracker && tracker.executionStatus === 'SCHEDULED') {
            tracker.executionStatus = 'RUNNING';
            appendEvent(state, batch, 'ActionApplied', { planId: task.planId, zoneId: co.zoneId, laneIndex: freeLane.laneIndex });
          }
        }
      } else {
        task.status = 'FAILED';
        task.completedSimMinute = state.simMinute;
        if (staffMember && staffMember.assignedTaskId === task.taskId) staffMember.assignedTaskId = null;
        appendEvent(state, batch, 'TaskFailed', { taskId: task.taskId, planId: task.planId, reason: '执行时刻已无可用空闲通道' });
        if (task.planId) {
          const tracker = state.actionTrackers.find((a) => a.planId === task.planId);
          if (tracker) tracker.executionStatus = 'FAILED';
        }
      }
    } else if (task.kind === 'REPLENISH' && task.status === 'RUNNING' && state.simMinute >= task.expectedEndSimMinute) {
      const stock = task.stockId ? state.stocks[task.stockId] : undefined;
      const staffMember = state.staff.find((s) => s.staffId === task.staffId);
      if (stock) {
        const inTransit = task.reservedQty;
        const shelfRoom = stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : inTransit;
        const placed = Math.min(inTransit, shelfRoom);
        const returnedToBackroom = inTransit - placed;
        stock.replenishmentInTransit -= inTransit;
        stock.shelfAvailable += placed;
        stock.backroomAvailable += returnedToBackroom;
        task.reservedQty = 0;
        task.status = 'COMPLETED';
        task.completedSimMinute = state.simMinute;
        if (staffMember && staffMember.assignedTaskId === task.taskId) {
          staffMember.assignedTaskId = null;
        }
        appendEvent(state, batch, 'ReplenishmentCompleted', {
          taskId: task.taskId,
          planId: task.planId,
          stockId: task.stockId,
          sku: stock.key.sku,
          placedQty: placed,
          returnedToBackroom,
          shelfAfter: stock.shelfAvailable,
        });
        appendEvent(state, batch, 'TaskCompleted', { taskId: task.taskId, planId: task.planId, kind: task.kind });
        if (task.planId) {
          const tracker = state.actionTrackers.find((a) => a.planId === task.planId);
          if (tracker) {
            tracker.executionStatus = 'COMPLETED';
            tracker.note = `已上架 ${placed}${stock.unit}（货架现存 ${stock.shelfAvailable}${stock.unit}）`;
          }
          appendEvent(state, batch, 'ActionCompleted', { planId: task.planId, placedQty: placed });
        }
      }
    }
  }

  // 6. 收银租约到期检查（到期转为 DRAINING，服务完当前顾客后关闭并归还员工）
  for (const co of state.checkouts) {
    for (const lane of co.lanes) {
      if (lane.status === 'OPEN' && lane.leaseUntilSimMinute !== null && state.simMinute >= lane.leaseUntilSimMinute) {
        lane.status = 'DRAINING';
      }
      if (lane.status === 'DRAINING' && lane.servingVisitId === null) {
        const releasedStaffId = lane.staffId;
        const planId = lane.leasePlanId;
        lane.status = 'CLOSED';
        lane.staffId = null;
        lane.leaseUntilSimMinute = null;
        lane.leasePlanId = null;
        if (releasedStaffId) {
          const staffMember = state.staff.find((s) => s.staffId === releasedStaffId);
          if (staffMember) {
            staffMember.assignedCheckoutZoneId = null;
            staffMember.assignedLaneIndex = null;
            const task = state.tasks.find((t) => t.taskId === staffMember.assignedTaskId);
            if (task) {
              task.status = 'COMPLETED';
              task.completedSimMinute = state.simMinute;
              appendEvent(state, batch, 'TaskCompleted', { taskId: task.taskId, planId: task.planId, kind: task.kind });
            }
            staffMember.assignedTaskId = null;
          }
        }
        appendEvent(state, batch, 'LaneClosed', { zoneId: co.zoneId, laneIndex: lane.laneIndex, staffId: releasedStaffId, planId });
        if (planId) {
          const remaining = state.tasks.some((t) => t.planId === planId && (t.status === 'SCHEDULED' || t.status === 'RUNNING'));
          if (!remaining) {
            const tracker = state.actionTrackers.find((a) => a.planId === planId);
            if (tracker && tracker.executionStatus === 'RUNNING') {
              tracker.executionStatus = 'COMPLETED';
              appendEvent(state, batch, 'ActionCompleted', { planId });
            }
          }
        }
      }
    }
  }

  // 7. 营业阶段新顾客入店（OPEN 阶段按分时曲线 + keyed Poisson 生成）
  const activeSurgeIncidents = activeIncidentsOfType(state, 'CHECKOUT_SURGE');
  const activeCrowdIncidents = activeIncidentsOfType(state, 'ZONE_CROWDING');
  const activeStockoutIncidents = activeIncidentsOfType(state, 'SKU_STOCKOUT');
  const retailZoneIds = layout.zones
    .filter((z) => ZONE_DEMAND_PROFILES[z.zoneId] !== undefined)
    .map((z) => z.zoneId);
  const entranceZoneId = layout.zones.find((z) => z.zoneType === 'ENTRANCE')?.zoneId ?? retailZoneIds[0] ?? 'zone-produce';

  if (state.phase === 'OPEN' && retailZoneIds.length > 0) {
    const isSingleDay = isSingleDayLoopProfile(state.config.profileId);
    const isHoliday = isHolidayProfile(state.config.profileId);
    const curve = isHoliday
      ? HOURLY_ENTRANT_CURVE.holiday
      : isSingleDay
        ? HOURLY_ENTRANT_CURVE.dayloopNormal
        : HOURLY_ENTRANT_CURVE[clock.weekdayType];
    const hourIdx = Math.max(0, Math.min(curve.length - 1, clock.hour - Math.floor(state.config.openMinute / 60)));
    const basePerHour = curve[hourIdx] ?? 180;
    // 若有收银高峰异常激活，增加真实进店客流（所有额外顾客同样走完整进店→选购→排队流程）
    const surgeBoost = activeSurgeIncidents.reduce((acc, inc) => acc + Math.max(0, inc.intensity - 1) * 1.15, 0);
    const lambdaPerMin = (basePerHour / 60) * (1 + surgeBoost);
    const rawEntrants = rng.poisson(state.dayIndex, 'arrivals', `m:${clock.minuteOfDay}`, lambdaPerMin, 0);
    const allowedEntrants = Math.max(0, Math.min(rawEntrants, MAX_ACTIVE_SHOPPERS - state.activeShoppers.length));
    if (allowedEntrants < rawEntrants) {
      state.capacityThrottleCount += rawEntrants - allowedEntrants;
    }

    const currentBucket = state.hourlyBuckets.find((b) => b.hour === clock.hour);

    for (let i = 0; i < allowedEntrants; i += 1) {
      const visitNum = state.nextVisitCounter;
      state.nextVisitCounter += 1;
      const visitId = `v-d${state.dayIndex}-${visitNum}`;

      // 为该顾客生成购物区域序列（常规单日大卖场 4-5 个区，节假日家庭集中采买 5-6 个区；收银冲击中允许快速购物单）
      const stopCount = activeSurgeIncidents.length > 0 && rng.float(state.dayIndex, 'routing', visitId, 0) < 0.45
        ? 1
        : isHoliday
          ? rng.int(state.dayIndex, 'routing', visitId, 5, 6, 1)
          : isSingleDay
            ? rng.int(state.dayIndex, 'routing', visitId, 4, 5, 1)
            : rng.int(state.dayIndex, 'routing', visitId, 1, 3, 1);

      const route: string[] = [];
      for (let s = 0; s < stopCount; s += 1) {
        const pickedZone = rng.pickWeighted(
          state.dayIndex,
          'routing',
          visitId,
          retailZoneIds,
          (zId) => {
            let w = ZONE_DEMAND_PROFILES[zId]?.visitWeight ?? 5;
            if (isSingleDay) {
              w *= getIntradayZoneMultiplier(zId, clock.hour, isHoliday);
            }
            for (const cInc of activeCrowdIncidents) {
              if (cInc.targetId === zId) w *= 1 + cInc.intensity * 2.2;
            }
            for (const sInc of activeStockoutIncidents) {
              if (state.stocks[sInc.targetId]?.key.zoneId === zId) w *= 1.8;
            }
            return route.includes(zId) ? w * 0.2 : w;
          },
          s + 2,
        );
        if (pickedZone && !route.includes(pickedZone)) {
          route.push(pickedZone);
        }
      }
      if (route.length === 0) route.push(retailZoneIds[0]!);
      // 单日循环遵循真实卖场顺时针逛店动线（85% 顺时针入口→生鲜→北侧→中央→东侧→收银，15% 快捷逆序）
      if (isSingleDay && route.length > 1) {
        const reverseLoop = rng.float(state.dayIndex, 'routing', visitId, 18) < 0.15;
        const ordered = orderRouteZonesClockwise(route, reverseLoop);
        route.splice(0, route.length, ...ordered);
      }

      // 根据路径生成购物意图（受 keyed baskets PRNG 控制）
      const plannedPicks: { stockId: string; zoneId: string; qty: number }[] = [];
      const buyProb = isHoliday ? 0.91 : 0.84;
      for (let rIdx = 0; rIdx < route.length; rIdx += 1) {
        const zId = route[rIdx]!;
        const zoneStockIds = getZoneStockIds(state, zId);
        if (zoneStockIds.length === 0) continue;
        const wantsBuy = rng.float(state.dayIndex, 'baskets', visitId, rIdx * 10) < buyProb;
        if (!wantsBuy) continue;
        const pickCount = rng.int(state.dayIndex, 'baskets', visitId, 1, Math.min(isHoliday ? 3 : 2, zoneStockIds.length), rIdx * 10 + 1);
        for (let p = 0; p < pickCount; p += 1) {
          const chosenStockId = rng.pickWeighted(
            state.dayIndex,
            'baskets',
            visitId,
            zoneStockIds,
            (sId) => {
              let w = state.stockMeta[sId]?.pickWeight ?? 10;
              for (const sInc of activeStockoutIncidents) {
                if (sInc.targetId === sId) w *= 1 + sInc.intensity * 3.5;
              }
              return w;
            },
            rIdx * 10 + 2 + p,
          );
          if (!chosenStockId) continue;
          const isStockoutTarget = activeStockoutIncidents.some((sInc) => sInc.targetId === chosenStockId);
          const qty = isStockoutTarget
            ? rng.int(state.dayIndex, 'baskets', visitId, 2, 4, rIdx * 10 + 5 + p)
            : isHoliday
              ? rng.int(state.dayIndex, 'baskets', visitId, 1, 3, rIdx * 10 + 5 + p)
              : rng.int(state.dayIndex, 'baskets', visitId, 1, 2, rIdx * 10 + 5 + p);
          plannedPicks.push({ stockId: chosenStockId, zoneId: zId, qty });
        }
      }

      const firstZone = route[0]!;
      const baseDwell = ZONE_DEMAND_PROFILES[firstZone]?.dwellMin ?? 4;
      const crowdInc = activeCrowdIncidents.find((c) => c.targetId === firstZone);
      const profileDwellMult = isHoliday ? 1.85 : isSingleDay ? 1.7 : 1;
      const dwellMin = Math.max(
        1,
        Math.round(
          (activeSurgeIncidents.length > 0 ? Math.min(2, baseDwell) : baseDwell) *
            profileDwellMult *
            (crowdInc ? 1 + crowdInc.intensity * 1.1 : 1) *
            (0.7 + rng.float(state.dayIndex, 'routing', visitId, 20) * 0.6),
        ),
      );

      const shopper: ShopperEntity = {
        visitId,
        enteredSimMinute: state.simMinute,
        phase: 'SHOPPING',
        currentZoneId: firstZone,
        routeZoneIds: route.slice(1),
        dwellRemainingMin: dwellMin,
        plannedPicks,
        basket: [],
        checkoutZoneId: null,
        queuedAtSimMinute: null,
        patienceMin: rng.int(
          state.dayIndex,
          'service',
          visitId,
          isHoliday ? 34 : isSingleDay ? 26 : 22,
          isHoliday ? 54 : isSingleDay ? 42 : 36,
          0,
        ),
        assignedLaneIndex: null,
        serviceEndSimMinute: null,
        variantSeed: rng.int(state.dayIndex, 'routing', visitId, 1, 999999, 99),
        bought: false,
      };
      state.activeShoppers.push(shopper);
      state.totalEntrantsEver += 1;
      state.daily.entrants += 1;
      if (currentBucket) currentBucket.entrants += 1;

      const zCtr = state.zoneCounters[firstZone];
      if (zCtr) {
        zCtr.entriesToday += 1;
        zCtr.recentEntries.push({ simMinute: state.simMinute, count: 1 });
        zCtr.dwellSumMin += dwellMin;
        zCtr.dwellCount += 1;
      }

      appendEvent(
        state,
        batch,
        'ShopperEntered',
        { visitId, entranceZoneId, initialZoneId: firstZone },
        { publicVisible: false },
      );
    }
  }

  // 8. 推进在场购物者的浏览、取货与进入收银队列
  const activeShoppersCopy = [...state.activeShoppers];
  for (const shopper of activeShoppersCopy) {
    if (shopper.phase === 'SHOPPING') {
      // 清场阶段缩短浏览停留，促使其尽快结账或离店
      shopper.dwellRemainingMin -= state.phase === 'DRAINING' ? 2 : 1;
      if (shopper.dwellRemainingMin <= 0) {
        // 执行本区取货
        const picksHere = shopper.plannedPicks.filter((p) => p.zoneId === shopper.currentZoneId);
        shopper.plannedPicks = shopper.plannedPicks.filter((p) => p.zoneId !== shopper.currentZoneId);
        for (const pick of picksHere) {
          const stock = state.stocks[pick.stockId];
          if (!stock) continue;
          appendEvent(
            state,
            batch,
            'ItemRequested',
            { visitId: shopper.visitId, stockId: pick.stockId, sku: stock.key.sku, qty: pick.qty, zoneId: pick.zoneId },
            { publicVisible: false },
          );
          const taken = Math.min(pick.qty, stock.shelfAvailable);
          if (taken > 0) {
            stock.shelfAvailable -= taken;
            stock.reservedInBasket += taken;
            const existing = shopper.basket.find((b) => b.stockId === pick.stockId);
            if (existing) {
              existing.qty += taken;
            } else {
              shopper.basket.push({
                stockId: pick.stockId,
                sku: stock.key.sku,
                zoneId: stock.key.zoneId,
                qty: taken,
                unitPriceCents: stock.unitPriceCents,
              });
            }
            appendEvent(
              state,
              batch,
              'ItemPicked',
              { visitId: shopper.visitId, stockId: pick.stockId, sku: stock.key.sku, qty: taken, zoneId: pick.zoneId },
              { publicVisible: false },
            );
          }
          const shortfall = pick.qty - taken;
          if (shortfall > 0) {
            stock.unmetDemandTotal += shortfall;
            state.daily.unmetDemandTotal += shortfall;
            state.unmetLog.push({ simMinute: state.simMinute, stockId: pick.stockId, qty: shortfall });
            appendEvent(
              state,
              batch,
              'DemandUnfulfilled',
              {
                visitId: shopper.visitId,
                stockId: pick.stockId,
                sku: stock.key.sku,
                fixtureId: stock.key.fixtureId ?? null,
                zoneId: stock.key.zoneId,
                shortfall,
                backroomAvailable: stock.backroomAvailable,
              },
              { publicVisible: true },
            );
          }
        }

        // 下一分区或转收银/离店
        const nextZone = state.phase === 'DRAINING' ? undefined : shopper.routeZoneIds.shift();
        if (nextZone) {
          const prevZone = shopper.currentZoneId;
          shopper.currentZoneId = nextZone;
          const baseDwell = ZONE_DEMAND_PROFILES[nextZone]?.dwellMin ?? 4;
          const crowdInc = activeCrowdIncidents.find((c) => c.targetId === nextZone);
          const nextDwellMult = isHolidayProfile(state.config.profileId)
            ? 1.8
            : isSingleDayLoopProfile(state.config.profileId)
              ? 1.65
              : 1;
          const nextDwell = Math.max(
            1,
            Math.round(baseDwell * nextDwellMult * (crowdInc ? 1 + crowdInc.intensity * 1.15 : 1)),
          );
          shopper.dwellRemainingMin = nextDwell;
          const zCtr = state.zoneCounters[nextZone];
          if (zCtr) {
            zCtr.entriesToday += 1;
            zCtr.recentEntries.push({ simMinute: state.simMinute, count: 1 });
            zCtr.dwellSumMin += nextDwell;
            zCtr.dwellCount += 1;
          }
          appendEvent(
            state,
            batch,
            'ShopperMovedZone',
            { visitId: shopper.visitId, fromZoneId: prevZone, toZoneId: nextZone },
            { publicVisible: false },
          );
        } else if (shopper.basket.length > 0 && state.checkouts.length > 0) {
          const singleDayBalance = isSingleDayLoopProfile(state.config.profileId);
          const preferredZoneId = preferredCheckoutForZone(shopper.currentZoneId);
          const targetCo = rng.pickWeighted(
            state.dayIndex,
            'routing',
            shopper.visitId,
            state.checkouts,
            (co) => {
              let w = co.shareWeight;
              if (singleDayBalance) {
                const openLanes = Math.max(1, co.lanes.filter((l) => l.status === 'OPEN').length);
                const queuePerLane = co.queueVisitIds.length / openLanes;
                const proximityBoost = co.zoneId === preferredZoneId ? 1.55 : 1.0;
                w = ((openLanes * 22 + co.shareWeight * 0.25) * proximityBoost) / (1 + queuePerLane * 1.15);
              }
              for (const sInc of activeSurgeIncidents) {
                if (sInc.targetId === co.zoneId) {
                  w *= singleDayBalance ? 1 + Math.min(1.25, sInc.intensity * 0.42) : 1 + sInc.intensity * 3.8;
                }
              }
              return Math.max(1, w);
            },
            50,
          ) ?? state.checkouts[0]!;
          shopper.phase = 'QUEUED';
          shopper.currentZoneId = targetCo.zoneId;
          shopper.checkoutZoneId = targetCo.zoneId;
          shopper.queuedAtSimMinute = state.simMinute;
          targetCo.queueVisitIds.push(shopper.visitId);
          targetCo.recentArrivals.push({ simMinute: state.simMinute, count: 1 });
          appendEvent(
            state,
            batch,
            'CheckoutQueued',
            { visitId: shopper.visitId, checkoutZoneId: targetCo.zoneId, queueLengthAfter: targetCo.queueVisitIds.length },
            { publicVisible: false },
          );
        } else {
          shopper.phase = 'EXITING';
        }
      }
    }
  }

  // 9. 收银服务完成、排队放弃、空闲通道从 FIFO 接单
  const currentBucket = state.hourlyBuckets.find((b) => b.hour === clock.hour) ?? state.hourlyBuckets[state.hourlyBuckets.length - 1];

  for (const co of state.checkouts) {
    // 9a. 已完成服务
    for (const lane of co.lanes) {
      if (lane.servingVisitId !== null && lane.serviceEndSimMinute !== null && state.simMinute >= lane.serviceEndSimMinute) {
        const shopper = state.activeShoppers.find((s) => s.visitId === lane.servingVisitId);
        lane.servingVisitId = null;
        lane.serviceEndSimMinute = null;
        if (shopper) {
          let totalCents = 0;
          const lineItems = shopper.basket.map((item) => {
            const stock = state.stocks[item.stockId];
            if (stock) {
              stock.reservedInBasket -= item.qty;
              stock.soldTotal += item.qty;
            }
            const lineCents = item.qty * item.unitPriceCents;
            totalCents += lineCents;
            const zCtr = state.zoneCounters[item.zoneId];
            if (zCtr) {
              zCtr.revenueCentsToday += lineCents;
              zCtr.recentRevenueCents.push({ simMinute: state.simMinute, cents: lineCents });
            }
            return {
              stockId: item.stockId,
              sku: item.sku,
              zoneId: item.zoneId,
              qty: item.qty,
              unitPriceCents: item.unitPriceCents,
              lineCents,
            };
          });
          shopper.basket = [];
          shopper.bought = true;
          shopper.assignedLaneIndex = null;
          shopper.serviceEndSimMinute = null;
          shopper.phase = 'EXITING';

          const txId = `tx-d${state.dayIndex}-${state.nextTxCounter}`;
          state.nextTxCounter += 1;
          co.transactionsToday += 1;
          state.daily.transactions += 1;
          state.daily.revenueCents += totalCents;
          if (currentBucket) {
            currentBucket.transactions += 1;
            currentBucket.revenueCents += totalCents;
          }

          appendEvent(
            state,
            batch,
            'CheckoutServiceCompleted',
            { visitId: shopper.visitId, checkoutZoneId: co.zoneId, laneIndex: lane.laneIndex, transactionId: txId },
            { publicVisible: false },
          );
          appendEvent(
            state,
            batch,
            'SaleCompleted',
            {
              transactionId: txId,
              visitId: shopper.visitId,
              checkoutZoneId: co.zoneId,
              totalCents,
              itemCount: lineItems.reduce((a, b) => a + b.qty, 0),
              lineItems,
            },
            { publicVisible: false },
          );
        }
        // 若该通道正在 DRAINING，服务完成后立即关台归还员工
        if (lane.status === 'DRAINING') {
          const releasedStaffId = lane.staffId;
          const planId = lane.leasePlanId;
          lane.status = 'CLOSED';
          lane.staffId = null;
          lane.leaseUntilSimMinute = null;
          lane.leasePlanId = null;
          if (releasedStaffId) {
            const staffMember = state.staff.find((s) => s.staffId === releasedStaffId);
            if (staffMember) {
              staffMember.assignedCheckoutZoneId = null;
              staffMember.assignedLaneIndex = null;
              const task = state.tasks.find((t) => t.taskId === staffMember.assignedTaskId);
              if (task) {
                task.status = 'COMPLETED';
                task.completedSimMinute = state.simMinute;
              }
              staffMember.assignedTaskId = null;
            }
          }
          appendEvent(state, batch, 'LaneClosed', { zoneId: co.zoneId, laneIndex: lane.laneIndex, staffId: releasedStaffId, planId });
        }
      }
    }

    // 9b. 排队超时放弃（归还篮内商品到 returnsPending）
    const keptQueue: string[] = [];
    for (const visitId of co.queueVisitIds) {
      const shopper = state.activeShoppers.find((s) => s.visitId === visitId);
      if (!shopper) continue;
      const waitMin = shopper.queuedAtSimMinute !== null ? state.simMinute - shopper.queuedAtSimMinute : 0;
      if (waitMin > shopper.patienceMin) {
        for (const item of shopper.basket) {
          const stock = state.stocks[item.stockId];
          if (stock) {
            stock.reservedInBasket -= item.qty;
            stock.returnsPending += item.qty;
          }
        }
        const returnedItems = shopper.basket.length;
        shopper.basket = [];
        shopper.phase = 'EXITING';
        shopper.checkoutZoneId = null;
        shopper.queuedAtSimMinute = null;
        co.abandonedToday += 1;
        state.daily.abandonedCheckouts += 1;
        appendEvent(
          state,
          batch,
          'CheckoutAbandoned',
          { visitId: shopper.visitId, checkoutZoneId: co.zoneId, waitMin },
          { publicVisible: true },
        );
        if (returnedItems > 0) {
          appendEvent(state, batch, 'BasketReturned', { visitId: shopper.visitId, itemTypes: returnedItems }, { publicVisible: false });
        }
      } else {
        keptQueue.push(visitId);
      }
    }
    co.queueVisitIds = keptQueue;

    // 9c. 空闲 OPEN 通道按 FIFO 接客
    for (const lane of co.lanes) {
      if (lane.status === 'OPEN' && lane.servingVisitId === null && co.queueVisitIds.length > 0) {
        const nextVisitId = co.queueVisitIds.shift()!;
        const shopper = state.activeShoppers.find((s) => s.visitId === nextVisitId);
        if (!shopper) continue;
        const waitMin = shopper.queuedAtSimMinute !== null ? Math.max(0, state.simMinute - shopper.queuedAtSimMinute) : 0;
        const basketQty = shopper.basket.reduce((acc, item) => acc + item.qty, 0);
        const expSample = rng.exponential(state.dayIndex, 'service', shopper.visitId, co.serviceRatePerLanePerMin, 1);
        const singleDayCheckout = isSingleDayLoopProfile(state.config.profileId);
        const holidayCheckout = isHolidayProfile(state.config.profileId);
        // 单日大卖场收银台配合扫码与装袋：常态 1–2 分钟保持各收银组持续有顾客结账与 2–10 人真实队列，高峰自动加速装袋防虚假百人长龙
        const queuePressure = co.queueVisitIds.length;
        const serviceMin = holidayCheckout
          ? (rng.float(state.dayIndex, 'service', shopper.visitId, 3) < (queuePressure >= 12 ? 0.96 : 0.78) ? 1 : 2)
          : singleDayCheckout
            ? (() => {
                if (queuePressure >= 6) return 1;
                const r = rng.float(state.dayIndex, 'service', shopper.visitId, 3);
                if (queuePressure >= 3) return r < 0.88 ? 1 : 2;
                return r < 0.14 ? 1 : r < 0.78 ? 2 : 3;
              })()
            : Math.max(1, Math.min(4, Math.round(expSample + basketQty * 0.12)));
        lane.servingVisitId = shopper.visitId;
        lane.serviceEndSimMinute = state.simMinute + serviceMin;
        shopper.phase = 'IN_SERVICE';
        shopper.assignedLaneIndex = lane.laneIndex;
        shopper.serviceEndSimMinute = lane.serviceEndSimMinute;
        co.recentCompletedWaits.push({ simMinute: state.simMinute, waitMin, serviceMin });
        appendEvent(
          state,
          batch,
          'CheckoutServiceStarted',
          { visitId: shopper.visitId, checkoutZoneId: co.zoneId, laneIndex: lane.laneIndex, waitMin, serviceMin },
          { publicVisible: false },
        );
      }
    }
  }

  // 10. 离店与清场截止
  const drainDeadlineReached =
    state.phase === 'DRAINING' &&
    clock.minuteOfDay >= state.config.closeMinute + state.config.drainMaxMin;

  const stillActive: ShopperEntity[] = [];
  for (const shopper of state.activeShoppers) {
    if (drainDeadlineReached && shopper.phase !== 'EXITING') {
      // 清场到期：强制清空队列/服务并归还篮内商品
      if (shopper.checkoutZoneId) {
        const co = state.checkouts.find((c) => c.zoneId === shopper.checkoutZoneId);
        if (co) {
          co.queueVisitIds = co.queueVisitIds.filter((id) => id !== shopper.visitId);
          for (const lane of co.lanes) {
            if (lane.servingVisitId === shopper.visitId) {
              lane.servingVisitId = null;
              lane.serviceEndSimMinute = null;
            }
          }
        }
      }
      if (shopper.basket.length > 0) {
        for (const item of shopper.basket) {
          const stock = state.stocks[item.stockId];
          if (stock) {
            stock.reservedInBasket -= item.qty;
            stock.returnsPending += item.qty;
          }
        }
        shopper.basket = [];
        appendEvent(state, batch, 'BasketReturned', { visitId: shopper.visitId, reason: 'store_drain_deadline' }, { publicVisible: false });
      }
      shopper.phase = 'EXITING';
    }

    if (shopper.phase === 'EXITING') {
      shopper.phase = 'EXITED';
      state.totalExitedEver += 1;
      state.daily.exited += 1;
      state.daily.exitedTotal += 1;
      if (shopper.bought) state.daily.exitedBuyers += 1;
      appendEvent(state, batch, 'ShopperExited', { visitId: shopper.visitId, bought: shopper.bought }, { publicVisible: false });
    } else {
      stillActive.push(shopper);
    }
  }
  state.activeShoppers = stillActive;

  // 11. 归还商品上架（ReturnedToShelf）+ 自动常规补货触发
  for (const stockId of Object.keys(state.stocks).sort()) {
    const stock = state.stocks[stockId]!;
    if (stock.returnsPending > 0) {
      const qty = stock.returnsPending;
      const shelfRoom = stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : qty;
      const toShelf = Math.min(qty, shelfRoom);
      const toBackroom = qty - toShelf;
      stock.returnsPending = 0;
      stock.shelfAvailable += toShelf;
      stock.backroomAvailable += toBackroom;
      appendEvent(
        state,
        batch,
        'ReturnedToShelf',
        { stockId, sku: stock.key.sku, toShelf, toBackroom },
        { publicVisible: false },
      );
    }
  }

  // 11.5 策略驱动的补货调度与 AI 自主收银开台支援（严格遵守库存与人力守恒）
  evaluatePolicyDrivenResponses(state, activeStockoutIncidents, batch);

  // 12. 清理滚动窗口缓存并更新近 5 分钟未满足需求
  const windowCutoff15 = state.simMinute - 15;
  const windowCutoff5 = state.simMinute - 5;
  state.unmetLog = state.unmetLog.filter((u) => u.simMinute > windowCutoff5);
  for (const stockId of Object.keys(state.stocks)) {
    const stock = state.stocks[stockId]!;
    stock.recentUnmet5m = state.unmetLog
      .filter((u) => u.stockId === stockId)
      .reduce((acc, u) => acc + u.qty, 0);
  }
  for (const co of state.checkouts) {
    co.recentArrivals = co.recentArrivals.filter((a) => a.simMinute > windowCutoff15);
    co.recentCompletedWaits = co.recentCompletedWaits.filter((w) => w.simMinute > windowCutoff15);
  }
  for (const zCtr of Object.values(state.zoneCounters)) {
    zCtr.recentEntries = zCtr.recentEntries.filter((e) => e.simMinute > windowCutoff15);
    zCtr.recentRevenueCents = zCtr.recentRevenueCents.filter((r) => r.simMinute > windowCutoff15);
  }

  // 更新小时桶在场与完成态
  for (const bucket of state.hourlyBuckets) {
    if (bucket.hour < clock.hour || state.phase === 'CLOSED') {
      bucket.completed = true;
    } else if (bucket.hour === clock.hour) {
      bucket.occupancyEnd = state.activeShoppers.length;
    }
  }

  // 更新采集源健康心跳
  for (const feed of state.feeds) {
    if (feed.online) {
      feed.lastObservedSimMinute = state.simMinute;
    }
  }

  // 13. 闭店清场完成 -> 日结与归档（单日循环 profile 开启 autoLoop 时跳过夜间空场，直接回到 08:00 开店）
  if (state.phase === 'DRAINING' && state.activeShoppers.length === 0) {
    state.phase = 'CLOSED';
    const summary: RuntimeDailySummary = {
      dayIndex: state.dayIndex,
      businessDate: state.businessDate,
      weekdayType: isHolidayProfile(state.config.profileId) ? 'weekend' : clock.weekdayType,
      entrants: state.daily.entrants,
      exited: state.daily.exited,
      inStore: 0,
      transactions: state.daily.transactions,
      abandonedCheckouts: state.daily.abandonedCheckouts,
      revenueCents: state.daily.revenueCents,
      basketCents: state.daily.transactions > 0 ? Math.round(state.daily.revenueCents / state.daily.transactions) : null,
      txPerEntrantRatio: state.daily.entrants > 0 ? Number((state.daily.transactions / state.daily.entrants).toFixed(4)) : 0,
      cohortConversion: state.daily.exitedTotal > 0 ? Number((state.daily.exitedBuyers / state.daily.exitedTotal).toFixed(4)) : null,
      unmetDemandTotal: state.daily.unmetDemandTotal,
    };
    state.completedDays.push(summary);
    if (state.completedDays.length > 30) {
      state.completedDays.splice(0, state.completedDays.length - 30);
    }
    appendEvent(state, batch, 'BusinessDayClosed', { ...summary });
    if (!state.config.autoLoop) {
      state.executionMode = 'PAUSED';
    } else if (isSingleDayLoopProfile(state.config.profileId)) {
      // 单日循环：跳过漫长的夜间闭店空窗，直接完成晨间补货并衔接至 08:00 开门营业
      const skipMin = (24 * 60 - clock.minuteOfDay) + state.config.openMinute;
      state.simMinute += Math.max(1, skipMin);
      const nextClock = getShanghaiClockParts(simTimeIso(state.config.startAt, state.simMinute));
      state.dayIndex += 1;
      state.businessDate = nextClock.businessDate;
      state.daily = {
        entrants: 0,
        exited: 0,
        transactions: 0,
        abandonedCheckouts: 0,
        revenueCents: 0,
        unmetDemandTotal: 0,
        exitedBuyers: 0,
        exitedTotal: 0,
      };
      state.hourlyBuckets = createEmptyHourlyBuckets(state.config.openMinute, state.config.closeMinute);
      state.zoneCounters = createEmptyZoneCounters(layout);
      for (const co of state.checkouts) {
        co.transactionsToday = 0;
        co.abandonedToday = 0;
      }
      // 夜间统配到货立即补齐货架与后仓（严格遵守库存守恒）
      let totalReceived = 0;
      let restockedSkus = 0;
      for (const stockId of Object.keys(state.stocks).sort()) {
        const stock = state.stocks[stockId]!;
        const meta = state.stockMeta[stockId];
        if (!meta) continue;
        const targetPool = stock.targetShelf * 3;
        const currentPool = stock.shelfAvailable + stock.backroomAvailable + stock.replenishmentInTransit;
        const need = Math.max(0, Math.min(meta.dailyDeliveryQty * 2, targetPool - currentPool));
        if (need > 0) {
          stock.receivedTotal += need;
          const shelfRoom = stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : stock.targetShelf;
          const toShelf = Math.min(need, Math.max(0, stock.targetShelf - stock.shelfAvailable), shelfRoom);
          const toBackroom = need - toShelf;
          stock.shelfAvailable += toShelf;
          stock.backroomAvailable += toBackroom;
          totalReceived += need;
          restockedSkus += 1;
        }
      }
      state.phase = 'OPEN';
      appendEvent(state, batch, 'BusinessDayStarted', {
        dayIndex: state.dayIndex,
        businessDate: state.businessDate,
        weekdayLabel: nextClock.weekdayLabel,
        singleDayLoop: true,
      });
      if (totalReceived > 0) {
        appendEvent(state, batch, 'DeliveryReceived', {
          deliveryId: `deliv-loop-d${state.dayIndex}`,
          dayIndex: state.dayIndex,
          totalReceivedQty: totalReceived,
          skuCount: restockedSkus,
        });
      }
      appendEvent(state, batch, 'StoreOpened', { dayIndex: state.dayIndex, businessDate: state.businessDate });
      scheduleDayIncidents(state, layout, state.simMinute, rng, batch);
    }
  }

  // 14. 告警生命周期（迟滞 + 数据盲区不自动恢复经营告警）
  updateAlertEpisodes(state, layout, simAt);

  // 15. 检查异常是否自然/经干预恢复（EFFECT_ENDED -> RESOLVED）
  const policy = resolveAgentPolicy(state);
  const queueThresholds = getQueueThresholds(policy);
  const crowdThresholds = getCrowdingThresholds(policy);
  for (const inc of state.incidents) {
    if (inc.status === 'EFFECT_ENDED' || inc.status === 'RECOVERING') {
      let recovered = false;
      if (inc.type === 'CHECKOUT_SURGE') {
        const co = state.checkouts.find((c) => c.zoneId === inc.targetId);
        const ep = state.alertEpisodes.find((e) => e.rule === 'QUEUE_HIGH' && e.targetId === inc.targetId && e.status !== 'RESOLVED');
        recovered = (co ? co.queueVisitIds.length < queueThresholds.warn : true) && !ep;
      } else if (inc.type === 'SKU_STOCKOUT') {
        const stock = state.stocks[inc.targetId];
        recovered = stock ? stock.shelfAvailable > 0 && stock.recentUnmet5m === 0 : true;
      } else if (inc.type === 'ZONE_CROWDING') {
        const occ = state.activeShoppers.filter((s) => s.currentZoneId === inc.targetId).length;
        const cap = ZONE_DEMAND_PROFILES[inc.targetId]?.capacityLimit ?? 40;
        recovered = occ / cap < crowdThresholds.warn;
      } else if (inc.type === 'SENSOR_OFFLINE') {
        const feed = state.feeds.find((f) => f.scopeId === inc.targetId);
        recovered = feed ? feed.online : true;
      }
      if (recovered) {
        inc.status = 'RESOLVED';
        inc.resolvedSimMinute = state.simMinute;
        appendEvent(state, batch, 'IncidentResolved', { incidentId: inc.incidentId, type: inc.type, targetId: inc.targetId }, { incidentId: inc.incidentId });
      } else {
        inc.status = 'RECOVERING';
      }
    }
  }

  // 16. 更新已批准动作的 5 / 15 / 30 分钟复盘快照
  for (const tracker of state.actionTrackers) {
    const approvedMs = Date.parse(tracker.approvedAt);
    const nowMs = Date.parse(simAt);
    const elapsedMin = Math.round((nowMs - approvedMs) / 60_000);
    if (elapsedMin >= 5 && !tracker.followUpMetrics.after5m) {
      tracker.followUpMetrics.after5m = captureActionMetrics(state, tracker.intervention);
    }
    if (elapsedMin >= 15 && !tracker.followUpMetrics.after15m) {
      tracker.followUpMetrics.after15m = captureActionMetrics(state, tracker.intervention);
    }
    if (elapsedMin >= 30 && !tracker.followUpMetrics.after30m) {
      tracker.followUpMetrics.after30m = captureActionMetrics(state, tracker.intervention);
    }
  }

  state.revision += 1;
}

function evaluatePolicyDrivenResponses(
  state: RuntimeInternalState,
  activeStockoutIncidents: readonly IncidentEntity[],
  batch: RuntimeEvent[],
  commandId?: string,
): void {
  if (state.phase === 'CLOSED') return;
  const policy = resolveAgentPolicy(state);

  // 1. AI 自主收银开台支援优先分配跨岗支援员工（仅当 autoResponseEnabled 为 true 且营业中）
  if (policy.autoResponseEnabled && state.phase === 'OPEN') {
    const sortedCheckouts = [...state.checkouts].sort(
      (a, b) => b.queueVisitIds.length - a.queueVisitIds.length || a.zoneId.localeCompare(b.zoneId),
    );
    for (const co of sortedCheckouts) {
      const feed = state.feeds.find((f) => f.scopeId === co.zoneId);
      if (feed && !feed.online) continue;
      if (co.queueVisitIds.length < policy.checkoutAutoOpenQueue) continue;

      const activeAutoTasks = state.tasks.filter(
        (t) =>
          t.kind === 'CHECKOUT_SUPPORT' &&
          t.planId === null &&
          t.targetId === co.zoneId &&
          (t.status === 'SCHEDULED' || t.status === 'RUNNING'),
      );
      if (activeAutoTasks.length >= 2) continue;

      const freeLane = co.lanes.find((l) => l.status === 'CLOSED');
      if (!freeLane) continue;
      const staffMember = findAvailableStaff(state, 'checkout');
      if (!staffMember) break;

      const taskId = `task-${state.nextTaskCounter}`;
      state.nextTaskCounter += 1;
      const leaseDurationMin = 20;
      freeLane.status = 'OPEN';
      freeLane.staffId = staffMember.staffId;
      freeLane.leaseUntilSimMinute = state.simMinute + leaseDurationMin;
      freeLane.leasePlanId = null;
      staffMember.assignedTaskId = taskId;
      staffMember.assignedCheckoutZoneId = co.zoneId;
      staffMember.assignedLaneIndex = freeLane.laneIndex;

      state.tasks.push({
        taskId,
        kind: 'CHECKOUT_SUPPORT',
        planId: null,
        targetId: co.zoneId,
        stockId: null,
        sku: null,
        quantity: 1,
        reservedQty: 0,
        staffId: staffMember.staffId,
        sourceZoneId: staffMember.homeZoneId,
        status: 'RUNNING',
        scheduledSimMinute: state.simMinute,
        startSimMinute: state.simMinute,
        expectedEndSimMinute: state.simMinute + leaseDurationMin,
        completedSimMinute: null,
        extraLanes: 1,
        leaseDurationMin,
        note: `Agent 自动支援开台 ${co.name} #${freeLane.laneIndex + 1}（排队 ${co.queueVisitIds.length} 人 ≥ 阈值 ${policy.checkoutAutoOpenQueue} 人）`,
      });

      appendEvent(
        state,
        batch,
        'LaneOpened',
        {
          zoneId: co.zoneId,
          laneIndex: freeLane.laneIndex,
          staffId: staffMember.staffId,
          planId: null,
          agentAuto: true,
          leaseUntilSimMinute: freeLane.leaseUntilSimMinute,
        },
        { publicVisible: true, commandId },
      );
      appendEvent(
        state,
        batch,
        'AgentAutoResponseTriggered',
        {
          kind: 'CHECKOUT_SUPPORT',
          taskId,
          targetId: co.zoneId,
          laneIndex: freeLane.laneIndex,
          staffId: staffMember.staffId,
          queueLength: co.queueVisitIds.length,
          thresholdQueue: policy.checkoutAutoOpenQueue,
        },
        { publicVisible: true, commandId },
      );
    }
  }

  // 2. 货架补货触发：当策略开启自定义/自主模式时，按当前货架余量占比升序优先为最紧缺货架派单
  const stockFeed = state.feeds.find((f) => f.domain === 'STOCK');
  const stockOnline = !stockFeed || stockFeed.online;
  const isCustomStockPolicy =
    policy.autoResponseEnabled ||
    policy.expeditedReplenish ||
    Math.abs(policy.stockReorderRatio - DEFAULT_AGENT_RESPONSE_POLICY.stockReorderRatio) >= 0.001;

  if (stockOnline) {
    const stockIds = Object.keys(state.stocks).sort((a, b) => {
      if (!isCustomStockPolicy) return a.localeCompare(b);
      const sa = state.stocks[a]!;
      const sb = state.stocks[b]!;
      const ra = sa.shelfAvailable / Math.max(1, sa.targetShelf);
      const rb = sb.shelfAvailable / Math.max(1, sb.targetShelf);
      return ra - rb || a.localeCompare(b);
    });

    for (const stockId of stockIds) {
      const stock = state.stocks[stockId]!;
      const isRoutineBlocked = activeStockoutIncidents.some((inc) => inc.targetId === stockId);
      // 常规补货受 SKU_STOCKOUT 延迟阻塞；若店长开启 AI 自主响应 + 加急补货通道，则允许主动突破延迟派发加急补货
      const blocked = isRoutineBlocked && !(policy.autoResponseEnabled && policy.expeditedReplenish);
      const reorderThreshold = getEffectiveReorderPoint(stock, policy);
      if (blocked || stock.shelfAvailable > reorderThreshold || stock.backroomAvailable <= 0) {
        continue;
      }
      const hasTask = state.tasks.some(
        (t) => t.kind === 'REPLENISH' && t.stockId === stockId && (t.status === 'SCHEDULED' || t.status === 'RUNNING'),
      );
      if (hasTask) continue;

      const staffMember = findAvailableStaff(state, 'replenish', { routineOnly: !policy.autoResponseEnabled });
      if (!staffMember) break;

      const shelfRoom =
        stock.displayCapacity !== null ? Math.max(0, stock.displayCapacity - stock.shelfAvailable) : stock.targetShelf;
      const desired = Math.max(1, stock.targetShelf - stock.shelfAvailable);
      const qty = Math.min(desired, stock.backroomAvailable, shelfRoom);
      if (qty <= 0) continue;

      stock.backroomAvailable -= qty;
      stock.replenishmentInTransit += qty;
      const taskId = `task-${state.nextTaskCounter}`;
      state.nextTaskCounter += 1;
      staffMember.assignedTaskId = taskId;
      const durationMin = policy.expeditedReplenish ? 3 : 6;
      const labelPrefix = isCustomStockPolicy
        ? policy.expeditedReplenish
          ? 'Agent 加急补货'
          : 'Agent 自动补货'
        : '常规自动补货';

      state.tasks.push({
        taskId,
        kind: 'REPLENISH',
        planId: null,
        targetId: stock.key.fixtureId ?? stock.key.zoneId,
        stockId,
        sku: stock.key.sku,
        quantity: qty,
        reservedQty: qty,
        staffId: staffMember.staffId,
        sourceZoneId: staffMember.homeZoneId,
        status: 'RUNNING',
        scheduledSimMinute: state.simMinute,
        startSimMinute: state.simMinute,
        expectedEndSimMinute: state.simMinute + durationMin,
        completedSimMinute: null,
        extraLanes: 0,
        leaseDurationMin: null,
        note: `${labelPrefix} ${stock.skuName} ${qty}${stock.unit}（阈值 ${Math.round(policy.stockReorderRatio * 100)}%，预计 ${durationMin} 分钟）`,
      });
      appendEvent(
        state,
        batch,
        'ReplenishmentRequested',
        { taskId, stockId, sku: stock.key.sku, quantity: qty, expedited: policy.expeditedReplenish },
        { publicVisible: isCustomStockPolicy, commandId },
      );
      appendEvent(
        state,
        batch,
        'ReplenishmentStarted',
        { taskId, stockId, sku: stock.key.sku, quantity: qty, staffId: staffMember.staffId },
        { publicVisible: isCustomStockPolicy, commandId },
      );
      if (isCustomStockPolicy) {
        appendEvent(
          state,
          batch,
          'AgentAutoResponseTriggered',
          {
            kind: 'REPLENISH',
            taskId,
            targetId: stock.key.fixtureId ?? stock.key.zoneId,
            stockId,
            sku: stock.key.sku,
            quantity: qty,
            expedited: policy.expeditedReplenish,
            thresholdRatio: policy.stockReorderRatio,
          },
          { publicVisible: true, commandId },
        );
      }
    }
  }
}

function updateAlertEpisodes(
  state: RuntimeInternalState,
  layout: StoreLayout,
  simAt: string,
  options?: { immediate?: boolean },
): void {
  const immediate = options?.immediate ?? false;
  const policy = resolveAgentPolicy(state);
  const queueThresholds = getQueueThresholds(policy);
  const crowdThresholds = getCrowdingThresholds(policy);

  const upsertEpisode = (
    key: string,
    rule: string,
    targetId: string,
    zoneId: string,
    metric: string,
    suggestedRole: string,
    isOnline: boolean,
    warnCond: boolean,
    critCond: boolean,
    currentValue: number | null,
    reason: string,
  ): void => {
    const h = state.hysteresis[key] ?? { warnTicks: 0, critTicks: 0, healthyTicks: 0 };
    state.hysteresis[key] = h;
    const activeEp = state.alertEpisodes.find(
      (ep) => ep.rule === rule && ep.targetId === targetId && ep.status !== 'RESOLVED',
    );

    if (!isOnline) {
      // 数据源断线：冻结经营告警，绝不误判为 RESOLVED！
      return;
    }

    if (critCond) {
      h.critTicks = immediate ? Math.max(2, h.critTicks + 1) : h.critTicks + 1;
      h.warnTicks = immediate ? Math.max(2, h.warnTicks + 1) : h.warnTicks + 1;
      h.healthyTicks = 0;
    } else if (warnCond) {
      h.warnTicks = immediate ? Math.max(2, h.warnTicks + 1) : h.warnTicks + 1;
      h.critTicks = 0;
      h.healthyTicks = 0;
    } else {
      h.healthyTicks = immediate ? Math.max(3, h.healthyTicks + 1) : h.healthyTicks + 1;
      h.warnTicks = 0;
      h.critTicks = 0;
    }

    const triggerSeverity: 'CRITICAL' | 'WARNING' | null =
      h.critTicks >= 2 ? 'CRITICAL' : h.warnTicks >= 2 ? 'WARNING' : null;

    if (triggerSeverity !== null) {
      if (activeEp) {
        activeEp.lastSeenAt = simAt;
        activeEp.currentValue = currentValue;
        if (currentValue !== null && (activeEp.peakValue === null || currentValue > activeEp.peakValue)) {
          activeEp.peakValue = currentValue;
        }
        if (triggerSeverity === 'CRITICAL' && activeEp.severity === 'WARNING') {
          activeEp.severity = 'CRITICAL';
        } else if (immediate && triggerSeverity === 'WARNING' && activeEp.severity === 'CRITICAL') {
          activeEp.severity = 'WARNING';
        }
        activeEp.reason = reason;
        if (activeEp.status === 'RECOVERING') activeEp.status = 'OPEN';
      } else {
        const episodeId = `ep-${state.runId}-${state.nextEpisodeCounter}`;
        state.nextEpisodeCounter += 1;
        const relatedInc = state.incidents.find(
          (i) => i.targetId === targetId && (i.status === 'ACTIVE' || i.status === 'EFFECT_ENDED' || i.status === 'RECOVERING'),
        );
        state.alertEpisodes.push({
          episodeId,
          runId: state.runId,
          rule,
          severity: triggerSeverity,
          status: 'OPEN',
          targetId,
          zoneId,
          metric,
          reason,
          suggestedRole,
          firstSeenAt: simAt,
          lastSeenAt: simAt,
          resolvedAt: null,
          peakValue: currentValue,
          currentValue,
          evidenceIds: [`sig-${state.runId}-${state.simMinute}-${targetId}-${metric}`],
          relatedIncidentId: relatedInc && relatedInc.startedSimMinute !== null ? relatedInc.incidentId : null,
          relatedPlanIds: [],
        });
      }
    } else if (activeEp) {
      activeEp.currentValue = currentValue;
      activeEp.lastSeenAt = simAt;
      if (h.healthyTicks >= 3) {
        activeEp.status = 'RESOLVED';
        activeEp.resolvedAt = simAt;
      } else if (activeEp.status === 'OPEN' || activeEp.status === 'ACKNOWLEDGED') {
        activeEp.status = 'RECOVERING';
      }
    }
  };

  // 1. QUEUE_HIGH
  for (const co of state.checkouts) {
    const feed = state.feeds.find((f) => f.scopeId === co.zoneId);
    const online = !feed || feed.online;
    const q = co.queueVisitIds.length;
    upsertEpisode(
      `QUEUE_HIGH|${co.zoneId}`,
      'QUEUE_HIGH',
      co.zoneId,
      co.zoneId,
      'queue_length',
      '收银主管',
      online,
      q >= queueThresholds.warn,
      q >= queueThresholds.crit,
      online ? q : null,
      `${co.name} 排队长度 ${q} 人（阈值 ≥ ${queueThresholds.warn} 人，当前开台 ${co.lanes.filter((l) => l.status !== 'CLOSED').length}/${co.totalLanes}）`,
    );
  }

  // 2. SHELF_STOCKOUT
  const stockFeed = state.feeds.find((f) => f.domain === 'STOCK');
  const stockOnline = !stockFeed || stockFeed.online;
  for (const stockId of Object.keys(state.stocks).sort()) {
    const s = state.stocks[stockId]!;
    const isOut = s.shelfAvailable === 0 && s.recentUnmet5m > 0;
    const isStoreOut = isOut && s.backroomAvailable === 0;
    const loc = s.key.fixtureId ?? s.key.zoneId;
    upsertEpisode(
      `SHELF_STOCKOUT|${stockId}`,
      'SHELF_STOCKOUT',
      stockId,
      s.key.zoneId,
      'stock_level',
      '理货/生鲜主管',
      stockOnline,
      isOut,
      isStoreOut,
      stockOnline ? s.shelfAvailable : null,
      isStoreOut
        ? `${s.skuName}（${loc}）货架与后仓均已售罄，近 5 分钟未满足需求 ${s.recentUnmet5m} ${s.unit}`
        : `${s.skuName}（${loc}）货架售罄（后仓可用 ${s.backroomAvailable} ${s.unit}），近 5 分钟未满足需求 ${s.recentUnmet5m} ${s.unit}`,
    );
  }

  // 3. ZONE_CROWDING
  for (const zone of layout.zones) {
    const profile = ZONE_DEMAND_PROFILES[zone.zoneId];
    if (!profile) continue;
    const feed = state.feeds.find((f) => f.scopeId === zone.zoneId);
    const online = !feed || feed.online;
    const occ = state.activeShoppers.filter((s) => s.currentZoneId === zone.zoneId).length;
    const ratio = occ / profile.capacityLimit;
    upsertEpisode(
      `ZONE_CROWDING|${zone.zoneId}`,
      'ZONE_CROWDING',
      zone.zoneId,
      zone.zoneId,
      'traffic_count',
      '楼面主管',
      online,
      ratio >= crowdThresholds.warn,
      ratio >= crowdThresholds.crit,
      online ? occ : null,
      `${zone.name} 在场人数 ${occ} 人，占教学容量基准（${profile.capacityLimit} 人）${Math.round(ratio * 100)}%（阈值 ${Math.round(crowdThresholds.warn * 100)}%）`,
    );
  }

  // 4. DATA_GAP (数据源离线立即打开，在线后立即恢复)
  for (const feed of state.feeds) {
    const activeGap = state.alertEpisodes.find(
      (ep) => ep.rule === 'DATA_GAP' && ep.targetId === feed.scopeId && ep.status !== 'RESOLVED',
    );
    if (!feed.online) {
      if (!activeGap) {
        const episodeId = `ep-${state.runId}-${state.nextEpisodeCounter}`;
        state.nextEpisodeCounter += 1;
        state.alertEpisodes.push({
          episodeId,
          runId: state.runId,
          rule: 'DATA_GAP',
          severity: 'UNKNOWN',
          status: 'OPEN',
          targetId: feed.scopeId,
          zoneId: feed.scopeId.startsWith('zone-') ? feed.scopeId : 'zone-backroom',
          metric: feed.domain === 'QUEUE' ? 'queue_length' : feed.domain === 'STOCK' ? 'stock_level' : 'traffic_count',
          reason: `采集源 ${feed.scopeId}（${feed.domain}）已离线，当前指标为 UNKNOWN（不可按 0 解释）`,
          suggestedRole: 'IT/数据管理员',
          firstSeenAt: simAt,
          lastSeenAt: simAt,
          resolvedAt: null,
          peakValue: null,
          currentValue: null,
          evidenceIds: [`feed-offline-${feed.scopeId}-${state.simMinute}`],
          relatedIncidentId:
            state.incidents.find((i) => i.type === 'SENSOR_OFFLINE' && i.targetId === feed.scopeId && i.status === 'ACTIVE')?.incidentId ?? null,
          relatedPlanIds: [],
        });
      } else {
        activeGap.lastSeenAt = simAt;
      }
    } else if (activeGap) {
      activeGap.status = 'RESOLVED';
      activeGap.resolvedAt = simAt;
    }
  }
}

/**
 * 纯函数推进 N 模拟分钟。内部使用深拷贝避免外部状态污染，结束后执行严格守恒校验。
 */
export function advanceRuntime(
  prevState: RuntimeInternalState,
  layout: StoreLayout,
  minutes: number,
  options: { checkConservation?: boolean; mutateInPlace?: boolean } = {},
): AdvanceResult {
  const n = Math.max(0, Math.floor(minutes));
  const state = options.mutateInPlace ? prevState : cloneInternalState(prevState);
  const batch: RuntimeEvent[] = [];
  if (n === 0) return { state, events: batch };

  const rng = createKeyedRng(state.config.seed);
  for (let i = 0; i < n; i += 1) {
    if (state.executionMode === 'STOPPED' || state.executionMode === 'ERROR') break;
    advanceSingleTick(state, layout, rng, batch);
    if (state.executionMode === 'PAUSED' && !state.config.autoLoop && state.phase === 'CLOSED') {
      break;
    }
  }

  if (options.checkConservation ?? true) {
    const report = verifyConservation(state);
    if (!report.ok) {
      throw new Error(`Runtime conservation violation at simMinute=${state.simMinute}: ${report.violations.join('; ')}`);
    }
  }

  return { state, events: batch };
}

/**
 * 幂等命令分发器（暂停/继续/单步/倍率/跨日/注入异常/恢复数据源/执行批准方案/取消任务/告警已读）。
 */
export function dispatchCommand(
  prevState: RuntimeInternalState,
  layout: StoreLayout,
  rawCommand: unknown,
): DispatchResult {
  const parsed = runtimeCommandSchema.safeParse(rawCommand);
  if (!parsed.success) {
    return {
      status: 'REJECTED',
      reason: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      state: prevState,
      events: [],
    };
  }
  const cmd: RuntimeCommand = parsed.data;
  if (cmd.runId !== prevState.runId) {
    return { status: 'REJECTED', reason: `runId 不匹配：期望 ${prevState.runId}，收到 ${cmd.runId}`, state: prevState, events: [] };
  }
  if (prevState.processedCommandIds.includes(cmd.commandId)) {
    return { status: 'DUPLICATE', reason: '重复 commandId，幂等跳过', state: prevState, events: [] };
  }

  const state = cloneInternalState(prevState);
  state.processedCommandIds.push(cmd.commandId);
  if (state.processedCommandIds.length > 500) {
    state.processedCommandIds.splice(0, state.processedCommandIds.length - 500);
  }
  const batch: RuntimeEvent[] = [];

  switch (cmd.type) {
    case 'PAUSE':
      state.executionMode = 'PAUSED';
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };

    case 'RESUME':
      state.executionMode = 'RUNNING';
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };

    case 'SET_SPEED':
      state.speed = cmd.payload.speed;
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };

    case 'SET_AUTO_LOOP':
      state.config = { ...state.config, autoLoop: cmd.payload.autoLoop };
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };

    case 'STEP': {
      const prevMode = state.executionMode;
      state.executionMode = 'RUNNING';
      const stepped = advanceRuntime(state, layout, cmd.payload.minutes);
      stepped.state.executionMode = prevMode === 'PAUSED' ? 'PAUSED' : stepped.state.executionMode;
      return { status: 'ACCEPTED', state: stepped.state, events: stepped.events };
    }

    case 'INJECT_INCIDENT': {
      const { incidentType } = cmd.payload;
      let targetId =
        cmd.payload.targetId ??
        (incidentType === 'CHECKOUT_SURGE'
          ? defaultCheckoutTarget(state)
          : incidentType === 'SKU_STOCKOUT'
            ? defaultStockoutTarget(state)
            : incidentType === 'ZONE_CROWDING'
              ? defaultCrowdingTarget(layout)
              : defaultSensorTarget(state));

      if (incidentType === 'SKU_STOCKOUT' && targetId && !state.stocks[targetId]) {
        const resolved = Object.keys(state.stocks).find(
          (id) => state.stocks[id]?.key.fixtureId === targetId || state.stocks[id]?.key.sku === targetId,
        );
        if (resolved) targetId = resolved;
      }

      if (!targetId) {
        return { status: 'REJECTED', reason: '未找到合法的异常目标对象', state: prevState, events: [] };
      }
      // 校验目标合法性
      if (incidentType === 'CHECKOUT_SURGE' && !state.checkouts.some((c) => c.zoneId === targetId)) {
        return { status: 'REJECTED', reason: `不存在收银区 ${targetId}`, state: prevState, events: [] };
      }
      if (incidentType === 'SKU_STOCKOUT' && !state.stocks[targetId]) {
        return { status: 'REJECTED', reason: `不存在受跟踪库存项 ${targetId}`, state: prevState, events: [] };
      }
      if (incidentType === 'ZONE_CROWDING' && !ZONE_DEMAND_PROFILES[targetId]) {
        return { status: 'REJECTED', reason: `分区 ${targetId} 未配置教学拥挤容量基准`, state: prevState, events: [] };
      }
      if (incidentType === 'SENSOR_OFFLINE' && !state.feeds.some((f) => f.scopeId === targetId)) {
        return { status: 'REJECTED', reason: `不存在采集源 ${targetId}`, state: prevState, events: [] };
      }

      // 拒绝同类型同目标重复并发注入
      const duplicateActive = state.incidents.find(
        (i) => i.type === incidentType && i.targetId === targetId && (i.status === 'SCHEDULED' || i.status === 'ACTIVE'),
      );
      if (duplicateActive) {
        return {
          status: 'REJECTED',
          reason: `目标 ${targetId} 已有进行中/待生效的同类异常（${duplicateActive.incidentId}），拒绝重复叠加`,
          state: prevState,
          events: [],
        };
      }

      const id = `inc-man-${state.nextIncidentCounter}`;
      state.nextIncidentCounter += 1;
      const durationMin = cmd.payload.durationMin ?? (incidentType === 'SKU_STOCKOUT' ? 40 : 25);
      const intensity = cmd.payload.intensity ?? (incidentType === 'SKU_STOCKOUT' ? 3.2 : 2.5);
      const summaryMap: Record<IncidentType, string> = {
        CHECKOUT_SURGE: `教学手动注入：${targetId} 收银高峰客流集中（${durationMin} 分钟）`,
        SKU_STOCKOUT: `教学手动注入：${state.stocks[targetId]?.skuName ?? targetId} 需求突增与常规补货延迟`,
        ZONE_CROWDING: `教学手动注入：${targetId} 客流停留与访问集中`,
        SENSOR_OFFLINE: `教学手动注入：${targetId} 采集源离线`,
      };
      const inc: IncidentEntity = {
        incidentId: id,
        type: incidentType,
        targetId,
        status: 'SCHEDULED',
        source: 'MANUAL',
        scheduledStartMin: state.simMinute + 1,
        durationMin,
        intensity,
        startedSimMinute: null,
        effectEndedSimMinute: null,
        resolvedSimMinute: null,
        summary: summaryMap[incidentType],
      };
      state.incidents.push(inc);
      appendEvent(
        state,
        batch,
        'IncidentScheduled',
        { incidentId: id, type: incidentType, targetId, scheduledStartMin: inc.scheduledStartMin, durationMin, source: 'MANUAL' },
        { publicVisible: true, incidentId: id, commandId: cmd.commandId },
      );
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };
    }

    case 'END_INCIDENT': {
      const inc = state.incidents.find((i) => i.incidentId === cmd.payload.incidentId);
      if (!inc) {
        return { status: 'REJECTED', reason: `未找到异常 ${cmd.payload.incidentId}`, state: prevState, events: [] };
      }
      if (inc.status === 'ACTIVE') {
        inc.status = 'EFFECT_ENDED';
        inc.effectEndedSimMinute = state.simMinute;
        appendEvent(
          state,
          batch,
          'IncidentEffectEnded',
          { incidentId: inc.incidentId, type: inc.type, targetId: inc.targetId, endedManually: true },
          { incidentId: inc.incidentId, commandId: cmd.commandId },
        );
        if (inc.type === 'SENSOR_OFFLINE') {
          const feed = state.feeds.find((f) => f.scopeId === inc.targetId);
          if (feed && !feed.online) {
            feed.online = true;
            feed.offlineSinceSimMinute = null;
            feed.lastObservedSimMinute = state.simMinute;
            appendEvent(state, batch, 'FeedRestored', { scopeId: feed.scopeId, domain: feed.domain }, { commandId: cmd.commandId });
          }
        }
        state.revision += 1;
        return { status: 'ACCEPTED', state, events: batch };
      }
      return { status: 'REJECTED', reason: `异常当前状态为 ${inc.status}，无法结束外生因素`, state: prevState, events: [] };
    }

    case 'RESTORE_FEED': {
      const feed = state.feeds.find((f) => f.scopeId === cmd.payload.scopeId);
      if (!feed) {
        return { status: 'REJECTED', reason: `未找到采集源 ${cmd.payload.scopeId}`, state: prevState, events: [] };
      }
      if (!feed.online) {
        feed.online = true;
        feed.offlineSinceSimMinute = null;
        feed.lastObservedSimMinute = state.simMinute;
        appendEvent(state, batch, 'FeedRestored', { scopeId: feed.scopeId, domain: feed.domain }, { commandId: cmd.commandId });
        for (const inc of state.incidents) {
          if (inc.type === 'SENSOR_OFFLINE' && inc.targetId === feed.scopeId && inc.status === 'ACTIVE') {
            inc.status = 'EFFECT_ENDED';
            inc.effectEndedSimMinute = state.simMinute;
            appendEvent(state, batch, 'IncidentEffectEnded', { incidentId: inc.incidentId, type: inc.type, targetId: inc.targetId }, { incidentId: inc.incidentId, commandId: cmd.commandId });
          }
        }
        updateAlertEpisodes(state, layout, simTimeIso(state.config.startAt, state.simMinute));
        state.revision += 1;
      }
      return { status: 'ACCEPTED', state, events: batch };
    }

    case 'APPLY_APPROVED_ACTION': {
      const res = applyActionIntervention(
        state,
        cmd.payload.planId,
        cmd.payload.resultId ?? null,
        cmd.payload.approvedBy,
        cmd.payload.intervention,
        cmd.commandId,
        batch,
      );
      if (!res.ok) {
        return { status: 'REJECTED', reason: res.reason, state: prevState, events: [] };
      }
      const check = verifyConservation(state);
      if (!check.ok) {
        return { status: 'REJECTED', reason: `动作校验触发守恒异常：${check.violations.join('; ')}`, state: prevState, events: [] };
      }
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };
    }

    case 'CANCEL_PENDING_ACTION': {
      const tracker = state.actionTrackers.find((a) => a.planId === cmd.payload.planId);
      if (!tracker) {
        return { status: 'REJECTED', reason: `未找到执行中的方案 ${cmd.payload.planId}`, state: prevState, events: [] };
      }
      if (tracker.executionStatus === 'COMPLETED') {
        return { status: 'REJECTED', reason: '已完成动作不可撤销历史成交/上架，仅允许取消未完成任务', state: prevState, events: [] };
      }
      let cancelledAny = false;
      for (const task of state.tasks) {
        if (task.planId !== cmd.payload.planId) continue;
        if (task.status === 'SCHEDULED' || task.status === 'RUNNING') {
          if (task.kind === 'REPLENISH' && task.stockId && task.reservedQty > 0) {
            const stock = state.stocks[task.stockId];
            if (stock) {
              stock.replenishmentInTransit -= task.reservedQty;
              stock.backroomAvailable += task.reservedQty;
            }
            task.reservedQty = 0;
          }
          if (task.kind === 'CHECKOUT_SUPPORT') {
            for (const co of state.checkouts) {
              for (const lane of co.lanes) {
                if (lane.leasePlanId === cmd.payload.planId && lane.status === 'OPEN') {
                  lane.status = 'DRAINING';
                  lane.leaseUntilSimMinute = state.simMinute;
                }
              }
            }
          }
          const staffMember = state.staff.find((s) => s.staffId === task.staffId);
          if (staffMember && task.status === 'SCHEDULED') {
            staffMember.assignedTaskId = null;
          }
          task.status = 'CANCELLED';
          task.completedSimMinute = state.simMinute;
          cancelledAny = true;
        }
      }
      tracker.executionStatus = 'CANCELLED';
      tracker.note = `已取消：${cmd.payload.reason}`;
      appendEvent(state, batch, 'ActionCancelled', { planId: cmd.payload.planId, reason: cmd.payload.reason, cancelledAny }, { commandId: cmd.commandId });
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };
    }

    case 'ACK_ALERT': {
      const ep = state.alertEpisodes.find((e) => e.episodeId === cmd.payload.episodeId);
      if (!ep) {
        return { status: 'REJECTED', reason: `未找到告警 episode ${cmd.payload.episodeId}`, state: prevState, events: [] };
      }
      if (ep.status === 'OPEN') {
        ep.status = 'ACKNOWLEDGED';
        state.revision += 1;
      }
      return { status: 'ACCEPTED', state, events: batch };
    }

    case 'UPDATE_AGENT_POLICY': {
      const nextPolicy: AgentResponsePolicy = {
        ...resolveAgentPolicy(state),
        ...cmd.payload,
      };
      state.agentPolicy = nextPolicy;
      appendEvent(
        state,
        batch,
        'AgentPolicyUpdated',
        { policy: nextPolicy },
        { publicVisible: true, commandId: cmd.commandId },
      );
      const activeStockouts = activeIncidentsOfType(state, 'SKU_STOCKOUT');
      evaluatePolicyDrivenResponses(state, activeStockouts, batch, cmd.commandId);
      updateAlertEpisodes(state, layout, simTimeIso(state.config.startAt, state.simMinute), { immediate: true });
      const check = verifyConservation(state);
      if (!check.ok) {
        return {
          status: 'REJECTED',
          reason: `策略更新触发守恒异常：${check.violations.join('; ')}`,
          state: prevState,
          events: [],
        };
      }
      state.revision += 1;
      return { status: 'ACCEPTED', state, events: batch };
    }
  }
}

export function createCheckpoint(state: RuntimeInternalState): RuntimeCheckpoint {
  return {
    schemaVersion: 1,
    modelVersion: state.config.modelVersion,
    configHash: state.configHash,
    lastSeq: state.seq,
    savedAtSimMinute: state.simMinute,
    state: cloneInternalState(state),
  };
}

export function restoreFromCheckpoint(checkpoint: RuntimeCheckpoint): RuntimeInternalState {
  if (checkpoint.schemaVersion !== 1) {
    throw new Error(`不支持的 checkpoint schemaVersion: ${String(checkpoint.schemaVersion)}`);
  }
  const restored = cloneInternalState(checkpoint.state);
  if (!restored.agentPolicy) {
    restored.agentPolicy = { ...DEFAULT_AGENT_RESPONSE_POLICY };
  }
  return restored;
}

/**
 * 历史回放（只读重建）：从初始 checkpoint 按序应用命令并推进到 targetSimMinute，绝不修改当前运行状态。
 */
export function replayToMinute(
  checkpoint: RuntimeCheckpoint,
  layout: StoreLayout,
  commands: readonly { atSimMinute: number; command: RuntimeCommand }[],
  targetSimMinute: number,
): RuntimeInternalState {
  let state = restoreFromCheckpoint(checkpoint);
  if (targetSimMinute < state.simMinute) {
    throw new Error(`目标回放时刻 (${targetSimMinute}) 早于所选 checkpoint (${state.simMinute})`);
  }
  const relevant = [...commands]
    .filter((c) => c.atSimMinute >= state.simMinute && c.atSimMinute <= targetSimMinute)
    .sort((a, b) => a.atSimMinute - b.atSimMinute);

  for (const item of relevant) {
    const delta = item.atSimMinute - state.simMinute;
    if (delta > 0) {
      state = advanceRuntime(state, layout, delta, { checkConservation: false }).state;
    }
    if (
      item.command.type !== 'PAUSE' &&
      item.command.type !== 'RESUME' &&
      item.command.type !== 'SET_SPEED' &&
      item.command.type !== 'STEP'
    ) {
      state = dispatchCommand(state, layout, item.command).state;
    }
  }

  const remaining = targetSimMinute - state.simMinute;
  if (remaining > 0) {
    state = advanceRuntime(state, layout, remaining, { checkConservation: false }).state;
  }
  return state;
}

export { stockKeyId };
