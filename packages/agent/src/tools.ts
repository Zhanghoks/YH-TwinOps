import {
  METRICS,
  isDecisionUsable,
  type RuntimeEvent,
  type RuntimeIntervention,
  type RuntimeView,
  type ScenarioComparison,
  type SignalKind,
  type TwinSignal,
  type TwinSnapshot,
  type ZoneState,
} from '@yh/contracts';
import type { WhatIfSimulationRequest } from '@yh/operating-runtime';
import { sumMetricInWindow } from '@yh/twin-state';
import { checkoutBaseline, runCheckoutScenario, TEACHING_WAGE_CNY_PER_HOUR, type CheckoutScenario } from '@yh/simulation';

/**
 * S3 接缝：Agent 工具层是 S1+S2+v3.2 Runtime 的函数组合。
 * 铁律：数值全部来自确定性计算；每个结果带证据（signal id / 时间 / 来源 / 分级）；
 * 数据不足或离线时如实返回 UNKNOWN，绝不补数，LLM 无写权限。
 */

export const DEFAULT_AGENT_SEED = 42;

export interface AgentEvidence {
  signalId: string;
  metric: string;
  observedAt: string;
  sourceId: string;
  kind: SignalKind;
  synthetic: boolean;
  confidence: number | null;
}

export interface AgentToolResult {
  status: 'OK' | 'UNKNOWN' | 'ERROR';
  message?: string;
  data: Record<string, unknown>;
  evidence: AgentEvidence[];
}

export interface AgentRuntimeContext {
  view: RuntimeView;
  simulate?: (request: WhatIfSimulationRequest) => ScenarioComparison;
  queryEvents?: (filter: { type?: string; targetId?: string; limit?: number }) => RuntimeEvent[];
}

export interface AgentTools {
  get_store_overview(): AgentToolResult;
  get_zone_snapshot(args: { zoneId: string }): AgentToolResult;
  query_sales(args: { windowMin: number; zoneId?: string }): AgentToolResult;
  query_traffic(args: { windowMin: number; zoneId?: string }): AgentToolResult;
  query_operational_alerts(): AgentToolResult;
  explain_data_gap(args: { zoneId: string; metric?: string }): AgentToolResult;
  simulate_intervention(args: { scenario: CheckoutScenario; seed?: number }): AgentToolResult;
  compare_scenarios(args: { seed?: number }): AgentToolResult;
  propose_action_plan(args: { scenarioId: string; scenario: CheckoutScenario; seed?: number }): AgentToolResult;
  // v3.2 Live Operations Runtime 只读查询与分叉推演工具
  get_runtime_status(): AgentToolResult;
  query_runtime_events(args?: { type?: string; targetId?: string; limit?: number }): AgentToolResult;
  get_checkout_status(args?: { checkoutZoneId?: string }): AgentToolResult;
  get_stock_context(args?: { sku?: string; fixtureId?: string; zoneId?: string }): AgentToolResult;
  simulate_runtime_intervention(args: {
    targetType: 'CHECKOUT' | 'STOCK';
    targetId: string;
    actions: RuntimeIntervention[];
    horizonMin?: number;
    seed?: number;
  }): AgentToolResult;
}

function evidenceOf(signal: TwinSignal): AgentEvidence {
  return {
    signalId: signal.id,
    metric: signal.metric,
    observedAt: signal.observedAt,
    sourceId: signal.sourceId,
    kind: signal.kind,
    synthetic: signal.synthetic,
    confidence: signal.confidence ?? null,
  };
}

function evidenceFromReading(zone: ZoneState, metric: string): AgentEvidence[] {
  const reading = zone.kpis[metric];
  if (reading === undefined) return [];
  return [
    {
      signalId: reading.evidenceIds[0] ?? 'unattributed',
      metric,
      observedAt: reading.observedAt,
      sourceId: reading.sourceId,
      kind: reading.kind,
      synthetic: reading.synthetic,
      confidence: reading.confidence,
    },
  ];
}

