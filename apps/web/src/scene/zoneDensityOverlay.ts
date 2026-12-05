/**
 * 门店数字孪生「分区瞬时密度覆盖层」纯函数模块（确定性、零虚构）：
 * - 直接从动态仿真数据（RuntimeView + 3D 实时人群坐标；或离线教学快照）计算各分区瞬时客流密度（人/100m²）
 * - 综合空间瞬时密度与容量占用率计算连续热力强度，并平滑插值多段色阶（青绿 → 翠绿 → 金黄 → 琥珀橙 → 警示红 → 深crimson）
 * - 离线/无信号分区严格标记为 unknown（不伪造 0），并输出清晰的文字等级以保证色盲无障碍可读性
 */
import { isDecisionUsable, METRICS, type RuntimeView, type StoreLayout, type TwinSnapshot } from '@yh/contracts';
import {
  aggregateLiveCrowdByZone,
  evaluateLiveZoneCongestion,
  type LiveZoneCrowdSample,
} from './liveCongestion';

export type DensityTier = 'unknown' | 'low' | 'moderate' | 'busy' | 'congested';

export interface DensityColorSample {
  readonly fillHex: string;
  readonly borderHex: string;
  readonly textHex: string;
  readonly opacity: number;
  readonly tier: DensityTier;
  readonly tierLabel: string;
}

export interface ZoneDensityEntry {
  readonly zoneId: string;
  readonly zoneName: string;
  readonly zoneType: string;
  readonly rect: readonly [number, number, number, number];
  readonly areaSqm: number;
  readonly occupancy: number | null;
  readonly capacityLimit: number | null;
  readonly visibleCount: number;
  /** 瞬时空间密度：每 100 平方米在场人数（离线时为 null） */
  readonly densityPer100Sqm: number | null;
  readonly capacityRatioPct: number | null;
  /** 归一化连续热力指数（0 = 空旷，0.78 ≈ 偏忙预警，>= 1.0 = 拥堵高亮） */
  readonly heat: number;
  readonly fillHex: string;
  readonly borderHex: string;
  readonly textHex: string;
  readonly opacity: number;
  readonly tier: DensityTier;
  readonly tierLabel: string;
  readonly clusterCenter: readonly [number, number];
  readonly hotspotRadiusM: number;
}

export interface ZoneDensitySummary {
  readonly totalTrackedZones: number;
  readonly congestedCount: number;
  readonly busyCount: number;
  readonly unknownCount: number;
  readonly avgDensityPer100Sqm: number | null;
  readonly peakZoneId: string | null;
  readonly peakZoneName: string | null;
  readonly peakDensityPer100Sqm: number | null;
  readonly warnRatioPct: number;
}

export interface DensityLegendStop {
  readonly pct: number;
  readonly hex: string;
  readonly label: string;
}

export interface ZoneDensityOverlayModel {
  readonly zones: readonly ZoneDensityEntry[];
  readonly byZoneId: ReadonlyMap<string, ZoneDensityEntry>;
  readonly summary: ZoneDensitySummary;
  readonly legendStops: readonly DensityLegendStop[];
  readonly isLiveSimulation: boolean;
}

