import {
  DEFAULT_AGENT_RESPONSE_POLICY,
  stockKeyId,
  type AgentResponsePolicy,
  type AlertEpisode,
  type BusinessPhase,
  type ExecutionMode,
  type IncidentStatus,
  type IncidentType,
  type RunConfig,
  type RuntimeActionTracker,
  type RuntimeDailySummary,
  type RuntimeEvent,
  type RuntimeHourlyBucket,
  type ShopperPhase,
  type StockState,
  type StoreLayout,
  type TwinSignal,
} from '@yh/contracts';
import { sha256Hex } from '@yh/twin-state';
import {
  DEFAULT_STAFF_ROSTER,
  buildStockKeysForLayout,
  deriveCheckoutConfigs,
  isHolidayProfile,
  isSingleDayLoopProfile,
  type CheckoutZoneConfig,
} from './config';

/**
 * YH-TwinOps v3.2 运行时内部状态、时间工具、守恒校验与规范状态哈希。
 * 所有时间均以整数 simMinute 推进，UTC ISO 持久化，Asia/Shanghai (+08:00) 展示。
 */

export const MAX_ACTIVE_SHOPPERS = 2000;
export const MAX_RECENT_EVENTS = 400;
export const MAX_SIGNAL_WINDOW_MIN = 60;

