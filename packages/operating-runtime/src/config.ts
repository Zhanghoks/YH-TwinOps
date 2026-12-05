import {
  RUNTIME_MODEL_VERSION,
  runConfigSchema,
  type RunConfig,
  type RuntimeMode,
  type StockKey,
  type StoreLayout,
} from '@yh/contracts';

/**
 * YH-TwinOps v3.2 合成教学运行配置（profile）。
 * 曲线参数源自 operatingModel.ts 教学假设，所有商品、库存与排班均为合成数据。
 */

export const DEFAULT_TEACHING_START_AT = '2026-11-13T00:00:00.000Z'; // 2026-11-13 08:00 Asia/Shanghai (周五)
export const DEFAULT_PROFILE_ID = 'yh-teaching-v3.2';
export const SINGLE_DAY_NORMAL_PROFILE_ID = 'yh-dayloop-normal-v1';
export const SINGLE_DAY_HOLIDAY_PROFILE_ID = 'yh-dayloop-holiday-v1';
export const DEFAULT_LAYOUT_REVISION = 'layout-dense-130x100-v1';
export const DEFAULT_CATALOG_REVISION = 'catalog-seed-16-v1';
export const TEACHING_STAFF_WAGE_CNY_PER_HOUR = 25;

export type DayScenarioKind = 'normal' | 'holiday';

export function isSingleDayLoopProfile(profileId: string): boolean {
  return profileId === SINGLE_DAY_NORMAL_PROFILE_ID || profileId === SINGLE_DAY_HOLIDAY_PROFILE_ID;
}

export function isHolidayProfile(profileId: string): boolean {
  return profileId === SINGLE_DAY_HOLIDAY_PROFILE_ID;
}

export function getDayScenarioKind(profileId: string): DayScenarioKind {
  return isHolidayProfile(profileId) ? 'holiday' : 'normal';
}

export function profileIdForDayScenario(kind: DayScenarioKind): string {
  return kind === 'holiday' ? SINGLE_DAY_HOLIDAY_PROFILE_ID : SINGLE_DAY_NORMAL_PROFILE_ID;
}

/** 每小时基础进店期望（08:00–22:00，14 个营业小时）。 */
export const HOURLY_ENTRANT_CURVE = {
  weekday: [104, 150, 188, 225, 278, 204, 174, 199, 273, 405, 539, 467, 331, 175] as const,
  weekend: [139, 205, 275, 365, 418, 342, 319, 341, 385, 489, 579, 529, 387, 203] as const,
  /** 合成常规单日大卖场客流：配合多区逛店停留，白天稳定在场 320–420 人（85%+ 分布在卖场各区，收银队列常态 1–6 人） */
  dayloopNormal: [360, 480, 560, 620, 640, 560, 520, 560, 620, 680, 720, 620, 480, 340] as const,
  /** 合成节假日爆满特殊情景：家庭集中囤货与早午晚人潮，高峰在场 540–680 人（全卖场爆满、收银队列保持真实高峰 6–26 人） */
  holiday: [540, 700, 820, 900, 940, 840, 800, 840, 900, 960, 1000, 880, 700, 480] as const,
};

/** 零售区访问权重与停留时间假设（分钟）及教学拥挤容量上限（与 130×100m 卖场各区物理面积匹配，非消防实测）。 */
export const ZONE_DEMAND_PROFILES: Record<string, { visitWeight: number; dwellMin: number; capacityLimit: number }> = {
  'zone-produce': { visitWeight: 19, dwellMin: 6, capacityLimit: 72 },
  'zone-meat': { visitWeight: 7, dwellMin: 4, capacityLimit: 42 },
  'zone-seafood': { visitWeight: 4, dwellMin: 4, capacityLimit: 36 },
  'zone-deli': { visitWeight: 7, dwellMin: 4, capacityLimit: 42 },
  'zone-bakery': { visitWeight: 6, dwellMin: 3, capacityLimit: 38 },
  'zone-beverages': { visitWeight: 8, dwellMin: 3, capacityLimit: 44 },
  'zone-featured': { visitWeight: 5, dwellMin: 3, capacityLimit: 34 },
  'zone-bulk': { visitWeight: 5, dwellMin: 3, capacityLimit: 36 },
  'zone-frozen': { visitWeight: 5, dwellMin: 3, capacityLimit: 44 },
  'zone-packaged': { visitWeight: 15, dwellMin: 5, capacityLimit: 76 },
  'zone-household': { visitWeight: 8, dwellMin: 5, capacityLimit: 72 },
  'zone-daily': { visitWeight: 9, dwellMin: 4, capacityLimit: 48 },
  'zone-rest': { visitWeight: 2, dwellMin: 4, capacityLimit: 38 },
};

