/**
 * 实时 3D 客流拥堵与视觉一致化纯函数模块（零虚构、确定性）：
 * - 直接依据 3D 场景中当前真实在场人物坐标与运行内核分区人数，实时计算每个分区的拥堵等级与人群密集簇中心
 * - 确保「哪里人多、哪里堵住」在 3D 地面热力、警戒光环与文字标签上 1:1 实时同步
 */
import type { RuntimeView, StoreLayout } from '@yh/contracts';

export type CongestionSeverity = 'unknown' | 'normal' | 'warn' | 'critical';

export interface LiveShopperPoint {
  readonly zoneId: string;
  readonly x: number;
  readonly z: number;
  readonly phase: string;
}

export interface LiveZoneCrowdSample {
  readonly zoneId: string;
  readonly visibleCount: number;
  readonly clusterX: number;
  readonly clusterZ: number;
  readonly spreadRadiusM: number;
}

export interface LiveZoneCongestionState {
  readonly zoneId: string;
  readonly zoneName: string;
  readonly severity: CongestionSeverity;
  readonly occupancy: number | null;
  readonly capacityLimit: number | null;
  readonly visibleCount: number;
  readonly ratio: number | null;
  readonly ratioPct: number;
  readonly thresholdPct: number;
  readonly clusterCenter: readonly [number, number];
  readonly hotspotRadiusM: number;
  readonly areaSqm: number;
  readonly visualDensityPer100Sqm: number;
  readonly score: number;
}

