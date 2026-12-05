import type {
  Fixture,
  RenderShopperSample,
  RuntimeCheckoutView,
  StoreLayout,
  Zone,
} from '@yh/contracts';
import { CUSTOMER_RADIUS_M } from './customerMotion';

/**
 * 实时运行态 3D 人物运动、零穿模通道寻路、全店均匀布点与岗位联动纯函数模块：
 * - 所有在场人数、分区归属、购物篮、收银排队/在服状态均严格来自 RuntimeView
 * - 精确旋转 OBB 障碍物碰撞 + 高精度 0.55m 2D 通道导航网格（零分配 A* + 视线拉直），绝不穿货架/展台/墙体
 * - 每帧强制执行障碍滑动防穿模 + 全员（含驻足逛架顾客）购物车感知个人空间避让
 * - 逛店停靠点均匀覆盖各分区全部通道与跨区主干道；推购物车顾客沿通道平行/微斜停靠，避免车头扎进货架
 * - 收银员精准立于收银台外侧操作位，绝不嵌入柜体
 */

export type ObstacleRect = Pick<Fixture, 'x' | 'z' | 'widthM' | 'depthM' | 'rotationY'>;

export interface ExpandedObstacle {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  cx: number;
  cz: number;
  /** 局部 X 轴单位向量（与 Three.js rotationY 一致：ux = cos(rot), uz = -sin(rot)） */
  ux: number;
  uz: number;
  hx: number;
  hz: number;
}

export interface ZoneBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cz: number;
}

export interface Waypoint2D {
  x: number;
  z: number;
}

export interface BrowseStop {
  x: number;
  z: number;
  shelfYaw: number;
  pauseSec: number;
}

export type ShopperPropKind = 'cart' | 'basket' | 'bag' | 'none';
export type ShopperActivity = 'walking' | 'browsing' | 'picking' | 'queuing' | 'checking_out' | 'exiting';

export interface StoreNavGrid {
  minX: number;
  minZ: number;
  cellSize: number;
  cols: number;
  rows: number;
  blocked: Uint8Array;
  navObstacles: ExpandedObstacle[];
  /** 每个分区内均匀分布的无障碍通道格点，消除中心堆叠与角落无人 */
  zoneWalkablePoints: Map<string, Waypoint2D[]>;
  /** 130×100m 卖场主通道（东西向 & 南北向贯通走廊）的无障碍漫步点 */
  promenadePoints: Waypoint2D[];
  /** 复用 A* 暂存缓冲（零每帧/每次寻路内存分配） */
  _gScore: Float32Array;
  _cameFrom: Int32Array;
  _closedStamp: Uint32Array;
  _gStamp: Uint32Array;
  _stamp: number;
}

export interface StoreDoors {
  entrance: Waypoint2D;
  exit: Waypoint2D;
}

export interface PathPlanBudget {
  remaining: number;
}

export interface TrackedRuntimeShopper {
  visitId: string;
  zoneId: string;
  phase: RenderShopperSample['phase'];
  x: number;
  z: number;
  yaw: number;
  anchorX: number;
  anchorZ: number;
  anchorYaw: number;
  /** 当前 A* 通道路径队列（按序前往） */
  waypoints: Waypoint2D[];
  /** 当前路径游标（零拷贝遍历缓存闭环路径，无需 shift） */
  waypointIndex: number;
  /** 当前分区内面向真实货架的 3-4 个分散逛架停靠点 */
  browseStops: BrowseStop[];
  /** 闭环巡游各段缓存路径：loopSegments[i] 为 browseStops[i] -> browseStops[(i+1)%n]，首圈算完后永久零 A* 循环 */
  loopSegments: Array<Waypoint2D[] | null>;
  browseIndex: number;
  browseTimer: number;
  hasBasket: boolean;
  propKind: ShopperPropKind;
  activity: ShopperActivity;
  /** 头部相对躯干的轻微左右环顾偏转角（弧度） */
  headYawOffset: number;
  /** 伸手取货进度 0..1 */
  pickProgress: number;
  /** 是否正处于离店渐出通道阶段 */
  leaving: boolean;
  leavingTimer: number;
  checkoutZoneId?: string;
  laneIndex?: number;
  queueIndex?: number;
  variantSeed: number;
  stridePhase: number;
  gaitAmplitude: number;
  isMoving: boolean;
  idlePhase: number;
  presence: number;
  /** 连续受阻计时（秒）：超过阈值自动切换下一有序航点/停靠点，彻底杜绝通道死锁 */
  stuckTimer: number;
}

export interface CheckoutCashierPose {
  id: string;
  zoneId: string;
  laneIndex: number;
  x: number;
  z: number;
  yaw: number;
  serving: boolean;
  variantSeed: number;
}

const SHOPPER_CLEARANCE_M = CUSTOMER_RADIUS_M + 0.02;
const NAV_CLEARANCE_M = SHOPPER_CLEARANCE_M;
const NAV_CELL_SIZE_M = 0.55;
const MAX_ASTAR_EXPANDED = 2800;

// 复用 A* 二叉堆 typed-array 缓冲（零 GC，单次寻路 < 0.8ms）
let _heapNodes = new Int32Array(4096);
let _heapF = new Float32Array(4096);

export function shortestAngleDelta(from: number, to: number): number {
  let diff = ((to - from + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function stableHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function buildExpandedObstacles(
  fixtures: readonly ObstacleRect[],
  decorations: readonly ObstacleRect[] = [],
  clearance = SHOPPER_CLEARANCE_M,
): ExpandedObstacle[] {
  const all = [...fixtures, ...decorations];
  return all.map((f) => {
    const rot = f.rotationY ?? 0;
    const ux = Math.cos(rot);
    const uz = -Math.sin(rot);
    const hx = f.widthM / 2 + clearance;
    const hz = f.depthM / 2 + clearance;
    const c = Math.abs(ux);
    const s = Math.abs(uz);
    const halfX = c * hx + s * hz;
    const halfZ = s * hx + c * hz;
    return {
      x0: f.x - halfX,
      x1: f.x + halfX,
      z0: f.z - halfZ,
      z1: f.z + halfZ,
      cx: f.x,
      cz: f.z,
      ux,
      uz,
      hx,
      hz,
    };
  });
}

interface ObstacleSpatialIndex {
  minX: number;
  minZ: number;
  cellSize: number;
  cols: number;
  rows: number;
  /** 压缩 CSR 格网：cellOffsets[c] .. cellOffsets[c+1] 指向 obstacleIndices 区间 */
  cellOffsets: Int32Array;
  obstacleIndices: Int32Array;
}

const OBSTACLE_INDEX_CACHE = new WeakMap<readonly ExpandedObstacle[], ObstacleSpatialIndex | null>();

function getObstacleSpatialIndex(obstacles: readonly ExpandedObstacle[]): ObstacleSpatialIndex | null {
  if (obstacles.length < 16) return null;
  const cached = OBSTACLE_INDEX_CACHE.get(obstacles);
  if (cached !== undefined) return cached;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < obstacles.length; i += 1) {
    const b = obstacles[i]!;
    if (b.x0 < minX) minX = b.x0;
    if (b.x1 > maxX) maxX = b.x1;
    if (b.z0 < minZ) minZ = b.z0;
    if (b.z1 > maxZ) maxZ = b.z1;
  }

  const cellSize = 4.0;
  const cols = Math.max(1, Math.min(128, Math.ceil((maxX - minX) / cellSize) + 1));
  const rows = Math.max(1, Math.min(128, Math.ceil((maxZ - minZ) / cellSize) + 1));
  const numCells = cols * rows;
  const counts = new Int32Array(numCells);

  for (let i = 0; i < obstacles.length; i += 1) {
    const b = obstacles[i]!;
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((b.x0 - minX) / cellSize)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((b.x1 - minX) / cellSize)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((b.z0 - minZ) / cellSize)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((b.z1 - minZ) / cellSize)));
    for (let r = r0; r <= r1; r += 1) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c += 1) {
        counts[rowOff + c] = counts[rowOff + c]! + 1;
      }
    }
  }

  const cellOffsets = new Int32Array(numCells + 1);
  let totalEntries = 0;
  for (let cell = 0; cell < numCells; cell += 1) {
    cellOffsets[cell] = totalEntries;
    totalEntries += counts[cell]!;
  }
  cellOffsets[numCells] = totalEntries;

  const obstacleIndices = new Int32Array(totalEntries);
  const cursor = new Int32Array(cellOffsets.subarray(0, numCells));
  for (let i = 0; i < obstacles.length; i += 1) {
    const b = obstacles[i]!;
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((b.x0 - minX) / cellSize)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((b.x1 - minX) / cellSize)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((b.z0 - minZ) / cellSize)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((b.z1 - minZ) / cellSize)));
    for (let r = r0; r <= r1; r += 1) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c += 1) {
        const cell = rowOff + c;
        const pos = cursor[cell]!;
        obstacleIndices[pos] = i;
        cursor[cell] = pos + 1;
      }
    }
  }

  const index: ObstacleSpatialIndex = {
    minX,
    minZ,
    cellSize,
    cols,
    rows,
    cellOffsets,
    obstacleIndices,
  };
  OBSTACLE_INDEX_CACHE.set(obstacles, index);
  return index;
}

export function isPointClear(x: number, z: number, obstacles: readonly ExpandedObstacle[]): boolean {
  const spatial = getObstacleSpatialIndex(obstacles);
  if (spatial !== null) {
    const c = Math.floor((x - spatial.minX) / spatial.cellSize);
    const r = Math.floor((z - spatial.minZ) / spatial.cellSize);
    if (c < 0 || c >= spatial.cols || r < 0 || r >= spatial.rows) return true;
    const cell = r * spatial.cols + c;
    const start = spatial.cellOffsets[cell]!;
    const end = spatial.cellOffsets[cell + 1]!;
    const indices = spatial.obstacleIndices;
    for (let k = start; k < end; k += 1) {
      const b = obstacles[indices[k]!]!;
      if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      const dx = x - b.cx;
      const dz = z - b.cz;
      const lx = dx * b.ux + dz * b.uz;
      const lz = -dx * b.uz + dz * b.ux;
      if (Math.abs(lx) <= b.hx && Math.abs(lz) <= b.hz) {
        return false;
      }
    }
    return true;
  }

  for (let i = 0; i < obstacles.length; i += 1) {
    const b = obstacles[i]!;
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
    const dx = x - b.cx;
    const dz = z - b.cz;
    const lx = dx * b.ux + dz * b.uz;
    const lz = -dx * b.uz + dz * b.ux;
    if (Math.abs(lx) <= b.hx && Math.abs(lz) <= b.hz) {
      return false;
    }
  }
  return true;
}