/**
 * 130×100m 卖场标准顺时针逛店动线次序：
 * 入口(西南) → 蔬果 → 熟食 → 水产 → 生肉 → 冻品 → 烘焙 → 日配 → 饮料 → 包装食品 → 散称粮油 → 精选商品 → 洗化百货 → 休息区 → 南侧收银
 */
export const ORDERED_SHOPPING_ZONE_SEQUENCE: readonly string[] = [
  'zone-produce',
  'zone-deli',
  'zone-seafood',
  'zone-meat',
  'zone-frozen',
  'zone-bakery',
  'zone-daily',
  'zone-beverages',
  'zone-packaged',
  'zone-bulk',
  'zone-featured',
  'zone-household',
  'zone-rest',
];

const ZONE_ORDER_RANK = new Map<string, number>(
  ORDERED_SHOPPING_ZONE_SEQUENCE.map((id, idx) => [id, idx]),
);

/**
 * 将顾客本次计划逛的分区按卖场真实空间顺序排布（默认顺时针闭环，少数逆向/快速路线），
 * 避免全店随机折返横穿，且自然收尾在靠近收银台的前区部门。
 */
export function orderRouteZonesClockwise(zones: readonly string[], reverse = false): string[] {
  const unique = Array.from(new Set(zones));
  unique.sort((a, b) => {
    const ra = ZONE_ORDER_RANK.get(a) ?? 99;
    const rb = ZONE_ORDER_RANK.get(b) ?? 99;
    return reverse ? rb - ra : ra - rb;
  });
  return unique;
}

/**
 * 依据顾客最后逛完的部门，返回空间上距离最近的优先收银区 ID（西区→收银01、中区→收银02、东区→收银03）。
 */
export function preferredCheckoutForZone(zoneId: string): string {
  switch (zoneId) {
    case 'zone-produce':
    case 'zone-deli':
    case 'zone-seafood':
    case 'zone-meat':
    case 'zone-beverages':
    case 'zone-rest':
      return 'zone-checkout_n';
    case 'zone-frozen':
    case 'zone-packaged':
    case 'zone-bulk':
    case 'zone-featured':
      return 'zone-checkout_e';
    case 'zone-bakery':
    case 'zone-daily':
    case 'zone-household':
      return 'zone-checkout_s';
    default:
      return 'zone-checkout_e';
  }
}

/**
 * 按营业时段与是否节假日微调分区热度（仅作用于单日循环 profile，模拟真实早市生鲜、午间熟食、晚间采买与节假日囤货）。
 */