function windowQuery(
  deps: { signals: TwinSignal[]; asOf: string },
  metric: string,
  args: { windowMin: number; zoneId?: string },
  emptyHint: string,
): AgentToolResult {
  const scope = args.zoneId === undefined ? {} : { zoneId: args.zoneId };
  const { sum, evidenceIds } = sumMetricInWindow(deps.signals, metric, deps.asOf, args.windowMin, scope);
  if (evidenceIds.length === 0) {
    return {
      status: 'UNKNOWN',
      message: `窗口内没有可用的 ${metric} 观测（scope=${args.zoneId ?? '全店'}）——${emptyHint}`,
      data: { windowMin: args.windowMin, zoneId: args.zoneId ?? null, sum: null },
      evidence: [],
    };
  }
  const byId = new Map(deps.signals.map((s) => [s.id, s]));
  return {
    status: 'OK',
    data: { windowMin: args.windowMin, zoneId: args.zoneId ?? '全店', sum, sampleCount: evidenceIds.length },
    evidence: evidenceIds.flatMap((id) => {
      const signal = byId.get(id);
      return signal === undefined ? [] : [evidenceOf(signal)];
    }),
  };
}

export interface AgentToolDeps {
  snapshot: TwinSnapshot;
  signals: TwinSignal[];
  runScenario?: typeof runCheckoutScenario;
  defaultSeed?: number;
  runtimeContext?: AgentRuntimeContext;
}