/**
 * 若某点落在任一障碍 OBB 内部，按最小推出向量（MTV）安全推至障碍外沿（最多迭代 3 次）。
 */
export function resolveObstaclePenetration(
  x: number,
  z: number,
  obstacles: readonly ExpandedObstacle[],
): { x: number; z: number; moved: boolean } {
  let px = x;
  let pz = z;
  let moved = false;
  const spatial = getObstacleSpatialIndex(obstacles);

  for (let iter = 0; iter < 3; iter += 1) {
    let pushedThisIter = false;
    if (spatial !== null) {
      const c = Math.floor((px - spatial.minX) / spatial.cellSize);
      const r = Math.floor((pz - spatial.minZ) / spatial.cellSize);
      if (c < 0 || c >= spatial.cols || r < 0 || r >= spatial.rows) break;
      const cell = r * spatial.cols + c;
      const start = spatial.cellOffsets[cell]!;
      const end = spatial.cellOffsets[cell + 1]!;
      const indices = spatial.obstacleIndices;
      for (let k = start; k < end; k += 1) {
        const b = obstacles[indices[k]!]!;
        if (px < b.x0 || px > b.x1 || pz < b.z0 || pz > b.z1) continue;
        const dx = px - b.cx;
        const dz = pz - b.cz;
        const lx = dx * b.ux + dz * b.uz;
        const lz = -dx * b.uz + dz * b.ux;
        const penX = b.hx - Math.abs(lx);
        const penZ = b.hz - Math.abs(lz);
        if (penX > 0 && penZ > 0) {
          const eps = 0.03;
          if (penX <= penZ) {
            const dir = lx >= 0 ? 1 : -1;
            const push = penX + eps;
            px += b.ux * dir * push;
            pz += b.uz * dir * push;
          } else {
            const dir = lz >= 0 ? 1 : -1;
            const push = penZ + eps;
            px += -b.uz * dir * push;
            pz += b.ux * dir * push;
          }
          moved = true;
          pushedThisIter = true;
        }
      }
    } else {
      for (let i = 0; i < obstacles.length; i += 1) {
        const b = obstacles[i]!;
        if (px < b.x0 || px > b.x1 || pz < b.z0 || pz > b.z1) continue;
        const dx = px - b.cx;
        const dz = pz - b.cz;
        const lx = dx * b.ux + dz * b.uz;
        const lz = -dx * b.uz + dz * b.ux;
        const penX = b.hx - Math.abs(lx);
        const penZ = b.hz - Math.abs(lz);
        if (penX > 0 && penZ > 0) {
          const eps = 0.03;
          if (penX <= penZ) {
            const dir = lx >= 0 ? 1 : -1;
            const push = penX + eps;
            px += b.ux * dir * push;
            pz += b.uz * dir * push;
          } else {
            const dir = lz >= 0 ? 1 : -1;
            const push = penZ + eps;
            px += -b.uz * dir * push;
            pz += b.ux * dir * push;
          }
          moved = true;
          pushedThisIter = true;
        }
      }
    }
    if (!pushedThisIter) break;
  }

  return { x: px, z: pz, moved };
}

export function isSegmentClear(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  obstacles: readonly ExpandedObstacle[],
  stepM = 0.24,
): boolean {
  const dist = Math.hypot(x1 - x0, z1 - z0);
  const steps = Math.max(2, Math.ceil(dist / stepM));
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    if (!isPointClear(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, obstacles)) {
      return false;
    }
  }
  return true;
}