interface ColorStop {
  readonly at: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const THERMAL_STOPS: readonly ColorStop[] = [
  { at: 0.0, r: 13, g: 148, b: 136 },   // #0d9488 低密青绿
  { at: 0.3, r: 22, g: 163, b: 74 },    // #16a34a 顺畅翠绿
  { at: 0.56, r: 234, g: 179, b: 8 },   // #eab308 适中暖黄
  { at: 0.78, r: 249, g: 115, b: 22 },  // #f97316 偏忙琥珀橙
  { at: 0.98, r: 239, g: 68, b: 68 },   // #ef4444 拥堵亮红
  { at: 1.25, r: 185, g: 28, b: 28 },   // #b91c1c 重度深红
];

export const DENSITY_LEGEND_STOPS: readonly DensityLegendStop[] = [
  { pct: 0, hex: '#0d9488', label: '低密' },
  { pct: 32, hex: '#16a34a', label: '顺畅' },
  { pct: 58, hex: '#eab308', label: '适中' },
  { pct: 80, hex: '#f97316', label: '偏忙' },
  { pct: 100, hex: '#dc2626', label: '拥堵' },
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function toHex(r: number, g: number, b: number): string {
  const rr = Math.round(clamp(r, 0, 255)).toString(16).padStart(2, '0');
  const gg = Math.round(clamp(g, 0, 255)).toString(16).padStart(2, '0');
  const bb = Math.round(clamp(b, 0, 255)).toString(16).padStart(2, '0');
  return `#${rr}${gg}${bb}`;
}

function interpolateThermalHex(heat: number): string {
  const clamped = clamp(heat, THERMAL_STOPS[0]!.at, THERMAL_STOPS[THERMAL_STOPS.length - 1]!.at);
  for (let i = 0; i < THERMAL_STOPS.length - 1; i += 1) {
    const a = THERMAL_STOPS[i]!;
    const b = THERMAL_STOPS[i + 1]!;
    if (clamped >= a.at && clamped <= b.at) {
      const span = Math.max(1e-5, b.at - a.at);
      const t = (clamped - a.at) / span;
      return toHex(
        a.r + (b.r - a.r) * t,
        a.g + (b.g - a.g) * t,
        a.b + (b.b - a.b) * t,
      );
    }
  }
  const last = THERMAL_STOPS[THERMAL_STOPS.length - 1]!;
  return toHex(last.r, last.g, last.b);
}

/** 计算分区瞬时空间密度（人 / 100m²），离线时严格返回 null。 */
export function computeInstantaneousDensity(
  occupancy: number | null,
  areaSqm: number,
): number | null {
  if (occupancy === null || !Number.isFinite(occupancy) || areaSqm <= 0) {
    return null;
  }
  return Number(((Math.max(0, occupancy) / areaSqm) * 100).toFixed(1));
}

/**
 * 计算归一化连续热力指数 heat ∈ [0, 1.35]：
 * - 以容量占用率（锚定 Agent 拥堵阈值 warnRatio）为主信号，叠加瞬时空间密度（人/100m²）
 * - 宽敞但空旷的区域维持低热力值；紧凑且人多的区域平滑抬升至偏忙/拥堵色阶
 */
export function computeDensityHeat(
  densityPer100Sqm: number | null,
  capacityRatio: number | null,
  warnRatio = 0.8,
  hasVisualCrowd = true,
): number {
  if (densityPer100Sqm === null) return 0;
  const safeWarn = clamp(warnRatio, 0.35, 1.1);
  // 空间瞬时密度归一化：每 100m² 达 18 人左右达到拥堵水平（1.0）
  const spatialHeat = densityPer100Sqm / 18;
  // 容量占用率归一化：使 warnRatio 准确落在 0.78（偏忙起点），max(warnRatio+0.2, 1.0) 落在 ~1.0（拥堵起点）
  const critRatio = Math.max(safeWarn + 0.2, 1.0);
  let capacityHeat = spatialHeat;
  if (capacityRatio !== null && Number.isFinite(capacityRatio)) {
    if (capacityRatio <= safeWarn) {
      capacityHeat = (capacityRatio / safeWarn) * 0.78;
    } else {
      const span = Math.max(0.1, critRatio - safeWarn);
      capacityHeat = 0.78 + ((capacityRatio - safeWarn) / span) * 0.22;
    }
  }

  let combined = capacityRatio !== null ? capacityHeat * 0.72 + spatialHeat * 0.28 : spatialHeat;
  // 避免视觉几乎空无一人的区域因极小容量上限出现误导性红区
  if (!hasVisualCrowd) {
    combined = Math.min(combined, 0.62);
  }
  return Number(clamp(combined, 0, 1.35).toFixed(3));
}

/** 将归一化热力指数映射为连续色阶、边框色、文字高对比色、地面不透明度与显式文字等级。 */
export function sampleDensityColor(
  heat: number,
  isUnknown = false,
): DensityColorSample {
  if (isUnknown) {
    return {
      fillHex: '#94a3b8',
      borderHex: '#64748b',
      textHex: '#475569',
      opacity: 0.2,
      tier: 'unknown',
      tierLabel: '离线',
    };
  }

  const h = clamp(heat, 0, 1.35);
  const fillHex = interpolateThermalHex(h);

  if (h >= 0.98) {
    const extra = clamp((h - 0.98) / 0.32, 0, 1);
    return {
      fillHex,
      borderHex: '#dc2626',
      textHex: '#b91c1c',
      opacity: Number((0.44 + extra * 0.08).toFixed(3)),
      tier: 'congested',
      tierLabel: '拥堵',
    };
  }
  if (h >= 0.76) {
    const extra = clamp((h - 0.76) / 0.22, 0, 1);
    return {
      fillHex,
      borderHex: '#ea580c',
      textHex: '#c2410c',
      opacity: Number((0.34 + extra * 0.08).toFixed(3)),
      tier: 'busy',
      tierLabel: '偏忙',
    };
  }
  if (h >= 0.48) {
    const extra = clamp((h - 0.48) / 0.28, 0, 1);
    return {
      fillHex,
      borderHex: '#ca8a04',
      textHex: '#a16207',
      opacity: Number((0.24 + extra * 0.08).toFixed(3)),
      tier: 'moderate',
      tierLabel: '适中',
    };
  }
  const extra = clamp(h / 0.48, 0, 1);
  return {
    fillHex,
    borderHex: '#0d9488',
    textHex: '#0f766e',
    opacity: Number((0.16 + extra * 0.07).toFixed(3)),
    tier: 'low',
    tierLabel: '低密',
  };
}

function computeZoneRect(
  polygonM: readonly (readonly [number, number])[] | undefined,
): readonly [number, number, number, number] | null {
  if (!polygonM || polygonM.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of polygonM) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
}

/**
 * 构建门店数字孪生实时瞬时密度覆盖层模型：
 * - 在实时仿真模式（runtimeView 存在）下，直接消费运行内核分区实时在场人数、收银排队长度与 3D 实时人群聚集簇
 * - 在离线/静态教学模式下，平滑回退到 snapshot / operatingOccupancy，确保断网离线同样可用
 */
export function buildZoneDensityOverlayModel(
  layout: StoreLayout,
  runtimeView: RuntimeView | null,
  snapshot: TwinSnapshot,
  liveCrowdByZone?: ReadonlyMap<string, LiveZoneCrowdSample> | null,
  operatingOccupancy?: Record<string, number>,
): ZoneDensityOverlayModel {
  const warnRatio = runtimeView?.agentPolicy?.zoneCrowdingWarnRatio ?? 0.8;
  const warnRatioPct = Math.round(warnRatio * 100);
  const liveCongestionList = runtimeView
    ? evaluateLiveZoneCongestion(runtimeView, layout, liveCrowdByZone)
    : [];
  const liveCongestionById = new Map(liveCongestionList.map((item) => [item.zoneId, item]));
  const rtZoneById = runtimeView ? new Map(runtimeView.zoneStates.map((z) => [z.zoneId, z])) : null;
  const rtCheckoutById = runtimeView ? new Map(runtimeView.checkoutStates.map((c) => [c.zoneId, c])) : null;

  const fallbackCrowdMap =
    runtimeView && (!liveCrowdByZone || liveCrowdByZone.size === 0)
      ? aggregateLiveCrowdByZone(
          runtimeView.renderSamples.map((s) => ({
            zoneId: s.zoneId,
            x: s.x,
            z: s.z,
            phase: s.phase,
          })),
          layout,
        )
      : liveCrowdByZone ?? null;

  const entries: ZoneDensityEntry[] = [];

  for (const zone of layout.zones) {
    if (zone.zoneType === 'BACKROOM' || zone.zoneType === 'RECEIVING' || zone.zoneType === 'STAFF') {
      continue;
    }
    const rect = computeZoneRect(zone.polygonM);
    if (!rect) continue;

    const w = Math.max(4, rect[2] - rect[0]);
    const d = Math.max(4, rect[3] - rect[1]);
    const areaSqm = Math.max(20, Number((w * d).toFixed(1)));
    const geomCenter: readonly [number, number] = [
      Number(((rect[0] + rect[2]) / 2).toFixed(2)),
      Number(((rect[1] + rect[3]) / 2).toFixed(2)),
    ];
    const zoneName = zone.name.split(' / ')[0] ?? zone.name;

    if (runtimeView) {
      const rtz = rtZoneById?.get(zone.zoneId);
      const rtc = rtCheckoutById?.get(zone.zoneId);
      const live = liveCongestionById.get(zone.zoneId);
      const crowd = fallbackCrowdMap?.get(zone.zoneId);

      const isUnknown = rtz ? !rtz.feedOnline || rtz.occupancy === null : true;
      const visibleCount = live?.visibleCount ?? crowd?.visibleCount ?? 0;

      // 收银区同时反映在场排队队列压力与空间密度
      let occupancy: number | null = rtz?.occupancy ?? null;
      let capacityLimit: number | null = rtz?.capacityLimit ?? null;
      let capacityRatio: number | null = null;

      if (zone.zoneType === 'CHECKOUT' && rtc) {
        const warnQ = runtimeView.agentPolicy?.checkoutWarnQueue ?? 8;
        const critQ = Math.max(warnQ + 6, 15);
        const q = rtc.feedOnline ? rtc.queueLength : null;
        occupancy = q !== null ? Math.max(rtz?.occupancy ?? 0, q) : null;
        capacityLimit = critQ;
        capacityRatio = q !== null ? q / Math.max(1, critQ) : null;
      } else if (!isUnknown && occupancy !== null) {
        const effectiveOcc = Math.max(occupancy, visibleCount);
        capacityRatio = capacityLimit && capacityLimit > 0 ? effectiveOcc / capacityLimit : null;
      }

      const densityPer100Sqm = computeInstantaneousDensity(occupancy, areaSqm);
      const hasVisualCrowd =
        zone.zoneType === 'CHECKOUT'
          ? (occupancy ?? 0) >= 6
          : visibleCount >= 10 || (runtimeView.renderSamples.length === 0 && (occupancy ?? 0) >= 12);
      let heat = isUnknown
        ? 0
        : computeDensityHeat(densityPer100Sqm, capacityRatio, warnRatio, hasVisualCrowd);

      // 与 liveCongestion 判定保持严格一致：若实时拥堵评估已确认 critical/warn，确保颜色不低于对应阶梯
      if (!isUnknown && live) {
        if (live.severity === 'critical') {
          heat = Math.max(heat, 1.04);
        } else if (live.severity === 'warn') {
          heat = Math.max(heat, 0.8);
        }
      }

      const sample = sampleDensityColor(heat, isUnknown);
      entries.push({
        zoneId: zone.zoneId,
        zoneName,
        zoneType: zone.zoneType,
        rect,
        areaSqm,
        occupancy,
        capacityLimit,
        visibleCount,
        densityPer100Sqm,
        capacityRatioPct: capacityRatio !== null ? Math.round(capacityRatio * 100) : null,
        heat: Number(heat.toFixed(3)),
        fillHex: sample.fillHex,
        borderHex: sample.borderHex,
        textHex: sample.textHex,
        opacity: sample.opacity,
        tier: sample.tier,
        tierLabel: sample.tierLabel,
        clusterCenter: live?.clusterCenter ?? geomCenter,
        hotspotRadiusM: live?.hotspotRadiusM ?? Number(Math.min(6.4, Math.max(3.2, Math.min(w, d) * 0.34)).toFixed(2)),
      });
      continue;
    }

    // 离线 / 静态教学回退模式
    const snapZone = snapshot.zones[zone.zoneId];
    const trafficSig = snapZone?.kpis[METRICS.trafficCount];
    const queueSig = snapZone?.kpis[METRICS.queueLength];
    const staticOcc =
      operatingOccupancy && zone.zoneId in operatingOccupancy
        ? operatingOccupancy[zone.zoneId]!
        : zone.zoneType === 'CHECKOUT' && isDecisionUsable(queueSig)
          ? queueSig.value
          : isDecisionUsable(trafficSig)
            ? trafficSig.value
            : null;

    const isUnknown = staticOcc === null;
    const capacityLimit = zone.zoneType === 'CHECKOUT' ? 15 : Math.max(30, Math.round(areaSqm * 0.14));
    const capacityRatio = staticOcc !== null ? staticOcc / capacityLimit : null;
    const densityPer100Sqm = computeInstantaneousDensity(staticOcc, areaSqm);
    const heat = isUnknown ? 0 : computeDensityHeat(densityPer100Sqm, capacityRatio, warnRatio, true);
    const sample = sampleDensityColor(heat, isUnknown);

    entries.push({
      zoneId: zone.zoneId,
      zoneName,
      zoneType: zone.zoneType,
      rect,
      areaSqm,
      occupancy: staticOcc,
      capacityLimit,
      visibleCount: staticOcc ?? 0,
      densityPer100Sqm,
      capacityRatioPct: capacityRatio !== null ? Math.round(capacityRatio * 100) : null,
      heat: Number(heat.toFixed(3)),
      fillHex: sample.fillHex,
      borderHex: sample.borderHex,
      textHex: sample.textHex,
      opacity: sample.opacity,
      tier: sample.tier,
      tierLabel: sample.tierLabel,
      clusterCenter: geomCenter,
      hotspotRadiusM: Number(Math.min(6.0, Math.max(3.2, Math.min(w, d) * 0.34)).toFixed(2)),
    });
  }

  // 按热力强度与瞬时密度降序排序，拥堵区域始终置顶
  entries.sort((a, b) => {
    if (a.tier === 'unknown' && b.tier !== 'unknown') return 1;
    if (b.tier === 'unknown' && a.tier !== 'unknown') return -1;
    if (b.heat !== a.heat) return b.heat - a.heat;
    const da = a.densityPer100Sqm ?? -1;
    const db = b.densityPer100Sqm ?? -1;
    if (db !== da) return db - da;
    return a.zoneId.localeCompare(b.zoneId);
  });

  const onlineEntries = entries.filter((e) => e.densityPer100Sqm !== null);
  const congestedCount = entries.filter((e) => e.tier === 'congested').length;
  const busyCount = entries.filter((e) => e.tier === 'busy').length;
  const unknownCount = entries.filter((e) => e.tier === 'unknown').length;
  const avgDensityPer100Sqm =
    onlineEntries.length > 0
      ? Number(
          (
            onlineEntries.reduce((sum, e) => sum + (e.densityPer100Sqm ?? 0), 0) /
            onlineEntries.length
          ).toFixed(1),
        )
      : null;
  const peak = onlineEntries[0] ?? null;

  return {
    zones: entries,
    byZoneId: new Map(entries.map((e) => [e.zoneId, e])),
    summary: {
      totalTrackedZones: entries.length,
      congestedCount,
      busyCount,
      unknownCount,
      avgDensityPer100Sqm,
      peakZoneId: peak?.zoneId ?? null,
      peakZoneName: peak?.zoneName ?? null,
      peakDensityPer100Sqm: peak?.densityPer100Sqm ?? null,
      warnRatioPct,
    },
    legendStops: DENSITY_LEGEND_STOPS,
    isLiveSimulation: runtimeView !== null,
  };
}
