import { z } from 'zod';
import { alertSchema, twinSignalSchema, twinSnapshotSchema, type Alert, type TwinSignal, type TwinSnapshot } from './index';

/**
 * YH-TwinOps v3.2 Live Operations Runtime 共享契约。
 * 全部营业、顾客、交易、库存、异常与仿真数据均为合成教学数据（synthetic: true）。
 */

export const RUNTIME_SCHEMA_VERSION = 1 as const;
export const RUNTIME_MODEL_VERSION = 'yh-live-runtime-3.2.4';

export const RUNTIME_MODES = ['NORMAL', 'AUTO_INCIDENTS', 'SCRIPTED_DEMO'] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];

export const BUSINESS_PHASES = ['PREOPEN', 'OPEN', 'DRAINING', 'CLOSED'] as const;
export type BusinessPhase = (typeof BUSINESS_PHASES)[number];

export const EXECUTION_MODES = ['RUNNING', 'PAUSED', 'STOPPED', 'ERROR'] as const;
export type ExecutionMode = (typeof EXECUTION_MODES)[number];

export const SHOPPER_PHASES = ['ENTERING', 'SHOPPING', 'TO_CHECKOUT', 'QUEUED', 'IN_SERVICE', 'EXITING', 'EXITED'] as const;
export type ShopperPhase = (typeof SHOPPER_PHASES)[number];

export const INCIDENT_TYPES = ['CHECKOUT_SURGE', 'SKU_STOCKOUT', 'ZONE_CROWDING', 'SENSOR_OFFLINE'] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

export const INCIDENT_STATUSES = ['SCHEDULED', 'ACTIVE', 'EFFECT_ENDED', 'RECOVERING', 'RESOLVED', 'SKIPPED'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const ALERT_EPISODE_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RECOVERING', 'RESOLVED'] as const;
export type AlertEpisodeStatus = (typeof ALERT_EPISODE_STATUSES)[number];

export const APPROVAL_EXECUTION_STATUSES = [
  'NOT_SCHEDULED',
  'SCHEDULED',
  'RUNNING',
  'COMPLETED',
  'FAILED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type ApprovalExecutionStatus = (typeof APPROVAL_EXECUTION_STATUSES)[number];

const isoTimestamp = z
  .string()
  .min(1)
  .refine((v) => !Number.isNaN(Date.parse(v)), { message: '必须是可解析的 ISO 时间戳' });

export const agentResponsePolicySchema = z.object({
  /** 是否开启 AI 自主响应执行（关闭时仅触发预警提示与人工建议；开启后越过阈值自动派发补货/开台支援） */
  autoResponseEnabled: z.boolean().default(false),
  /** 货架补货触发阈值：货架余量 ≤ 目标陈列的该比例时触发补货（0.20~0.90，默认 0.30） */
  stockReorderRatio: z.number().finite().min(0.2).max(0.9).default(0.3),
  /** 是否启用 3 分钟加急补货通道（关闭时为 6 分钟常规补货） */
  expeditedReplenish: z.boolean().default(false),
  /** 收银排队预警阈值（人，3~15，默认 8） */
  checkoutWarnQueue: z.number().int().min(3).max(15).default(8),
  /** 收银自动支援开台阈值（人，2~18，默认 10；需开启 autoResponseEnabled） */
  checkoutAutoOpenQueue: z.number().int().min(2).max(18).default(10),
  /** 区域拥堵预警阈值（占教学容量比例，0.50~1.00，默认 0.80） */
  zoneCrowdingWarnRatio: z.number().finite().min(0.5).max(1.0).default(0.8),
});
export type AgentResponsePolicy = z.infer<typeof agentResponsePolicySchema>;

export const DEFAULT_AGENT_RESPONSE_POLICY: AgentResponsePolicy = {
  autoResponseEnabled: false,
  stockReorderRatio: 0.3,
  expeditedReplenish: false,
  checkoutWarnQueue: 8,
  checkoutAutoOpenQueue: 10,
  zoneCrowdingWarnRatio: 0.8,
};

export const runConfigSchema = z
  .object({
    seed: z.number().int().min(0).max(2_147_483_647),
    modelVersion: z.string().min(1),
    storeId: z.string().min(1),
    layoutRevision: z.string().min(1),
    catalogRevision: z.string().min(1),
    startAt: isoTimestamp,
    openMinute: z.number().int().min(60).max(1200),
    closeMinute: z.number().int().min(120).max(1380),
    drainMaxMin: z.number().int().min(15).max(60),
    autoLoop: z.boolean(),
    mode: z.enum(RUNTIME_MODES),
    profileId: z.string().min(1),
    synthetic: z.literal(true),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.closeMinute <= cfg.openMinute) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['closeMinute'], message: 'closeMinute 必须大于 openMinute' });
    }
    if (cfg.closeMinute + cfg.drainMaxMin > 1380) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['drainMaxMin'],
        message: 'P0 默认清场窗口必须在 23:00 (1380) 前完成，拒绝跨午夜清场',
      });
    }
  });