export function computeZoneBox(zone: Zone): ZoneBox | null {
  const poly = zone.polygonM;
  if (!poly || poly.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
}

function clampToZone(x: number, z: number, box: ZoneBox | null, pad = 0.5): { x: number; z: number } {
  if (!box) return { x, z };
  const xMin = Math.min(box.cx, box.minX + pad);
  const xMax = Math.max(box.cx, box.maxX - pad);
  const zMin = Math.min(box.cz, box.minZ + pad);
  const zMax = Math.max(box.cz, box.maxZ - pad);
  return {
    x: Math.min(xMax, Math.max(xMin, x)),
    z: Math.min(zMax, Math.max(zMin, z)),
  };
}

/**
 * 为 130×100m 居中规划图补充未列入 layout.fixtures 的全部静态建筑与附属设施障碍：
 * - U 型客服台、西南角嵌套购物车停放区、入口花池与玻璃侧翼
 * - 收银区前沿 6 组冲动消费陈列台、立柱标牌与南侧队列护栏
 * - 北侧后仓/加工间/冷库隔离带（z <= -31.8）与四面外墙（仅留中央 13m 入口开口）
 */
export function buildReferenceArchObstacles(layout: StoreLayout): ObstacleRect[] {
  const boxes = layout.zones.map(computeZoneBox).filter((b): b is ZoneBox => b !== null);
  const minX = boxes.length > 0 ? Math.min(...boxes.map((b) => b.minX)) : -layout.widthM / 2;
  const maxX = boxes.length > 0 ? Math.max(...boxes.map((b) => b.maxX)) : layout.widthM / 2;
  const isCenteredLarge = minX < -20 && maxX > 20;
  if (!isCenteredLarge) return [];

  const obs: ObstacleRect[] = [
    // U 型客服台（service-desk-base + 两侧回折台面）
    { x: -25, z: 38.6, widthM: 14.4, depthM: 5.4, rotationY: 0 },
    // 西南角 6 列嵌套购物车停放区
    { x: -53.8, z: 43.5, widthM: 13.8, depthM: 7.2, rotationY: 0 },
    // 入口两侧绿植花池
    { x: -35.5, z: 47.5, widthM: 1.5, depthM: 2.6, rotationY: 0 },
    { x: -10.8, z: 47.5, widthM: 1.5, depthM: 2.6, rotationY: 0 },
    // 入口玻璃侧翼隔断（留出 x ∈ [-29, -16] 的 13m 中央大门开口）
    { x: -31.3, z: 49.5, widthM: 4.5, depthM: 0.6, rotationY: 0 },
    { x: -13.7, z: 49.5, widthM: 4.5, depthM: 0.6, rotationY: 0 },
    // 北侧后仓/加工间/冷库非卖场服务带（防止顾客穿入冷库隔墙、仓库货架与卸货卡车）
    { x: 0, z: -41.2, widthM: 128, depthM: 18.6, rotationY: 0 },
    // 西侧与东侧建筑围墙内边界
    { x: -64.4, z: 0, widthM: 1.2, depthM: 100, rotationY: 0 },
    { x: 64.4, z: 0, widthM: 1.2, depthM: 100, rotationY: 0 },
    // 南侧玻璃幕墙（留出 x ∈ [-29, -16] 大门入口）
    { x: -46.8, z: 49.6, widthM: 35.2, depthM: 0.8, rotationY: 0 },
    { x: 24.4, z: 49.6, widthM: 80.4, depthM: 0.8, rotationY: 0 },
  ];

  // 收银区前缘 6 组冲动消费陈列台（referenceArchitecture.ts: x = 2.5 + i*10.7, z = 34.6）
  const checkoutFixtures = layout.fixtures.filter((f) => f.fixtureType === 'CHECKOUT');
  if (checkoutFixtures.length >= 24) {
    for (let i = 0; i < 6; i += 1) {
      obs.push({ x: 2.5 + i * 10.7, z: 34.6, widthM: 3.3, depthM: 0.85, rotationY: 0 });
    }
  }
  // 收银台标牌立柱（z=35.2）与南侧通道隔断护栏（沿柜体中心 cf.x，完整留出 cf.x+1.25 结账通道）
  for (const cf of checkoutFixtures) {
    obs.push({ x: cf.x, z: 35.2, widthM: 0.24, depthM: 0.24, rotationY: 0 });
    obs.push({ x: cf.x, z: 44.15, widthM: 0.14, depthM: 2.15, rotationY: 0 });
  }

  return obs;
}

/**
 * 解析门店主入口与结账离店出口坐标：
 * - 130×100m 居中规划图：入口与离店出口均经由南侧雨棚下 13m 中央大门开口（x∈[-29,-16]）顺畅进出
 * - 其他布局：回退到 ENTRANCE 分区或南缘开放区
 */
export function resolveStoreDoors(layout: StoreLayout): StoreDoors {
  const boxes = layout.zones.map(computeZoneBox).filter((b): b is ZoneBox => b !== null);
  const minX = boxes.length > 0 ? Math.min(...boxes.map((b) => b.minX)) : -layout.widthM / 2;
  const maxX = boxes.length > 0 ? Math.max(...boxes.map((b) => b.maxX)) : layout.widthM / 2;
  const maxZ = boxes.length > 0 ? Math.max(...boxes.map((b) => b.maxZ)) : layout.depthM / 2;
  const isCenteredLarge = minX < -20 && maxX > 20;

  if (isCenteredLarge) {
    return {
      entrance: { x: -22.5, z: Math.min(48.0, maxZ + 2.2) },
      exit: { x: -19.5, z: Math.min(47.6, maxZ + 1.8) },
    };
  }

  const entranceZone = layout.zones.find((z) => z.zoneType === 'ENTRANCE');
  const entBox = entranceZone ? computeZoneBox(entranceZone) : null;
  if (entBox) {
    return {
      entrance: { x: entBox.cx, z: entBox.cz },
      exit: { x: (minX + maxX) * 0.5, z: Math.max(entBox.cz, maxZ - 1) },
    };
  }

  return {
    entrance: { x: minX + (maxX - minX) * 0.25, z: maxZ - 1 },
    exit: { x: minX + (maxX - minX) * 0.7, z: maxZ - 1 },
  };
}

/**
 * 构建高精度 0.55m 门店 2D 通道导航网格（随 layout 缓存，零后续分配）：
 * - 完整覆盖 1.65m 窄通道（包装食品、日化百货、日配、烘焙、冻品等）
 * - 预计算各分区全部无障碍通道格点与主干道漫步点，用于全店均匀布点与真实逛店动线
 */
export function buildStoreNavGrid(
  layout: StoreLayout,
  decorations: readonly ObstacleRect[] = [],
  cellSize = NAV_CELL_SIZE_M,
): StoreNavGrid {
  const boxes = layout.zones.map(computeZoneBox).filter((b): b is ZoneBox => b !== null);
  const rawMinX = boxes.length > 0 ? Math.min(...boxes.map((b) => b.minX)) : -layout.widthM / 2;
  const rawMaxX = boxes.length > 0 ? Math.max(...boxes.map((b) => b.maxX)) : layout.widthM / 2;
  const rawMinZ = boxes.length > 0 ? Math.min(...boxes.map((b) => b.minZ)) : -layout.depthM / 2;
  const rawMaxZ = boxes.length > 0 ? Math.max(...boxes.map((b) => b.maxZ)) : layout.depthM / 2;

  const minX = Math.floor(rawMinX) - 2;
  const maxX = Math.ceil(rawMaxX) + 2;
  const minZ = Math.floor(rawMinZ) - 2;
  const maxZ = Math.ceil(rawMaxZ) + 4;

  const cols = Math.max(4, Math.ceil((maxX - minX) / cellSize));
  const rows = Math.max(4, Math.ceil((maxZ - minZ) / cellSize));
  const archObstacles = buildReferenceArchObstacles(layout);
  const navObstacles = buildExpandedObstacles(layout.fixtures, [...decorations, ...archObstacles], NAV_CLEARANCE_M);
  const strictObstacles = buildExpandedObstacles(layout.fixtures, [...decorations, ...archObstacles], SHOPPER_CLEARANCE_M);
  const total = cols * rows;
  const blocked = new Uint8Array(total);

  for (let r = 0; r < rows; r += 1) {
    const wz = minZ + (r + 0.5) * cellSize;
    for (let c = 0; c < cols; c += 1) {
      const wx = minX + (c + 0.5) * cellSize;
      if (!isPointClear(wx, wz, navObstacles)) {
        blocked[r * cols + c] = 1;
      }
    }
  }

  // 逐格扫描每个分区并做空间去重（minSpacing=1.05m），确保 1.65m 窄通道（包装食品、洗化百货、日配、饮料等）
  // 每一条内部过道都被 100% 捕获，不因跨格步长跳过而导致中间货架区空荡
  const zoneWalkablePoints = new Map<string, Waypoint2D[]>();
  const spacingCells = new Set<number>();
  const spacingBucket = 1.05;
  for (const zone of layout.zones) {
    const box = computeZoneBox(zone);
    if (!box) continue;
    const pts: Waypoint2D[] = [];
    spacingCells.clear();
    const cStart = Math.max(0, Math.floor((box.minX + 0.3 - minX) / cellSize));
    const cEnd = Math.min(cols - 1, Math.ceil((box.maxX - 0.3 - minX) / cellSize));
    const rStart = Math.max(0, Math.floor((box.minZ + 0.3 - minZ) / cellSize));
    const rEnd = Math.min(rows - 1, Math.ceil((box.maxZ - 0.3 - minZ) / cellSize));
    for (let r = rStart; r <= rEnd; r += 1) {
      const wz = minZ + (r + 0.5) * cellSize;
      if (wz < box.minZ + 0.25 || wz > box.maxZ - 0.25) continue;
      for (let c = cStart; c <= cEnd; c += 1) {
        if (blocked[r * cols + c] === 1) continue;
        const wx = minX + (c + 0.5) * cellSize;
        if (wx < box.minX + 0.25 || wx > box.maxX - 0.25) continue;
        if (!isPointClear(wx, wz, strictObstacles)) continue;
        const bx = Math.floor(wx / spacingBucket);
        const bz = Math.floor(wz / spacingBucket);
        const bKey = ((bx + 512) << 11) ^ (bz + 512);
        if (spacingCells.has(bKey)) continue;
        spacingCells.add(bKey);
        pts.push({ x: Number(wx.toFixed(2)), z: Number(wz.toFixed(2)) });
      }
    }
    // 若服务柜台型分区（熟食/生肉/水产）或窄长条型分区（精选商品/休息区，宽或深 < 3.5m 或格点 < 24）空间过窄，
    // 自动向外扩 2.8m 搜索相邻开阔通道点，防止多人挤入窄缝造成局部堵塞
    const isNarrowStrip = box.maxX - box.minX < 3.5 || box.maxZ - box.minZ < 3.5;
    if (pts.length < 24 || isNarrowStrip) {
      const halo = 2.8;
      const hCStart = Math.max(0, Math.floor((box.minX - halo - minX) / cellSize));
      const hCEnd = Math.min(cols - 1, Math.ceil((box.maxX + halo - minX) / cellSize));
      const hRStart = Math.max(0, Math.floor((box.minZ - halo - minZ) / cellSize));
      const hREnd = Math.min(rows - 1, Math.ceil((box.maxZ + halo - minZ) / cellSize));
      for (let r = hRStart; r <= hREnd; r += 1) {
        const wz = minZ + (r + 0.5) * cellSize;
        if (wz < rawMinZ + 0.5 || wz > Math.min(rawMaxZ + 1.2, 47.0)) continue;
        for (let c = hCStart; c <= hCEnd; c += 1) {
          if (blocked[r * cols + c] === 1) continue;
          const wx = minX + (c + 0.5) * cellSize;
          if (wx < rawMinX + 0.5 || wx > rawMaxX - 0.5) continue;
          if (!isPointClear(wx, wz, strictObstacles)) continue;
          const bx = Math.floor(wx / spacingBucket);
          const bz = Math.floor(wz / spacingBucket);
          const bKey = ((bx + 512) << 11) ^ (bz + 512);
          if (spacingCells.has(bKey)) continue;
          spacingCells.add(bKey);
          pts.push({ x: Number(wx.toFixed(2)), z: Number(wz.toFixed(2)) });
        }
      }
    }
    zoneWalkablePoints.set(zone.zoneId, pts);
  }

  // 130×100m 居中大卖场的主干走廊漫步点（东西向主街 + 南北向跨区主通道）
  const promenadePoints: Waypoint2D[] = [];
  if (rawMinX < -20 && rawMaxX > 20) {
    const corridorBands: ReadonlyArray<{ x0: number; x1: number; z0: number; z1: number }> = [
      // 南侧主干大道（连接入口、果蔬、饮料、食品、洗化与收银入口）
      { x0: -58, x1: 58, z0: 30.2, z1: 33.4 },
      // 中西纵向主通道（果蔬/熟食 ↔ 饮料/食品百货）
      { x0: -28.2, x1: -23.4, z0: -29, z1: 32 },
      // 中东纵向主通道（食品百货 ↔ 烘焙/洗化百货）
      { x0: 30.2, x1: 33.2, z0: -29, z1: 32 },
      // 西侧生鲜横向通道（熟食 ↔ 果蔬）
      { x0: -60, x1: -25, z0: 2.0, z1: 4.2 },
      // 北侧横向主通道（冻品/生肉/水产/烘焙 ↔ 食品百货/洗化）
      { x0: -60, x1: 58, z0: -12.6, z1: -10.8 },
    ];
    for (const band of corridorBands) {
      for (let x = band.x0; x <= band.x1; x += 2.6) {
        for (let z = band.z0; z <= band.z1; z += 1.4) {
          if (isPointClear(x, z, strictObstacles)) {
            promenadePoints.push({ x: Number(x.toFixed(2)), z: Number(z.toFixed(2)) });
          }
        }
      }
    }
  }

  return {
    minX,
    minZ,
    cellSize,
    cols,
    rows,
    blocked,
    navObstacles,
    zoneWalkablePoints,
    promenadePoints,
    _gScore: new Float32Array(total),
    _cameFrom: new Int32Array(total),
    _closedStamp: new Uint32Array(total),
    _gStamp: new Uint32Array(total),
    _stamp: 0,
  };
}

function worldToCell(grid: StoreNavGrid, x: number, z: number): [number, number] {
  const c = Math.max(0, Math.min(grid.cols - 1, Math.floor((x - grid.minX) / grid.cellSize)));
  const r = Math.max(0, Math.min(grid.rows - 1, Math.floor((z - grid.minZ) / grid.cellSize)));
  return [c, r];
}

function cellToWorld(grid: StoreNavGrid, c: number, r: number): Waypoint2D {
  return {
    x: grid.minX + (c + 0.5) * grid.cellSize,
    z: grid.minZ + (r + 0.5) * grid.cellSize,
  };
}

function findNearestOpenCell(grid: StoreNavGrid, startC: number, startR: number): [number, number] | null {
  if (grid.blocked[startR * grid.cols + startC] === 0) return [startC, startR];
  for (let rad = 1; rad <= 12; rad += 1) {
    let bestC = -1;
    let bestR = -1;
    let bestD2 = Infinity;
    for (let dr = -rad; dr <= rad; dr += 1) {
      for (let dc = -rad; dc <= rad; dc += 1) {
        if (Math.abs(dr) !== rad && Math.abs(dc) !== rad) continue;
        const nc = startC + dc;
        const nr = startR + dr;
        if (nc < 0 || nc >= grid.cols || nr < 0 || nr >= grid.rows) continue;
        if (grid.blocked[nr * grid.cols + nc] === 0) {
          const d2 = dc * dc + dr * dr;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestC = nc;
            bestR = nr;
          }
        }
      }
    }
    if (bestC !== -1) return [bestC, bestR];
  }
  return null;
}

/**
 * 零分配障碍感知 A* 通道寻路 + 严格视线拉直：
 * - 绝不在路径未连通或直连穿过货架时硬连终点，从数学上根除跨货架穿模
 */