export function getIntradayZoneMultiplier(zoneId: string, hour: number, isHoliday: boolean): number {
  // 单日大卖场全店空间均衡系数：拉升大面积东侧/北侧/中央分区，同时控制窄长型前区（精选商品、休息区）避免通道堵塞
  const spatialBalance: Record<string, number> = {
    'zone-produce': 0.92,
    'zone-packaged': 1.04,
    'zone-household': 1.52,
    'zone-daily': 1.38,
    'zone-frozen': 1.68,
    'zone-bakery': 1.46,
    'zone-seafood': 1.55,
    'zone-meat': 1.36,
    'zone-deli': 1.32,
    'zone-beverages': 1.34,
    'zone-bulk': 1.32,
    'zone-featured': 1.02,
    'zone-rest': 1.25,
  };
  let mult = spatialBalance[zoneId] ?? 1;
  if (hour >= 8 && hour < 11) {
    // 早市买菜：果蔬、鲜肉、水产、烘焙、乳品更活跃，其余区域保持稳定客流不冷清
    if (zoneId === 'zone-produce' || zoneId === 'zone-meat' || zoneId === 'zone-seafood') mult *= 1.18;
    if (zoneId === 'zone-bakery' || zoneId === 'zone-daily') mult *= 1.15;
    if (zoneId === 'zone-household' || zoneId === 'zone-featured') mult *= 0.95;
  } else if (hour >= 11 && hour < 14) {
    // 午间便餐与饮料
    if (zoneId === 'zone-deli' || zoneId === 'zone-bakery' || zoneId === 'zone-beverages') mult *= 1.24;
    if (zoneId === 'zone-rest') mult *= 1.18;
  } else if (hour >= 14 && hour < 17) {
    // 午后百货日化、零食、散称与冷饮
    if (zoneId === 'zone-packaged' || zoneId === 'zone-household' || zoneId === 'zone-featured' || zoneId === 'zone-bulk') {
      mult *= 1.16;
    }
    if (zoneId === 'zone-frozen' || zoneId === 'zone-beverages') mult *= 1.14;
  } else if (hour >= 17 && hour < 21) {
    // 晚高峰采买：生鲜、熟食、肉类、包装食品、乳品全面活跃
    if (zoneId === 'zone-produce' || zoneId === 'zone-deli' || zoneId === 'zone-meat') mult *= 1.22;
    if (zoneId === 'zone-packaged' || zoneId === 'zone-daily' || zoneId === 'zone-beverages') mult *= 1.15;
  }
  if (isHoliday) {
    // 节假日家庭囤货与聚餐特征：全店高密度均匀爆满
    if (zoneId === 'zone-featured' || zoneId === 'zone-beverages' || zoneId === 'zone-deli' || zoneId === 'zone-bakery') {
      mult *= 1.18;
    }
    if (zoneId === 'zone-produce' || zoneId === 'zone-packaged' || zoneId === 'zone-frozen' || zoneId === 'zone-household') {
      mult *= 1.16;
    }
  }
  return mult;
}

export interface StockSeedSpec {
  sku: string;
  skuName: string;
  scope: 'FIXTURE' | 'ZONE_POOL';
  zoneId: string;
  fixtureId?: string;
  unit: string;
  unitPriceCents: number;
  openingShelf: number;
  openingBackroom: number;
  displayCapacity: number | null;
  reorderPoint: number;
  targetShelf: number;
  dailyDeliveryQty: number;
  pickWeight: number;
}

/**
 * 24 个受追踪的合成 SKU/区域池：
 * - 13 个绑定 v3.1 五试点货架（F077/F107/F029/F050/F074），scope='FIXTURE'
 * - 其余销售区采用明确标注的 ZONE_POOL 区域池，不虚构货架映射
 */
