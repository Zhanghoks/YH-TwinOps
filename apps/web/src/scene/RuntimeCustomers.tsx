import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Fixture, RenderShopperSample, RuntimeCheckoutView, StoreLayout } from '@yh/contracts';
import { SceneHtml } from './SceneHtml';
import {
  CART_HANDLE_Z,
  createCashierPoseRig,
  createShopperPoseRig,
  solveCashierPose,
  solveShopperPose,
} from './customerPose';
import {
  applyShopperSeparation,
  buildCheckoutCashierPoses,
  buildExpandedObstacles,
  buildReferenceArchObstacles,
  buildStoreNavGrid,
  stepTrackedShopper,
  syncTrackedShoppers,
  type CheckoutCashierPose,
  type PathPlanBudget,
  type TrackedRuntimeShopper,
} from './runtimeCustomerMotion';
import {
  aggregateLiveCrowdByZone,
  type LiveShopperPoint,
  type LiveZoneCrowdSample,
} from './liveCongestion';

/** 贴近真实商超日常穿搭的低饱和自然衣着色板（模块级预解析 THREE.Color，避免每帧字符串解析与 GC） */
const SHIRT_COLORS = [
  '#3f5e6d', '#b86854', '#c9a65d', '#506d8c', '#7f698f',
  '#dfd5c3', '#49665c', '#9c5252', '#647664', '#384654',
  '#c48a6b', '#5d7b8c', '#8c7a62', '#d2c2ae',
].map((hex) => new THREE.Color(hex));
const JACKET_COLORS = ['#2d3a45', '#5a4e42', '#394f47', '#6c5a52', '#4a5568', '#8b7355'].map((hex) => new THREE.Color(hex));
const TROUSER_COLORS = ['#2f3d4a', '#4d4a45', '#3d4a5c', '#5e564f', '#28313b', '#6d655b', '#414952'].map((hex) => new THREE.Color(hex));
const SKIN_COLORS = ['#e6bd98', '#c8926c', '#f0cfb5', '#d7a57e', '#b67d57'].map((hex) => new THREE.Color(hex));
const HAIR_COLORS = ['#262120', '#4a392d', '#6e5c4d', '#1e2226', '#827468'].map((hex) => new THREE.Color(hex));
const CAP_COLORS = ['#2f4b5c', '#7a443c', '#3c5c4a', '#525252', '#9c8256'].map((hex) => new THREE.Color(hex));
const CART_GROCERY_COLORS = ['#d96b43', '#4e8c57', '#e0b34c', '#5c8ab8', '#c85a68', '#ece5d3'].map((hex) => new THREE.Color(hex));

const SHOE_DARK = new THREE.Color('#2b3035');
const SHOE_BROWN = new THREE.Color('#574e46');
const SHOE_SOLE = new THREE.Color('#d8d4ca');
const BELT_COLOR = new THREE.Color('#2d2722');
const COLLAR_LIGHT = new THREE.Color('#ece9e1');
const BACKPACK_SLATE = new THREE.Color('#3e4c59');
const BACKPACK_TAN = new THREE.Color('#6e5c4c');
const EYE_COLOR = new THREE.Color('#2c2520');
const CART_CHROME = new THREE.Color('#c8d2d6');
const CART_CHROME_DARK = new THREE.Color('#97a4aa');
const CART_HANDLE_COLOR = new THREE.Color('#157a5e');
const CART_WHEEL_COLOR = new THREE.Color('#262b2f');
const CART_PACK_CREAM = new THREE.Color('#ece2cd');
const BASKET_GREEN = new THREE.Color('#237a5e');
const BASKET_GREEN_RIM = new THREE.Color('#165441');
const BASKET_TAN = new THREE.Color('#c09c64');
const BASKET_TAN_RIM = new THREE.Color('#947342');
const BAG_GREEN = new THREE.Color('#14735a');
const BAG_GREEN_RIM = new THREE.Color('#0c4f3d');

const CASHIER_APRON = new THREE.Color('#157359');
const CASHIER_SHIRT = new THREE.Color('#f1f5f2');
const CASHIER_PANTS = new THREE.Color('#29333a');
const CASHIER_SHOE = new THREE.Color('#23282b');

const MAX_RENDER_SHOPPERS = 480;
const MAX_RENDER_CASHIERS = 24;
const BOX_CAPACITY = 8800;
const ROUND_CAPACITY = 10800;
const LIMB_CAPACITY = 6600;
const METAL_CAPACITY = 2800;
const SHADOW_CAPACITY = 980;
const EMPTY_DECORATIONS: Fixture[] = [];

// 模块级零分配数学暂存对象与姿态骨架
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _turn = new THREE.Quaternion();
const _localRot = new THREE.Quaternion();
const _quat = new THREE.Quaternion();
const _mat = new THREE.Matrix4();
const _shopperRig = createShopperPoseRig();
const _cashierRig = createCashierPoseRig();