export function findAislePath(
  grid: StoreNavGrid,
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
): Waypoint2D[] {
  const directDist = Math.hypot(toX - fromX, toZ - fromZ);
  if (directDist <= 0.3) return [{ x: toX, z: toZ }];
  if (isSegmentClear(fromX, fromZ, toX, toZ, grid.navObstacles)) {
    return [{ x: toX, z: toZ }];
  }

  const [scRaw, srRaw] = worldToCell(grid, fromX, fromZ);
  const [gcRaw, grRaw] = worldToCell(grid, toX, toZ);
  const startCell = findNearestOpenCell(grid, scRaw, srRaw);
  const goalCell = findNearestOpenCell(grid, gcRaw, grRaw);
  if (!startCell || !goalCell) {
    return [];
  }

  const [sc, sr] = startCell;
  const [gc, gr] = goalCell;
  const startIdx = sr * grid.cols + sc;
  const goalIdx = gr * grid.cols + gc;
  if (startIdx === goalIdx) {
    const pt = cellToWorld(grid, gc, gr);
    if (isSegmentClear(pt.x, pt.z, toX, toZ, grid.navObstacles)) {
      return [{ x: toX, z: toZ }];
    }
    return [pt];
  }

  // 递增时间戳复用网格缓冲，避免频繁 GC
  grid._stamp += 1;
  if (grid._stamp >= 0xfffffff0) {
    grid._closedStamp.fill(0);
    grid._gStamp.fill(0);
    grid._stamp = 1;
  }
  const stamp = grid._stamp;
  const gScore = grid._gScore;
  const cameFrom = grid._cameFrom;
  const closedStamp = grid._closedStamp;
  const gStamp = grid._gStamp;

  // 零分配复用 typed-array 二叉堆优先队列
  let heapSize = 0;
  const pushHeap = (idx: number, f: number): void => {
    if (heapSize >= _heapNodes.length) {
      const nextCap = _heapNodes.length * 2;
      const nn = new Int32Array(nextCap);
      const nf = new Float32Array(nextCap);
      nn.set(_heapNodes);
      nf.set(_heapF);
      _heapNodes = nn;
      _heapF = nf;
    }
    let i = heapSize;
    heapSize += 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (_heapF[p]! <= f) break;
      _heapNodes[i] = _heapNodes[p]!;
      _heapF[i] = _heapF[p]!;
      i = p;
    }
    _heapNodes[i] = idx;
    _heapF[i] = f;
  };
  const popHeap = (): number => {
    const top = _heapNodes[0]!;
    heapSize -= 1;
    if (heapSize > 0) {
      const lastNode = _heapNodes[heapSize]!;
      const lastF = _heapF[heapSize]!;
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < heapSize && _heapF[l]! < lastF) smallest = l;
        if (r < heapSize && _heapF[r]! < (smallest === i ? lastF : _heapF[l]!)) smallest = r;
        if (smallest === i) break;
        _heapNodes[i] = _heapNodes[smallest]!;
        _heapF[i] = _heapF[smallest]!;
        i = smallest;
      }
      _heapNodes[i] = lastNode;
      _heapF[i] = lastF;
    }
    return top;
  };

  const octile = (c0: number, r0: number, c1: number, r1: number): number => {
    const dc = c1 > c0 ? c1 - c0 : c0 - c1;
    const dr = r1 > r0 ? r1 - r0 : r0 - r1;
    return dc > dr ? dc + 0.4142 * dr : dr + 0.4142 * dc;
  };

  gScore[startIdx] = 0;
  gStamp[startIdx] = stamp;
  cameFrom[startIdx] = -1;
  pushHeap(startIdx, octile(sc, sr, gc, gr) * 1.25);

  const dirs: ReadonlyArray<readonly [number, number, number]> = [
    [1, 0, 1],
    [-1, 0, 1],
    [0, 1, 1],
    [0, -1, 1],
    [1, 1, 1.4142],
    [1, -1, 1.4142],
    [-1, 1, 1.4142],
    [-1, -1, 1.4142],
  ];

  let expanded = 0;
  let reached = false;
  let bestFallbackIdx = startIdx;
  let bestFallbackDist = octile(sc, sr, gc, gr);

  while (heapSize > 0 && expanded < MAX_ASTAR_EXPANDED) {
    const current = popHeap();
    if (closedStamp[current] === stamp) continue;
    closedStamp[current] = stamp;
    expanded += 1;

    if (current === goalIdx) {
      reached = true;
      break;
    }

    const cc = current % grid.cols;
    const cr = (current - cc) / grid.cols;
    const curG = gScore[current]!;
    const hDist = octile(cc, cr, gc, gr);
    if (hDist < bestFallbackDist) {
      bestFallbackDist = hDist;
      bestFallbackIdx = current;
    }

    for (let d = 0; d < dirs.length; d += 1) {
      const [dc, dr, cost] = dirs[d]!;
      const nc = cc + dc;
      const nr = cr + dr;
      if (nc < 0 || nc >= grid.cols || nr < 0 || nr >= grid.rows) continue;
      const nIdx = nr * grid.cols + nc;
      if (closedStamp[nIdx] === stamp || grid.blocked[nIdx] === 1) continue;
      // 禁止斜穿货架拐角
      if (dc !== 0 && dr !== 0) {
        if (grid.blocked[cr * grid.cols + nc] === 1 || grid.blocked[nr * grid.cols + cc] === 1) {
          continue;
        }
      }
      const nextG = curG + cost;
      const prevG = gStamp[nIdx] === stamp ? gScore[nIdx]! : Infinity;
      if (nextG < prevG) {
        gScore[nIdx] = nextG;
        gStamp[nIdx] = stamp;
        cameFrom[nIdx] = current;
        const f = nextG + octile(nc, nr, gc, gr) * 1.25;
        pushHeap(nIdx, f);
      }
    }
  }

  const endIdx = reached ? goalIdx : bestFallbackIdx;
  const rawPoints: Waypoint2D[] = [];
  let cursor = endIdx;
  let guard = 0;
  while (cursor !== -1 && cursor !== startIdx && guard < 700) {
    const c = cursor % grid.cols;
    const r = (cursor - c) / grid.cols;
    rawPoints.push(cellToWorld(grid, c, r));
    cursor = cameFrom[cursor]!;
    guard += 1;
  }
  rawPoints.reverse();

  // 仅当末格点与精确目标之间无障碍遮挡时才追加精确终点，绝不穿架硬连
  const tail = rawPoints.length > 0 ? rawPoints[rawPoints.length - 1]! : cellToWorld(grid, sc, sr);
  if (reached && isSegmentClear(tail.x, tail.z, toX, toZ, grid.navObstacles)) {
    rawPoints.push({ x: toX, z: toZ });
  }

  if (rawPoints.length === 0) {
    return [];
  }

  // 有界前瞻视线拉直（O(N) 复杂度，窗口最多 18 格，消除长路径 O(N²) 尖刺抖动）
  const simplified: Waypoint2D[] = [];
  let anchorX = fromX;
  let anchorZ = fromZ;
  let i = 0;
  const maxLookAhead = 18;
  while (i < rawPoints.length) {
    let furthest = i;
    const endJ = Math.min(rawPoints.length - 1, i + maxLookAhead);
    for (let j = endJ; j > i; j -= 1) {
      const cand = rawPoints[j]!;
      if (isSegmentClear(anchorX, anchorZ, cand.x, cand.z, grid.navObstacles)) {
        furthest = j;
        break;
      }
    }
    const chosen = rawPoints[furthest]!;
    simplified.push(chosen);
    anchorX = chosen.x;
    anchorZ = chosen.z;
    i = furthest + 1;
  }

  return simplified;
}

/**
 * 计算某个通道点面向最近货架/陈列台的朝向角（让逛店顾客真正“面朝货架挑选”而非面朝空气）。
 */
export function computeNearestShelfYaw(
  x: number,
  z: number,
  fixtures: readonly ObstacleRect[],
  fallbackYaw: number,
): number {
  let bestDist = 4.5;
  let bestYaw = fallbackYaw;
  for (let i = 0; i < fixtures.length; i += 1) {
    const f = fixtures[i]!;
    const dx = f.x - x;
    const dz = f.z - z;
    const d = Math.hypot(dx, dz);
    if (d > 0.25 && d < bestDist) {
      bestDist = d;
      bestYaw = Math.atan2(dx, dz);
    }
  }
  return bestYaw;
}

/**
 * 推购物车顾客停靠在货架旁时，车体沿通道平行/微斜（±68°）停放而非垂直顶进货架，彻底消除购物车穿货架。
 */
function adjustShelfYawForProp(
  shelfYaw: number,
  propKind: ShopperPropKind | undefined,
  seed: number,
): number {
  if (propKind !== 'cart') return shelfYaw;
  const side = (seed & 1) === 0 ? 1 : -1;
  return shelfYaw + side * (Math.PI * 0.38);
}

/**
 * 为逛店顾客（SHOPPING）挑选 3-4 个均匀分散于本区不同通道（及邻近主干道）的无障碍停靠点。
 */
