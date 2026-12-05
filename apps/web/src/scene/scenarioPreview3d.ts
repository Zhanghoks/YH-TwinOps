/**
 * 3D 方案预演纯投影模型（零虚构、确定性）：
 * - 将 `ScenarioComparison` + 选中分支 + 预演时间步 `stepIndex` 投影为 3D 数字孪生可视化描述
 * - 所有数值均直接来自 `comparison.branches[*].timeline` 与 `metrics`，绝不编造指标
 * - 空间坐标均从当前 `StoreLayout` 的 `zones` 与 `fixtures` 动态解析，兼容密集规划与原型基线
 */
import type {
  RuntimeView,
  ScenarioBranchResult,
  ScenarioComparison,
  StoreLayout,
} from '@yh/contracts';
import type { PreviewOverlayState } from '../runtime/useLiveRuntime';
import type { CameraView } from './sceneCamera';
import type { Selection, ViewLayer } from '../state';

export interface Preview3DBarPair {
  readonly unit: string;
  readonly metricLabel: string;
  readonly baselineLabel: string;
  readonly previewLabel: string;
  readonly baselineValue: number;
  readonly previewValue: number;
  /** 归一化后的 3D 柱体高度（米），区间 [0.55, 6.2] */
  readonly baselineHeightM: number;
  readonly previewHeightM: number;
  readonly delta: number;
  readonly improved: boolean;
  readonly summaryText: string;
}

export interface Preview3DLaneMarker {
  readonly id: string;
  readonly label: string;
  readonly position: readonly [number, number, number];
}

export interface Preview3DRouteVisual {
  readonly from: readonly [number, number, number];
  readonly to: readonly [number, number, number];
  readonly waypoints: readonly (readonly [number, number, number])[];
  /** 当前预演进度下的补货推车/托盘空间位置 */
  readonly carrierPosition: readonly [number, number, number];
  readonly progressRatio: number;
  readonly qtyLabel: string;
}