export type RunConfig = z.infer<typeof runConfigSchema>;

export const runtimeRefSchema = z.object({
  runId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  simAt: isoTimestamp,
  layoutRevision: z.string().min(1),
  modelVersion: z.string().min(1),
  snapshotId: z.string().min(1),
});
export type RuntimeRef = z.infer<typeof runtimeRefSchema>;

export const stockKeySchema = z
  .object({
    storeId: z.string().min(1),
    sku: z.string().min(1),
    scope: z.enum(['FIXTURE', 'ZONE_POOL']),
    zoneId: z.string().min(1),
    fixtureId: z.string().min(1).optional(),
  })
  .superRefine((key, ctx) => {
    if (key.scope === 'FIXTURE' && !key.fixtureId) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['fixtureId'], message: 'FIXTURE 作用域必须提供 fixtureId' });
    }
  });
export type StockKey = z.infer<typeof stockKeySchema>;

export function stockKeyId(key: StockKey): string {
  return key.scope === 'FIXTURE'
    ? `${key.storeId}|FIXTURE|${key.fixtureId}|${key.sku}`
    : `${key.storeId}|ZONE_POOL|${key.zoneId}|${key.sku}`;
}

export const stockStateSchema = z.object({
  key: stockKeySchema,
  skuName: z.string().min(1),
  unit: z.string().min(1),
  unitPriceCents: z.number().int().positive(),
  openingTotal: z.number().int().nonnegative(),
  receivedTotal: z.number().int().nonnegative(),
  soldTotal: z.number().int().nonnegative(),
  unmetDemandTotal: z.number().int().nonnegative(),
  recentUnmet5m: z.number().int().nonnegative(),
  shelfAvailable: z.number().int().nonnegative(),
  backroomAvailable: z.number().int().nonnegative(),
  reservedInBasket: z.number().int().nonnegative(),
  returnsPending: z.number().int().nonnegative(),
  replenishmentInTransit: z.number().int().nonnegative(),
  displayCapacity: z.number().int().positive().nullable(),
  reorderPoint: z.number().int().nonnegative(),
  targetShelf: z.number().int().positive(),
});
export type StockState = z.infer<typeof stockStateSchema>;

export const runtimeStockReadingSchema = z.object({
  stockId: z.string().min(1),
  key: stockKeySchema,
  skuName: z.string().min(1),
  unit: z.string().min(1),
  unitPriceCents: z.number().int().positive(),
  shelfAvailable: z.number().int().nonnegative().nullable(),
  backroomAvailable: z.number().int().nonnegative().nullable(),
  reservedInBasket: z.number().int().nonnegative().nullable(),
  replenishmentInTransit: z.number().int().nonnegative().nullable(),
  displayCapacity: z.number().int().positive().nullable(),
  reorderPoint: z.number().int().nonnegative(),
  unmetDemandTotal: z.number().int().nonnegative(),
  recentUnmet5m: z.number().int().nonnegative(),
  soldTotal: z.number().int().nonnegative(),
  status: z.enum(['NORMAL', 'LOW', 'SHELF_OUT_BACKROOM_OK', 'STORE_OUT', 'UNKNOWN']),
  observedAt: isoTimestamp.nullable(),
  sourceId: z.string().min(1),
  kind: z.enum(['OBSERVED', 'SIMULATED', 'UNKNOWN']),
  synthetic: z.literal(true),
  activeReplenishmentTaskId: z.string().nullable(),
});
export type RuntimeStockReading = z.infer<typeof runtimeStockReadingSchema>;