export function buildBrowseStops(
  visitId: string,
  anchorX: number,
  anchorZ: number,
  zoneBox: ZoneBox | null,
  zoneFixtures: readonly ObstacleRect[],
  obstacles: readonly ExpandedObstacle[],
  options: {
    propKind?: ShopperPropKind;
    zoneWalkable?: readonly Waypoint2D[];
    promenadePoints?: readonly Waypoint2D[];
  } = {},
): BrowseStop[] {
  const hash = stableHash(`${visitId}|stops|${Math.round(anchorX)}|${Math.round(anchorZ)}`);
  const propKind = options.propKind;
  const baseRawYaw = computeNearestShelfYaw(anchorX, anchorZ, zoneFixtures, (hash % 360) * (Math.PI / 180));
  const stops: BrowseStop[] = [
    {
      x: anchorX,
      z: anchorZ,
      shelfYaw: adjustShelfYawForProp(baseRawYaw, propKind, hash),
      pauseSec: 2.2 + (hash % 4) * 0.55,
    },
  ];

  // 1. 优先从本区预计算的均匀通道格点中挑选跨通道停靠点（确保大面积分区每一条过道都有人走动）
  const walkable = options.zoneWalkable;
  if (walkable && walkable.length > 0) {
    const n = walkable.length;
    // 黄金比例步长在全区通道中均匀打散，不扎堆在局部
    const step = Math.max(1, Math.floor(n * 0.381966));
    let cursor = hash % n;
    for (let attempt = 0; attempt < Math.min(n, 24) && stops.length < 3; attempt += 1) {
      const pt = walkable[cursor]!;
      cursor = (cursor + step) % n;
      const distFromLast = Math.hypot(pt.x - stops[stops.length - 1]!.x, pt.z - stops[stops.length - 1]!.z);
      if (distFromLast < 2.2 || distFromLast > 26) continue;
      if (stops.some((st) => Math.hypot(st.x - pt.x, st.z - pt.z) < 2.0)) continue;
      if (!isPointClear(pt.x, pt.z, obstacles)) continue;
      const rawYaw = computeNearestShelfYaw(pt.x, pt.z, zoneFixtures, Math.atan2(pt.x - anchorX, pt.z - anchorZ));
      stops.push({
        x: pt.x,
        z: pt.z,
        shelfYaw: adjustShelfYawForProp(rawYaw, propKind, hash + attempt),
        pauseSec: 2.0 + ((hash + attempt * 5) % 4) * 0.55,
      });
    }
  }

  // 2. 从本区真实货架侧面补充停靠点（推车顾客额外留出 0.92m 净距）
  const shelfStandOff = propKind === 'cart' ? 0.92 : 0.72;
  if (zoneFixtures.length > 0 && stops.length < 3) {
    const startIdx = hash % zoneFixtures.length;
    for (let k = 0; k < Math.min(zoneFixtures.length, 8) && stops.length < 3; k += 1) {
      const f = zoneFixtures[(startIdx + k * 3) % zoneFixtures.length]!;
      const rot = f.rotationY ?? 0;
      const c = Math.abs(Math.cos(rot));
      const s = Math.abs(Math.sin(rot));
      const halfX = (c * f.widthM + s * f.depthM) / 2;
      const halfZ = (s * f.widthM + c * f.depthM) / 2;
      const offsetAlong = (((hash >> (k * 2)) % 5) - 2) * 0.55;
      const sideSign = ((hash + k) & 1) === 0 ? 1 : -1;

      const candidates: Waypoint2D[] =
        halfX >= halfZ
          ? [
              { x: f.x + offsetAlong, z: f.z + sideSign * (halfZ + shelfStandOff) },
              { x: f.x + offsetAlong, z: f.z - sideSign * (halfZ + shelfStandOff) },
            ]
          : [
              { x: f.x + sideSign * (halfX + shelfStandOff), z: f.z + offsetAlong },
              { x: f.x - sideSign * (halfX + shelfStandOff), z: f.z + offsetAlong },
            ];

      for (const raw of candidates) {
        const pt = clampToZone(raw.x, raw.z, zoneBox, 0.55);
        const distFromAnchor = Math.hypot(pt.x - anchorX, pt.z - anchorZ);
        if (distFromAnchor < 1.3 || distFromAnchor > 16) continue;
        if (!isPointClear(pt.x, pt.z, obstacles)) continue;
        if (stops.some((st) => Math.hypot(st.x - pt.x, st.z - pt.z) < 1.5)) continue;
        const rawYaw = Math.atan2(f.x - pt.x, f.z - pt.z);
        stops.push({
          x: pt.x,
          z: pt.z,
          shelfYaw: adjustShelfYawForProp(rawYaw, propKind, hash + k),
          pauseSec: 2.2 + ((hash + k * 7) % 5) * 0.55,
        });
        break;
      }
    }
  }

  // 3. 约 35% 的顾客加入 1 个邻近卖场主干走廊点，让宽阔的南北/东西主通道保持自然川流不息
  const prom = options.promenadePoints;
  if (prom && prom.length > 0 && hash % 100 < 35 && stops.length < 4) {
    const startIdx = hash % prom.length;
    for (let k = 0; k < Math.min(prom.length, 30); k += 1) {
      const pt = prom[(startIdx + k * 7) % prom.length]!;
      const dist = Math.hypot(pt.x - anchorX, pt.z - anchorZ);
      if (dist >= 4 && dist <= 22 && isPointClear(pt.x, pt.z, obstacles)) {
        const walkYaw = Math.atan2(pt.x - anchorX, pt.z - anchorZ);
        stops.push({
          x: pt.x,
          z: pt.z,
          shelfYaw: walkYaw,
          pauseSec: 1.1 + (hash % 3) * 0.4,
        });
        break;
      }
    }
  }

  // 4. 回退：沿 4 个正交通道寻找额外安全停靠点
  if (stops.length < 2) {
    const dirs: ReadonlyArray<readonly [number, number]> = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (const len of [3.2, 2.2, 1.5]) {
      for (let i = 0; i < 4 && stops.length < 2; i += 1) {
        const [dx, dz] = dirs[(hash + i) % 4]!;
        const end = clampToZone(anchorX + dx * len, anchorZ + dz * len, zoneBox, 0.55);
        if (Math.hypot(end.x - anchorX, end.z - anchorZ) < 1.1) continue;
        if (isSegmentClear(anchorX, anchorZ, end.x, end.z, obstacles)) {
          const rawYaw = computeNearestShelfYaw(
            end.x,
            end.z,
            zoneFixtures,
            Math.atan2(-dz, dx),
          );
          stops.push({
            x: end.x,
            z: end.z,
            shelfYaw: adjustShelfYawForProp(rawYaw, propKind, hash + i),
            pauseSec: 2.2 + (hash % 3) * 0.65,
          });
        }
      }
    }
  }

  // 5. 按围绕停靠点重心的顺时针极角排布停靠顺序，形成优雅不交叉的有序循环路线（首站保留 anchor 以兼容精确定位）
  if (stops.length >= 3) {
    let cx = 0;
    let cz = 0;
    for (const st of stops) {
      cx += st.x;
      cz += st.z;
    }
    cx /= stops.length;
    cz /= stops.length;
    const first = stops[0]!;
    const firstAngle = Math.atan2(first.z - cz, first.x - cx);
    const rest = stops.slice(1).sort((a, b) => {
      let da = Math.atan2(a.z - cz, a.x - cx) - firstAngle;
      let db = Math.atan2(b.z - cz, b.x - cx) - firstAngle;
      if (da < 0) da += Math.PI * 2;
      if (db < 0) db += Math.PI * 2;
      return da - db;
    });
    return [first, ...rest];
  }

  return stops;
}

/**
 * 为顾客分配真实购物器具：购物车（大件/节假日比例更高）、手提购物篮、或结账后的环保购物袋。
 */
export function assignShopperProp(
  variantSeed: number,
  phase: RenderShopperSample['phase'],
  hasBasket: boolean,
  isHoliday: boolean,
): ShopperPropKind {
  if (phase === 'EXITING') return 'bag';
  const roll = Math.abs(variantSeed) % 100;
  const cartThreshold = isHoliday ? 52 : 32;
  if (roll < cartThreshold) return 'cart';
  if (hasBasket || roll < cartThreshold + 44) return 'basket';
  return 'none';
}

/**
 * 将运行态投影坐标修正到最近的无障碍通道点：
 * - 排队（QUEUED）与结账中（IN_SERVICE）严格保留内核 FIFO 队列坐标，不扰乱队形
 * - 逛店/进离店（SHOPPING / ENTERING / EXITING）严格避开全部货架、装饰陈列与建筑障碍；
 *   若提供本区均匀通道格点池（zoneWalkable），按确定性哈希均匀分散至全区各条过道，彻底消除中心扎堆
 */
export function resolveSafeShopperTarget(
  sample: RenderShopperSample,
  zoneBox: ZoneBox | null,
  obstacles: readonly ExpandedObstacle[],
  zoneWalkable?: readonly Waypoint2D[],
): { x: number; z: number; yaw: number } {
  if (sample.phase === 'QUEUED' || sample.phase === 'IN_SERVICE') {
    return { x: sample.x, z: sample.z, yaw: sample.yaw };
  }

  const clamped = clampToZone(sample.x, sample.z, zoneBox);
  if (isPointClear(clamped.x, clamped.z, obstacles)) {
    return { x: clamped.x, z: clamped.z, yaw: sample.yaw };
  }

  // 若原始坐标命中了装饰货架或建筑障碍，优先从本区均匀无障碍通道格点池按 visitId 哈希打散落位
  if (zoneWalkable && zoneWalkable.length > 0) {
    const idx = stableHash(`${sample.visitId}|${sample.zoneId}|walkable`) % zoneWalkable.length;
    const picked = zoneWalkable[idx]!;
    if (isPointClear(picked.x, picked.z, obstacles)) {
      return { x: picked.x, z: picked.z, yaw: sample.yaw };
    }
  }

  const baseAngle = (stableHash(`${sample.visitId}|escape`) % 12) * (Math.PI / 6);
  for (const radius of [0.6, 1.15, 1.8, 2.6, 3.6, 4.8, 6.4]) {
    for (let k = 0; k < 12; k += 1) {
      const ang = baseAngle + (k * Math.PI * 2) / 12;
      const cand = clampToZone(clamped.x + Math.cos(ang) * radius, clamped.z + Math.sin(ang) * radius, zoneBox);
      if (isPointClear(cand.x, cand.z, obstacles)) {
        return { x: cand.x, z: cand.z, yaw: sample.yaw };
      }
    }
  }
  // 若分区多边形紧贴柜体导致内部无任何空点，允许在柜外 1.8–4.8m 环带找最近安全顾客通道点
  for (const radius of [1.8, 2.8, 3.8, 5.0]) {
    for (let k = 0; k < 12; k += 1) {
      const ang = baseAngle + (k * Math.PI * 2) / 12;
      const cx = clamped.x + Math.cos(ang) * radius;
      const cz = clamped.z + Math.sin(ang) * radius;
      if (isPointClear(cx, cz, obstacles)) {
        return { x: cx, z: cz, yaw: sample.yaw };
      }
    }
  }

  const ejected = resolveObstaclePenetration(clamped.x, clamped.z, obstacles);
  return { x: ejected.x, z: ejected.z, yaw: sample.yaw };
}

/**
 * 将仿真倍速映射为自然的 3D 步行速度（m/s）：
 * - 1× 实时：~1.00 m/s（真实慢步逛店）
 * - 30× 默认单日播放：~2.05 m/s（流畅穿梭各区通道，不滞留入口）
 * - 60×：~2.65 m/s
 * - 120× / 360× 快进：~3.40 – 4.20 m/s
 */
export function walkSpeedForSimSpeed(simSpeed: number): number {
  const clamped = Math.max(1, Math.min(360, Number.isFinite(simSpeed) ? simSpeed : 30));
  if (clamped <= 1) return 1.0;
  return Number((0.98 + Math.log10(clamped) * 0.72 + Math.min(1, clamped / 240) * 1.15).toFixed(2));
}