export interface ScenarioPreview3DModel {
  readonly targetType: 'CHECKOUT' | 'STOCK';
  readonly targetId: string;
  readonly targetTitle: string;
  readonly branchId: string;
  readonly branchLabel: string;
  readonly baselineBranchId: string;
  readonly baselineBranchLabel: string;
  readonly interventionKind: ScenarioBranchResult['intervention']['kind'];
  readonly stepIndex: number;
  readonly stepCount: number;
  readonly tMin: number;
  readonly horizonMin: number;
  readonly progressRatio: number;
  /** 3D 空间锚点（地板高度） */
  readonly anchorPosition: readonly [number, number, number];
  /** 3D 地面光环半径（米） */
  readonly ringRadiusM: number;
  /** 3D 区域包络（如存在对应分区） */
  readonly zoneBounds: readonly [number, number, number, number] | null;
  /** 3D 对比柱状图（现状 vs 预演） */
  readonly barPair: Preview3DBarPair;
  /** 增开收银台时的 3D 通道激活标记 */
  readonly laneMarkers: readonly Preview3DLaneMarker[];
  /** 加急补货时的 3D 后仓→货架补货走廊轨迹 */
  readonly replenishRoute: Preview3DRouteVisual | null;
  /** 关键摘要行（例如等待时间 / 缺货损失变化） */
  readonly secondaryMetricLine: string;
  readonly extraCostLine: string;
  /** 进入预演时自动同步的 3D 视角、图层与选中对象 */
  readonly focus: {
    readonly cameraView: CameraView;
    readonly layer: ViewLayer;
    readonly selection: Selection;
  };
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

function polygonBounds(polygonM: readonly (readonly [number, number])[] | undefined): readonly [number, number, number, number] | null {
  if (!polygonM || polygonM.length === 0) return null;
  const xs = polygonM.map((p) => p[0]);
  const zs = polygonM.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}

function resolveZoneCenter(layout: StoreLayout, zoneId: string): { center: [number, number]; bounds: readonly [number, number, number, number] | null } | null {
  const zone = layout.zones.find((z) => z.zoneId === zoneId);
  if (!zone) return null;
  const bounds = polygonBounds(zone.polygonM);
  if (!bounds) return null;
  return {
    center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
    bounds,
  };
}

function clampBarHeight(value: number, maxRef: number): number {
  const safeMax = Math.max(1, maxRef);
  const ratio = Math.max(0, Math.min(1, value / safeMax));
  return Number((0.65 + ratio * 5.2).toFixed(2));
}

function pickBaselineBranch(comparison: ScenarioComparison): ScenarioBranchResult {
  return (
    comparison.branches.find((b) => b.intervention.kind === 'KEEP_CURRENT') ??
    comparison.branches[0]!
  );
}

function pickSelectedBranch(comparison: ScenarioComparison, branchId: string): ScenarioBranchResult {
  return (
    comparison.branches.find((b) => b.branchId === branchId) ??
    comparison.branches.find((b) => b.ok && b.intervention.kind !== 'KEEP_CURRENT') ??
    comparison.branches[0]!
  );
}

function resolveStockTargetGeometry(
  comparison: ScenarioComparison,
  layout: StoreLayout,
  runtimeView: RuntimeView | null,
): {
  fixtureId: string | null;
  zoneId: string | null;
  targetTitle: string;
  anchor: [number, number];
  bounds: readonly [number, number, number, number] | null;
  cameraView: CameraView;
} {
  const reading = runtimeView?.stockReadings.find((s) => s.stockId === comparison.targetId);
  const parsedFixtureMatch = /^(F\d+)\b/.exec(comparison.targetId);
  const fixtureId = reading?.key.fixtureId ?? parsedFixtureMatch?.[1] ?? null;
  const zoneId = reading?.key.zoneId ?? null;

  const fixture = fixtureId ? layout.fixtures.find((f) => f.fixtureId === fixtureId) : undefined;
  const zoneGeom = zoneId ? resolveZoneCenter(layout, zoneId) : null;

  const anchor: [number, number] = fixture
    ? [fixture.x, fixture.z]
    : zoneGeom
      ? zoneGeom.center
      : [0, 0];

  const cameraView: CameraView =
    fixtureId && PILOT_CAMERA_VIEWS.has(fixtureId)
      ? (fixtureId as CameraView)
      : zoneId === 'zone-frozen'
        ? 'coldChain'
        : 'backroom';

  const targetTitle = reading
    ? `${reading.key.fixtureId ?? reading.key.zoneId} · ${reading.skuName}`
    : fixtureId
      ? `${fixtureId} 补货货架`
      : comparison.targetId;

  return {
    fixtureId,
    zoneId,
    targetTitle,
    anchor,
    bounds: zoneGeom?.bounds ?? null,
    cameraView,
  };
}

function resolveCheckoutTargetGeometry(
  comparison: ScenarioComparison,
  layout: StoreLayout,
): {
  zoneId: string;
  targetTitle: string;
  anchor: [number, number];
  bounds: readonly [number, number, number, number] | null;
  cameraView: CameraView;
  checkoutFixtures: readonly StoreLayout['fixtures'][number][];
} {
  const zoneId = comparison.targetId;
  const zone = layout.zones.find((z) => z.zoneId === zoneId);
  const zoneGeom = resolveZoneCenter(layout, zoneId);
  const checkoutFixtures = layout.fixtures.filter(
    (f) =>
      f.zoneId === zoneId ||
      (f.fixtureType === 'CHECKOUT' &&
        zoneGeom?.bounds &&
        f.x >= zoneGeom.bounds[0] - 2 &&
        f.x <= zoneGeom.bounds[2] + 2 &&
        f.z >= zoneGeom.bounds[1] - 2 &&
        f.z <= zoneGeom.bounds[3] + 2),
  );

  const anchor: [number, number] = zoneGeom
    ? zoneGeom.center
    : checkoutFixtures.length > 0
      ? [
          checkoutFixtures.reduce((sum, f) => sum + f.x, 0) / checkoutFixtures.length,
          checkoutFixtures.reduce((sum, f) => sum + f.z, 0) / checkoutFixtures.length,
        ]
      : [10, 38];

  const cameraView: CameraView = zoneId === 'zone-checkout_n' ? 'checkout' : 'overview';
  const targetTitle = zone ? zone.name.split(' / ')[0] ?? zone.name : zoneId;

  return {
    zoneId,
    targetTitle,
    anchor,
    bounds: zoneGeom?.bounds ?? null,
    cameraView,
    checkoutFixtures,
  };
}

/**
 * 构建 3D 方案预演渲染模型（纯函数，可用于 React 场景渲染与单元测试）。
 */
export function buildScenarioPreview3DModel(
  preview: PreviewOverlayState,
  layout: StoreLayout,
  runtimeView: RuntimeView | null,
  stepIndex: number,
): ScenarioPreview3DModel | null {
  const { comparison } = preview;
  if (comparison.branches.length === 0) return null;

  const baselineBranch = pickBaselineBranch(comparison);
  const selectedBranch = pickSelectedBranch(comparison, preview.branchId);
  const timelineLen = Math.max(
    1,
    Math.min(
      baselineBranch.timeline.length || 1,
      selectedBranch.timeline.length || 1,
    ),
  );
  const clampedStep = Math.max(0, Math.min(timelineLen - 1, Math.floor(stepIndex)));
  const basePt = baselineBranch.timeline[clampedStep] ?? baselineBranch.timeline[0] ?? {
    tMin: 0,
    queueLength: 0,
    shelfAvailable: 0,
    unmetDemand: 0,
  };
  const selPt = selectedBranch.timeline[clampedStep] ?? selectedBranch.timeline[0] ?? basePt;
  const tMin = selPt.tMin;
  const horizonMin = Math.max(1, comparison.horizonMin);
  const progressRatio = Math.max(0, Math.min(1, tMin / horizonMin));

  const extraCostLine =
    selectedBranch.extraStaffHours > 0
      ? `增配人力 ${selectedBranch.extraStaffHours} 工时${selectedBranch.extraCostCny !== null ? ` · 预计 ¥${selectedBranch.extraCostCny}` : ''}`
      : '无额外人力成本';

  if (comparison.targetType === 'CHECKOUT') {
    const geom = resolveCheckoutTargetGeometry(comparison, layout);
    const maxQueueAcrossBranches = Math.max(
      12,
      ...baselineBranch.timeline.map((p) => p.queueLength),
      ...selectedBranch.timeline.map((p) => p.queueLength),
    );
    const baseVal = Math.round(basePt.queueLength);
    const prevVal = Math.round(selPt.queueLength);
    const delta = prevVal - baseVal;
    const improved = delta < 0;

    const barPair: Preview3DBarPair = {
      unit: '人',
      metricLabel: '排队长度',
      baselineLabel: '维持现状',
      previewLabel: selectedBranch.label,
      baselineValue: baseVal,
      previewValue: prevVal,
      baselineHeightM: clampBarHeight(baseVal, maxQueueAcrossBranches),
      previewHeightM: clampBarHeight(prevVal, maxQueueAcrossBranches),
      delta,
      improved,
      summaryText:
        delta === 0
          ? `队列 ${prevVal} 人（与现状持平）`
          : `队列 ${baseVal} → ${prevVal} 人（${delta > 0 ? `+${delta}` : delta} 人）`,
    };

    const laneMarkers: Preview3DLaneMarker[] = [];
    if (selectedBranch.intervention.kind === 'OPEN_LANE_WITH_STAFF') {
      const extraLanes = Math.max(1, selectedBranch.intervention.extraLanes);
      const sortedFixtures = [...geom.checkoutFixtures].sort((a, b) => a.x - b.x);
      for (let i = 0; i < extraLanes; i += 1) {
        const fixture = sortedFixtures[sortedFixtures.length - 1 - i];
        const pos: [number, number, number] = fixture
          ? [fixture.x, 0.1, fixture.z]
          : [geom.anchor[0] + (i - (extraLanes - 1) / 2) * 3.4, 0.1, geom.anchor[1]];
        laneMarkers.push({
          id: `lane-boost-${i + 1}`,
          label: `+增援台 ${i + 1}`,
          position: pos,
        });
      }
    }

    const baseWait = baselineBranch.metrics?.avgWaitMin.mean;
    const selWait = selectedBranch.metrics?.avgWaitMin.mean;
    const secondaryMetricLine =
      baseWait !== undefined && selWait !== undefined
        ? `平均等待 ${baseWait.toFixed(1)} → ${selWait.toFixed(1)} 分 · ${extraCostLine}`
        : extraCostLine;

    return {
      targetType: 'CHECKOUT',
      targetId: comparison.targetId,
      targetTitle: geom.targetTitle,
      branchId: selectedBranch.branchId,
      branchLabel: selectedBranch.label,
      baselineBranchId: baselineBranch.branchId,
      baselineBranchLabel: baselineBranch.label,
      interventionKind: selectedBranch.intervention.kind,
      stepIndex: clampedStep,
      stepCount: timelineLen,
      tMin,
      horizonMin,
      progressRatio,
      anchorPosition: [geom.anchor[0], 0.09, geom.anchor[1]],
      ringRadiusM: 6.2,
      zoneBounds: geom.bounds,
      barPair,
      laneMarkers,
      replenishRoute: null,
      secondaryMetricLine,
      extraCostLine,
      focus: {
        cameraView: geom.cameraView,
        layer: 'queue',
        selection: { kind: 'zone', id: geom.zoneId },
      },
    };
  }

  // STOCK target
  const geom = resolveStockTargetGeometry(comparison, layout, runtimeView);
  const maxShelfAcrossBranches = Math.max(
    20,
    ...baselineBranch.timeline.map((p) => p.shelfAvailable ?? 0),
    ...selectedBranch.timeline.map((p) => p.shelfAvailable ?? 0),
  );
  const baseVal = Math.round(basePt.shelfAvailable ?? 0);
  const prevVal = Math.round(selPt.shelfAvailable ?? 0);
  const delta = prevVal - baseVal;
  const unmetSaved = Math.max(0, Math.round(basePt.unmetDemand - selPt.unmetDemand));

  const barPair: Preview3DBarPair = {
    unit: '件',
    metricLabel: '货架余量',
    baselineLabel: '维持现状',
    previewLabel: selectedBranch.label,
    baselineValue: baseVal,
    previewValue: prevVal,
    baselineHeightM: clampBarHeight(baseVal, maxShelfAcrossBranches),
    previewHeightM: clampBarHeight(prevVal, maxShelfAcrossBranches),
    delta,
    improved: delta > 0 || unmetSaved > 0,
    summaryText:
      delta === 0
        ? `货架 ${prevVal} 件（与现状持平）`
        : `货架 ${baseVal} → ${prevVal} 件（${delta > 0 ? `+${delta}` : delta} 件）`,
  };

  let replenishRoute: Preview3DRouteVisual | null = null;
  if (selectedBranch.intervention.kind === 'REPLENISH_SHELF') {
    const backroomGeom = resolveZoneCenter(layout, 'zone-backroom');
    const startX = backroomGeom ? Math.max(backroomGeom.bounds?.[0] ?? -20, Math.min(backroomGeom.bounds?.[2] ?? 20, geom.anchor[0])) : geom.anchor[0];
    const startZ = backroomGeom?.bounds ? backroomGeom.bounds[3] - 2 : -34;
    const from: [number, number, number] = [startX, 0.14, startZ];
    const to: [number, number, number] = [geom.anchor[0], 0.14, geom.anchor[1]];
    const waypoints: [number, number, number][] = [];
    const segments = 5;
    for (let i = 0; i <= segments; i += 1) {
      const f = i / segments;
      waypoints.push([
        Number((from[0] + (to[0] - from[0]) * f).toFixed(2)),
        0.16,
        Number((from[2] + (to[2] - from[2]) * f).toFixed(2)),
      ]);
    }
    // 补货推车在预演前半程快速到达货架并保持就位
    const moveProgress = Math.min(1, progressRatio * 1.6);
    const carrierPosition: [number, number, number] = [
      Number((from[0] + (to[0] - from[0]) * moveProgress).toFixed(2)),
      0.55,
      Number((from[2] + (to[2] - from[2]) * moveProgress).toFixed(2)),
    ];
    replenishRoute = {
      from,
      to,
      waypoints,
      carrierPosition,
      progressRatio: moveProgress,
      qtyLabel: `${selectedBranch.intervention.expedited ? '加急补货' : '常规补货'} +${selectedBranch.intervention.quantity} 件`,
    };
  }

  const baseUnmet = baselineBranch.metrics?.unmetDemand.mean;
  const selUnmet = selectedBranch.metrics?.unmetDemand.mean;
  const secondaryMetricLine =
    baseUnmet !== undefined && selUnmet !== undefined
      ? `预计缺货损失 ${baseUnmet.toFixed(0)} → ${selUnmet.toFixed(0)} 件 · ${extraCostLine}`
      : unmetSaved > 0
        ? `当前步减少缺货损失 ${unmetSaved} 件 · ${extraCostLine}`
        : extraCostLine;

  return {
    targetType: 'STOCK',
    targetId: comparison.targetId,
    targetTitle: geom.targetTitle,
    branchId: selectedBranch.branchId,
    branchLabel: selectedBranch.label,
    baselineBranchId: baselineBranch.branchId,
    baselineBranchLabel: baselineBranch.label,
    interventionKind: selectedBranch.intervention.kind,
    stepIndex: clampedStep,
    stepCount: timelineLen,
    tMin,
    horizonMin,
    progressRatio,
    anchorPosition: [geom.anchor[0], 0.09, geom.anchor[1]],
    ringRadiusM: 4.6,
    zoneBounds: geom.bounds,
    barPair,
    laneMarkers: [],
    replenishRoute,
    secondaryMetricLine,
    extraCostLine,
    focus: {
      cameraView: geom.cameraView,
      layer: 'stock',
      selection: geom.fixtureId
        ? { kind: 'fixture', id: geom.fixtureId }
        : geom.zoneId
          ? { kind: 'zone', id: geom.zoneId }
          : null,
    },
  };
}