function computeZoneBounds(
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
 * 寻找给定人物点集中局部密度最高的簇中心（固定半径邻居投票 + 局部质心细化），
 * 确保 3D 拥堵警戒光环始终套在「真正扎堆的人群」上，而非落在空旷的分区几何中心。
 */
export function findDensestClusterCenter(
  points: readonly { readonly x: number; readonly z: number }[],
  fallbackCenter: readonly [number, number],
  neighborRadiusM = 7.5,
): { x: number; z: number; spreadRadiusM: number } {
  if (points.length === 0) {
    return { x: fallbackCenter[0], z: fallbackCenter[1], spreadRadiusM: 3.4 };
  }
  if (points.length === 1) {
    const p = points[0]!;
    return { x: Number(p.x.toFixed(2)), z: Number(p.z.toFixed(2)), spreadRadiusM: 3.2 };
  }

  const rSq = neighborRadiusM * neighborRadiusM;
  let bestIdx = 0;
  let bestWeight = -1;

  for (let i = 0; i < points.length; i += 1) {
    const pi = points[i]!;
    let weight = 0;
    for (let j = 0; j < points.length; j += 1) {
      const pj = points[j]!;
      const dx = pj.x - pi.x;
      const dz = pj.z - pi.z;
      const dSq = dx * dx + dz * dz;
      if (dSq <= rSq) {
        // 越靠近中心的人物权重越高，稳定锁定最拥挤处
        weight += 1 - Math.sqrt(dSq) / (neighborRadiusM * 1.15);
      }
    }
    if (weight > bestWeight) {
      bestWeight = weight;
      bestIdx = i;
    }
  }

  const anchor = points[bestIdx]!;
  let sumX = 0;
  let sumZ = 0;
  let count = 0;
  for (let j = 0; j < points.length; j += 1) {
    const pj = points[j]!;
    const dx = pj.x - anchor.x;
    const dz = pj.z - anchor.z;
    if (dx * dx + dz * dz <= rSq) {
      sumX += pj.x;
      sumZ += pj.z;
      count += 1;
    }
  }

  const cx = count > 0 ? sumX / count : anchor.x;
  const cz = count > 0 ? sumZ / count : anchor.z;

  // 计算该密集簇的平均离散半径，自适应光环大小
  let distSum = 0;
  for (let j = 0; j < points.length; j += 1) {
    const pj = points[j]!;
    const d = Math.hypot(pj.x - cx, pj.z - cz);
    if (d <= neighborRadiusM) {
      distSum += d;
    }
  }
  const avgDist = count > 0 ? distSum / count : 2.5;
  const spreadRadiusM = Number(Math.max(3.2, Math.min(7.2, avgDist * 1.45 + 1.4)).toFixed(2));

  return {
    x: Number(cx.toFixed(2)),
    z: Number(cz.toFixed(2)),
    spreadRadiusM,
  };
}

/**
 * 将实时 3D 场景中的人物点集按所属分区汇总（优先按实时坐标落入的分区归属，避免跨越移动时滞后）。
 */
export function aggregateLiveCrowdByZone(
  points: readonly LiveShopperPoint[],
  layout: StoreLayout,
): ReadonlyMap<string, LiveZoneCrowdSample> {
  const boundsByZone = new Map<string, readonly [number, number, number, number]>();
  const retailZones: { zoneId: string; bounds: readonly [number, number, number, number] }[] = [];
  for (const z of layout.zones) {
    const b = computeZoneBounds(z.polygonM);
    if (!b) continue;
    boundsByZone.set(z.zoneId, b);
    if (z.zoneType !== 'BACKROOM' && z.zoneType !== 'RECEIVING' && z.zoneType !== 'STAFF') {
      retailZones.push({ zoneId: z.zoneId, bounds: b });
    }
  }

  const grouped = new Map<string, { x: number; z: number }[]>();

  for (const p of points) {
    let resolvedZoneId = p.zoneId;
    const declaredBounds = boundsByZone.get(p.zoneId);
    const insideDeclared =
      declaredBounds !== undefined &&
      p.x >= declaredBounds[0] - 0.5 &&
      p.x <= declaredBounds[2] + 0.5 &&
      p.z >= declaredBounds[1] - 0.5 &&
      p.z <= declaredBounds[3] + 0.5;

    // 若人物实时步行进入了相邻分区，按当前真实物理坐标归入所在分区
    if (!insideDeclared && p.phase !== 'QUEUED' && p.phase !== 'IN_SERVICE') {
      for (const rz of retailZones) {
        if (
          p.x >= rz.bounds[0] &&
          p.x <= rz.bounds[2] &&
          p.z >= rz.bounds[1] &&
          p.z <= rz.bounds[3]
        ) {
          resolvedZoneId = rz.zoneId;
          break;
        }
      }
    }

    let list = grouped.get(resolvedZoneId);
    if (!list) {
      list = [];
      grouped.set(resolvedZoneId, list);
    }
    list.push({ x: p.x, z: p.z });
  }

  const result = new Map<string, LiveZoneCrowdSample>();
  for (const [zoneId, list] of grouped.entries()) {
    const b = boundsByZone.get(zoneId);
    const fallback: readonly [number, number] = b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : [0, 0];
    const cluster = findDensestClusterCenter(list, fallback);
    result.set(zoneId, {
      zoneId,
      visibleCount: list.length,
      clusterX: cluster.x,
      clusterZ: cluster.z,
      spreadRadiusM: cluster.spreadRadiusM,
    });
  }
  return result;
}

/**
 * 综合运行内核实时人数与 3D 实时可见人群分布，计算每个分区的真实拥堵状态：
 * - 离线分区严格返回 unknown（不伪造 0）
 * - 仅当分区真实人数达到预警阈值且 3D 视觉上确有明显人群聚集时才标为 warn / critical，避免空旷区域误报拥堵
 * - 按实时拥堵强度与真实人数降序排序，确保人最多的区域优先高亮
 */
export function evaluateLiveZoneCongestion(
  runtimeView: RuntimeView | null,
  layout: StoreLayout,
  liveCrowdByZone?: ReadonlyMap<string, LiveZoneCrowdSample> | null,
): readonly LiveZoneCongestionState[] {
  if (!runtimeView) return [];

  const warnRatio = runtimeView.agentPolicy?.zoneCrowdingWarnRatio ?? 0.8;
  const critRatio = Math.max(warnRatio + 0.2, 1.0);
  const thresholdPct = Math.round(warnRatio * 100);

  // 若外部尚未传入 3D 帧级采样，直接从 runtimeView.renderSamples 汇总实时落位
  const crowdMap =
    liveCrowdByZone && liveCrowdByZone.size > 0
      ? liveCrowdByZone
      : aggregateLiveCrowdByZone(
          runtimeView.renderSamples.map((s) => ({
            zoneId: s.zoneId,
            x: s.x,
            z: s.z,
            phase: s.phase,
          })),
          layout,
        );

  const states: LiveZoneCongestionState[] = [];

  for (const zone of layout.zones) {
    if (zone.zoneType === 'BACKROOM' || zone.zoneType === 'RECEIVING' || zone.zoneType === 'STAFF') {
      continue;
    }
    const zState = runtimeView.zoneStates.find((z) => z.zoneId === zone.zoneId);
    if (!zState) continue;
    const bounds = computeZoneBounds(zone.polygonM);
    if (!bounds) continue;

    const w = Math.max(4, bounds[2] - bounds[0]);
    const d = Math.max(4, bounds[3] - bounds[1]);
    const areaSqm = Math.max(20, w * d);
    const geomCenter: readonly [number, number] = [
      Number(((bounds[0] + bounds[2]) / 2).toFixed(2)),
      Number(((bounds[1] + bounds[3]) / 2).toFixed(2)),
    ];
    const crowd = crowdMap.get(zone.zoneId);
    const visibleCount = crowd?.visibleCount ?? 0;
    const visualDensityPer100Sqm = Number(((visibleCount / areaSqm) * 100).toFixed(2));
    const zoneName = zone.name.split(' / ')[0] ?? zone.name;

    if (!zState.feedOnline || zState.occupancy === null) {
      states.push({
        zoneId: zone.zoneId,
        zoneName,
        severity: 'unknown',
        occupancy: null,
        capacityLimit: zState.capacityLimit,
        visibleCount,
        ratio: null,
        ratioPct: 0,
        thresholdPct,
        clusterCenter: geomCenter,
        hotspotRadiusM: 3.6,
        areaSqm,
        visualDensityPer100Sqm,
        score: -1,
      });
      continue;
    }

    // 收银区按实时排队长度判定（与队列图层口径一致）
    if (zone.zoneType === 'CHECKOUT') {
      const co = runtimeView.checkoutStates.find((c) => c.zoneId === zone.zoneId);
      const q = co?.queueLength ?? null;
      const warnQ = runtimeView.agentPolicy?.checkoutWarnQueue ?? 8;
      const critQ = Math.max(warnQ + 6, 15);
      const ratio = q !== null ? Number((q / Math.max(1, critQ)).toFixed(3)) : null;
      const severity: CongestionSeverity =
        q === null ? 'unknown' : q >= critQ ? 'critical' : q >= warnQ ? 'warn' : 'normal';
      const clusterCenter: readonly [number, number] = crowd
        ? [crowd.clusterX, crowd.clusterZ]
        : geomCenter;
      states.push({
        zoneId: zone.zoneId,
        zoneName,
        severity,
        occupancy: zState.occupancy,
        capacityLimit: critQ,
        visibleCount,
        ratio,
        ratioPct: ratio !== null ? Math.round(ratio * 100) : 0,
        thresholdPct: Math.round((warnQ / critQ) * 100),
        clusterCenter,
        hotspotRadiusM: crowd?.spreadRadiusM ?? 4.2,
        areaSqm,
        visualDensityPer100Sqm,
        score: q !== null ? q * 1.6 + visibleCount * 0.4 : -1,
      });
      continue;
    }

    const cap = zState.capacityLimit;
    const effectiveOccupancy = Math.max(zState.occupancy, visibleCount);
    const ratio = cap !== null && cap > 0 ? Number((effectiveOccupancy / cap).toFixed(3)) : null;
    const ratioPct = ratio !== null ? Math.round(ratio * 100) : 0;

    // 视觉真实性门限：3D 画面里人数很少（< 10 人）的宽敞区域不误报「拥堵」
    const hasVisualCrowd = visibleCount >= 10 || (runtimeView.renderSamples.length === 0 && effectiveOccupancy >= 12);
    let severity: CongestionSeverity = 'normal';
    if (ratio !== null && hasVisualCrowd) {
      if (ratio >= critRatio) {
        severity = 'critical';
      } else if (ratio >= warnRatio) {
        severity = 'warn';
      }
    }

    // 簇中心约束在分区内（避免边缘偏移出界）
    const rawCx = crowd ? crowd.clusterX : geomCenter[0];
    const rawCz = crowd ? crowd.clusterZ : geomCenter[1];
    const clampedCx = Number(Math.max(bounds[0] + 1.6, Math.min(bounds[2] - 1.6, rawCx)).toFixed(2));
    const clampedCz = Number(Math.max(bounds[1] + 1.6, Math.min(bounds[3] - 1.6, rawCz)).toFixed(2));
    const maxRadius = Math.min(7.2, Math.max(3.2, Math.min(w, d) * 0.36));
    const hotspotRadiusM = Number(Math.min(maxRadius, Math.max(3.2, crowd?.spreadRadiusM ?? maxRadius)).toFixed(2));

    // 排序分值：同时看占比超标程度与实际可见人数，让人最多且最挤的区域稳定排在最前
    const score = (ratio ?? 0) * 100 + visibleCount * 0.85 + visualDensityPer100Sqm * 2.5;

    states.push({
      zoneId: zone.zoneId,
      zoneName,
      severity,
      occupancy: zState.occupancy,
      capacityLimit: cap,
      visibleCount,
      ratio,
      ratioPct,
      thresholdPct,
      clusterCenter: [clampedCx, clampedCz],
      hotspotRadiusM,
      areaSqm,
      visualDensityPer100Sqm,
      score: Number(score.toFixed(2)),
    });
  }

  states.sort((a, b) => b.score - a.score || a.zoneId.localeCompare(b.zoneId));
  return states;
}