export function createAgentTools(deps: AgentToolDeps): AgentTools {
  const { snapshot, signals, runtimeContext } = deps;
  const runScenario = deps.runScenario ?? runCheckoutScenario;
  const defaultSeed = deps.defaultSeed ?? DEFAULT_AGENT_SEED;
  const asOf = snapshot.atTime;
  const checkoutZoneId = () => Object.values(snapshot.zones).find((z) => z.zoneType === 'CHECKOUT')?.zoneId ?? '';
  const alertsEvidence = (): AgentEvidence[] =>
    snapshot.alerts.flatMap((a) => {
      const zone = snapshot.zones[a.zoneId];
      return zone === undefined ? [] : evidenceFromReading(zone, a.metric);
    });

  return {
    get_store_overview: () => ({
      status: 'OK',
      data: {
        storeId: snapshot.storeId,
        snapshotId: snapshot.snapshotId,
        atTime: asOf,
        ...(runtimeContext
          ? {
              runId: runtimeContext.view.ref.runId,
              revision: runtimeContext.view.ref.revision,
              phase: runtimeContext.view.phase,
              dayIndex: runtimeContext.view.dayIndex,
              businessDate: runtimeContext.view.businessDate,
              dailyKpis: runtimeContext.view.dailyKpis,
              offlineFeeds: runtimeContext.view.feedHealth.filter((f) => !f.online),
              zoneRankings: runtimeContext.view.zoneStates
                .filter((z) => z.feedOnline && z.occupancy !== null && z.capacityLimit !== null)
                .map((z) => ({
                  zoneId: z.zoneId,
                  name: z.name,
                  occupancy: z.occupancy,
                  capacityLimit: z.capacityLimit,
                  occupancyRatio: z.occupancyRatio,
                }))
                .sort((a, b) => (b.occupancyRatio ?? 0) - (a.occupancyRatio ?? 0)),
            }
          : {}),
        topAlerts: snapshot.alerts.map((a) => ({ alertId: a.alertId, severity: a.severity, zoneId: a.zoneId, reason: a.reason, rule: a.rule })),
        zones: Object.values(snapshot.zones).map((zone) => {
          const queueReading = zone.kpis[METRICS.queueLength];
          return {
            zoneId: zone.zoneId,
            zoneType: zone.zoneType,
            queueLength: isDecisionUsable(queueReading) ? queueReading.value : null,
            lastObservedAt: zone.coverage.lastObservedAt,
            freshnessMin: zone.coverage.freshnessMin,
            unknownMetrics: Object.values(zone.kpis).filter((r) => r.kind === 'UNKNOWN').length,
            staleMetrics: zone.coverage.staleCount,
          };
        }),
        coverage: snapshot.coverage,
      },
      evidence: alertsEvidence(),
    }),

    get_zone_snapshot: ({ zoneId }) => {
      const zone = snapshot.zones[zoneId];
      if (zone === undefined) {
        return {
          status: 'UNKNOWN',
          message: `布局中不存在分区 ${zoneId}（不引用不存在的证据）`,
          data: { zoneId },
          evidence: [],
        };
      }
      const rtZone = runtimeContext?.view.zoneStates.find((z) => z.zoneId === zoneId);
      return {
        status: 'OK',
        data: {
          zoneId: zone.zoneId,
          zoneType: zone.zoneType,
          ...(rtZone ? { runtimeZone: rtZone } : {}),
          kpis: Object.values(zone.kpis).map((r) => ({
            metric: r.metric,
            value: r.value,
            kind: r.kind,
            stale: r.stale,
            unit: r.unit,
            observedAt: r.observedAt,
            sourceId: r.sourceId,
          })),
          fixtures: Object.values(zone.fixtures).map((f) => ({ fixtureId: f.fixtureId, fixtureType: f.fixtureType, capacity: f.capacity })),
          coverage: zone.coverage,
          alerts: snapshot.alerts.filter((a) => a.zoneId === zoneId).map((a) => ({ alertId: a.alertId, severity: a.severity, reason: a.reason })),
        },
        evidence: Object.values(zone.kpis).flatMap((r) => evidenceFromReading(zone, r.metric)),
      };
    },

    query_sales: ({ windowMin, zoneId }) =>
      windowQuery({ signals, asOf }, METRICS.salesAmount, { windowMin, zoneId }, '不能给出销售额'),

    query_traffic: ({ windowMin, zoneId }) =>
      windowQuery({ signals, asOf }, METRICS.trafficCount, { windowMin, zoneId }, '可能是无传感器、信号过期或计数源离线'),

    query_operational_alerts: () => ({
      status: 'OK',
      data: {
        alerts: snapshot.alerts.map((a) => ({
          alertId: a.alertId,
          severity: a.severity,
          zoneId: a.zoneId,
          metric: a.metric,
          rule: a.rule,
          reason: a.reason,
          suggestedRole: a.suggestedRole,
        })),
        ...(runtimeContext ? { alertEpisodes: runtimeContext.view.alertEpisodes.filter((e) => e.status !== 'RESOLVED') } : {}),
        counts: snapshot.alerts.reduce<Record<string, number>>((acc, a) => ({ ...acc, [a.severity]: (acc[a.severity] ?? 0) + 1 }), {}),
      },
      evidence: alertsEvidence(),
    }),

    explain_data_gap: ({ zoneId, metric }) => {
      const zone = snapshot.zones[zoneId];
      if (zone === undefined) {
        return { status: 'UNKNOWN', message: `布局中不存在分区 ${zoneId}`, data: { zoneId, metric: metric ?? null, cause: 'no-such-zone' }, evidence: [] };
      }
      const offlineFeed = runtimeContext?.view.feedHealth.find((f) => f.scopeId === zoneId && !f.online);
      if (offlineFeed) {
        return {
          status: 'UNKNOWN',
          message: `分区 ${zoneId} 的 ${offlineFeed.domain} 采集源已离线（自 ${offlineFeed.offlineSince ?? '未知时刻'}），当前读数为 UNKNOWN，不可按 0 人或正常解释；建议恢复数据源或人工巡检。`,
          data: { zoneId, metric: metric ?? null, cause: 'feed-offline', offlineSince: offlineFeed.offlineSince, domain: offlineFeed.domain },
          evidence: Object.values(zone.kpis).flatMap((r) => evidenceFromReading(zone, r.metric)),
        };
      }
      if (metric !== undefined && zone.kpis[metric] === undefined) {
        return {
          status: 'UNKNOWN',
          message: `分区 ${zoneId} 从未上报过 ${metric}——该指标可能没有布置传感器或未接入适配器`,
          data: { zoneId, metric, cause: 'never-reported', suggestion: `为 ${zoneId} 接入 ${metric} 数据源，或安排人工巡检上报` },
          evidence: [],
        };
      }
      const candidates = metric === undefined ? Object.values(zone.kpis) : [zone.kpis[metric] as (typeof zone.kpis)[string]];
      const staleOnes = candidates.filter((r) => r.stale);
      const unknownOnes = candidates.filter((r) => r.kind === 'UNKNOWN' && !r.stale);
      if (staleOnes.length > 0) {
        const worst = staleOnes.reduce((a, b) => (Date.parse(a.observedAt) <= Date.parse(b.observedAt) ? a : b));
        return {
          status: 'UNKNOWN',
          message: `分区 ${zoneId} 的数据已过期：最后一次观测 ${worst.observedAt}（${worst.metric}），超出新鲜度阈值`,
          data: { zoneId, metric: metric ?? null, cause: 'stale', lastObservedAt: worst.observedAt, sourceId: worst.sourceId },
          evidence: evidenceFromReading(zone, worst.metric),
        };
      }
      if (unknownOnes.length > 0) {
        return {
          status: 'UNKNOWN',
          message: `分区 ${zoneId} 的数据源上报为 UNKNOWN（离线或无计数），不能推断现场情况`,
          data: { zoneId, metric: metric ?? null, cause: 'offline', suggestion: '检查传感器/计数器在线状态，或安排人工盘点' },
          evidence: unknownOnes.flatMap((r) => evidenceFromReading(zone, r.metric)),
        };
      }
      if (candidates.length === 0) {
        return {
          status: 'OK',
          message: `分区 ${zoneId} 没有任何 KPI 读数——仅凭现有数据无法区分"无传感器覆盖"还是"无人在场"（两种情形的表现相同）；需要接入计数源或安排人工巡检来验证`,
          data: { zoneId, metric: metric ?? null, cause: 'empty-zone', suggestion: '接入匿名区域计数器，或在巡检 App 上报在场人数' },
          evidence: [],
        };
      }
      return {
        status: 'OK',
        message: `分区 ${zoneId} 当前数据可用，没有数据盲区`,
        data: { zoneId, metric: metric ?? null, cause: 'covered', usableMetrics: candidates.filter((r) => !r.stale && r.kind !== 'UNKNOWN').map((r) => r.metric) },
        evidence: candidates.flatMap((r) => evidenceFromReading(zone, r.metric)),
      };
    },

    simulate_intervention: ({ scenario, seed }) => {
      const evalResult = runScenario(snapshot, scenario, seed ?? defaultSeed);
      if (!evalResult.ok) {
        return { status: 'ERROR', message: evalResult.why, data: { scenarioName: scenario.name }, evidence: [] };
      }
      const checkoutZone = snapshot.zones[checkoutZoneId()];
      return {
        status: 'OK',
        data: { scenario: evalResult.result },
        evidence: checkoutZone === undefined ? [] : evidenceFromReading(checkoutZone, METRICS.checkoutArrivalsPerMin),
      };
    },

    compare_scenarios: ({ seed }) => {
      const baselineEval = checkoutBaseline(snapshot);
      if (!baselineEval.ok) {
        return { status: 'UNKNOWN', message: `无法构建对比基线：${baselineEval.missing.join('；')}`, data: {}, evidence: [] };
      }
      const checkoutZone = snapshot.zones[checkoutZoneId()];
      const lanesReading = checkoutZone?.kpis[METRICS.checkoutLanesOpen];
      const lanesOpenNow = isDecisionUsable(lanesReading) ? lanesReading.value : baselineEval.baseline.totalLanes;
      const lanesAllOpen = lanesOpenNow >= baselineEval.baseline.totalLanes;
      const trio: CheckoutScenario[] = [
        { name: 'A 保持现状', lanesOpen: lanesOpenNow, extraStaff: 0, horizonMin: 30 },
        {
          name: lanesAllOpen ? 'B 无法增开（通道已全开）' : 'B 增开 1 条通道',
          lanesOpen: Math.min(lanesOpenNow + 1, baselineEval.baseline.totalLanes),
          extraStaff: 0,
          horizonMin: 30,
        },
        { name: 'C 调 1 人支援收银', lanesOpen: lanesOpenNow, extraStaff: 1, horizonMin: 30, staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR },
      ];
      const results = trio.map((scenario) => {
        const evalResult = runScenario(snapshot, scenario, seed ?? defaultSeed);
        return evalResult.ok
          ? {
              name: scenario.name,
              ok: true as const,
              avgWaitMin: evalResult.result.metrics.avgWaitMin,
              p95WaitMin: evalResult.result.metrics.p95WaitMin,
              maxBacklog: evalResult.result.metrics.maxBacklog,
              extraStaffHours: evalResult.result.extraStaffHours,
              extraCostCny: evalResult.result.extraCostCny,
              laneChangeCount: evalResult.result.laneChangeCount,
            }
          : { name: scenario.name, ok: false as const, why: evalResult.why };
      });
      const lanesOpenAssumed = !(checkoutZone !== undefined && isDecisionUsable(checkoutZone.kpis[METRICS.checkoutLanesOpen]));
      return {
        status: results.every((r) => r.ok) ? 'OK' : 'UNKNOWN',
        data: {
          snapshotId: snapshot.snapshotId,
          seed: seed ?? defaultSeed,
          scenarios: results,
          lanesOpenNow,
          lanesOpenAssumed,
          note: lanesOpenAssumed
            ? `模拟情景对比，同种子同客流假设；当前开放通道数无可用观测，方案 A 按通道总数 ${baselineEval.baseline.totalLanes} 假设全开（不是观测到的"现状"）；不是真实预测`
            : '模拟情景对比，同种子同客流假设；不是真实预测',
        },
        evidence: checkoutZone === undefined ? [] : evidenceFromReading(checkoutZone, METRICS.queueLength),
      };
    },

    propose_action_plan: ({ scenarioId, scenario, seed }) => {
      const evalResult = runScenario(snapshot, scenario, seed ?? defaultSeed);
      return {
        status: 'OK',
        data: {
          planId: `plan-${scenarioId}-${snapshot.snapshotId}`,
          scenarioId,
          scenarioName: scenario.name,
          requiresApproval: true,
          sandboxOnly: true,
          steps: [
            `由收银主管确认「${scenario.name}」的可执行性（通道数 ${scenario.lanesOpen}，临时支援 ${scenario.extraStaff} 人）`,
            '店长在工作台审批后才进入模拟执行日志',
            '执行 30 分钟后回看排队指标，校准模型假设',
          ],
          simulation: evalResult.ok ? evalResult.result : null,
          simulationError: evalResult.ok ? null : evalResult.why,
          note: '任务草案只写入教学沙盒，不触碰任何真实门店系统；审批必须由店长触发',
        },
        evidence: [],
      };
    },

    get_runtime_status: () => {
      if (!runtimeContext) {
        return { status: 'UNKNOWN', message: '当前处于静态/旧时钟模式，未接入实时运行内核', data: {}, evidence: [] };
      }
      const v = runtimeContext.view;
      return {
        status: 'OK',
        data: {
          ref: v.ref,
          phase: v.phase,
          executionMode: v.executionMode,
          mode: v.config.mode,
          dayIndex: v.dayIndex,
          businessDate: v.businessDate,
          weekdayLabel: v.weekdayLabel,
          dailyKpis: v.dailyKpis,
          activeTasksCount: v.activeTasks.filter((t) => t.status === 'SCHEDULED' || t.status === 'RUNNING').length,
          openAlertCount: v.alertEpisodes.filter((e) => e.status !== 'RESOLVED').length,
          offlineFeeds: v.feedHealth.filter((f) => !f.online),
          synthetic: true,
        },
        evidence: [],
      };
    },

    query_runtime_events: (args = {}) => {
      if (!runtimeContext) {
        return { status: 'UNKNOWN', message: '未接入运行事件日志', data: { events: [] }, evidence: [] };
      }
      const limit = Math.max(1, Math.min(100, args.limit ?? 20));
      const events = runtimeContext.queryEvents
        ? runtimeContext.queryEvents({ ...args, limit })
        : runtimeContext.view.recentEvents
            .filter((e) => e.publicVisible)
            .filter((e) => (args.type ? e.type === args.type : true))
            .filter((e) => (args.targetId ? JSON.stringify(e.payload).includes(args.targetId) : true))
            .slice(-limit);
      return {
        status: 'OK',
        data: {
          runId: runtimeContext.view.ref.runId,
          revision: runtimeContext.view.ref.revision,
          count: events.length,
          events: events.map((e) => ({
            eventId: e.eventId,
            seq: e.seq,
            at: e.at,
            type: e.type,
            payload: e.payload,
          })),
        },
        evidence: [],
      };
    },

    get_checkout_status: (args = {}) => {
      if (!runtimeContext) {
        return { status: 'UNKNOWN', message: '未接入实时运行收银状态', data: {}, evidence: [] };
      }
      const list = runtimeContext.view.checkoutStates;
      const target = args.checkoutZoneId
        ? list.find((c) => c.zoneId === args.checkoutZoneId)
        : [...list].sort((a, b) => (b.queueLength ?? -1) - (a.queueLength ?? -1))[0];
      if (!target) {
        return { status: 'UNKNOWN', message: `未找到收银区 ${args.checkoutZoneId ?? ''}`, data: { checkouts: list }, evidence: [] };
      }
      const zone = snapshot.zones[target.zoneId];
      if (!target.feedOnline) {
        return {
          status: 'UNKNOWN',
          message: `${target.name}（${target.zoneId}）采集源离线，队列与到达率为 UNKNOWN，不能断言现场空闲或拥堵`,
          data: { checkout: target },
          evidence: zone ? evidenceFromReading(zone, METRICS.queueLength) : [],
        };
      }
      return {
        status: 'OK',
        data: { checkout: target, allCheckouts: list },
        evidence: zone
          ? [
              ...evidenceFromReading(zone, METRICS.queueLength),
              ...evidenceFromReading(zone, METRICS.checkoutArrivalsPerMin),
              ...evidenceFromReading(zone, METRICS.checkoutLanesOpen),
            ]
          : [],
      };
    },

    get_stock_context: (args = {}) => {
      if (!runtimeContext) {
        return { status: 'UNKNOWN', message: '未接入实时库存台账', data: {}, evidence: [] };
      }
      const stockFeed = runtimeContext.view.feedHealth.find((f) => f.domain === 'STOCK');
      if (stockFeed && !stockFeed.online) {
        return {
          status: 'UNKNOWN',
          message: '库存采集源当前离线（UNKNOWN），无法判断货架或后仓余量，请先恢复采集或人工盘点',
          data: { coverage: runtimeContext.view.stockCoverage, readings: [] },
          evidence: [],
        };
      }
      let readings = runtimeContext.view.stockReadings;
      if (args.sku) readings = readings.filter((r) => r.key.sku === args.sku);
      if (args.fixtureId) readings = readings.filter((r) => r.key.fixtureId === args.fixtureId);
      if (args.zoneId) readings = readings.filter((r) => r.key.zoneId === args.zoneId);

      if (readings.length === 0) {
        return {
          status: 'UNKNOWN',
          message: `未找到匹配的受跟踪库存项（fixture=${args.fixtureId ?? '全部'}, sku=${args.sku ?? '全部'}, zone=${args.zoneId ?? '全部'}）；未覆盖设施库存为 UNKNOWN`,
          data: { coverage: runtimeContext.view.stockCoverage, readings: [] },
          evidence: [],
        };
      }
      return {
        status: 'OK',
        data: {
          coverage: runtimeContext.view.stockCoverage,
          readings,
          activeReplenishTasks: runtimeContext.view.activeTasks.filter((t) => t.kind === 'REPLENISH' && (t.status === 'SCHEDULED' || t.status === 'RUNNING')),
        },
        evidence: readings.slice(0, 6).map((r) => ({
          signalId: `stock-${runtimeContext.view.ref.revision}-${r.stockId}`,
          metric: 'stock_level',
          observedAt: r.observedAt ?? runtimeContext.view.ref.simAt,
          sourceId: r.sourceId,
          kind: r.kind,
          synthetic: true,
          confidence: null,
        })),
      };
    },

    simulate_runtime_intervention: (args) => {
      if (!runtimeContext || !runtimeContext.simulate) {
        return { status: 'UNKNOWN', message: '当前上下文未启用运行内核分叉仿真器', data: {}, evidence: [] };
      }
      try {
        const result = runtimeContext.simulate({
          targetType: args.targetType,
          targetId: args.targetId,
          actions: args.actions,
          horizonMin: args.horizonMin ?? 30,
          seed: args.seed ?? defaultSeed,
          replications: 5,
        });
        return {
          status: 'OK',
          data: { comparison: result },
          evidence: [
            {
              signalId: result.resultId,
              metric: args.targetType === 'CHECKOUT' ? 'queue_length' : 'stock_level',
              observedAt: result.baselineRef.simAt,
              sourceId: 'operating-runtime-fork',
              kind: 'SIMULATED',
              synthetic: true,
              confidence: null,
            },
          ],
        };
      } catch (err) {
        return {
          status: 'ERROR',
          message: err instanceof Error ? err.message : String(err),
          data: {},
          evidence: [],
        };
      }
    },
  };
}
