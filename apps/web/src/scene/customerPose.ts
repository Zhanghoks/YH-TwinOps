import type { ShopperActivity, ShopperPropKind } from './runtimeCustomerMotion';

/**
 * 3D 顾客与收银员固定动作姿态求解器（纯函数、零每帧堆分配）：
 * - 严格定义 6 套可清晰辨识的固定动作姿态：
 *   1. walking      自然摆臂步态 / 推购物车双手锁把步态 / 提篮步态
 *   2. browsing     货架前驻足端详、放松重心与左右环顾
 *   3. picking      清晰前倾伸右手向货架取物并收回篮/车（推车时左手稳扶推把）
 *   4. queuing      收银队列整齐等待姿态（轻微重心微晃、双手自然持物或扶车）
 *   5. checking_out 收银台前放货/扫码/支付节律手势（与收银员扫码动作呼应）
 *   6. exiting      结账后拎环保购物袋轻快离店步态
 */

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface LimbPose {
  hipX: number;
  hipY: number;
  hipZ: number;
  kneeX: number;
  kneeY: number;
  kneeZ: number;
  ankleX: number;
  ankleY: number;
  ankleZ: number;
  footLift: number;
  shoulderX: number;
  shoulderY: number;
  shoulderZ: number;
  elbowX: number;
  elbowY: number;
  elbowZ: number;
  handX: number;
  handY: number;
  handZ: number;
}

export interface ShopperPoseRig {
  bobY: number;
  swayX: number;
  torsoLeanZ: number;
  left: LimbPose;
  right: LimbPose;
  /** 购物车推手理想挂点（供渲染校验双手贴合度） */
  cartHandleY: number;
  cartHandleZ: number;
}

export interface ShopperPoseInput {
  activity: ShopperActivity;
  propKind: ShopperPropKind;
  leaving: boolean;
  isMoving: boolean;
  stridePhase: number;
  gaitAmplitude: number;
  idlePhase: number;
  pickProgress: number;
  variantSeed: number;
}

export interface CashierPoseRig {
  bobY: number;
  left: LimbPose;
  right: LimbPose;
}

export const CART_HANDLE_HALF_WIDTH = 0.175;
export const CART_HANDLE_BASE_Y = 0.99;
export const CART_HANDLE_Z = 0.275;

function createEmptyLimb(): LimbPose {
  return {
    hipX: 0,
    hipY: 0,
    hipZ: 0,
    kneeX: 0,
    kneeY: 0,
    kneeZ: 0,
    ankleX: 0,
    ankleY: 0,
    ankleZ: 0,
    footLift: 0,
    shoulderX: 0,
    shoulderY: 0,
    shoulderZ: 0,
    elbowX: 0,
    elbowY: 0,
    elbowZ: 0,
    handX: 0,
    handY: 0,
    handZ: 0,
  };
}

export function createShopperPoseRig(): ShopperPoseRig {
  return {
    bobY: 0,
    swayX: 0,
    torsoLeanZ: 0,
    left: createEmptyLimb(),
    right: createEmptyLimb(),
    cartHandleY: CART_HANDLE_BASE_Y,
    cartHandleZ: CART_HANDLE_Z,
  };
}

export function createCashierPoseRig(): CashierPoseRig {
  return {
    bobY: 0,
    left: createEmptyLimb(),
    right: createEmptyLimb(),
  };
}

/**
 * 计算单个顾客在当前固定动作状态下的完整四肢关节局部坐标（写入 out，零分配）。
 */
