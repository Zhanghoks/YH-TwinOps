import type { RuntimeStockReading, RuntimeView } from '@yh/contracts';
import type { LiveOperatingScenario } from '../operatingClock';
import {
  buildOperatingScenario,
  OPERATING_HOURS,
  type OperatingCheckout,
  type OperatingHour,
  type OperatingInventory,
  type OperatingKpis,
  type OperatingZone,
} from '../operatingModel';

function kpis(entrants: number, transactions: number, revenueCents: number): OperatingKpis {
  return {
    entrants,
    transactions,
    revenueCents,
    conversion: entrants > 0 ? transactions / entrants : 0,
    basketCents: transactions > 0 ? Math.round(revenueCents / transactions) : 0,
  };
}

export function formatSimClock(minuteOfDay: number): string {
  const clamped = ((minuteOfDay % 1440) + 1440) % 1440;
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatPhaseLabel(phase: RuntimeView['phase']): string {
  switch (phase) {
    case 'PREOPEN':
      return '开店前';
    case 'OPEN':
      return '营业中';
    case 'DRAINING':
      return '闭店清场';
    case 'CLOSED':
      return '已闭店';
  }
}

function mapStockStatus(reading: RuntimeStockReading): OperatingInventory['status'] {
  if (reading.status === 'SHELF_OUT_BACKROOM_OK' || reading.status === 'STORE_OUT') return 'out';
  if (reading.status === 'LOW') return 'low';
  return 'normal';
}

/**
 * 将事件驱动的 RuntimeView 投影为 OperatingAnalytics 所需的 LiveOperatingScenario。
 * 所有已发生指标（cumulative / actualSeries / zones / checkouts / inventory）严格来自运行内核真相，
 * 未开始时段保留参考预测轮廓供对比，绝不混入累计值。
 */
export function runtimeViewToOperatingScenario(view: RuntimeView): LiveOperatingScenario {
  const day = view.dailyKpis.weekdayType;
  const minuteOfDay = view.minuteOfDay;
  const openMinute = view.config.openMinute;
  const closeMinute = view.config.closeMinute;
  const currentHour = Math.max(8, Math.min(21, Math.floor(minuteOfDay / 60)));
  const status: LiveOperatingScenario['status'] =
    view.phase === 'PREOPEN' ? 'preopen' : view.phase === 'CLOSED' ? 'closed' : 'open';

  const forecastBase = buildOperatingScenario(day, currentHour);
  const completedHours = Math.max(0, Math.min(OPERATING_HOURS.length, Math.floor((minuteOfDay - openMinute) / 60)));
  const elapsedMinutes =
    status === 'preopen'
      ? 0
      : status === 'closed'
        ? 60
        : Math.max(0, Math.min(60, minuteOfDay - (openMinute + completedHours * 60)));

  const hourlyByHour = new Map(view.hourlySeries.map((b) => [b.hour, b]));
  const actualSeries: OperatingHour[] = [];
  for (const hour of OPERATING_HOURS) {
    const bucket = hourlyByHour.get(hour);
    const refHour = forecastBase.series.find((r) => r.hour === hour);
    if (!bucket) continue;
    const hourStarted = hour * 60 <= minuteOfDay;
    if (!hourStarted && !bucket.completed && bucket.entrants === 0 && bucket.transactions === 0) continue;
    actualSeries.push({
      hour,
      ...kpis(bucket.entrants, bucket.transactions, bucket.revenueCents),
      occupancy: bucket.occupancyEnd,
      averageDwellMin: refHour?.averageDwellMin ?? 22,
    });
  }

  const currentActual =
    actualSeries.find((r) => r.hour === currentHour) ?? {
      hour: currentHour,
      ...kpis(0, 0, 0),
      occupancy: view.dailyKpis.inStore,
      averageDwellMin: 22,
    };

  const cumulative = kpis(
    view.dailyKpis.entrants,
    view.dailyKpis.transactions,
    view.dailyKpis.revenueCents,
  );

  const zones: OperatingZone[] = view.zoneStates.map((z) => ({
    zoneId: z.zoneId,
    name: z.name,
    occupancy: z.occupancy ?? 0,
    averageDwellMin: z.averageDwellMin,
    revenueCents: z.revenueCentsToday,
    entrants: z.entriesToday,
  }));

  const checkouts: OperatingCheckout[] = view.checkoutStates.map((c) => {
    const serviceRatePerLane = c.serviceRatePerLanePerMin ?? 1.2;
    return {
      zoneId: c.zoneId,
      name: c.name,
      transactions: c.transactionsToday,
      queueLength: c.queueLength ?? 0,
      waitMin: c.estimatedWaitMin ?? c.avgCompletedWaitMin ?? 0,
      arrivalRatePerMin: c.arrivalRatePerMin ?? 0,
      serviceRatePerLane,
      lanesOpen: c.openLanes,
      capacityPerMin: Number((c.openLanes * serviceRatePerLane).toFixed(2)),
    };
  });

  // 优先展示受管货架 SKU（含缺货/低库存排序），供经营看板核查
  const inventory: OperatingInventory[] = view.stockReadings
    .filter((r) => r.status !== 'UNKNOWN')
    .slice(0, 12)
    .map((r) => {
      const shelf = r.shelfAvailable ?? 0;
      const target = r.displayCapacity ?? Math.max(r.reorderPoint * 3, 24);
      const labelPrefix = r.key.scope === 'FIXTURE' && r.key.fixtureId ? `[${r.key.fixtureId}] ` : '';
      return {
        sku: r.stockId,
        name: `${labelPrefix}${r.skuName}`,
        zoneId: r.key.zoneId,
        onHand: shelf,
        reorderPoint: r.reorderPoint,
        suggestedOrder: shelf <= r.reorderPoint ? Math.max(0, target - shelf) : 0,
        status: mapStockStatus(r),
        unit: r.unit,
      };
    });

  return {
    day,
    hour: currentHour,
    date: view.businessDate,
    timezone: 'Asia/Shanghai (UTC+08:00)',
    at: view.ref.simAt,
    synthetic: true,
    provenance: `YH-TwinOps v3.2 持续营业仿真内核（${view.config.modelVersion} · seed ${view.config.seed} · 第 ${view.dayIndex} 天 ${formatSimClock(minuteOfDay)} · 合成事件累计，非真实门店）`,
    mode: 'live',
    status,
    minuteOfDay: Math.min(closeMinute, minuteOfDay),
    elapsedMinutes,
    completedHours,
    series: forecastBase.series,
    current: currentActual,
    daily: cumulative,
    forecastDaily: forecastBase.daily,
    cumulative,
    actualSeries,
    zones,
    checkouts,
    inventory,
  };
}