export const RUNTIME_STOCK_SEEDS: readonly StockSeedSpec[] = [
  // F077 包装食品试点架（常态 + 缺货闭环重点对象）
  { sku: 'YH-DEMO-001', skuName: '示意薯片袋', scope: 'FIXTURE', zoneId: 'zone-packaged', fixtureId: 'F077', unit: '件', unitPriceCents: 1290, openingShelf: 36, openingBackroom: 72, displayCapacity: 48, reorderPoint: 10, targetShelf: 36, dailyDeliveryQty: 48, pickWeight: 18 },
  { sku: 'YH-DEMO-002', skuName: '示意罐装食品', scope: 'FIXTURE', zoneId: 'zone-packaged', fixtureId: 'F077', unit: '件', unitPriceCents: 1850, openingShelf: 30, openingBackroom: 60, displayCapacity: 40, reorderPoint: 8, targetShelf: 30, dailyDeliveryQty: 36, pickWeight: 12 },
  { sku: 'YH-DEMO-003', skuName: '示意果酱罐', scope: 'FIXTURE', zoneId: 'zone-packaged', fixtureId: 'F077', unit: '件', unitPriceCents: 2290, openingShelf: 24, openingBackroom: 48, displayCapacity: 32, reorderPoint: 6, targetShelf: 24, dailyDeliveryQty: 24, pickWeight: 8 },
  { sku: 'YH-DEMO-004', skuName: '示意饼干盒', scope: 'FIXTURE', zoneId: 'zone-packaged', fixtureId: 'F077', unit: '件', unitPriceCents: 1680, openingShelf: 32, openingBackroom: 64, displayCapacity: 44, reorderPoint: 8, targetShelf: 32, dailyDeliveryQty: 36, pickWeight: 14 },
  { sku: 'YH-DEMO-005', skuName: '示意饮料瓶', scope: 'FIXTURE', zoneId: 'zone-packaged', fixtureId: 'F077', unit: '件', unitPriceCents: 680, openingShelf: 42, openingBackroom: 84, displayCapacity: 56, reorderPoint: 12, targetShelf: 42, dailyDeliveryQty: 60, pickWeight: 16 },
  // F107 日化试点架
  { sku: 'YH-DEMO-006', skuName: '示意洗衣液', scope: 'FIXTURE', zoneId: 'zone-household', fixtureId: 'F107', unit: '件', unitPriceCents: 3990, openingShelf: 22, openingBackroom: 44, displayCapacity: 30, reorderPoint: 6, targetShelf: 22, dailyDeliveryQty: 24, pickWeight: 10 },
  { sku: 'YH-DEMO-007', skuName: '示意洗手液', scope: 'FIXTURE', zoneId: 'zone-household', fixtureId: 'F107', unit: '件', unitPriceCents: 1990, openingShelf: 26, openingBackroom: 48, displayCapacity: 36, reorderPoint: 7, targetShelf: 26, dailyDeliveryQty: 24, pickWeight: 9 },
  { sku: 'YH-DEMO-008', skuName: '示意抽纸', scope: 'FIXTURE', zoneId: 'zone-household', fixtureId: 'F107', unit: '件', unitPriceCents: 1590, openingShelf: 34, openingBackroom: 68, displayCapacity: 44, reorderPoint: 9, targetShelf: 34, dailyDeliveryQty: 36, pickWeight: 13 },
  // F029 果蔬试点台
  { sku: 'YH-DEMO-009', skuName: '示意苹果', scope: 'FIXTURE', zoneId: 'zone-produce', fixtureId: 'F029', unit: '件', unitPriceCents: 1980, openingShelf: 48, openingBackroom: 96, displayCapacity: 64, reorderPoint: 14, targetShelf: 48, dailyDeliveryQty: 64, pickWeight: 20 },
  { sku: 'YH-DEMO-010', skuName: '示意柑橘', scope: 'FIXTURE', zoneId: 'zone-produce', fixtureId: 'F029', unit: '件', unitPriceCents: 1680, openingShelf: 44, openingBackroom: 88, displayCapacity: 60, reorderPoint: 12, targetShelf: 44, dailyDeliveryQty: 56, pickWeight: 17 },
  { sku: 'YH-DEMO-011', skuName: '示意叶菜', scope: 'FIXTURE', zoneId: 'zone-produce', fixtureId: 'F029', unit: '件', unitPriceCents: 890, openingShelf: 52, openingBackroom: 104, displayCapacity: 68, reorderPoint: 15, targetShelf: 52, dailyDeliveryQty: 72, pickWeight: 22 },
  // F050 冷冻岛柜试点
  { sku: 'YH-DEMO-012', skuName: '示意冷冻食品袋', scope: 'FIXTURE', zoneId: 'zone-frozen', fixtureId: 'F050', unit: '件', unitPriceCents: 2490, openingShelf: 30, openingBackroom: 60, displayCapacity: 42, reorderPoint: 8, targetShelf: 30, dailyDeliveryQty: 36, pickWeight: 11 },
  { sku: 'YH-DEMO-013', skuName: '示意冷冻食品盒', scope: 'FIXTURE', zoneId: 'zone-frozen', fixtureId: 'F050', unit: '件', unitPriceCents: 2990, openingShelf: 24, openingBackroom: 48, displayCapacity: 36, reorderPoint: 6, targetShelf: 24, dailyDeliveryQty: 28, pickWeight: 9 },
  // F074 冷藏乳品风幕柜试点
  { sku: 'YH-DEMO-014', skuName: '示意鲜奶', scope: 'FIXTURE', zoneId: 'zone-daily', fixtureId: 'F074', unit: '件', unitPriceCents: 1790, openingShelf: 40, openingBackroom: 80, displayCapacity: 54, reorderPoint: 12, targetShelf: 40, dailyDeliveryQty: 54, pickWeight: 19 },
  { sku: 'YH-DEMO-015', skuName: '示意酸奶', scope: 'FIXTURE', zoneId: 'zone-daily', fixtureId: 'F074', unit: '件', unitPriceCents: 1490, openingShelf: 38, openingBackroom: 76, displayCapacity: 50, reorderPoint: 10, targetShelf: 38, dailyDeliveryQty: 48, pickWeight: 16 },
  // 区域池（无试点货架映射的销售区）
  { sku: 'YH-DEMO-016', skuName: '示意肉品托盘', scope: 'ZONE_POOL', zoneId: 'zone-meat', unit: '件', unitPriceCents: 3580, openingShelf: 42, openingBackroom: 84, displayCapacity: 60, reorderPoint: 10, targetShelf: 42, dailyDeliveryQty: 48, pickWeight: 14 },
  { sku: 'SIM-POOL-SEAFOOD', skuName: '区域合成池·水产', scope: 'ZONE_POOL', zoneId: 'zone-seafood', unit: '件', unitPriceCents: 4280, openingShelf: 32, openingBackroom: 64, displayCapacity: 48, reorderPoint: 8, targetShelf: 32, dailyDeliveryQty: 36, pickWeight: 10 },
  { sku: 'SIM-POOL-DELI', skuName: '区域合成池·熟食', scope: 'ZONE_POOL', zoneId: 'zone-deli', unit: '件', unitPriceCents: 2680, openingShelf: 44, openingBackroom: 88, displayCapacity: 60, reorderPoint: 10, targetShelf: 44, dailyDeliveryQty: 48, pickWeight: 14 },
  { sku: 'SIM-POOL-BAKERY', skuName: '区域合成池·烘焙', scope: 'ZONE_POOL', zoneId: 'zone-bakery', unit: '件', unitPriceCents: 1880, openingShelf: 40, openingBackroom: 72, displayCapacity: 56, reorderPoint: 10, targetShelf: 40, dailyDeliveryQty: 48, pickWeight: 13 },
  { sku: 'SIM-POOL-BEV', skuName: '区域合成池·饮料', scope: 'ZONE_POOL', zoneId: 'zone-beverages', unit: '件', unitPriceCents: 1180, openingShelf: 56, openingBackroom: 112, displayCapacity: 72, reorderPoint: 14, targetShelf: 56, dailyDeliveryQty: 64, pickWeight: 16 },
  { sku: 'SIM-POOL-BULK', skuName: '区域合成池·散称粮油', scope: 'ZONE_POOL', zoneId: 'zone-bulk', unit: '件', unitPriceCents: 3280, openingShelf: 38, openingBackroom: 76, displayCapacity: 52, reorderPoint: 8, targetShelf: 38, dailyDeliveryQty: 40, pickWeight: 11 },
  { sku: 'SIM-POOL-FEAT', skuName: '区域合成池·精选主题', scope: 'ZONE_POOL', zoneId: 'zone-featured', unit: '件', unitPriceCents: 2880, openingShelf: 30, openingBackroom: 60, displayCapacity: 42, reorderPoint: 8, targetShelf: 30, dailyDeliveryQty: 32, pickWeight: 9 },
];