export function solveShopperPose(input: ShopperPoseInput, out: ShopperPoseRig): ShopperPoseRig {
  const {
    activity,
    propKind,
    leaving,
    isMoving,
    stridePhase,
    gaitAmplitude,
    idlePhase,
    pickProgress,
    variantSeed,
  } = input;

  const seed = variantSeed < 0 ? -variantSeed : variantSeed;
  const clampedAmp = Math.max(0, Math.min(1, Number.isFinite(gaitAmplitude) ? gaitAmplitude : 0));
  const clampedPick = Math.max(0, Math.min(1, Number.isFinite(pickProgress) ? pickProgress : 0));

  const pushingCart = propKind === 'cart' && !leaving;
  const carryingBasket = propKind === 'basket' && !leaving;
  const carryingExitBags = propKind === 'bag' || leaving;
  const twoBags = (seed & 1) === 0;

  const gaitScale = activity === 'exiting' ? 1.12 : 1.0;
  const gait = Math.sin(stridePhase) * clampedAmp * gaitScale;
  const idleBreath = isMoving ? 0 : Math.sin(idlePhase * 1.1) * 0.0045;
  const walkBob = isMoving ? 0.011 * Math.abs(gait) : 0;
  const bobY = walkBob + idleBreath;

  // 静止站立状态加入细腻重心微晃（排队/浏览更像真人而非木偶）
  const swayX =
    activity === 'queuing'
      ? Math.sin(idlePhase * 0.65) * 0.012
      : activity === 'browsing'
        ? Math.sin(idlePhase * 0.85) * 0.01
        : 0;

  // 躯干前倾量：取货时明显探身向货架，推车时自然前倾，结账时略微前倾放货
  const torsoLeanZ =
    activity === 'picking'
      ? 0.045 * clampedPick
      : activity === 'checking_out'
        ? 0.028
        : pushingCart && isMoving
          ? 0.024
          : 0;

  out.bobY = bobY;
  out.swayX = swayX;
  out.torsoLeanZ = torsoLeanZ;
  out.cartHandleY = CART_HANDLE_BASE_Y + bobY * 0.3;
  out.cartHandleZ = CART_HANDLE_Z;

  // 结账台前两段式放货/扫码手势相位
  const checkoutWave = activity === 'checking_out' ? Math.sin(idlePhase * 2.15) : 0;

  for (let side = -1; side <= 1; side += 2) {
    const limb = side < 0 ? out.left : out.right;
    const step = gait * side;
    const footLift = isMoving && step > 0 ? 0.072 * Math.min(1.1, step) : 0;

    // 腿部：站立状态（浏览/排队/结账）脚距略微自然张开，步行状态平滑屈膝抬脚
    const stanceSpread = isMoving ? 0.088 : activity === 'queuing' || activity === 'browsing' ? 0.095 : 0.09;
    const hipX = side * stanceSpread + swayX * 0.55;
    const hipY = 0.86 + bobY;
    const hipZ = 0;

    // 取货时左脚微迈半步保持平衡
    const pickFootZ = activity === 'picking' && side === -1 ? 0.045 * clampedPick : 0;
    const kneeX = hipX;
    const kneeY = 0.46 + footLift * 0.36;
    const kneeZ = 0.052 + step * 0.082 + pickFootZ * 0.6;

    const ankleX = hipX;
    const ankleY = 0.115 + footLift;
    const ankleZ = step * 0.185 + pickFootZ;

    limb.hipX = hipX;
    limb.hipY = hipY;
    limb.hipZ = hipZ;
    limb.kneeX = kneeX;
    limb.kneeY = kneeY;
    limb.kneeZ = kneeZ;
    limb.ankleX = ankleX;
    limb.ankleY = ankleY;
    limb.ankleZ = ankleZ;
    limb.footLift = footLift;

    // 手臂：依据 6 套固定动作清晰区分姿态
    const shoulderX = side * 0.198 + swayX;
    const shoulderY = 1.29 + bobY;
    const shoulderZ = torsoLeanZ * 0.55;

    let elbowX: number;
    let elbowY: number;
    let elbowZ: number;
    let handX: number;
    let handY: number;
    let handZ: number;

    if (activity === 'picking' && side === 1 && clampedPick > 0.04) {
      // 固定动作 [picking]：右手清晰前伸抬升至货架高度取物，推车时左手仍稳扶车把
      elbowX = 0.215 + swayX;
      elbowY = 1.11 + bobY + clampedPick * 0.13;
      elbowZ = 0.14 + clampedPick * 0.16;
      handX = 0.155 + swayX;
      handY = 1.03 + bobY + clampedPick * 0.34;
      handZ = 0.21 + clampedPick * 0.29;
    } else if (pushingCart) {
      // 推购物车状态（walking / browsing / queuing / checking_out）：双手精准锁在推手横杆
      if (activity === 'checking_out' && side === 1) {
        // 结账中推车顾客右手从车内取出商品放到传送带
        const reach = Math.max(0, checkoutWave);
        elbowX = 0.215;
        elbowY = 1.06 + bobY + reach * 0.06;
        elbowZ = 0.16 + reach * 0.08;
        handX = 0.14;
        handY = 0.99 + bobY + reach * 0.13;
        handZ = 0.28 + reach * 0.14;
      } else {
        elbowX = side * 0.202 + swayX * 0.4;
        elbowY = 1.065 + bobY * 0.7;
        elbowZ = 0.135 + torsoLeanZ * 0.4;
        handX = side * CART_HANDLE_HALF_WIDTH;
        handY = out.cartHandleY;
        handZ = CART_HANDLE_Z;
      }
    } else if (activity === 'checking_out') {
      // 固定动作 [checking_out]：非推车顾客面向收银传送带，双臂交替放货/扫码支付
      const sideWave = side === -1 ? Math.max(0, checkoutWave) : Math.max(0, -checkoutWave);
      elbowX = side * 0.22;
      elbowY = 1.06 + bobY + sideWave * 0.045;
      elbowZ = 0.14 + sideWave * 0.06;
      handX = side * 0.16;
      handY = 0.98 + bobY + sideWave * 0.11;
      handZ = 0.26 + sideWave * 0.12;
    } else if ((carryingBasket && side === 1) || (carryingExitBags && (side === 1 || (twoBags && side === -1)))) {
      // 固定动作 [exiting / 提篮]：稳稳拎住购物篮或环保袋，步行时带轻微自然摆动
      const carrySwing = isMoving ? -step * 0.045 : 0;
      elbowX = side * 0.228 + swayX;
      elbowY = 1.04 + bobY;
      elbowZ = 0.055 + carrySwing * 0.5;
      handX = side * 0.238 + swayX;
      handY = 0.835 + bobY;
      handZ = 0.085 + carrySwing;
    } else if (activity === 'browsing' && side === -1) {
      // 固定动作 [browsing]：空手一侧略微抬至胸腰前做端详/托思动作，静止姿态辨识度高
      const inspectShift = Math.sin(idlePhase * 0.9) * 0.025;
      elbowX = -0.225 + swayX;
      elbowY = 1.06 + bobY;
      elbowZ = 0.095;
      handX = -0.145 + swayX;
      handY = 1.04 + bobY + inspectShift;
      handZ = 0.175;
    } else if (activity === 'queuing') {
      // 固定动作 [queuing]：排队等候双臂自然微屈垂于身前
      elbowX = side * 0.225 + swayX;
      elbowY = 1.04 + bobY;
      elbowZ = 0.055;
      handX = side * 0.195 + swayX;
      handY = 0.87 + bobY;
      handZ = 0.105;
    } else {
      // 固定动作 [walking]：自然大幅度前后摆臂，与步幅严格反相
      elbowX = side * 0.226 + swayX;
      elbowY = 1.045 + bobY;
      elbowZ = -step * 0.105;
      handX = side * 0.228 + swayX;
      handY = 0.845 + bobY + Math.abs(step) * 0.02;
      handZ = -step * 0.175;
    }

    limb.shoulderX = shoulderX;
    limb.shoulderY = shoulderY;
    limb.shoulderZ = shoulderZ;
    limb.elbowX = elbowX;
    limb.elbowY = elbowY;
    limb.elbowZ = elbowZ;
    limb.handX = handX;
    limb.handY = handY;
    limb.handZ = handZ;
  }

  return out;
}