export interface ShanghaiClockParts {
  businessDate: string;
  weekdayIndex: number; // 0=Sun..6=Sat
  weekdayLabel: string;
  weekdayType: 'weekday' | 'weekend';
  minuteOfDay: number;
  hour: number;
  minute: number;
  formattedTime: string;
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export function simTimeIso(startAt: string, simMinute: number): string {
  const baseMs = Date.parse(startAt);
  return new Date(baseMs + simMinute * 60_000).toISOString();
}

export function getShanghaiClockParts(iso: string): ShanghaiClockParts {
  const shanghaiMs = Date.parse(iso) + 8 * 60 * 60_000;
  const d = new Date(shanghaiMs);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const weekdayIndex = d.getUTCDay();
  const weekdayLabel = WEEKDAY_LABELS[weekdayIndex] ?? '周一';
  const weekdayType: 'weekday' | 'weekend' = weekdayIndex === 0 || weekdayIndex === 6 ? 'weekend' : 'weekday';
  return {
    businessDate: `${year}-${month}-${day}`,
    weekdayIndex,
    weekdayLabel,
    weekdayType,
    minuteOfDay: hour * 60 + minute,
    hour,
    minute,
    formattedTime: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

export interface PlannedPick {
  stockId: string;
  zoneId: string;
  qty: number;
}

export interface BasketItem {
  stockId: string;
  sku: string;
  zoneId: string;
  qty: number;
  unitPriceCents: number;
}

export interface ShopperEntity {
  visitId: string;
  enteredSimMinute: number;
  phase: ShopperPhase;
  currentZoneId: string;
  routeZoneIds: string[];
  dwellRemainingMin: number;
  plannedPicks: PlannedPick[];
  basket: BasketItem[];
  checkoutZoneId: string | null;
  queuedAtSimMinute: number | null;
  patienceMin: number;
  assignedLaneIndex: number | null;
  serviceEndSimMinute: number | null;
  variantSeed: number;
  bought: boolean;
}

export interface CheckoutLaneState {
  laneIndex: number;
  status: 'CLOSED' | 'OPEN' | 'DRAINING';
  staffId: string | null;
  servingVisitId: string | null;
  serviceEndSimMinute: number | null;
  leaseUntilSimMinute: number | null;
  leasePlanId: string | null;
}

export interface CheckoutZoneRuntime extends CheckoutZoneConfig {
  lanes: CheckoutLaneState[];
  queueVisitIds: string[];
  transactionsToday: number;
  abandonedToday: number;
  recentArrivals: { simMinute: number; count: number }[];
  recentCompletedWaits: { simMinute: number; waitMin: number; serviceMin: number }[];
}

export interface StaffEntity {
  staffId: string;
  role: 'CASHIER' | 'REPLENISHER' | 'FLOOR_SUPPORT';
  homeZoneId: string;
  checkoutQualified: boolean;
  replenishQualified: boolean;
  assignedTaskId: string | null;
  assignedCheckoutZoneId: string | null;
  assignedLaneIndex: number | null;
}

export interface TaskEntity {
  taskId: string;
  kind: 'REPLENISH' | 'CHECKOUT_SUPPORT' | 'RETURN_RESTOCK';
  planId: string | null;
  targetId: string;
  stockId: string | null;
  sku: string | null;
  quantity: number;
  reservedQty: number;
  staffId: string;
  sourceZoneId: string;
  status: 'SCHEDULED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  scheduledSimMinute: number;
  startSimMinute: number;
  expectedEndSimMinute: number;
  completedSimMinute: number | null;
  extraLanes: number;
  leaseDurationMin: number | null;
  note: string;
}

export interface IncidentEntity {
  incidentId: string;
  type: IncidentType;
  targetId: string;
  status: IncidentStatus;
  source: 'AUTO' | 'SCRIPTED' | 'MANUAL';
  scheduledStartMin: number;
  durationMin: number;
  intensity: number;
  startedSimMinute: number | null;
  effectEndedSimMinute: number | null;
  resolvedSimMinute: number | null;
  summary: string;
  skippedReason?: string;
}

export interface FeedHealthEntity {
  scopeId: string;
  domain: 'TRAFFIC' | 'QUEUE' | 'STOCK';
  online: boolean;
  offlineSinceSimMinute: number | null;
  lastObservedSimMinute: number;
}

export interface AlertHysteresis {
  warnTicks: number;
  critTicks: number;
  healthyTicks: number;
}

export interface ZoneRuntimeCounters {
  entriesToday: number;
  revenueCentsToday: number;
  recentEntries: { simMinute: number; count: number }[];
  recentRevenueCents: { simMinute: number; cents: number }[];
  dwellSumMin: number;
  dwellCount: number;
}

export interface ScheduledDelivery {
  deliveryId: string;
  dayIndex: number;
  arrivalSimMinute: number;
  items: { stockId: string; qty: number }[];
  received: boolean;
}

export interface RuntimeInternalState {
  schemaVersion: 1;
  runId: string;
  config: RunConfig;
  configHash: string;
  agentPolicy: AgentResponsePolicy;
  revision: number;
  seq: number;
  simMinute: number;
  executionMode: ExecutionMode;
  speed: number;
  dayIndex: number;
  businessDate: string;
  phase: BusinessPhase;
  nextVisitCounter: number;
  nextTxCounter: number;
  nextTaskCounter: number;
  nextIncidentCounter: number;
  nextEpisodeCounter: number;
  totalEntrantsEver: number;
  totalExitedEver: number;
  activeShoppers: ShopperEntity[];
  checkouts: CheckoutZoneRuntime[];
  staff: StaffEntity[];
  stocks: Record<string, StockState>;
  stockMeta: Record<string, { dailyDeliveryQty: number; pickWeight: number }>;
  unmetLog: { simMinute: number; stockId: string; qty: number }[];
  tasks: TaskEntity[];
  deliveries: ScheduledDelivery[];
  incidents: IncidentEntity[];
  incidentCooldowns: Record<string, number>;
  alertEpisodes: AlertEpisode[];
  hysteresis: Record<string, AlertHysteresis>;
  actionTrackers: RuntimeActionTracker[];
  feeds: FeedHealthEntity[];
  zoneCounters: Record<string, ZoneRuntimeCounters>;
  hourlyBuckets: RuntimeHourlyBucket[];
  daily: {
    entrants: number;
    exited: number;
    transactions: number;
    abandonedCheckouts: number;
    revenueCents: number;
    unmetDemandTotal: number;
    exitedBuyers: number;
    exitedTotal: number;
  };
  completedDays: RuntimeDailySummary[];
  recentEvents: RuntimeEvent[];
  processedCommandIds: string[];
  appliedPlanIds: string[];
  signalWindow: TwinSignal[];
  capacityThrottleCount: number;
}

export interface RuntimeCheckpoint {
  schemaVersion: 1;
  modelVersion: string;
  configHash: string;
  lastSeq: number;
  savedAtSimMinute: number;
  state: RuntimeInternalState;
}

export function cloneInternalState(state: RuntimeInternalState): RuntimeInternalState {
  return structuredClone(state);
}

export function createEmptyHourlyBuckets(openMinute: number, closeMinute: number): RuntimeHourlyBucket[] {
  const startHour = Math.floor(openMinute / 60);
  const endHour = Math.ceil(closeMinute / 60);
  const buckets: RuntimeHourlyBucket[] = [];
  for (let h = startHour; h < endHour; h += 1) {
    buckets.push({
      hour: h,
      entrants: 0,
      transactions: 0,
      revenueCents: 0,
      occupancyEnd: 0,
      completed: false,
    });
  }
  return buckets;
}

export function createEmptyZoneCounters(layout: StoreLayout): Record<string, ZoneRuntimeCounters> {
  const map: Record<string, ZoneRuntimeCounters> = {};
  for (const z of layout.zones) {
    map[z.zoneId] = {
      entriesToday: 0,
      revenueCentsToday: 0,
      recentEntries: [],
      recentRevenueCents: [],
      dwellSumMin: 0,
      dwellCount: 0,
    };
  }
  return map;
}

export function initialPhaseForMinute(minuteOfDay: number, openMinute: number, closeMinute: number): BusinessPhase {
  if (minuteOfDay < openMinute - 60) return 'CLOSED';
  if (minuteOfDay < openMinute) return 'PREOPEN';
  if (minuteOfDay < closeMinute) return 'OPEN';
  return 'CLOSED';
}

export function buildInitialState(layout: StoreLayout, config: RunConfig, runId: string): RuntimeInternalState {
  const clock = getShanghaiClockParts(config.startAt);
  const configHash = sha256Hex(JSON.stringify(config)).slice(0, 16);

  const isSingleDay = isSingleDayLoopProfile(config.profileId);
  const isHoliday = isHolidayProfile(config.profileId);

  const staff: StaffEntity[] = DEFAULT_STAFF_ROSTER.map((m) => ({
    staffId: m.staffId,
    role: m.role,
    homeZoneId: m.homeZoneId,
    checkoutQualified: m.checkoutQualified,
    replenishQualified: m.replenishQualified,
    assignedTaskId: null,
    assignedCheckoutZoneId: null,
    assignedLaneIndex: null,
  }));

  const checkoutConfigs = deriveCheckoutConfigs(layout);
  if (isSingleDay) {
    // 单日大卖场排班：常规单日开 4/3/3（共 10 台，保留充足机动应急收银员），节假日开 6/6/6（共 18 台，留 6 台机动）
    const extraCashiersPerBank = isHoliday ? 6 : 4;
    checkoutConfigs.forEach((cfg, idx) => {
      for (let extra = 1; extra <= extraCashiersPerBank; extra += 1) {
        staff.push({
          staffId: `staff-day-c${idx + 1}-${extra}`,
          role: 'CASHIER',
          homeZoneId: cfg.zoneId,
          checkoutQualified: true,
          replenishQualified: false,
          assignedTaskId: null,
          assignedCheckoutZoneId: null,
          assignedLaneIndex: null,
        });
      }
    });
    const extraReplenishers = isHoliday ? 3 : 1;
    for (let r = 1; r <= extraReplenishers; r += 1) {
      staff.push({
        staffId: `staff-day-r${r}`,
        role: 'REPLENISHER',
        homeZoneId: r % 2 === 0 ? 'zone-produce' : 'zone-packaged',
        checkoutQualified: false,
        replenishQualified: true,
        assignedTaskId: null,
        assignedCheckoutZoneId: null,
        assignedLaneIndex: null,
      });
    }
  }

  const checkouts: CheckoutZoneRuntime[] = checkoutConfigs.map((cfg) => {
    const targetSingleDayOpen = isHoliday
      ? Math.min(cfg.totalLanes - 1, 7)
      : Math.min(cfg.totalLanes - 3, Math.max(3, cfg.baseOpenLanes));
    const initialOpenLanes = isSingleDay
      ? Math.max(cfg.baseOpenLanes, targetSingleDayOpen)
      : cfg.baseOpenLanes;
    const lanes: CheckoutLaneState[] = [];
    for (let i = 0; i < cfg.totalLanes; i += 1) {
      let assignedStaff: StaffEntity | undefined;
      if (i < initialOpenLanes) {
        assignedStaff = staff.find(
          (s) =>
            s.checkoutQualified &&
            s.role === 'CASHIER' &&
            s.homeZoneId === cfg.zoneId &&
            s.assignedCheckoutZoneId === null &&
            s.assignedTaskId === null,
        );
        if (!assignedStaff) {
          assignedStaff = staff.find(
            (s) =>
              s.checkoutQualified &&
              s.role === 'CASHIER' &&
              s.assignedCheckoutZoneId === null &&
              s.assignedTaskId === null,
          );
        }
        if (assignedStaff) {
          assignedStaff.assignedCheckoutZoneId = cfg.zoneId;
          assignedStaff.assignedLaneIndex = i;
        }
      }
      lanes.push({
        laneIndex: i,
        status: assignedStaff ? 'OPEN' : 'CLOSED',
        staffId: assignedStaff ? assignedStaff.staffId : null,
        servingVisitId: null,
        serviceEndSimMinute: null,
        leaseUntilSimMinute: null,
        leasePlanId: null,
      });
    }
    return {
      ...cfg,
      lanes,
      queueVisitIds: [],
      transactionsToday: 0,
      abandonedToday: 0,
      recentArrivals: [],
      recentCompletedWaits: [],
    };
  });

  const stocks: Record<string, StockState> = {};
  const stockMeta: Record<string, { dailyDeliveryQty: number; pickWeight: number }> = {};
  const shelfMult = isHoliday ? 6.5 : isSingleDay ? 3.4 : 1;
  const backroomMult = isHoliday ? 8.0 : isSingleDay ? 4.2 : 1;
  const deliveryMult = isHoliday ? 7.2 : isSingleDay ? 3.8 : 1;
  for (const { spec, key } of buildStockKeysForLayout(layout)) {
    const id = stockKeyId(key);
    const openingShelf = Math.round(spec.openingShelf * shelfMult);
    const openingBackroom = Math.round(spec.openingBackroom * backroomMult);
    const targetShelf = Math.round(spec.targetShelf * shelfMult);
    const displayCapacity = spec.displayCapacity !== null ? Math.round(spec.displayCapacity * shelfMult) : null;
    stocks[id] = {
      key,
      skuName: spec.skuName,
      unit: spec.unit,
      unitPriceCents: spec.unitPriceCents,
      openingTotal: openingShelf + openingBackroom,
      receivedTotal: 0,
      soldTotal: 0,
      unmetDemandTotal: 0,
      recentUnmet5m: 0,
      shelfAvailable: openingShelf,
      backroomAvailable: openingBackroom,
      reservedInBasket: 0,
      returnsPending: 0,
      replenishmentInTransit: 0,
      displayCapacity,
      reorderPoint: spec.reorderPoint,
      targetShelf,
    };
    stockMeta[id] = {
      dailyDeliveryQty: Math.round(spec.dailyDeliveryQty * deliveryMult),
      pickWeight: spec.pickWeight,
    };
  }

  const feeds: FeedHealthEntity[] = [];
  for (const z of layout.zones) {
    if (z.zoneType === 'CHECKOUT') {
      feeds.push({ scopeId: z.zoneId, domain: 'QUEUE', online: true, offlineSinceSimMinute: null, lastObservedSimMinute: 0 });
    } else if (z.zoneType !== 'BACKROOM' && z.zoneType !== 'RECEIVING' && z.zoneType !== 'STAFF') {
      feeds.push({ scopeId: z.zoneId, domain: 'TRAFFIC', online: true, offlineSinceSimMinute: null, lastObservedSimMinute: 0 });
    }
  }
  feeds.push({ scopeId: 'stock:all', domain: 'STOCK', online: true, offlineSinceSimMinute: null, lastObservedSimMinute: 0 });

  return {
    schemaVersion: 1,
    runId,
    config,
    configHash,
    agentPolicy: { ...DEFAULT_AGENT_RESPONSE_POLICY },
    revision: 0,
    seq: 0,
    simMinute: 0,
    executionMode: 'RUNNING',
    speed: 120,
    dayIndex: 1,
    businessDate: clock.businessDate,
    phase: initialPhaseForMinute(clock.minuteOfDay, config.openMinute, config.closeMinute),
    nextVisitCounter: 1,
    nextTxCounter: 1,
    nextTaskCounter: 1,
    nextIncidentCounter: 1,
    nextEpisodeCounter: 1,
    totalEntrantsEver: 0,
    totalExitedEver: 0,
    activeShoppers: [],
    checkouts,
    staff,
    stocks,
    stockMeta,
    unmetLog: [],
    tasks: [],
    deliveries: [],
    incidents: [],
    incidentCooldowns: {},
    alertEpisodes: [],
    hysteresis: {},
    actionTrackers: [],
    feeds,
    zoneCounters: createEmptyZoneCounters(layout),
    hourlyBuckets: createEmptyHourlyBuckets(config.openMinute, config.closeMinute),
    daily: {
      entrants: 0,
      exited: 0,
      transactions: 0,
      abandonedCheckouts: 0,
      revenueCents: 0,
      unmetDemandTotal: 0,
      exitedBuyers: 0,
      exitedTotal: 0,
    },
    completedDays: [],
    recentEvents: [],
    processedCommandIds: [],
    appliedPlanIds: [],
    signalWindow: [],
    capacityThrottleCount: 0,
  };
}

export interface ConservationReport {
  ok: boolean;
  violations: string[];
}

export function verifyConservation(state: RuntimeInternalState): ConservationReport {
  const violations: string[] = [];

  // 1. Shopper conservation
  const expectedActive = state.totalEntrantsEver - state.totalExitedEver;
  if (expectedActive !== state.activeShoppers.length) {
    violations.push(
      `shopper_balance_mismatch: totalEntrants(${state.totalEntrantsEver}) - totalExited(${state.totalExitedEver}) != active(${state.activeShoppers.length})`,
    );
  }
  if (state.daily.entrants - state.daily.exited !== state.activeShoppers.length && state.phase !== 'CLOSED') {
    violations.push(
      `daily_shopper_balance_mismatch: dailyEntrants(${state.daily.entrants}) - dailyExited(${state.daily.exited}) != active(${state.activeShoppers.length})`,
    );
  }
  const seenVisits = new Set<string>();
  const basketReservedByStock = new Map<string, number>();
  for (const shopper of state.activeShoppers) {
    if (seenVisits.has(shopper.visitId)) {
      violations.push(`duplicate_active_shopper: ${shopper.visitId}`);
    }
    seenVisits.add(shopper.visitId);
    if (shopper.phase === 'EXITED') {
      violations.push(`exited_shopper_still_active: ${shopper.visitId}`);
    }
    for (const item of shopper.basket) {
      if (item.qty <= 0 || !Number.isInteger(item.qty)) {
        violations.push(`invalid_basket_qty: ${shopper.visitId} ${item.stockId} qty=${item.qty}`);
      }
      basketReservedByStock.set(item.stockId, (basketReservedByStock.get(item.stockId) ?? 0) + item.qty);
    }
  }

  // 2. Checkout queue & lane conservation + staff uniqueness
  const activeStaffAssignments = new Map<string, string>();
  for (const co of state.checkouts) {
    const queuedShoppers = state.activeShoppers.filter((s) => s.phase === 'QUEUED' && s.checkoutZoneId === co.zoneId);
    if (queuedShoppers.length !== co.queueVisitIds.length) {
      violations.push(
        `checkout_queue_mismatch(${co.zoneId}): queueIds(${co.queueVisitIds.length}) != queuedShoppers(${queuedShoppers.length})`,
      );
    }
    const openCount = co.lanes.filter((l) => l.status !== 'CLOSED').length;
    if (openCount > co.totalLanes) {
      violations.push(`checkout_lanes_exceed_capacity(${co.zoneId}): open(${openCount}) > total(${co.totalLanes})`);
    }
    let servingCount = 0;
    for (const lane of co.lanes) {
      if (lane.servingVisitId !== null) {
        servingCount += 1;
        if (!seenVisits.has(lane.servingVisitId)) {
          violations.push(`lane_serving_missing_shopper(${co.zoneId}#${lane.laneIndex}): ${lane.servingVisitId}`);
        }
      }
      if (lane.staffId !== null) {
        const prev = activeStaffAssignments.get(lane.staffId);
        if (prev !== undefined) {
          violations.push(`staff_double_assigned: ${lane.staffId} on ${prev} and ${co.zoneId}#${lane.laneIndex}`);
        }
        activeStaffAssignments.set(lane.staffId, `${co.zoneId}#${lane.laneIndex}`);
        const staffObj = state.staff.find((s) => s.staffId === lane.staffId);
        if (!staffObj || !staffObj.checkoutQualified) {
          violations.push(`unqualified_cashier_assigned: ${lane.staffId} on ${co.zoneId}`);
        }
      }
    }
    const inServiceShoppers = state.activeShoppers.filter((s) => s.phase === 'IN_SERVICE' && s.checkoutZoneId === co.zoneId);
    if (inServiceShoppers.length !== servingCount) {
      violations.push(
        `checkout_inservice_mismatch(${co.zoneId}): laneServing(${servingCount}) != inServiceShoppers(${inServiceShoppers.length})`,
      );
    }
  }
  for (const task of state.tasks) {
    if (task.status === 'RUNNING' && task.kind === 'REPLENISH') {
      const prev = activeStaffAssignments.get(task.staffId);
      if (prev !== undefined) {
        violations.push(`staff_double_assigned: ${task.staffId} on ${prev} and task ${task.taskId}`);
      }
      activeStaffAssignments.set(task.staffId, `task:${task.taskId}`);
    }
  }

  // 3. POS revenue conservation (integer cents)
  let zoneRevenueSum = 0;
  for (const [zId, ctr] of Object.entries(state.zoneCounters)) {
    if (!Number.isInteger(ctr.revenueCentsToday) || ctr.revenueCentsToday < 0) {
      violations.push(`invalid_zone_revenue(${zId}): ${ctr.revenueCentsToday}`);
    }
    zoneRevenueSum += ctr.revenueCentsToday;
  }
  if (zoneRevenueSum !== state.daily.revenueCents) {
    violations.push(`pos_revenue_mismatch: zoneSum(${zoneRevenueSum}) != dailyRevenue(${state.daily.revenueCents})`);
  }

  // 4. Stock ledger conservation
  for (const [stockId, stock] of Object.entries(state.stocks)) {
    const components = [
      stock.openingTotal,
      stock.receivedTotal,
      stock.soldTotal,
      stock.shelfAvailable,
      stock.backroomAvailable,
      stock.reservedInBasket,
      stock.returnsPending,
      stock.replenishmentInTransit,
    ];
    for (const val of components) {
      if (!Number.isInteger(val) || val < 0) {
        violations.push(`negative_or_nonint_stock(${stockId}): ${val}`);
      }
    }
    const lhs = stock.openingTotal + stock.receivedTotal - stock.soldTotal;
    const rhs =
      stock.shelfAvailable +
      stock.backroomAvailable +
      stock.reservedInBasket +
      stock.returnsPending +
      stock.replenishmentInTransit;
    if (lhs !== rhs) {
      violations.push(`stock_ledger_imbalance(${stockId}): lhs(${lhs}) != rhs(${rhs})`);
    }
    if (stock.displayCapacity !== null && stock.shelfAvailable > stock.displayCapacity) {
      violations.push(
        `stock_exceeds_display_capacity(${stockId}): shelf(${stock.shelfAvailable}) > cap(${stock.displayCapacity})`,
      );
    }
    const basketSum = basketReservedByStock.get(stockId) ?? 0;
    if (basketSum !== stock.reservedInBasket) {
      violations.push(`stock_basket_reserved_mismatch(${stockId}): baskets(${basketSum}) != reserved(${stock.reservedInBasket})`);
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * 确定性规范状态哈希（排除 runId 与墙钟字段），用于 AT-01 / AT-18 复现与回放验收。
 */
export function canonicalStateHash(state: RuntimeInternalState): string {
  const canonical = {
    schemaVersion: state.schemaVersion,
    configHash: state.configHash,
    agentPolicy: state.agentPolicy ?? DEFAULT_AGENT_RESPONSE_POLICY,
    simMinute: state.simMinute,
    dayIndex: state.dayIndex,
    businessDate: state.businessDate,
    phase: state.phase,
    totalEntrantsEver: state.totalEntrantsEver,
    totalExitedEver: state.totalExitedEver,
    daily: state.daily,
    completedDays: state.completedDays,
    hourlyBuckets: state.hourlyBuckets,
    checkouts: state.checkouts.map((c) => ({
      zoneId: c.zoneId,
      queueLen: c.queueVisitIds.length,
      queueIds: c.queueVisitIds,
      lanes: c.lanes.map((l) => ({
        laneIndex: l.laneIndex,
        status: l.status,
        staffId: l.staffId,
        servingVisitId: l.servingVisitId,
        serviceEndSimMinute: l.serviceEndSimMinute,
      })),
      transactionsToday: c.transactionsToday,
      abandonedToday: c.abandonedToday,
    })),
    stocks: Object.keys(state.stocks)
      .sort()
      .map((id) => {
        const s = state.stocks[id]!;
        return {
          id,
          opening: s.openingTotal,
          received: s.receivedTotal,
          sold: s.soldTotal,
          unmet: s.unmetDemandTotal,
          shelf: s.shelfAvailable,
          backroom: s.backroomAvailable,
          reserved: s.reservedInBasket,
          returns: s.returnsPending,
          transit: s.replenishmentInTransit,
        };
      }),
    incidents: state.incidents.map((inc) => ({
      type: inc.type,
      targetId: inc.targetId,
      status: inc.status,
      source: inc.source,
      scheduledStartMin: inc.scheduledStartMin,
      startedSimMinute: inc.startedSimMinute,
      effectEndedSimMinute: inc.effectEndedSimMinute,
      resolvedSimMinute: inc.resolvedSimMinute,
    })),
    feeds: state.feeds.map((f) => ({ scopeId: f.scopeId, online: f.online })),
    activeShoppersCount: state.activeShoppers.length,
  };
  return sha256Hex(JSON.stringify(canonical));
}
