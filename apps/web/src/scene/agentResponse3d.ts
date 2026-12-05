/**
 * Live 3D Agent 响应纯投影模型（零虚构、确定性）：
 * - 将 `RuntimeView.activeTasks`（补货 / 收银开台支援）与 `alertEpisodes`（区域拥堵）投影为 3D 门店空间元素
 * - 严格从 `StoreLayout` 的真实 `zones` 与 `fixtures` 动态计算路径、坐标与聚焦目标，复用单一 R3F Canvas
 */
import type { RuntimeTaskView, RuntimeView, StoreLayout } from '@yh/contracts';
import type { CameraView } from './sceneCamera';
import type { Selection, ViewLayer } from '../state';
import { evaluateLiveZoneCongestion, type LiveZoneCrowdSample } from './liveCongestion';

export interface AgentResponse3DFocus {
  readonly cameraView: CameraView;
  readonly layer: ViewLayer;
  readonly selection: Selection;
}

export interface LiveReplenishRoute3D {
  readonly taskId: string;
  readonly targetId: string;
  readonly sku: string | null;
  readonly skuName: string;
  readonly quantity: number;
  readonly staffId: string;
  readonly expedited: boolean;
  readonly isAgentDriven: boolean;
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly waypoints: readonly (readonly [number, number, number])[];
  readonly progressRatio: number;
  readonly carrierPosition: readonly [number, number, number];
  readonly carrierYaw: number;
  readonly remainingMin: number;
  readonly label: string;
  readonly focus: AgentResponse3DFocus;
}

export interface LiveCheckoutSupport3D {
  readonly taskId: string;
  readonly zoneId: string;
  readonly zoneName: string;
  readonly staffId: string;
  readonly isAgentDriven: boolean;
  readonly position: readonly [number, number, number];
  readonly queueLength: number | null;
  readonly openLanes: number;
  readonly totalLanes: number;
  readonly remainingMin: number;
  readonly label: string;
  readonly focus: AgentResponse3DFocus;
}

export interface LiveCrowdingRing3D {
  readonly episodeId: string;
  readonly zoneId: string;
  readonly zoneName: string;
  readonly severity: 'WARNING' | 'CRITICAL';
  readonly center: readonly [number, number, number];
  readonly radiusM: number;
  readonly occupancy: number;
  readonly capacity: number;
  readonly ratioPct: number;
  readonly thresholdPct: number;
  readonly label: string;
  readonly focus: AgentResponse3DFocus;
}

export interface LiveAgentResponse3DModel {
  readonly replenishRoutes: readonly LiveReplenishRoute3D[];
  readonly checkoutSupports: readonly LiveCheckoutSupport3D[];
  readonly crowdingRings: readonly LiveCrowdingRing3D[];
  readonly totalActiveCount: number;
}

const PILOT_CAMERA_VIEWS: ReadonlySet<string> = new Set([
  'F029',
  'F050',
  'F077',
  'F107',
  'F074',
  'F007',
  'F120',
]);