export interface StaffMemberConfig {
  staffId: string;
  role: 'CASHIER' | 'REPLENISHER' | 'FLOOR_SUPPORT';
  homeZoneId: string;
  checkoutQualified: boolean;
  replenishQualified: boolean;
}

/** 匿名合成排班表（无真实个人数据）。 */
export const DEFAULT_STAFF_ROSTER: readonly StaffMemberConfig[] = [
  { staffId: 'staff-cash-01', role: 'CASHIER', homeZoneId: 'zone-checkout_n', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-cash-02', role: 'CASHIER', homeZoneId: 'zone-checkout_n', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-cash-03', role: 'CASHIER', homeZoneId: 'zone-checkout_n', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-cash-04', role: 'CASHIER', homeZoneId: 'zone-checkout_m', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-cash-05', role: 'CASHIER', homeZoneId: 'zone-checkout_m', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-cash-06', role: 'CASHIER', homeZoneId: 'zone-checkout_s', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-cash-07', role: 'CASHIER', homeZoneId: 'zone-checkout_s', checkoutQualified: true, replenishQualified: false },
  { staffId: 'staff-sup-01', role: 'FLOOR_SUPPORT', homeZoneId: 'zone-packaged', checkoutQualified: true, replenishQualified: true },
  { staffId: 'staff-sup-02', role: 'FLOOR_SUPPORT', homeZoneId: 'zone-produce', checkoutQualified: true, replenishQualified: true },
  { staffId: 'staff-rep-01', role: 'REPLENISHER', homeZoneId: 'zone-backroom', checkoutQualified: false, replenishQualified: true },
  { staffId: 'staff-rep-02', role: 'REPLENISHER', homeZoneId: 'zone-backroom', checkoutQualified: false, replenishQualified: true },
  { staffId: 'staff-rep-03', role: 'REPLENISHER', homeZoneId: 'zone-backroom', checkoutQualified: false, replenishQualified: true },
];