export function syncTrackedShoppers(
  prev: ReadonlyMap<string, TrackedRuntimeShopper>,
  samples: readonly RenderShopperSample[],
  layout: StoreLayout,
  obstacles: readonly ExpandedObstacle[],
  maxShoppers: number,
  snapImmediate: boolean,
  options: {
    navGrid?: StoreNavGrid;
    isHoliday?: boolean;
    decorations?: readonly ObstacleRect[];
  } = {},
): Map<string, TrackedRuntimeShopper> {
  const navGrid = options.navGrid ?? buildStoreNavGrid(layout, options.decorations ?? []);
  const isHoliday = options.isHoliday ?? false;
  const doors = resolveStoreDoors(layout);

  const zoneBoxById = new Map<string, ZoneBox>();
  for (const z of layout.zones) {
    const box = computeZoneBox(z);
    if (box) zoneBoxById.set(z.zoneId, box);
  }

  const fixturesByZone = new Map<string, ObstacleRect[]>();
  const allRetailFixtures: ObstacleRect[] = [];
  for (const f of layout.fixtures) {
    if (f.fixtureType !== 'CHECKOUT') {
      allRetailFixtures.push(f);
      const list = fixturesByZone.get(f.zoneId) ?? [];
      list.push(f);
      fixturesByZone.set(f.zoneId, list);
    }
  }
  for (const d of options.decorations ?? []) {
    allRetailFixtures.push(d);
    const zoneMatch = layout.zones.find((z) => {
      const b = zoneBoxById.get(z.zoneId);
      return b !== undefined && d.x >= b.minX && d.x <= b.maxX && d.z >= b.minZ && d.z <= b.maxZ;
    });
    if (zoneMatch) {
      const list = fixturesByZone.get(zoneMatch.zoneId) ?? [];
      list.push(d);
      fixturesByZone.set(zoneMatch.zoneId, list);
    }
  }

  const next = new Map<string, TrackedRuntimeShopper>();
  const bounded = samples.slice(0, maxShoppers);
  const activeIds = new Set<string>();

  // 检测情景切换/重置/回放跳转：若新样本与旧人群重合度低于 30%，视为全店初始布点而非全部从大门涌入
  let overlapCount = 0;
  if (prev.size > 0) {
    for (const s of bounded) {
      const ex = prev.get(s.visitId);
      if (ex && !ex.leaving) overlapCount += 1;
    }
  }
  const isBulkReplacement =
    snapImmediate || prev.size === 0 || (bounded.length >= 6 && overlapCount / bounded.length < 0.3);
  let entranceSpawnedThisSync = 0;

  // 记录本拍各分区内已分配初始落位，防止同区多人在初始帧重叠到同一点
  const usedZoneSlots = new Map<string, number>();

  for (const sample of bounded) {
    activeIds.add(sample.visitId);
    const zoneBox = zoneBoxById.get(sample.zoneId) ?? null;
    const zoneFixtures = fixturesByZone.get(sample.zoneId) ?? allRetailFixtures;
    const zoneWalkable = navGrid.zoneWalkablePoints.get(sample.zoneId);
    const isShopping = sample.phase === 'SHOPPING';
    const propKind = assignShopperProp(sample.variantSeed, sample.phase, sample.hasBasket, isHoliday);

    // 对 SHOPPING 顾客，若本区有预计算均匀通道点池，按黄金比例序列在整片区域均匀分配落位（彻底消除盲区与聚团）
    let resolved: { x: number; z: number; yaw: number };
    if (isShopping && zoneWalkable && zoneWalkable.length >= 4 && isBulkReplacement) {
      const countInZone = usedZoneSlots.get(sample.zoneId) ?? 0;
      usedZoneSlots.set(sample.zoneId, countInZone + 1);
      const stride = Math.max(1, Math.floor(zoneWalkable.length * 0.6180339));
      const baseSlot = stableHash(`${sample.zoneId}|spread`) % zoneWalkable.length;
      const idx = (baseSlot + countInZone * stride) % zoneWalkable.length;
      const pt = zoneWalkable[idx]!;
      resolved = isPointClear(pt.x, pt.z, obstacles)
        ? { x: pt.x, z: pt.z, yaw: sample.yaw }
        : resolveSafeShopperTarget(sample, zoneBox, obstacles, zoneWalkable);
    } else {
      resolved = resolveSafeShopperTarget(sample, zoneBox, obstacles, zoneWalkable);
    }

    const existing = isBulkReplacement ? undefined : prev.get(sample.visitId);

    if (existing && !snapImmediate && !existing.leaving) {
      const zoneOrPhaseChanged = existing.zoneId !== sample.zoneId || existing.phase !== sample.phase;
      const anchorMoved = Math.hypot(resolved.x - existing.anchorX, resolved.z - existing.anchorZ) > 0.65;
      // 对持续在本分区逛店的 SHOPPING 顾客，不因后台锚点微抖打断其平滑闭环巡游；仅跨区/换阶段或收银排队推进时重规划
      const needsReplan = isShopping ? zoneOrPhaseChanged : zoneOrPhaseChanged || anchorMoved;

      let browseStops = existing.browseStops;
      let loopSegments = existing.loopSegments;
      let browseIndex = existing.browseIndex;
      let browseTimer = existing.browseTimer;
      let waypoints = existing.waypoints;
      let waypointIndex = existing.waypointIndex;

      if (needsReplan) {
        if (isShopping) {
          browseStops = buildBrowseStops(sample.visitId, resolved.x, resolved.z, zoneBox, zoneFixtures, obstacles, {
            propKind,
            zoneWalkable,
            promenadePoints: navGrid.promenadePoints,
          });
          loopSegments = new Array<Waypoint2D[] | null>(browseStops.length).fill(null);
          browseIndex = 0;
          browseTimer = 0;
          const firstStop = browseStops[0]!;
          waypoints = findAislePath(navGrid, existing.x, existing.z, firstStop.x, firstStop.z);
          waypointIndex = 0;
        } else {
          browseStops = [];
          loopSegments = [];
          browseIndex = 0;
          browseTimer = 0;
          let walkFromX = existing.x;
          let walkFromZ = existing.z;
          // 若顾客刚从较远分区切到收银排队/结账，将其平滑引导至收银区前主干道（z=32.4）再顺畅步入通道，
          // 避免 1× 实时速度下跨店走 75m 还没走到收银台就结账离店
          const isEnteringCheckout =
            (sample.phase === 'QUEUED' || sample.phase === 'IN_SERVICE') &&
            existing.phase !== 'QUEUED' &&
            existing.phase !== 'IN_SERVICE';
          const distToSlot = Math.hypot(resolved.x - existing.x, resolved.z - existing.z);
          if (isEnteringCheckout && distToSlot > 26 && layout.widthM >= 100) {
            const concourseX = Math.max(-56, Math.min(58, resolved.x));
            const concourseZ = 32.4;
            if (isPointClear(concourseX, concourseZ, obstacles)) {
              walkFromX = concourseX;
              walkFromZ = concourseZ;
            }
          }
          waypoints = findAislePath(navGrid, walkFromX, walkFromZ, resolved.x, resolved.z);
          waypointIndex = 0;
          // 排队/结账精确队位允许最后一步平滑贴合队列锚点
          if (
            (sample.phase === 'QUEUED' || sample.phase === 'IN_SERVICE') &&
            (waypoints.length === 0 ||
              Math.hypot(waypoints[waypoints.length - 1]!.x - resolved.x, waypoints[waypoints.length - 1]!.z - resolved.z) > 0.25)
          ) {
            waypoints.push({ x: resolved.x, z: resolved.z });
          }
          existing.x = walkFromX;
          existing.z = walkFromZ;
        }
      }

      next.set(sample.visitId, {
        ...existing,
        zoneId: sample.zoneId,
        phase: sample.phase,
        anchorX: resolved.x,
        anchorZ: resolved.z,
        anchorYaw: resolved.yaw,
        waypoints,
        waypointIndex,
        browseStops,
        loopSegments,
        browseIndex,
        browseTimer,
        hasBasket: sample.hasBasket,
        propKind,
        leaving: false,
        leavingTimer: 0,
        checkoutZoneId: sample.checkoutZoneId,
        laneIndex: sample.laneIndex,
        queueIndex: sample.queueIndex,
        variantSeed: sample.variantSeed,
        stuckTimer: 0,
      });
    } else {
      const browseStops = isShopping
        ? buildBrowseStops(sample.visitId, resolved.x, resolved.z, zoneBox, zoneFixtures, obstacles, {
            propKind,
            zoneWalkable,
            promenadePoints: navGrid.promenadePoints,
          })
        : [];
      const loopSegments = new Array<Waypoint2D[] | null>(browseStops.length).fill(null);
      const firstStop = browseStops[0];
      const targetX = firstStop ? firstStop.x : resolved.x;
      const targetZ = firstStop ? firstStop.z : resolved.z;

      // 仅在持续营业中且本拍入口分流未超额（每次最多 2 人，避免客服台前入口玄关拥堵扎堆）时从主大门步入；
      // 其余新现顾客直接分布在其对应分区通道货架旁自然入镜
      const distFromDoor = Math.hypot(targetX - doors.entrance.x, targetZ - doors.entrance.z);
      const spawnFromEntrance =
        !isBulkReplacement &&
        (sample.phase === 'SHOPPING' || sample.phase === 'ENTERING') &&
        distFromDoor <= 44 &&
        entranceSpawnedThisSync < 2;

      let spawnX = targetX;
      let spawnZ = targetZ;
      let waypoints: Waypoint2D[] = [];
      let initYaw = firstStop ? firstStop.shelfYaw : resolved.yaw;
      let initBrowseIndex = 0;

      if (spawnFromEntrance) {
        entranceSpawnedThisSync += 1;
        const jitterX = (((Math.abs(sample.variantSeed) % 13) - 6) / 6) * 5.2;
        const jitterZ = (((Math.abs(sample.variantSeed >> 4) % 5) - 2) / 2) * 0.5;
        const candX = doors.entrance.x + jitterX;
        const candZ = doors.entrance.z + jitterZ;
        const safeDoor = isPointClear(candX, candZ, obstacles)
          ? { x: candX, z: candZ }
          : resolveObstaclePenetration(candX, candZ, obstacles);
        spawnX = safeDoor.x;
        spawnZ = safeDoor.z;
        waypoints = findAislePath(navGrid, spawnX, spawnZ, targetX, targetZ);
        initYaw = Math.PI; // 从南侧正门向北（-Z）走进卖场
      } else if (isShopping && browseStops.length > 1) {
        // 约半数批量布点顾客直接处于沿闭环通道步行至下一货架的状态，且直接缓存该闭环段供后续圈复用
        const shouldStartWalking = !isBulkReplacement || (Math.abs(sample.variantSeed) % 100) < 55;
        if (shouldStartWalking) {
          const altStop = browseStops[1]!;
          spawnX = altStop.x;
          spawnZ = altStop.z;
          const leg = findAislePath(navGrid, spawnX, spawnZ, targetX, targetZ);
          waypoints = leg;
          // browseStops[1] -> browseStops[0] 若共 2 站，恰好是 loopSegments[1]；多站时仍直接平滑走到 stop 0 进入完整闭环
          if (browseStops.length === 2) {
            loopSegments[1] = leg;
          }
          initBrowseIndex = 0;
          if (waypoints.length > 0) {
            initYaw = Math.atan2(waypoints[0]!.x - spawnX, waypoints[0]!.z - spawnZ);
          }
        }
      }

      // 确保非收银顾客初始坐标绝不落在任何障碍内
      if (sample.phase !== 'QUEUED' && sample.phase !== 'IN_SERVICE' && !isPointClear(spawnX, spawnZ, obstacles)) {
        const ejected = resolveObstaclePenetration(spawnX, spawnZ, obstacles);
        spawnX = ejected.x;
        spawnZ = ejected.z;
      }

      const seedPauseOffset = (Math.abs(sample.variantSeed) % 13) * 0.22;

      next.set(sample.visitId, {
        visitId: sample.visitId,
        zoneId: sample.zoneId,
        phase: sample.phase,
        x: spawnX,
        z: spawnZ,
        yaw: initYaw,
        anchorX: resolved.x,
        anchorZ: resolved.z,
        anchorYaw: resolved.yaw,
        waypoints,
        waypointIndex: 0,
        browseStops,
        loopSegments,
        browseIndex: initBrowseIndex,
        browseTimer: spawnFromEntrance ? 0 : seedPauseOffset,
        hasBasket: sample.hasBasket,
        propKind,
        activity:
          sample.phase === 'QUEUED'
            ? 'queuing'
            : sample.phase === 'IN_SERVICE'
              ? 'checking_out'
              : waypoints.length > 0
                ? 'walking'
                : 'browsing',
        headYawOffset: 0,
        pickProgress: 0,
        leaving: false,
        leavingTimer: 0,
        checkoutZoneId: sample.checkoutZoneId,
        laneIndex: sample.laneIndex,
        queueIndex: sample.queueIndex,
        variantSeed: sample.variantSeed,
        stridePhase: (Math.abs(sample.variantSeed) % 17) * 0.4,
        gaitAmplitude: waypoints.length > 0 ? 0.65 : 0,
        isMoving: waypoints.length > 0,
        idlePhase: (Math.abs(sample.variantSeed) % 23) * 0.35,
        presence: isBulkReplacement ? 1 : 0.25,
        stuckTimer: 0,
      });
    }
  }

  // 刚离店的顾客（不再出现在 samples 中）沿畅通的结账南出口通道步行至南侧长廊与大门，拎购物袋自然离店
  if (!isBulkReplacement) {
    let leavingCount = 0;
    for (const old of prev.values()) {
      if (activeIds.has(old.visitId)) continue;
      if (leavingCount >= 14) break;
      if (old.leaving) {
        if (old.leavingTimer < 11 && old.presence > 0.06) {
          next.set(old.visitId, old);
          leavingCount += 1;
        }
        continue;
      }
      // 仅对刚结账或靠近收银/出口的顾客保留自然离店步行动画
      if (old.phase === 'IN_SERVICE' || old.phase === 'EXITING' || old.phase === 'QUEUED') {
        const southCorridorZ = Math.min(doors.exit.z, 46.6);
        const laneOutPt: Waypoint2D = { x: old.x, z: southCorridorZ };
        const tailToDoor = findAislePath(navGrid, laneOutPt.x, laneOutPt.z, doors.exit.x, doors.exit.z);
        const exitWaypoints: Waypoint2D[] =
          old.z < southCorridorZ - 0.5
            ? [laneOutPt, ...(tailToDoor.length > 0 ? tailToDoor : [{ x: doors.exit.x, z: doors.exit.z }])]
            : tailToDoor.length > 0
              ? tailToDoor
              : [{ x: doors.exit.x, z: doors.exit.z }];
        next.set(old.visitId, {
          ...old,
          phase: 'EXITING',
          propKind: 'bag',
          activity: 'exiting',
          leaving: true,
          leavingTimer: 0,
          waypoints: exitWaypoints,
          waypointIndex: 0,
          browseStops: [],
          loopSegments: [],
          stuckTimer: 0,
        });
        leavingCount += 1;
      }
    }
  }

  return next;
}