function polygonBounds(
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

function resolveZoneGeom(
  layout: StoreLayout,
  zoneId: string,
): { center: [number, number]; bounds: readonly [number, number, number, number]; name: string } | null {
  const zone = layout.zones.find((z) => z.zoneId === zoneId);
  if (!zone) return null;
  const bounds = polygonBounds(zone.polygonM);
  if (!bounds) return null;
  return {
    center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
    bounds,
    name: zone.name.split(' / ')[0] ?? zone.name,
  };
}

function resolveCameraForTarget(fixtureId: string | null, zoneId: string | null): CameraView {
  if (fixtureId && PILOT_CAMERA_VIEWS.has(fixtureId)) {
    return fixtureId as CameraView;
  }
  if (zoneId === 'zone-frozen' || zoneId === 'zone-daily') return 'coldChain';
  if (zoneId === 'zone-checkout_n' || zoneId === 'zone-checkout_e' || zoneId === 'zone-checkout_s' || zoneId === 'zone-checkout_m') {
    return 'checkout';
  }
  if (zoneId === 'zone-backroom') return 'backroom';
  return 'overview';
}

function interpolatePolyline(
  waypoints: readonly (readonly [number, number, number])[],
  ratio: number,
): { position: readonly [number, number, number]; yaw: number } {
  if (waypoints.length === 0) {
    return { position: [0, 0.55, 0], yaw: 0 };
  }
  if (waypoints.length === 1) {
    const p = waypoints[0]!;
    return { position: [p[0], 0.55, p[2]], yaw: 0 };
  }
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const a = waypoints[i]!;
    const b = waypoints[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
    lengths.push(len);
    total += len;
  }
  if (total < 1e-4) {
    const p = waypoints[waypoints.length - 1]!;
    return { position: [p[0], 0.55, p[2]], yaw: 0 };
  }
  const clamped = Math.max(0, Math.min(1, ratio));
  let dist = clamped * total;
  for (let i = 0; i < lengths.length; i += 1) {
    const segLen = lengths[i]!;
    const a = waypoints[i]!;
    const b = waypoints[i + 1]!;
    if (dist <= segLen || i === lengths.length - 1) {
      const f = segLen > 1e-4 ? Math.max(0, Math.min(1, dist / segLen)) : 1;
      const x = a[0] + (b[0] - a[0]) * f;
      const z = a[2] + (b[2] - a[2]) * f;
      const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
      return {
        position: [Number(x.toFixed(2)), 0.55, Number(z.toFixed(2))],
        yaw: Number(yaw.toFixed(3)),
      };
    }
    dist -= segLen;
  }
  const last = waypoints[waypoints.length - 1]!;
  return { position: [last[0], 0.55, last[2]], yaw: 0 };
}

function buildOrthogonalRoute(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  corridorZ: number,
): readonly (readonly [number, number, number])[] {
  const y = 0.14;
  const pts: [number, number, number][] = [[from[0], y, from[2]]];
  // 经北侧主通道横向转弯后直抵货架/分区，减少穿墙感
  if (Math.abs(from[2] - corridorZ) > 0.6 && Math.abs(to[2] - corridorZ) > 0.6) {
    pts.push([from[0], y, Number(corridorZ.toFixed(2))]);
    if (Math.abs(to[0] - from[0]) > 0.6) {
      pts.push([to[0], y, Number(corridorZ.toFixed(2))]);
    }
  } else if (Math.abs(to[0] - from[0]) > 0.6 && Math.abs(to[2] - from[2]) > 0.6) {
    pts.push([to[0], y, from[2]]);
  }
  pts.push([to[0], y, to[2]]);
  return pts;
}

function computeTaskTiming(
  task: RuntimeTaskView,
  nowMs: number,
  staggerIndex: number,
): { progressRatio: number; remainingMin: number } {
  const startMs = Date.parse(task.startedAt ?? task.scheduledAt);
  const endMs = Date.parse(task.expectedEndAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
    return { progressRatio: 0.35, remainingMin: 3 };
  }
  const rawProgress = (nowMs - startMs) / (endMs - startMs);
  // 刚派发的多台推车沿各自走廊做确定性发车错位（0.18 ~ 0.60），避免在后仓出口堆叠遮挡
  const minStagger = 0.18 + (staggerIndex % 4) * 0.14;
  const progressRatio = Number(Math.max(minStagger, Math.min(0.94, rawProgress)).toFixed(3));
  const remainingMin = Math.max(1, Math.ceil((endMs - nowMs) / 60_000));
  return { progressRatio, remainingMin };
}

export function buildLiveAgentResponse3DModel(
  runtimeView: RuntimeView | null,
  layout: StoreLayout,
  liveCrowdByZone?: ReadonlyMap<string, LiveZoneCrowdSample> | null,
): LiveAgentResponse3DModel {
  if (!runtimeView) {
    return {
      replenishRoutes: [],
      checkoutSupports: [],
      crowdingRings: [],
      totalActiveCount: 0,
    };
  }

  const nowMs = Date.parse(runtimeView.ref.simAt);
  const backroomGeom = resolveZoneGeom(layout, 'zone-backroom');
  const replenishRoutes: LiveReplenishRoute3D[] = [];
  const checkoutSupports: LiveCheckoutSupport3D[] = [];
  const crowdingRings: LiveCrowdingRing3D[] = [];

  // 1. 活跃补货任务 → 3D 后仓到货架补货走廊与移动推车
  const runningReplenish = runtimeView.activeTasks.filter(
    (t) => t.kind === 'REPLENISH' && t.status === 'RUNNING',
  );
  runningReplenish.forEach((task, index) => {
    const reading = runtimeView.stockReadings.find(
      (s) => s.activeReplenishmentTaskId === task.taskId || (task.sku !== null && s.key.sku === task.sku && (s.key.fixtureId === task.targetId || s.key.zoneId === task.targetId)),
    );
    const fixtureId = reading?.key.fixtureId ?? (layout.fixtures.some((f) => f.fixtureId === task.targetId) ? task.targetId : null);
    const fixture = fixtureId ? layout.fixtures.find((f) => f.fixtureId === fixtureId) : undefined;
    const zoneId = reading?.key.zoneId ?? fixture?.zoneId ?? (layout.zones.some((z) => z.zoneId === task.targetId) ? task.targetId : null);
    const zoneGeom = zoneId ? resolveZoneGeom(layout, zoneId) : null;

    const toX = fixture ? fixture.x : zoneGeom ? zoneGeom.center[0] : 0;
    const toZ = fixture ? fixture.z : zoneGeom ? zoneGeom.center[1] : 0;

    // 起点取后仓面向卖场的边界点，多条补货任务做横向错开避免走廊与标签重叠
    const laneOffset = ((index % 5) - 2) * 3.2;
    let fromX = toX + laneOffset;
    let fromZ = -32;
    let corridorZ = -26;
    if (backroomGeom) {
      const [bMinX, bMinZ, bMaxX, bMaxZ] = backroomGeom.bounds;
      fromX = Math.max(bMinX + 2.5, Math.min(bMaxX - 2.5, toX + laneOffset));
      // 后仓可能在北侧（z 小）或南侧（z 大），取靠近目标的一侧出库口
      const backroomMidZ = (bMinZ + bMaxZ) / 2;
      if (backroomMidZ <= toZ) {
        fromZ = bMaxZ - 1.2;
        corridorZ = Math.min(toZ, fromZ + 4.5 + (index % 3) * 1.8);
      } else {
        fromZ = bMinZ + 1.2;
        corridorZ = Math.max(toZ, fromZ - 4.5 - (index % 3) * 1.8);
      }
    }

    const from: [number, number, number] = [Number(fromX.toFixed(2)), 0.14, Number(fromZ.toFixed(2))];
    const to: [number, number, number] = [Number(toX.toFixed(2)), 0.14, Number(toZ.toFixed(2))];
    const waypoints = buildOrthogonalRoute(from, to, corridorZ);
    const timing = computeTaskTiming(task, nowMs, index);
    const { position: carrierPosition, yaw: carrierYaw } = interpolatePolyline(waypoints, timing.progressRatio);
    const expedited = task.note.includes('加急');
    const isAgentDriven = task.note.includes('Agent') || task.planId !== null;
    const rawSkuName = reading?.skuName ?? task.sku ?? task.targetId;
    const skuName = rawSkuName.replace(/^区域合成池-/, '');
    const prefix = expedited ? 'Agent 加急补货' : isAgentDriven ? 'Agent 补货' : '常规补货';

    replenishRoutes.push({
      taskId: task.taskId,
      targetId: task.targetId,
      sku: task.sku,
      skuName,
      quantity: task.quantity,
      staffId: task.staffId,
      expedited,
      isAgentDriven,
      from,
      to,
      waypoints,
      progressRatio: timing.progressRatio,
      carrierPosition,
      carrierYaw,
      remainingMin: timing.remainingMin,
      label: `${prefix} · ${skuName} +${task.quantity}`,
      focus: {
        cameraView: resolveCameraForTarget(fixtureId, zoneId),
        layer: 'stock',
        selection: fixtureId
          ? { kind: 'fixture', id: fixtureId }
          : zoneId
            ? { kind: 'zone', id: zoneId }
            : null,
      },
    });
  });

  replenishRoutes.sort(
    (a, b) =>
      Number(b.expedited) - Number(a.expedited) ||
      Number(b.isAgentDriven) - Number(a.isAgentDriven) ||
      a.progressRatio - b.progressRatio ||
      a.taskId.localeCompare(b.taskId),
  );

  // 2. 活跃收银开台支援任务 → 3D 绿松石色开台支援信标
  const runningSupport = runtimeView.activeTasks.filter(
    (t) => t.kind === 'CHECKOUT_SUPPORT' && (t.status === 'RUNNING' || t.status === 'SCHEDULED'),
  );
  const supportCountByBank = new Map<string, number>();
  for (const task of runningSupport) {
    const bankIdx = supportCountByBank.get(task.targetId) ?? 0;
    supportCountByBank.set(task.targetId, bankIdx + 1);

    const co = runtimeView.checkoutStates.find((c) => c.zoneId === task.targetId);
    const zoneGeom = resolveZoneGeom(layout, task.targetId);
    const bankFixtures = layout.fixtures
      .filter((f) => f.zoneId === task.targetId && f.fixtureType === 'CHECKOUT')
      .sort((a, b) => a.x - b.x);
    const targetFixture = bankFixtures[Math.max(0, bankFixtures.length - 1 - bankIdx)];
    const pos: [number, number, number] = targetFixture
      ? [Number(targetFixture.x.toFixed(2)), 0.12, Number(targetFixture.z.toFixed(2))]
      : zoneGeom
        ? [Number((zoneGeom.center[0] + bankIdx * 2.6).toFixed(2)), 0.12, Number(zoneGeom.center[1].toFixed(2))]
        : [10 + bankIdx * 2.6, 0.12, 38];

    const timing = computeTaskTiming(task, nowMs, bankIdx);
    const isAgentDriven = task.note.includes('Agent') || task.planId === null;
    const zoneName = co?.name.split(' / ')[0] ?? zoneGeom?.name ?? task.targetId;

    checkoutSupports.push({
      taskId: task.taskId,
      zoneId: task.targetId,
      zoneName,
      staffId: task.staffId,
      isAgentDriven,
      position: pos,
      queueLength: co?.queueLength ?? null,
      openLanes: co?.openLanes ?? 0,
      totalLanes: co?.totalLanes ?? 0,
      remainingMin: timing.remainingMin,
      label: `${isAgentDriven ? 'Agent 支援开台' : '增援开台'} · ${zoneName}`,
      focus: {
        cameraView: resolveCameraForTarget(null, task.targetId),
        layer: 'queue',
        selection: { kind: 'zone', id: task.targetId },
      },
    });
  }

  // 3. 实时区域拥堵热点（直接基于当前真实在场人数 + 3D 实时人群密集簇中心，彻底杜绝空旷区误报与告警截断错位）
  const liveCongestion = evaluateLiveZoneCongestion(runtimeView, layout, liveCrowdByZone);
  for (const item of liveCongestion) {
    if (item.severity !== 'warn' && item.severity !== 'critical') continue;
    const zone = layout.zones.find((z) => z.zoneId === item.zoneId);
    if (!zone || zone.zoneType === 'CHECKOUT') continue;
    if (item.occupancy === null || item.capacityLimit === null) continue;
    const matchedEp = runtimeView.alertEpisodes.find(
      (ep) => ep.rule === 'ZONE_CROWDING' && ep.zoneId === item.zoneId && ep.status !== 'RESOLVED',
    );
    const severity: 'WARNING' | 'CRITICAL' = item.severity === 'critical' ? 'CRITICAL' : 'WARNING';
    const statusWord = severity === 'CRITICAL' ? '实时拥堵' : '客流偏忙';

    crowdingRings.push({
      episodeId: matchedEp?.episodeId ?? `live-crowd-${item.zoneId}`,
      zoneId: item.zoneId,
      zoneName: item.zoneName,
      severity,
      center: [item.clusterCenter[0], 0.085, item.clusterCenter[1]],
      radiusM: item.hotspotRadiusM,
      occupancy: item.occupancy,
      capacity: item.capacityLimit,
      ratioPct: item.ratioPct,
      thresholdPct: item.thresholdPct,
      label: `${item.zoneName} ${statusWord} · ${item.occupancy}人 (${item.ratioPct}%)`,
      focus: {
        cameraView: resolveCameraForTarget(null, item.zoneId),
        layer: 'traffic',
        selection: { kind: 'zone', id: item.zoneId },
      },
    });
  }

  return {
    replenishRoutes,
    checkoutSupports,
    crowdingRings,
    totalActiveCount: replenishRoutes.length + checkoutSupports.length + crowdingRings.length,
  };
}