/**
 * 计算在岗收银员固定动作姿态（serving 扫码装袋 / idle 站立值守，零分配）。
 */
export function solveCashierPose(
  serving: boolean,
  elapsedSec: number,
  index: number,
  out: CashierPoseRig,
): CashierPoseRig {
  const scanWave = serving ? Math.sin(elapsedSec * 4.2 + index * 1.3) : 0;
  const bobY = Math.sin(elapsedSec * 1.8 + index) * 0.0035;
  out.bobY = bobY;

  for (let side = -1; side <= 1; side += 2) {
    const limb = side < 0 ? out.left : out.right;
    const hipX = side * 0.088;
    limb.hipX = hipX;
    limb.hipY = 0.86 + bobY;
    limb.hipZ = 0;
    limb.kneeX = hipX;
    limb.kneeY = 0.46;
    limb.kneeZ = 0.04;
    limb.ankleX = hipX;
    limb.ankleY = 0.115;
    limb.ankleZ = 0;
    limb.footLift = 0;

    const armForward = serving ? 0.21 + side * scanWave * 0.085 : 0.06;
    limb.shoulderX = side * 0.205;
    limb.shoulderY = 1.29 + bobY;
    limb.shoulderZ = 0;
    limb.elbowX = side * 0.228;
    limb.elbowY = 1.055 + bobY;
    limb.elbowZ = armForward * 0.58;
    limb.handX = side * (serving ? 0.145 : 0.185);
    limb.handY = serving ? 1.0 + bobY + Math.abs(scanWave) * 0.04 : 0.87 + bobY;
    limb.handZ = armForward;
  }

  return out;
}