export const runtimeEventEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  eventId: z.string().min(1),
  runId: z.string().min(1),
  seq: z.number().int().positive(),
  at: isoTimestamp,
  simMinute: z.number().int().nonnegative(),
  type: z.enum([
    'BusinessDayStarted',
    'StoreOpened',
    'StoreClosing',
    'BusinessDayClosed',
    'ShopperEntered',
    'ShopperMovedZone',
    'ShopperExited',
    'ItemRequested',
    'ItemPicked',
    'DemandUnfulfilled',
    'BasketReturned',
    'CheckoutQueued',
    'CheckoutServiceStarted',
    'CheckoutServiceCompleted',
    'CheckoutAbandoned',
    'SaleCompleted',
    'DeliveryScheduled',
    'DeliveryReceived',
    'ReplenishmentRequested',
    'ReplenishmentStarted',
    'ReplenishmentCompleted',
    'ReturnedToShelf',
    'StaffShiftChanged',
    'LaneOpened',
    'LaneClosed',
    'TaskScheduled',
    'TaskCompleted',
    'TaskFailed',
    'IncidentScheduled',
    'IncidentStarted',
    'IncidentEffectEnded',
    'IncidentResolved',
    'IncidentSkipped',
    'FeedOffline',
    'FeedRestored',
    'ActionApproved',
    'ActionScheduled',
    'ActionApplied',
    'ActionRejected',
    'ActionExpired',
    'ActionCompleted',
    'ActionCancelled',
    'AgentPolicyUpdated',
    'AgentAutoResponseTriggered',
  ]),
  payload: z.record(z.string(), z.unknown()),
  publicVisible: z.boolean().default(true),
  causeEventId: z.string().min(1).optional(),
  incidentId: z.string().min(1).optional(),
  commandId: z.string().min(1).optional(),
  synthetic: z.literal(true),
});
export type RuntimeEvent = z.infer<typeof runtimeEventEnvelopeSchema>;

export const runtimeInterventionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('KEEP_CURRENT'),
    label: z.string().min(1).default('A 保持现状'),
  }),
  z.object({
    kind: z.literal('OPEN_LANE_WITH_STAFF'),
    label: z.string().min(1),
    checkoutZoneId: z.string().min(1),
    extraLanes: z.number().int().min(1).max(3),
    durationMin: z.number().int().min(10).max(120).default(30),
    staffWageCnyPerHour: z.number().min(0).max(500).optional(),
    maxExtraCostCny: z.number().min(0).max(10_000).optional(),
  }),
  z.object({
    kind: z.literal('REPLENISH_SHELF'),
    label: z.string().min(1),
    stockId: z.string().min(1),
    quantity: z.number().int().min(1).max(200),
    expedited: z.boolean().default(true),
  }),
]);
export type RuntimeIntervention = z.infer<typeof runtimeInterventionSchema>;