/** 直接将 Y 轴旋转 + 缩放 + 平移的 4×4 矩阵写入 InstancedMesh Float32Array（零对象分配、比 Object3D 快 ~8×） */
function writeYawInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  poseX: number,
  poseZ: number,
  c: number,
  s: number,
  height: number,
  breadth: number,
  px: number,
  py: number,
  pz: number,
  sx: number,
  sy: number,
  sz: number,
  color: THREE.Color,
  recolor: boolean,
): void {
  const arr = mesh.instanceMatrix.array as Float32Array;
  const o = index * 16;
  const sxB = sx * breadth;
  const syH = sy * height;
  const szB = sz * breadth;
  const lx = px * breadth;
  const lz = pz * breadth;

  arr[o] = c * sxB;
  arr[o + 1] = 0;
  arr[o + 2] = -s * sxB;
  arr[o + 3] = 0;

  arr[o + 4] = 0;
  arr[o + 5] = syH;
  arr[o + 6] = 0;
  arr[o + 7] = 0;

  arr[o + 8] = s * szB;
  arr[o + 9] = 0;
  arr[o + 10] = c * szB;
  arr[o + 11] = 0;

  arr[o + 12] = poseX + lx * c + lz * s;
  arr[o + 13] = 0.018 + py * height;
  arr[o + 14] = poseZ - lx * s + lz * c;
  arr[o + 15] = 1;

  if (recolor) {
    mesh.setColorAt(index, color);
  }
}

/** 写入圆柱骨骼实例矩阵（沿 local a -> b，零分配） */
function writeBoneInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  poseX: number,
  poseZ: number,
  c: number,
  s: number,
  height: number,
  breadth: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  radius: number,
  color: THREE.Color,
  recolor: boolean,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const length = Math.hypot(dx, dy, dz);
  if (length <= 1e-4) return false;

  _dir.set(dx / length, dy / length, dz / length);
  _localRot.setFromUnitVectors(_up, _dir);
  _quat.copy(_turn).multiply(_localRot);

  const mx = ((ax + bx) * 0.5) * breadth;
  const my = 0.018 + ((ay + by) * 0.5) * height;
  const mz = ((az + bz) * 0.5) * breadth;
  _pos.set(poseX + mx * c + mz * s, my, poseZ - mx * s + mz * c);
  _scale.set(radius * breadth, length * height, radius * breadth);
  _mat.compose(_pos, _quat, _scale);
  _mat.toArray(mesh.instanceMatrix.array, index * 16);

  if (recolor) {
    mesh.setColorAt(index, color);
  }
  return true;
}

/** 写入平贴地面的接触阴影矩阵（rotation.x = -PI/2） */
function writeShadowInstance(
  mesh: THREE.InstancedMesh,
  index: number,
  wx: number,
  wz: number,
  rx: number,
  rz: number,
): void {
  const arr = mesh.instanceMatrix.array as Float32Array;
  const o = index * 16;
  arr[o] = rx;
  arr[o + 1] = 0;
  arr[o + 2] = 0;
  arr[o + 3] = 0;

  arr[o + 4] = 0;
  arr[o + 5] = 0;
  arr[o + 6] = -rz;
  arr[o + 7] = 0;

  arr[o + 8] = 0;
  arr[o + 9] = 1;
  arr[o + 10] = 0;
  arr[o + 11] = 0;

  arr[o + 12] = wx;
  arr[o + 13] = 0.015;
  arr[o + 14] = wz;
  arr[o + 15] = 1;
}

/**
 * 实时运行态人物与岗位精雕渲染器（5 批 PBR InstancedMesh，零新建 Canvas，零每帧堆分配）：
 * - 倒角圆润躯干/服饰（RoundedBoxGeometry）+ 16×12 高面数圆润头肩关节 + 12 边锥形平滑四肢 + 拉丝金属购物车
 * - 严格由 customerPose.ts 驱动 6 套固定动作姿态：walking / browsing / picking / queuing / checking_out / exiting
 * - 逛店顾客沿有序顺时针闭环通道（loopSegments）无停顿巡游，首圈缓存后永久零 A* 零卡顿
 * - 收银员随实时开台数（openLanes）动态到岗，结账时与顾客放货手势同步扫码
 */