/**
 * 推进单个在场顾客一帧：
 * - 严格沿高精度 A* 通道航点前进，每步验证障碍碰撞并在遇拐角时沿边缘滑动，彻底消除穿货架
 * - 逛店顾客沿预缓存闭环路径（loopSegments）无停顿循环巡游，首圈计算后永久零 A* 零分配，彻底消除动画卡顿
 * - 通过 planBudget 限流每帧最多 2 次首圈 A* 寻路，避免单帧主线程抖动
 * - QUEUED / IN_SERVICE 严格贴合收银通道 FIFO 队位
 * - 离店顾客拎购物袋步行至出口渐出
 */
export function stepTrackedShopper(
  shopper: TrackedRuntimeShopper,
  dt: number,
  simSpeed: number,
  navGrid?: StoreNavGrid,
  obstacles?: readonly ExpandedObstacle[],
  planBudget?: PathPlanBudget,
): void {
  const safeDt = Math.max(0, Math.min(0.1, dt));
  if (safeDt <= 0) return;

  const collisionObstacles = obstacles ?? navGrid?.navObstacles;
  const isCheckoutSlot = shopper.phase === 'QUEUED' || shopper.phase === 'IN_SERVICE';

  shopper.idlePhase += safeDt * 1.85;

  if (shopper.leaving) {
    shopper.leavingTimer += safeDt;
    if (shopper.waypointIndex >= shopper.waypoints.length || shopper.leavingTimer > 7.5) {
      shopper.presence = Math.max(0, shopper.presence - safeDt * 1.6);
    } else {
      shopper.presence = Math.min(1, shopper.presence + safeDt * 2.5);
    }
  } else {
    shopper.presence = Math.min(1, shopper.presence + safeDt * 2.6);
  }

  const baseSpeed = walkSpeedForSimSpeed(simSpeed);
  // 推购物车略沉稳，空手略轻快
  const propFactor = shopper.propKind === 'cart' ? 0.92 : shopper.propKind === 'bag' ? 1.04 : 1.0;
  const moveSpeed = baseSpeed * propFactor;

  // 若当前有通道航点，优先沿游标逐段前进（零数组拷贝/shift）
  let currentTarget: Waypoint2D | null =
    shopper.waypointIndex < shopper.waypoints.length ? shopper.waypoints[shopper.waypointIndex]! : null;

  // 若无航点且处于 SHOPPING 逛架状态，执行当前货架停靠点的浏览/拿货周期，结束后自动沿闭环循环前往下一停靠点
  let restYaw = shopper.anchorYaw;
  if (!currentTarget && shopper.phase === 'SHOPPING' && shopper.browseStops.length > 0 && !shopper.leaving) {
    const stopCount = shopper.browseStops.length;
    const curIdx = shopper.browseIndex % stopCount;
    const stop = shopper.browseStops[curIdx]!;
    restYaw = stop.shelfYaw;
    const distToStop = Math.hypot(stop.x - shopper.x, stop.z - shopper.z);
    if (distToStop > 0.35) {
      // 尚未抵达当前停靠点（例如被避让轻推），在预算允许内平滑回到该点
      if (navGrid) {
        if (!planBudget || planBudget.remaining > 0) {
          if (planBudget) planBudget.remaining -= 1;
          shopper.waypoints = findAislePath(navGrid, shopper.x, shopper.z, stop.x, stop.z);
          shopper.waypointIndex = 0;
          currentTarget = shopper.waypoints[0] ?? null;
        }
      } else {
        shopper.waypoints = [{ x: stop.x, z: stop.z }];
        shopper.waypointIndex = 0;
        currentTarget = shopper.waypoints[0]!;
      }
    } else {
      shopper.browseTimer += safeDt;
      const pauseFrac = stop.pauseSec > 0 ? shopper.browseTimer / stop.pauseSec : 1;
      if (pauseFrac >= 0.35 && pauseFrac <= 0.78) {
        shopper.activity = 'picking';
        const localPick = (pauseFrac - 0.35) / 0.43;
        shopper.pickProgress = Math.sin(localPick * Math.PI);
      } else {
        shopper.activity = 'browsing';
        shopper.pickProgress = Math.max(0, shopper.pickProgress - safeDt * 4);
      }

      if (shopper.browseTimer >= stop.pauseSec && stopCount > 1) {
        const nextIdx = (curIdx + 1) % stopCount;
        const nextStop = shopper.browseStops[nextIdx]!;
        let cachedLeg = shopper.loopSegments[curIdx] ?? null;

        if (cachedLeg === null) {
          if (!navGrid) {
            cachedLeg = [{ x: nextStop.x, z: nextStop.z }];
            shopper.loopSegments[curIdx] = cachedLeg;
          } else if (!planBudget || planBudget.remaining > 0) {
            if (planBudget) planBudget.remaining -= 1;
            cachedLeg = findAislePath(navGrid, stop.x, stop.z, nextStop.x, nextStop.z);
            shopper.loopSegments[curIdx] = cachedLeg;
          }
        }

        if (cachedLeg !== null) {
          shopper.browseTimer = 0;
          shopper.browseIndex = nextIdx;
          shopper.waypoints = cachedLeg;
          shopper.waypointIndex = 0;
          currentTarget = cachedLeg[0] ?? null;
        }
      }
    }
  } else if (!currentTarget && !shopper.leaving) {
    if (shopper.phase === 'IN_SERVICE') {
      restYaw = shopper.anchorYaw === 0 ? -Math.PI * 0.28 : shopper.anchorYaw;
      shopper.activity = 'checking_out';
      shopper.pickProgress = 0;
    } else if (shopper.phase === 'QUEUED') {
      restYaw = shopper.anchorYaw;
      shopper.activity = 'queuing';
      shopper.pickProgress = 0;
    }
  }

  if (currentTarget) {
    const dx = currentTarget.x - shopper.x;
    const dz = currentTarget.z - shopper.z;
    const dist = Math.hypot(dx, dz);

    // 跨区长距离路径适度提速，严格沿通道走完每个拐点，绝不瞬移
    const remainingWaypoints = Math.max(0, shopper.waypoints.length - shopper.waypointIndex - 1);
    const remainingTotal = dist + remainingWaypoints * 3.5;
    const effectiveSpeed = remainingTotal > 14 ? moveSpeed * 1.45 : moveSpeed;
    const maxStep = effectiveSpeed * safeDt;

    if (dist > 0.06) {
      const stepDist = Math.min(dist, maxStep);
      const ratio = stepDist / dist;
      let nx = shopper.x + dx * ratio;
      let nz = shopper.z + dz * ratio;
      let moved = true;

      // 非收银槽位强制执行每帧障碍碰撞校验与轴向滑动
      if (!isCheckoutSlot && collisionObstacles && collisionObstacles.length > 0) {
        if (!isPointClear(nx, nz, collisionObstacles)) {
          if (isPointClear(nx, shopper.z, collisionObstacles)) {
            nz = shopper.z;
          } else if (isPointClear(shopper.x, nz, collisionObstacles)) {
            nx = shopper.x;
          } else {
            moved = false;
            // 当前航点受阻：推进游标跳至下一航点
            shopper.waypointIndex += 1;
          }
        }
      }

      if (moved) {
        const actualDx = nx - shopper.x;
        const actualDz = nz - shopper.z;
        const actualDist = Math.hypot(actualDx, actualDz);
        shopper.x = nx;
        shopper.z = nz;

        if (actualDist > 1e-4) {
          const moveYaw = Math.atan2(actualDx, actualDz);
          const turnRate = Math.min(1, safeDt * 9.5);
          shopper.yaw += shortestAngleDelta(shopper.yaw, moveYaw) * turnRate;
          shopper.stuckTimer = 0;
        } else {
          shopper.stuckTimer += safeDt;
          if (shopper.stuckTimer > 1.2) {
            shopper.stuckTimer = 0;
            shopper.waypointIndex += 1;
          }
        }

        shopper.stridePhase += actualDist * 5.2;
        shopper.gaitAmplitude = Math.min(1, shopper.gaitAmplitude + safeDt * 6.8);
        shopper.isMoving = true;
        shopper.activity = shopper.leaving ? 'exiting' : 'walking';
        shopper.pickProgress = Math.max(0, shopper.pickProgress - safeDt * 5);
        const targetHead = Math.sin(shopper.idlePhase * 0.7) * 0.12;
        shopper.headYawOffset += (targetHead - shopper.headYawOffset) * Math.min(1, safeDt * 5);

        if (Math.hypot(currentTarget.x - shopper.x, currentTarget.z - shopper.z) <= 0.12) {
          if (isCheckoutSlot || !collisionObstacles || isPointClear(currentTarget.x, currentTarget.z, collisionObstacles)) {
            shopper.x = currentTarget.x;
            shopper.z = currentTarget.z;
          }
          shopper.waypointIndex += 1;
          shopper.stuckTimer = 0;
        }
        return;
      }
    } else {
      if (isCheckoutSlot || !collisionObstacles || isPointClear(currentTarget.x, currentTarget.z, collisionObstacles)) {
        shopper.x = currentTarget.x;
        shopper.z = currentTarget.z;
      }
      shopper.waypointIndex += 1;
      shopper.stuckTimer = 0;
    }
  }

  // 安全兜底：非收银顾客绝不滞留在任何障碍内部
  if (!isCheckoutSlot && collisionObstacles && collisionObstacles.length > 0 && !isPointClear(shopper.x, shopper.z, collisionObstacles)) {
    const ejected = resolveObstaclePenetration(shopper.x, shopper.z, collisionObstacles);
    shopper.x = ejected.x;
    shopper.z = ejected.z;
  }

  // 静止/浏览/排队状态：平滑转向目标朝向，步幅收拢为 0，头部轻柔左右扫视货架
  const turnRate = Math.min(1, safeDt * 6.2);
  shopper.yaw += shortestAngleDelta(shopper.yaw, restYaw) * turnRate;
  shopper.gaitAmplitude = Math.max(0, shopper.gaitAmplitude - safeDt * 7.5);
  shopper.isMoving = shopper.gaitAmplitude > 0.08;

  const targetHeadYaw =
    shopper.activity === 'browsing'
      ? Math.sin(shopper.idlePhase * 1.15) * 0.36
      : shopper.activity === 'picking'
        ? (shopper.propKind === 'cart' ? ((shopper.variantSeed & 1) === 0 ? -0.45 : 0.45) : 0.08)
        : shopper.activity === 'queuing'
          ? Math.sin(shopper.idlePhase * 0.55) * 0.22
          : 0;
  shopper.headYawOffset += (targetHeadYaw - shopper.headYawOffset) * Math.min(1, safeDt * 5.5);
}