export const runtimeCommandSchema = z.discriminatedUnion('type', [
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('PAUSE'),
    payload: z.object({}).strict().default({}),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('RESUME'),
    payload: z.object({}).strict().default({}),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('STEP'),
    payload: z.object({ minutes: z.number().int().min(1).max(120).default(1) }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('SET_SPEED'),
    payload: z.object({ speed: z.number().finite().min(1).max(360) }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('SET_AUTO_LOOP'),
    payload: z.object({ autoLoop: z.boolean() }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('INJECT_INCIDENT'),
    payload: z
      .object({
        incidentType: z.enum(INCIDENT_TYPES),
        targetId: z.string().min(1).optional(),
        durationMin: z.number().int().min(5).max(120).optional(),
        intensity: z.number().finite().min(0.5).max(5).optional(),
      })
      .strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('END_INCIDENT'),
    payload: z.object({ incidentId: z.string().min(1) }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('RESTORE_FEED'),
    payload: z.object({ scopeId: z.string().min(1) }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('APPLY_APPROVED_ACTION'),
    payload: z
      .object({
        planId: z.string().min(1),
        resultId: z.string().min(1).optional(),
        approvedBy: z.string().min(1).default('店长'),
        intervention: runtimeInterventionSchema,
      })
      .strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('CANCEL_PENDING_ACTION'),
    payload: z.object({ planId: z.string().min(1), reason: z.string().min(1).default('店长取消') }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('ACK_ALERT'),
    payload: z.object({ episodeId: z.string().min(1) }).strict(),
  }),
  z.object({
    commandId: z.string().min(1),
    runId: z.string().min(1),
    expectedRevision: z.number().int().nonnegative().optional(),
    type: z.literal('UPDATE_AGENT_POLICY'),
    payload: agentResponsePolicySchema.partial().strict(),
  }),
]);
export type RuntimeCommand = z.infer<typeof runtimeCommandSchema>;

export interface RenderShopperSample {
  visitId: string;
  zoneId: string;
  phase: ShopperPhase;
  x: number;
  z: number;
  yaw: number;
  walking: boolean;
  hasBasket: boolean;
  checkoutZoneId?: string;
  queueIndex?: number;
  laneIndex?: number;
  variantSeed: number;
}

export interface RuntimeCheckoutView {
  zoneId: string;
  name: string;
  totalLanes: number;
  openLanes: number;
  inServiceCount: number;
  queueLength: number | null;
  trueQueueLength?: number;
  avgCompletedWaitMin: number | null;
  longestCurrentWaitMin: number | null;
  estimatedWaitMin: number | null;
  arrivalRatePerMin: number | null;
  serviceRatePerLanePerMin: number | null;
  qualifiedAvailableStaff: number;
  assignedStaffIds: string[];
  transactionsToday: number;
  abandonedToday: number;
  feedOnline: boolean;
  overflowCount: number;
}

export interface RuntimeZoneView {
  zoneId: string;
  name: string;
  zoneType: string;
  occupancy: number | null;
  capacityLimit: number | null;
  occupancyRatio: number | null;
  entriesToday: number;
  recentEntries15m: number | null;
  revenueCentsToday: number;
  recentRevenueCents15m: number | null;
  averageDwellMin: number;
  feedOnline: boolean;
  stockAlertCount: number;
}

export interface RuntimeHourlyBucket {
  hour: number;
  entrants: number;
  transactions: number;
  revenueCents: number;
  occupancyEnd: number;
  completed: boolean;
}

export interface RuntimeDailySummary {
  dayIndex: number;
  businessDate: string;
  weekdayType: 'weekday' | 'weekend';
  entrants: number;
  exited: number;
  inStore: number;
  transactions: number;
  abandonedCheckouts: number;
  revenueCents: number;
  basketCents: number | null;
  txPerEntrantRatio: number;
  cohortConversion: number | null;
  unmetDemandTotal: number;
}

export interface RuntimeIncidentPublic {
  incidentId: string;
  type: IncidentType;
  targetId: string;
  status: IncidentStatus;
  source: 'AUTO' | 'SCRIPTED' | 'MANUAL';
  startedAt: string | null;
  effectEndedAt: string | null;
  resolvedAt: string | null;
  summary: string;
  skippedReason?: string;
}

export interface AlertEpisode {
  episodeId: string;
  runId: string;
  rule: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL' | 'UNKNOWN';
  status: AlertEpisodeStatus;
  targetId: string;
  zoneId: string;
  metric: string;
  reason: string;
  suggestedRole: string;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  peakValue: number | null;
  currentValue: number | null;
  evidenceIds: string[];
  relatedIncidentId: string | null;
  relatedPlanIds: string[];
}

export interface RuntimeTaskView {
  taskId: string;
  kind: 'REPLENISH' | 'CHECKOUT_SUPPORT' | 'RETURN_RESTOCK';
  planId: string | null;
  targetId: string;
  sku: string | null;
  quantity: number;
  staffId: string;
  sourceZoneId: string;
  status: 'SCHEDULED' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  scheduledAt: string;
  startedAt: string | null;
  expectedEndAt: string;
  completedAt: string | null;
  note: string;
}

export interface RuntimeActionTracker {
  planId: string;
  resultId: string | null;
  label: string;
  intervention: RuntimeIntervention;
  approvedAt: string;
  approvedBy: string;
  executionStatus: ApprovalExecutionStatus;
  baselineMetrics: {
    simAt: string;
    queueLength: number | null;
    shelfAvailable: number | null;
    unmetDemandTotal: number;
  };
  followUpMetrics: {
    after5m?: { simAt: string; queueLength: number | null; shelfAvailable: number | null; unmetDemandTotal: number };
    after15m?: { simAt: string; queueLength: number | null; shelfAvailable: number | null; unmetDemandTotal: number };
    after30m?: { simAt: string; queueLength: number | null; shelfAvailable: number | null; unmetDemandTotal: number };
  };
  note: string;
}

export interface RuntimeView {
  schemaVersion: 1;
  synthetic: true;
  ref: RuntimeRef;
  config: RunConfig;
  agentPolicy: AgentResponsePolicy;
  executionMode: ExecutionMode;
  speed: number;
  effectiveSpeed: number;
  dayIndex: number;
  businessDate: string;
  weekdayLabel: string;
  minuteOfDay: number;
  phase: BusinessPhase;
  dailyKpis: RuntimeDailySummary;
  completedDays: RuntimeDailySummary[];
  hourlySeries: RuntimeHourlyBucket[];
  zoneStates: RuntimeZoneView[];
  checkoutStates: RuntimeCheckoutView[];
  stockReadings: RuntimeStockReading[];
  stockCoverage: {
    trackedCount: number;
    fixtureTrackedCount: number;
    zonePoolTrackedCount: number;
    shelfOutCount: number;
    storeOutCount: number;
    unknownCount: number;
  };
  alerts: Alert[];
  alertEpisodes: AlertEpisode[];
  incidents: RuntimeIncidentPublic[];
  activeTasks: RuntimeTaskView[];
  actionTrackers: RuntimeActionTracker[];
  recentEvents: RuntimeEvent[];
  feedHealth: { scopeId: string; domain: string; online: boolean; offlineSince: string | null }[];
  renderSamples: RenderShopperSample[];
  renderSampleBudget: {
    observedInStore: number | null;
    sampledCount: number;
    maxBudget: number;
  };
  twinSnapshot: TwinSnapshot;
  signals: TwinSignal[];
}

export interface StatDistribution {
  mean: number;
  std: number;
  min: number;
  max: number;
}

export interface ScenarioBranchResult {
  branchId: string;
  label: string;
  intervention: RuntimeIntervention;
  ok: boolean;
  rejectedReason?: string;
  metrics?: {
    avgWaitMin: StatDistribution;
    p95WaitMin: StatDistribution;
    maxBacklog: StatDistribution;
    endBacklog: StatDistribution;
    completedCheckouts: StatDistribution;
    abandonedCount: StatDistribution;
    stockoutMinutes: StatDistribution;
    unmetDemand: StatDistribution;
    endShelfAvailable: StatDistribution;
    endBackroomAvailable: StatDistribution;
    recoveryMin: number | null;
  };
  extraStaffHours: number;
  extraCostCny: number | null;
  timeline: { tMin: number; queueLength: number; shelfAvailable: number | null; unmetDemand: number }[];
  assumptions: Record<string, unknown>;
}

export interface ScenarioComparison {
  resultId: string;
  runId: string;
  baselineRef: RuntimeRef;
  modelVersion: string;
  seed: number;
  horizonMin: number;
  replications: number;
  synthetic: true;
  targetType: 'CHECKOUT' | 'STOCK';
  targetId: string;
  branches: ScenarioBranchResult[];
  note: string;
}

export { alertSchema, twinSignalSchema, twinSnapshotSchema };