export const RuntimeCustomers = memo(function RuntimeCustomers({
  samples,
  checkouts,
  layout,
  decorations = EMPTY_DECORATIONS,
  simSpeed = 1,
  isHoliday = false,
  paused = false,
  hideOverflowBadges = false,
  onLiveCrowdChange,
}: {
  samples: RenderShopperSample[];
  checkouts: RuntimeCheckoutView[];
  layout: StoreLayout;
  decorations?: Fixture[];
  simSpeed?: number;
  isHoliday?: boolean;
  paused?: boolean;
  hideOverflowBadges?: boolean;
  onLiveCrowdChange?: (crowd: ReadonlyMap<string, LiveZoneCrowdSample>) => void;
}) {
  const boxes = useRef<THREE.InstancedMesh>(null);
  const rounds = useRef<THREE.InstancedMesh>(null);
  const limbs = useRef<THREE.InstancedMesh>(null);
  const cartMetal = useRef<THREE.InstancedMesh>(null);
  const shadows = useRef<THREE.InstancedMesh>(null);

  const roundedBoxGeo = useMemo(() => new RoundedBoxGeometry(1, 1, 1, 1, 0.14), []);
  const cartMetalGeo = useMemo(() => new THREE.BoxGeometry(1, 1, 1), []);
  useEffect(
    () => () => {
      roundedBoxGeo.dispose();
      cartMetalGeo.dispose();
    },
    [roundedBoxGeo, cartMetalGeo],
  );

  const trackedRef = useRef<Map<string, TrackedRuntimeShopper>>(new Map());
  const activeListRef = useRef<TrackedRuntimeShopper[]>([]);
  const cashiersRef = useRef<CheckoutCashierPose[]>([]);
  const elapsedRef = useRef(0);
  const simSpeedRef = useRef(simSpeed);
  simSpeedRef.current = simSpeed;
  const isHolidayRef = useRef(isHoliday);
  isHolidayRef.current = isHoliday;
  const onLiveCrowdChangeRef = useRef(onLiveCrowdChange);
  onLiveCrowdChangeRef.current = onLiveCrowdChange;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const lastCrowdEmitRef = useRef(-1);
  const crowdBufferRef = useRef<{ zoneId: string; x: number; z: number; phase: string }[]>([]);
  const planBudgetRef = useRef<PathPlanBudget>({ remaining: 2 });
  const invalidate = useThree((s) => s.invalidate);

  const emitLiveCrowd = (): void => {
    const cb = onLiveCrowdChangeRef.current;
    if (!cb) return;
    const list = activeListRef.current;
    const buf = crowdBufferRef.current;
    let count = 0;
    for (let i = 0; i < list.length; i += 1) {
      const sh = list[i]!;
      if (sh.presence <= 0.12 || sh.leaving) continue;
      if (count < buf.length) {
        const slot = buf[count]!;
        slot.zoneId = sh.zoneId;
        slot.x = sh.x;
        slot.z = sh.z;
        slot.phase = sh.phase;
      } else {
        buf.push({ zoneId: sh.zoneId, x: sh.x, z: sh.z, phase: sh.phase });
      }
      count += 1;
    }
    buf.length = count;
    cb(aggregateLiveCrowdByZone(buf as readonly LiveShopperPoint[], layoutRef.current));
  };

  const obstacles = useMemo(
    () => buildExpandedObstacles(layout.fixtures, [...decorations, ...buildReferenceArchObstacles(layout)]),
    [layout, decorations],
  );
  const obstaclesRef = useRef(obstacles);
  obstaclesRef.current = obstacles;

  const navGrid = useMemo(
    () => buildStoreNavGrid(layout, decorations),
    [layout, decorations],
  );
  const navGridRef = useRef(navGrid);
  navGridRef.current = navGrid;

  const checkoutCenters = useMemo(() => {
    const map = new Map<string, readonly [number, number, number]>();
    for (const z of layout.zones) {
      if (z.zoneType !== 'CHECKOUT') continue;
      const poly = z.polygonM ?? [];
      if (poly.length === 0) continue;
      const xs = poly.map((p) => p[0]);
      const zs = poly.map((p) => p[1]);
      map.set(z.zoneId, [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2, Math.max(...zs)]);
    }
    return map;
  }, [layout]);

  const drawInstances = (recolor: boolean): void => {
    const boxMesh = boxes.current;
    const roundMesh = rounds.current;
    const limbMesh = limbs.current;
    const metalMesh = cartMetal.current;
    const shadowMesh = shadows.current;
    if (!boxMesh || !roundMesh || !limbMesh || !metalMesh || !shadowMesh) return;

    let boxCount = 0;
    let roundCount = 0;
    let limbCount = 0;
    let metalCount = 0;
    let shadowCount = 0;

    const holiday = isHolidayRef.current;
    const poses = activeListRef.current;
    const poseLen = Math.min(poses.length, MAX_RENDER_SHOPPERS);

    // 1. 渲染实时在场顾客（零闭包、零分配、固定动作姿态求解器驱动）
    for (let idx = 0; idx < poseLen; idx += 1) {
      const pose = poses[idx]!;
      if (pose.presence <= 0.04) continue;

      const seed = pose.variantSeed < 0 ? -pose.variantSeed : pose.variantSeed;
      const scaleFade = 0.72 + 0.28 * pose.presence;
      const height = (1.03 + (seed % 7) * 0.032) * scaleFade;
      const breadth = (1.02 + (seed % 4) * 0.036) * scaleFade;
      const px = pose.x;
      const pz = pose.z;
      const c = Math.cos(pose.yaw);
      const s = Math.sin(pose.yaw);
      const headYaw = pose.yaw + pose.headYawOffset;
      const hc = Math.cos(headYaw);
      const hs = Math.sin(headYaw);
      _turn.setFromAxisAngle(_up, pose.yaw);

      const shirt = SHIRT_COLORS[seed % SHIRT_COLORS.length]!;
      const hasOuterLayer = seed % 3 === 0;
      const jacket = JACKET_COLORS[seed % JACKET_COLORS.length]!;
      const torsoColor = hasOuterLayer ? jacket : shirt;
      const pants = TROUSER_COLORS[seed % TROUSER_COLORS.length]!;
      const skin = SKIN_COLORS[seed % SKIN_COLORS.length]!;
      const hair = HAIR_COLORS[seed % HAIR_COLORS.length]!;
      const shoeColor = (seed & 1) === 0 ? SHOE_DARK : SHOE_BROWN;

      const rig = solveShopperPose(pose, _shopperRig);
      const bob = rig.bobY;
      const sway = rig.swayX;
      const lean = rig.torsoLeanZ;

      const pushingCart = pose.propKind === 'cart' && !pose.leaving;
      const carryingBasket = pose.propKind === 'basket' && !pose.leaving;
      const carryingExitBags = pose.propKind === 'bag' || pose.leaving;

      // 柔和脚下接触阴影
      if (shadowCount < SHADOW_CAPACITY) {
        writeShadowInstance(shadowMesh, shadowCount, px, pz, 0.35 * breadth, 0.35 * breadth);
        shadowCount += 1;
      }
      if (pushingCart && shadowCount < SHADOW_CAPACITY) {
        writeShadowInstance(
          shadowMesh,
          shadowCount,
          px + s * 0.48 * breadth,
          pz + c * 0.48 * breadth,
          0.31 * breadth,
          0.38 * breadth,
        );
        shadowCount += 1;
      }

      // 圆润倒角躯干 + 领口 + 腰带 + 骨盆 + 外套/背包层次
      if (boxCount + 4 <= BOX_CAPACITY) {
        // 上身躯干（略带前倾 lean 与微晃 sway）
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, sway, 1.14 + bob, lean * 0.45, 0.34, 0.44, 0.215, torsoColor, recolor);
        boxCount += 1;
        // 精致领口点缀
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, sway, 1.35 + bob, lean * 0.55 + 0.01, 0.17, 0.055, 0.16, hasOuterLayer ? shirt : COLLAR_LIGHT, recolor);
        boxCount += 1;
        // 腰带/裤腰收束线
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, sway * 0.7, 0.925 + bob, lean * 0.2, 0.305, 0.048, 0.205, BELT_COLOR, recolor);
        boxCount += 1;
        // 骨盆/裤臀段
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, sway * 0.6, 0.855 + bob, 0, 0.295, 0.135, 0.205, pants, recolor);
        boxCount += 1;
      }
      if (hasOuterLayer && boxCount < BOX_CAPACITY) {
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, sway, 1.17 + bob, lean * 0.5 + 0.095, 0.13, 0.35, 0.045, shirt, recolor);
        boxCount += 1;
      }
      if (seed % 5 === 2 && !pushingCart && boxCount < BOX_CAPACITY) {
        writeYawInstance(
          boxMesh,
          boxCount,
          px,
          pz,
          c,
          s,
          height,
          breadth,
          sway,
          1.15 + bob,
          lean * 0.35 - 0.15,
          0.235,
          0.31,
          0.11,
          (seed & 1) === 0 ? BACKPACK_SLATE : BACKPACK_TAN,
          recolor,
        );
        boxCount += 1;
      }

      // 颈部与高面数圆润头部 + 五官 + 5 款发型/鸭舌帽
      if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, sway, 1.36 + bob, lean * 0.55, sway, 1.435 + bob, lean * 0.6, 0.058, skin, recolor)) {
        limbCount += 1;
      }
      if (roundCount + 6 <= ROUND_CAPACITY) {
        const headZ = lean * 0.65;
        writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.515 + bob, headZ + 0.015, 0.25, 0.285, 0.242, skin, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway - 0.043, 1.538 + bob, headZ + 0.125, 0.017, 0.017, 0.012, EYE_COLOR, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway + 0.043, 1.538 + bob, headZ + 0.125, 0.017, 0.017, 0.012, EYE_COLOR, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.495 + bob, headZ + 0.135, 0.032, 0.04, 0.03, skin, recolor);
        roundCount += 1;

        const hairStyle = seed % 5;
        if (hairStyle === 4) {
          // 休闲棒球帽（帽冠 + 帽檐）
          const capCol = CAP_COLORS[seed % CAP_COLORS.length]!;
          writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.605 + bob, headZ - 0.005, 0.278, 0.165, 0.268, capCol, recolor);
          roundCount += 1;
          writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.568 + bob, headZ + 0.115, 0.205, 0.042, 0.165, capCol, recolor);
          roundCount += 1;
        } else {
          writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.605 + bob, headZ - 0.012, 0.274, 0.168 + (seed % 3) * 0.012, 0.262, hair, recolor);
          roundCount += 1;
          if (hairStyle === 1) {
            // 低马尾
            writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.485 + bob, headZ - 0.132, 0.095, 0.215, 0.105, hair, recolor);
          } else if (hairStyle === 2) {
            // 高丸子头
            writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.682 + bob, headZ - 0.088, 0.112, 0.108, 0.112, hair, recolor);
          } else if (hairStyle === 3) {
            // 齐肩短发/波波头
            writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.495 + bob, headZ - 0.085, 0.255, 0.165, 0.145, hair, recolor);
          } else {
            // 利落短发
            writeYawInstance(roundMesh, roundCount, px, pz, hc, hs, height, breadth, sway, 1.50 + bob, headZ - 0.112, 0.16, 0.125, 0.075, hair, recolor);
          }
          roundCount += 1;
        }
      }

      // 左右四肢（含平滑肩帽球、肘关节球、膝关节球、手掌与运动鞋双色底）
      for (let side = -1; side <= 1; side += 2) {
        const limb = side < 0 ? rig.left : rig.right;

        // 腿部上下段 + 膝盖圆球
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.hipX, limb.hipY, limb.hipZ, limb.kneeX, limb.kneeY, limb.kneeZ, 0.064, pants, recolor)) {
          limbCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.kneeX, limb.kneeY, limb.kneeZ, limb.ankleX, limb.ankleY, limb.ankleZ, 0.049, pants, recolor)) {
          limbCount += 1;
        }
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.kneeX, limb.kneeY, limb.kneeZ, 0.116, 0.116, 0.116, pants, recolor);
          roundCount += 1;
        }
        // 鞋面 + 浅色防滑鞋底
        if (boxCount + 2 <= BOX_CAPACITY) {
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, limb.ankleX, 0.064 + limb.footLift, limb.ankleZ + 0.036, 0.118, 0.085, 0.215, shoeColor, recolor);
          boxCount += 1;
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, limb.ankleX, 0.02 + limb.footLift, limb.ankleZ + 0.038, 0.124, 0.032, 0.224, SHOE_SOLE, recolor);
          boxCount += 1;
        }

        // 圆润肩帽 + 上臂 + 肘关节圆球 + 前臂 + 手掌
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.shoulderX * 0.94, limb.shoulderY, limb.shoulderZ, 0.135, 0.135, 0.135, torsoColor, recolor);
          roundCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.shoulderX, limb.shoulderY, limb.shoulderZ, limb.elbowX, limb.elbowY, limb.elbowZ, 0.058, torsoColor, recolor)) {
          limbCount += 1;
        }
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.elbowX, limb.elbowY, limb.elbowZ, 0.095, 0.095, 0.095, torsoColor, recolor);
          roundCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.elbowX, limb.elbowY, limb.elbowZ, limb.handX, limb.handY, limb.handZ, 0.042, skin, recolor)) {
          limbCount += 1;
        }
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.handX, limb.handY, limb.handZ, 0.082, 0.092, 0.082, skin, recolor);
          roundCount += 1;
        }
      }

      // 购物器具：拉丝金属购物车 / 购物篮 / 离店环保袋
      if (pushingCart) {
        const cartZ = 0.50;
        // 绿色防滑推手横杆（使用 boxMesh 哑光护套）
        if (boxCount < BOX_CAPACITY) {
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0, rig.cartHandleY, CART_HANDLE_Z, 0.39, 0.036, 0.036, CART_HANDLE_COLOR, recolor);
          boxCount += 1;
        }
        // 拉丝铬金属车篮、侧栏、前档、底盘与立柱（独立高光金属 InstancedMesh）
        if (metalCount + 7 <= METAL_CAPACITY) {
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, 0, 0.56, cartZ, 0.365, 0.028, 0.43, CART_CHROME_DARK, recolor);
          metalCount += 1;
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, 0, 0.87, cartZ, 0.40, 0.032, 0.46, CART_CHROME, recolor);
          metalCount += 1;
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, -0.188, 0.715, cartZ, 0.022, 0.285, 0.43, CART_CHROME, recolor);
          metalCount += 1;
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, 0.188, 0.715, cartZ, 0.022, 0.285, 0.43, CART_CHROME, recolor);
          metalCount += 1;
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, 0, 0.715, cartZ + 0.215, 0.38, 0.285, 0.022, CART_CHROME, recolor);
          metalCount += 1;
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, 0, 0.185, cartZ - 0.01, 0.33, 0.026, 0.39, CART_CHROME_DARK, recolor);
          metalCount += 1;
          writeYawInstance(metalMesh, metalCount, px, pz, c, s, height, breadth, 0, 0.38, 0.31, 0.34, 0.024, 0.024, CART_CHROME_DARK, recolor);
          metalCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, -0.175, 0.55, 0.305, -0.175, rig.cartHandleY, CART_HANDLE_Z, 0.015, CART_CHROME, recolor)) {
          limbCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, 0.175, 0.55, 0.305, 0.175, rig.cartHandleY, CART_HANDLE_Z, 0.015, CART_CHROME, recolor)) {
          limbCount += 1;
        }
        if (roundCount + 4 <= ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, -0.158, 0.058, 0.335, 0.094, 0.094, 0.094, CART_WHEEL_COLOR, recolor);
          roundCount += 1;
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0.158, 0.058, 0.335, 0.094, 0.094, 0.094, CART_WHEEL_COLOR, recolor);
          roundCount += 1;
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, -0.158, 0.058, 0.66, 0.094, 0.094, 0.094, CART_WHEEL_COLOR, recolor);
          roundCount += 1;
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0.158, 0.058, 0.66, 0.094, 0.094, 0.094, CART_WHEEL_COLOR, recolor);
          roundCount += 1;
        }

        if (pose.hasBasket || pose.phase === 'QUEUED' || pose.phase === 'IN_SERVICE' || holiday) {
          const c1 = CART_GROCERY_COLORS[seed % CART_GROCERY_COLORS.length]!;
          const c2 = CART_GROCERY_COLORS[(seed + 2) % CART_GROCERY_COLORS.length]!;
          const c3 = CART_GROCERY_COLORS[(seed + 4) % CART_GROCERY_COLORS.length]!;
          if (boxCount + 3 <= BOX_CAPACITY) {
            writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, -0.07, 0.67, cartZ - 0.06, 0.14, 0.175, 0.14, c1, recolor);
            boxCount += 1;
            writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0.08, 0.69, cartZ + 0.05, 0.13, 0.21, 0.13, c2, recolor);
            boxCount += 1;
            if (holiday || pose.hasBasket) {
              writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0.04, 0.725, cartZ - 0.09, 0.125, 0.185, 0.125, CART_PACK_CREAM, recolor);
              boxCount += 1;
            }
          }
          if (roundCount < ROUND_CAPACITY) {
            writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, -0.03, 0.70, cartZ + 0.10, 0.145, 0.135, 0.145, c3, recolor);
            roundCount += 1;
          }
        }
      } else if (carryingBasket) {
        const isGreen = (seed & 1) === 0;
        const basketColor = isGreen ? BASKET_GREEN : BASKET_TAN;
        const rimColor = isGreen ? BASKET_GREEN_RIM : BASKET_TAN_RIM;
        const bx = rig.right.handX + 0.025;
        const bz = rig.right.handZ;
        if (boxCount + 4 <= BOX_CAPACITY) {
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, bx, rig.right.handY - 0.225, bz, 0.18, 0.22, 0.245, basketColor, recolor);
          boxCount += 1;
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, bx, rig.right.handY - 0.11, bz, 0.195, 0.034, 0.26, rimColor, recolor);
          boxCount += 1;
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, bx - 0.01, rig.right.handY - 0.03, bz, 0.018, 0.13, 0.018, rimColor, recolor);
          boxCount += 1;
          if (pose.hasBasket) {
            writeYawInstance(
              boxMesh,
              boxCount,
              px,
              pz,
              c,
              s,
              height,
              breadth,
              bx,
              rig.right.handY - 0.095,
              bz - 0.02,
              0.125,
              0.095,
              0.115,
              CART_GROCERY_COLORS[seed % CART_GROCERY_COLORS.length]!,
              recolor,
            );
            boxCount += 1;
          }
        }
      } else if (carryingExitBags) {
        const twoBags = (seed & 1) === 0;
        const startSide = twoBags ? -1 : 1;
        for (let bSide = startSide; bSide <= 1; bSide += 2) {
          const handLimb = bSide < 0 ? rig.left : rig.right;
          const bx = handLimb.handX + bSide * 0.02;
          const bz = handLimb.handZ;
          if (boxCount + 3 <= BOX_CAPACITY) {
            writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, bx, handLimb.handY - 0.25, bz, 0.155, 0.285, 0.215, BAG_GREEN, recolor);
            boxCount += 1;
            writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, bx, handLimb.handY - 0.10, bz, 0.165, 0.032, 0.225, BAG_GREEN_RIM, recolor);
            boxCount += 1;
            writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, bx, handLimb.handY - 0.03, bz, 0.095, 0.105, 0.02, BAG_GREEN, recolor);
            boxCount += 1;
          }
        }
      }
    }

    // 2. 渲染与实时开台数（openLanes）严格联动的在岗收银员（固定扫码/值守姿态）
    const cashiers = cashiersRef.current;
    const cashierLen = Math.min(cashiers.length, MAX_RENDER_CASHIERS);
    const elapsed = elapsedRef.current;
    for (let idx = 0; idx < cashierLen; idx += 1) {
      const staff = cashiers[idx]!;
      const seed = staff.variantSeed < 0 ? -staff.variantSeed : staff.variantSeed;
      const height = 0.99 + (seed % 3) * 0.025;
      const breadth = 0.95;
      const px = staff.x;
      const pz = staff.z;
      const c = Math.cos(staff.yaw);
      const s = Math.sin(staff.yaw);
      _turn.setFromAxisAngle(_up, staff.yaw);

      const skin = SKIN_COLORS[seed % SKIN_COLORS.length]!;
      const hair = HAIR_COLORS[seed % HAIR_COLORS.length]!;
      const rig = solveCashierPose(staff.serving, elapsed, idx, _cashierRig);
      const bob = rig.bobY;

      if (shadowCount < SHADOW_CAPACITY) {
        writeShadowInstance(shadowMesh, shadowCount, px, pz, 0.35, 0.35);
        shadowCount += 1;
      }

      if (boxCount + 4 <= BOX_CAPACITY) {
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0, 1.13 + bob, 0, 0.35, 0.45, 0.22, CASHIER_APRON, recolor);
        boxCount += 1;
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0, 1.32 + bob, 0, 0.355, 0.11, 0.225, CASHIER_SHIRT, recolor);
        boxCount += 1;
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0, 0.925 + bob, 0, 0.305, 0.045, 0.21, BELT_COLOR, recolor);
        boxCount += 1;
        writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, 0, 0.855 + bob, 0, 0.295, 0.135, 0.21, CASHIER_PANTS, recolor);
        boxCount += 1;
      }
      if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, 0, 1.36 + bob, 0, 0, 1.435 + bob, 0, 0.06, skin, recolor)) {
        limbCount += 1;
      }
      if (roundCount + 6 <= ROUND_CAPACITY) {
        writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0, 1.515 + bob, 0.015, 0.255, 0.29, 0.245, skin, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, -0.043, 1.538 + bob, 0.125, 0.017, 0.017, 0.012, EYE_COLOR, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0.043, 1.538 + bob, 0.125, 0.017, 0.017, 0.012, EYE_COLOR, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0, 1.495 + bob, 0.135, 0.034, 0.042, 0.032, skin, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0, 1.608 + bob, -0.012, 0.278, 0.175, 0.265, hair, recolor);
        roundCount += 1;
        writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, 0, 1.495 + bob, -0.118, 0.15, 0.115, 0.07, hair, recolor);
        roundCount += 1;
      }

      for (let side = -1; side <= 1; side += 2) {
        const limb = side < 0 ? rig.left : rig.right;
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.hipX, limb.hipY, limb.hipZ, limb.kneeX, limb.kneeY, limb.kneeZ, 0.065, CASHIER_PANTS, recolor)) {
          limbCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.kneeX, limb.kneeY, limb.kneeZ, limb.ankleX, limb.ankleY, limb.ankleZ, 0.05, CASHIER_PANTS, recolor)) {
          limbCount += 1;
        }
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.kneeX, limb.kneeY, limb.kneeZ, 0.118, 0.118, 0.118, CASHIER_PANTS, recolor);
          roundCount += 1;
        }
        if (boxCount < BOX_CAPACITY) {
          writeYawInstance(boxMesh, boxCount, px, pz, c, s, height, breadth, limb.ankleX, 0.055, 0.035, 0.125, 0.105, 0.22, CASHIER_SHOE, recolor);
          boxCount += 1;
        }

        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.shoulderX * 0.94, limb.shoulderY, limb.shoulderZ, 0.132, 0.132, 0.132, CASHIER_SHIRT, recolor);
          roundCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.shoulderX, limb.shoulderY, limb.shoulderZ, limb.elbowX, limb.elbowY, limb.elbowZ, 0.06, CASHIER_SHIRT, recolor)) {
          limbCount += 1;
        }
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.elbowX, limb.elbowY, limb.elbowZ, 0.094, 0.094, 0.094, CASHIER_SHIRT, recolor);
          roundCount += 1;
        }
        if (limbCount < LIMB_CAPACITY && writeBoneInstance(limbMesh, limbCount, px, pz, c, s, height, breadth, limb.elbowX, limb.elbowY, limb.elbowZ, limb.handX, limb.handY, limb.handZ, 0.042, skin, recolor)) {
          limbCount += 1;
        }
        if (roundCount < ROUND_CAPACITY) {
          writeYawInstance(roundMesh, roundCount, px, pz, c, s, height, breadth, limb.handX, limb.handY, limb.handZ, 0.082, 0.092, 0.082, skin, recolor);
          roundCount += 1;
        }
      }
    }

    boxMesh.count = boxCount;
    boxMesh.instanceMatrix.needsUpdate = true;
    if (recolor && boxMesh.instanceColor) boxMesh.instanceColor.needsUpdate = true;

    roundMesh.count = roundCount;
    roundMesh.instanceMatrix.needsUpdate = true;
    if (recolor && roundMesh.instanceColor) roundMesh.instanceColor.needsUpdate = true;

    limbMesh.count = limbCount;
    limbMesh.instanceMatrix.needsUpdate = true;
    if (recolor && limbMesh.instanceColor) limbMesh.instanceColor.needsUpdate = true;

    metalMesh.count = metalCount;
    metalMesh.instanceMatrix.needsUpdate = true;
    if (recolor && metalMesh.instanceColor) metalMesh.instanceColor.needsUpdate = true;

    shadowMesh.count = shadowCount;
    shadowMesh.instanceMatrix.needsUpdate = true;
  };

  useLayoutEffect(() => {
    trackedRef.current = syncTrackedShoppers(
      trackedRef.current,
      samples,
      layout,
      obstacles,
      MAX_RENDER_SHOPPERS,
      paused,
      { navGrid, isHoliday, decorations },
    );
    const list = activeListRef.current;
    list.length = 0;
    for (const sh of trackedRef.current.values()) {
      list.push(sh);
    }
    // 同步后立即执行 2 轮静态防重叠分离，确保首帧与暂停态也不出现人物重合穿模
    applyShopperSeparation(list, obstacles, 0.05, isHoliday ? 0.68 : 0.80, 2);
    cashiersRef.current = buildCheckoutCashierPoses(checkouts, samples, layout);

    for (const mesh of [boxes.current, rounds.current, limbs.current, cartMetal.current, shadows.current]) {
      mesh?.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    drawInstances(true);
    lastCrowdEmitRef.current = elapsedRef.current;
    emitLiveCrowd();
    invalidate();
  }, [samples, checkouts, layout, obstacles, navGrid, isHoliday, decorations, paused, invalidate]);

  useFrame((_, delta) => {
    if (paused || document.hidden) return;
    const list = activeListRef.current;
    if (list.length === 0 && cashiersRef.current.length === 0) return;

    // 限制单帧步长上限（50ms），避免后台切回或长帧造成人物瞬跳
    const dt = Math.min(delta, 0.05);
    elapsedRef.current += dt;
    const speed = simSpeedRef.current;
    const grid = navGridRef.current;
    const obs = obstaclesRef.current;
    // 每帧最多 2 次首圈 A* 寻路，首圈缓存后永久零 A* 循环，确保丝滑无卡顿
    const budget = planBudgetRef.current;
    budget.remaining = 2;

    for (let i = 0; i < list.length; i += 1) {
      stepTrackedShopper(list[i]!, dt, speed, grid, obs, budget);
    }
    applyShopperSeparation(list, obs, dt, isHolidayRef.current ? 0.68 : 0.80, 1);
    drawInstances(false);
    // 每 ~0.55 秒同步一次真实在场人群簇位置（2Hz 节流，零 60Hz setState）
    if (elapsedRef.current - lastCrowdEmitRef.current >= 0.55) {
      lastCrowdEmitRef.current = elapsedRef.current;
      emitLiveCrowd();
    }
  });

  return (
    <group name="runtime-live-customers">
      <instancedMesh ref={boxes} args={[roundedBoxGeo, undefined, BOX_CAPACITY]} frustumCulled={false} receiveShadow>
        <meshStandardMaterial roughness={0.74} metalness={0.04} envMapIntensity={0.85} />
      </instancedMesh>
      <instancedMesh ref={rounds} args={[undefined, undefined, ROUND_CAPACITY]} frustumCulled={false} receiveShadow>
        <sphereGeometry args={[0.5, 12, 8]} />
        <meshStandardMaterial roughness={0.62} metalness={0.04} envMapIntensity={0.9} />
      </instancedMesh>
      <instancedMesh ref={limbs} args={[undefined, undefined, LIMB_CAPACITY]} frustumCulled={false} receiveShadow>
        <cylinderGeometry args={[0.9, 1.0, 1, 10]} />
        <meshStandardMaterial roughness={0.72} metalness={0.04} envMapIntensity={0.85} />
      </instancedMesh>
      <instancedMesh ref={cartMetal} args={[cartMetalGeo, undefined, METAL_CAPACITY]} frustumCulled={false} receiveShadow>
        <meshStandardMaterial roughness={0.22} metalness={0.78} envMapIntensity={1.38} />
      </instancedMesh>
      <instancedMesh ref={shadows} args={[undefined, undefined, SHADOW_CAPACITY]} frustumCulled={false}>
        <circleGeometry args={[1, 12]} />
        <meshBasicMaterial color="#1b2621" transparent opacity={0.32} depthWrite={false} />
      </instancedMesh>
      {!hideOverflowBadges && checkouts
        .filter((c) => c.feedOnline && c.overflowCount > 0)
        .map((c) => {
          const center = checkoutCenters.get(c.zoneId);
          if (!center) return null;
          return (
            <SceneHtml key={`overflow-${c.zoneId}`} position={[center[0], 4.35, center[2] + 1.4]} center zIndexRange={[12, 0]}>
              <div className="runtime-overflow-badge" style={{ pointerEvents: 'none' }}>
                队尾 +{c.overflowCount} 人（共 {c.queueLength ?? 0} 人）
              </div>
            </SceneHtml>
          );
        })}
    </group>
  );
});