export interface CheckoutZoneConfig {
  zoneId: string;
  name: string;
  totalLanes: number;
  baseOpenLanes: number;
  serviceRatePerLanePerMin: number;
  shareWeight: number;
}

export function deriveCheckoutConfigs(layout: StoreLayout): CheckoutZoneConfig[] {
  const checkoutZones = layout.zones.filter((z) => z.zoneType === 'CHECKOUT');
  return checkoutZones.map((zone, idx) => {
    const capacitySum = layout.fixtures
      .filter((f) => f.zoneId === zone.zoneId && f.fixtureType === 'CHECKOUT')
      .reduce((acc, f) => acc + (f.capacity ?? 1), 0);
    const totalLanes = Math.max(2, capacitySum > 0 ? capacitySum : 4);
    const baseOpenLanes = Math.min(totalLanes, idx === 0 ? 3 : 2);
    const serviceRatePerLanePerMin = idx === 0 ? 1.15 : idx === 1 ? 1.2 : 1.1;
    const shareWeight = idx === 0 ? 50 : idx === 1 ? 26 : 24;
    return {
      zoneId: zone.zoneId,
      name: zone.name,
      totalLanes,
      baseOpenLanes,
      serviceRatePerLanePerMin,
      shareWeight,
    };
  });
}

export function buildStockKeysForLayout(layout: StoreLayout): { spec: StockSeedSpec; key: StockKey }[] {
  const zoneIds = new Set(layout.zones.map((z) => z.zoneId));
  const fixtureToZone = new Map(layout.fixtures.map((f) => [f.fixtureId, f.zoneId]));
  const out: { spec: StockSeedSpec; key: StockKey }[] = [];

  for (const spec of RUNTIME_STOCK_SEEDS) {
    if (!zoneIds.has(spec.zoneId)) continue;
    if (spec.scope === 'FIXTURE' && spec.fixtureId !== undefined && fixtureToZone.get(spec.fixtureId) === spec.zoneId) {
      out.push({
        spec,
        key: {
          storeId: layout.storeId,
          sku: spec.sku,
          scope: 'FIXTURE',
          zoneId: spec.zoneId,
          fixtureId: spec.fixtureId,
        },
      });
    } else {
      out.push({
        spec,
        key: {
          storeId: layout.storeId,
          sku: spec.sku,
          scope: 'ZONE_POOL',
          zoneId: spec.zoneId,
        },
      });
    }
  }
  return out;
}

export function createRunConfig(
  layout: StoreLayout,
  overrides: Partial<Omit<RunConfig, 'synthetic'>> & { mode?: RuntimeMode } = {},
): RunConfig {
  const candidate: RunConfig = {
    seed: overrides.seed ?? 42,
    modelVersion: overrides.modelVersion ?? RUNTIME_MODEL_VERSION,
    storeId: overrides.storeId ?? layout.storeId,
    layoutRevision: overrides.layoutRevision ?? DEFAULT_LAYOUT_REVISION,
    catalogRevision: overrides.catalogRevision ?? DEFAULT_CATALOG_REVISION,
    startAt: overrides.startAt ?? DEFAULT_TEACHING_START_AT,
    openMinute: overrides.openMinute ?? 480,
    closeMinute: overrides.closeMinute ?? 1320,
    drainMaxMin: overrides.drainMaxMin ?? 45,
    autoLoop: overrides.autoLoop ?? true,
    mode: overrides.mode ?? 'AUTO_INCIDENTS',
    profileId: overrides.profileId ?? DEFAULT_PROFILE_ID,
    synthetic: true,
  };
  return runConfigSchema.parse(candidate);
}