// 复用零分配空间哈希表（固定 4096 桶，避免每帧创建 Map 与桶数组触发 V8 GC 卡顿）
const SEP_BUCKETS = 4096;
const SEP_BUCKET_MASK = SEP_BUCKETS - 1;
const _sepHead = new Int32Array(SEP_BUCKETS);
let _sepNext = new Int32Array(512);
let _sepCellX = new Int32Array(512);
let _sepCellZ = new Int32Array(512);

function sepHash(cx: number, cz: number): number {
  return ((Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) >>> 0) & SEP_BUCKET_MASK;
}

/**
 * 零分配 O(N) 空间网格全员个人空间与购物车避让（同时作用于步行与驻足浏览顾客，彻底消除人与人、车与人重叠穿模）。
 */
export function applyShopperSeparation(
  shoppers: readonly TrackedRuntimeShopper[],
  obstacles: readonly ExpandedObstacle[],
  dt: number,
  minSpace = 0.78,
  passes = 2,
): void {
  const safeDt = Math.max(0, Math.min(0.1, dt));
  const count = shoppers.length;
  if (safeDt <= 0 || count < 2) return;

  if (_sepNext.length < count) {
    const nextCap = Math.max(count, _sepNext.length * 2);
    _sepNext = new Int32Array(nextCap);
    _sepCellX = new Int32Array(nextCap);
    _sepCellZ = new Int32Array(nextCap);
  }

  const maxPairSpace = minSpace + 0.22;
  const invCellSize = 1 / Math.max(1.1, maxPairSpace * 1.25);
  const totalPasses = Math.max(1, passes);

  for (let pass = 0; pass < totalPasses; pass += 1) {
    _sepHead.fill(-1);
    for (let i = 0; i < count; i += 1) {
      const s = shoppers[i]!;
      const cx = Math.floor(s.x * invCellSize);
      const cz = Math.floor(s.z * invCellSize);
      _sepCellX[i] = cx;
      _sepCellZ[i] = cz;
      const bucket = sepHash(cx, cz);
      _sepNext[i] = _sepHead[bucket]!;
      _sepHead[bucket] = i;
    }

    for (let i = 0; i < count; i += 1) {
      const a = shoppers[i]!;
      if (a.phase === 'QUEUED' || a.phase === 'IN_SERVICE') continue;
      const cx = _sepCellX[i]!;
      const cz = _sepCellZ[i]!;
      let pushX = 0;
      let pushZ = 0;

      for (let dz = -1; dz <= 1; dz += 1) {
        const nzCell = cz + dz;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nxCell = cx + dx;
          let j = _sepHead[sepHash(nxCell, nzCell)]!;
          while (j !== -1) {
            if (i !== j && _sepCellX[j] === nxCell && _sepCellZ[j] === nzCell) {
              const b = shoppers[j]!;
              const pairMin =
                a.propKind === 'cart' || b.propKind === 'cart' ? minSpace + 0.18 : minSpace;
              const pairMinSq = pairMin * pairMin;
              const rx = a.x - b.x;
              const rz = a.z - b.z;
              const d2 = rx * rx + rz * rz;
              if (d2 < pairMinSq) {
                if (d2 > 1e-5) {
                  const d = Math.sqrt(d2);
                  const overlap = pairMin - d;
                  const nx = rx / d;
                  const nz = rz / d;
                  pushX += nx * overlap;
                  pushZ += nz * overlap;
                  // 窄通道迎面错身：若双方都在步行，叠加轻微靠右切向错身力，彻底消除正面顶牛死锁
                  if (a.isMoving && b.isMoving) {
                    const tangentScale = overlap * 0.42;
                    pushX += nz * tangentScale;
                    pushZ += -nx * tangentScale;
                  }
                } else {
                  const ang = ((a.variantSeed + i) % 12) * (Math.PI / 6);
                  pushX += Math.cos(ang) * 0.25;
                  pushZ += Math.sin(ang) * 0.25;
                }
              }
            }
            j = _sepNext[j]!;
          }
        }
      }

      if (pushX !== 0 || pushZ !== 0) {
        const len = Math.hypot(pushX, pushZ);
        const maxShift = Math.min(0.45, Math.max(len * 0.45, 0.9 * safeDt));
        const shift = Math.min(len * 0.55, maxShift);
        const nx = a.x + (pushX / len) * shift;
        const nz = a.z + (pushZ / len) * shift;
        if (isPointClear(nx, nz, obstacles)) {
          a.x = nx;
          a.z = nz;
        } else if (isPointClear(nx, a.z, obstacles)) {
          a.x = nx;
        } else if (isPointClear(a.x, nz, obstacles)) {
          a.z = nz;
        }
      }
    }
  }
}

/**
 * 依据运行内核实时收银开台数（checkoutStates.openLanes）投影在岗收银员：
 * - 多台并排纵向收银台时，收银员精准站在各开台收银台南端打包/扫码操作位外侧（绝不嵌入柜体或占道）
 * - 当审批动作增开通道后，3D 场景立即出现新到岗收银员
 */
export function buildCheckoutCashierPoses(
  checkouts: readonly RuntimeCheckoutView[],
  samples: readonly RenderShopperSample[],
  layout: StoreLayout,
): CheckoutCashierPose[] {
  const zoneById = new Map(layout.zones.map((z) => [z.zoneId, z]));
  const servingLanes = new Set<string>();
  for (const s of samples) {
    if (s.phase === 'IN_SERVICE' && s.checkoutZoneId !== undefined && s.laneIndex !== undefined) {
      servingLanes.add(`${s.checkoutZoneId}:${s.laneIndex}`);
    }
  }

  const cashiers: CheckoutCashierPose[] = [];
  for (const co of checkouts) {
    if (!co.feedOnline || co.openLanes <= 0) continue;
    const zone = zoneById.get(co.zoneId);
    if (!zone) continue;
    const box = computeZoneBox(zone);
    if (!box) continue;

    const w = Math.max(4, box.maxX - box.minX);
    const d = Math.max(4, box.maxZ - box.minZ);
    const horizontal = w >= d;
    const totalLanes = Math.max(1, co.totalLanes);
    const openCount = Math.min(totalLanes, Math.max(0, co.openLanes));

    const zoneCounters = layout.fixtures
      .filter((f) => f.zoneId === co.zoneId && f.fixtureType === 'CHECKOUT')
      .sort((a, b) => a.x - b.x);
    const hasIndividualCounters = horizontal && zoneCounters.length >= 2;

    for (let laneIdx = 0; laneIdx < openCount; laneIdx += 1) {
      let x: number;
      let z: number;
      let yaw: number;

      if (hasIndividualCounters) {
        const counter = zoneCounters[Math.min(laneIdx, zoneCounters.length - 1)]!;
        // 站在收银台南侧打包操作区外沿（距柜体南缘 +0.42m），面朝北东侧扫码台与结账顾客，零穿柜零占道
        x = counter.x + 0.05;
        z = counter.z + counter.depthM * 0.5 + 0.42;
        yaw = Math.PI - 0.35;
      } else {
        const frac = (laneIdx + 0.5) / totalLanes;
        x = horizontal ? box.minX + 1.0 + frac * (w - 2.0) : box.minX + 0.45;
        z = horizontal ? box.minZ + 0.45 : box.minZ + 1.0 + frac * (d - 2.0);
        yaw = horizontal ? 0 : Math.PI / 2;
      }

      cashiers.push({
        id: `cashier-${co.zoneId}-${laneIdx}`,
        zoneId: co.zoneId,
        laneIndex: laneIdx,
        x: Number(x.toFixed(2)),
        z: Number(z.toFixed(2)),
        yaw,
        serving: servingLanes.has(`${co.zoneId}:${laneIdx}`),
        variantSeed: stableHash(`cashier|${co.zoneId}|${laneIdx}`) % 997,
      });
    }
  }

  return cashiers;
}
