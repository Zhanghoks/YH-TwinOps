import { describe, expect, it } from 'vitest';
import {
  CART_HANDLE_HALF_WIDTH,
  CART_HANDLE_Z,
  createCashierPoseRig,
  createShopperPoseRig,
  solveCashierPose,
  solveShopperPose,
  type LimbPose,
} from './customerPose';

function assertFiniteLimb(limb: LimbPose): void {
  const vals = [
    limb.hipX, limb.hipY, limb.hipZ,
    limb.kneeX, limb.kneeY, limb.kneeZ,
    limb.ankleX, limb.ankleY, limb.ankleZ,
    limb.footLift,
    limb.shoulderX, limb.shoulderY, limb.shoulderZ,
    limb.elbowX, limb.elbowY, limb.elbowZ,
    limb.handX, limb.handY, limb.handZ,
  ];
  for (const v of vals) {
    expect(Number.isFinite(v)).toBe(true);
  }
}

describe('customerPose fixed actions', () => {
  it('walking produces alternating stride, foot lift, and opposite arm swing', () => {
    const rig = createShopperPoseRig();
    solveShopperPose(
      {
        activity: 'walking',
        propKind: 'none',
        leaving: false,
        isMoving: true,
        stridePhase: Math.PI / 2, // sin = +1
        gaitAmplitude: 1,
        idlePhase: 0,
        pickProgress: 0,
        variantSeed: 7,
      },
      rig,
    );
    assertFiniteLimb(rig.left);
    assertFiniteLimb(rig.right);
    // Right leg forward (side=+1 -> step=+1), left leg back (step=-1)
    expect(rig.right.ankleZ).toBeGreaterThan(0.12);
    expect(rig.left.ankleZ).toBeLessThan(-0.12);
    expect(rig.right.footLift).toBeGreaterThan(0.05);
    expect(rig.left.footLift).toBe(0);
    // Opposite arm swing: left hand forward while right leg is forward
    expect(rig.left.handZ).toBeGreaterThan(0.12);
    expect(rig.right.handZ).toBeLessThan(-0.12);
  });

  it('locks both hands precisely to the shopping cart handlebar while walking with a cart', () => {
    const rig = createShopperPoseRig();
    solveShopperPose(
      {
        activity: 'walking',
        propKind: 'cart',
        leaving: false,
        isMoving: true,
        stridePhase: 1.1,
        gaitAmplitude: 0.9,
        idlePhase: 0.5,
        pickProgress: 0,
        variantSeed: 2,
      },
      rig,
    );
    expect(rig.left.handX).toBeCloseTo(-CART_HANDLE_HALF_WIDTH, 4);
    expect(rig.right.handX).toBeCloseTo(CART_HANDLE_HALF_WIDTH, 4);
    expect(rig.left.handZ).toBeCloseTo(CART_HANDLE_Z, 4);
    expect(rig.right.handZ).toBeCloseTo(CART_HANDLE_Z, 4);
    expect(rig.left.handY).toBeCloseTo(rig.cartHandleY, 4);
    expect(rig.right.handY).toBeCloseTo(rig.cartHandleY, 4);
    expect(rig.torsoLeanZ).toBeGreaterThan(0.01);
  });

  it('picking raises and extends right hand toward shelf while left hand stays anchored on cart', () => {
    const rig = createShopperPoseRig();
    solveShopperPose(
      {
        activity: 'picking',
        propKind: 'cart',
        leaving: false,
        isMoving: false,
        stridePhase: 0,
        gaitAmplitude: 0,
        idlePhase: 1.2,
        pickProgress: 1,
        variantSeed: 4,
      },
      rig,
    );
    // Right hand reaches high & forward to shelf
    expect(rig.right.handY).toBeGreaterThan(1.3);
    expect(rig.right.handZ).toBeGreaterThan(0.45);
    // Left hand remains steady on cart handlebar
    expect(rig.left.handX).toBeCloseTo(-CART_HANDLE_HALF_WIDTH, 4);
    expect(rig.left.handZ).toBeCloseTo(CART_HANDLE_Z, 4);
    expect(rig.torsoLeanZ).toBeGreaterThan(0.03);
  });

  it('browsing, queuing, checking_out, and exiting produce distinct recognizable fixed poses', () => {
    const browsing = solveShopperPose(
      {
        activity: 'browsing',
        propKind: 'none',
        leaving: false,
        isMoving: false,
        stridePhase: 0,
        gaitAmplitude: 0,
        idlePhase: 1.0,
        pickProgress: 0,
        variantSeed: 9,
      },
      createShopperPoseRig(),
    );
    const queuing = solveShopperPose(
      {
        activity: 'queuing',
        propKind: 'none',
        leaving: false,
        isMoving: false,
        stridePhase: 0,
        gaitAmplitude: 0,
        idlePhase: 1.0,
        pickProgress: 0,
        variantSeed: 9,
      },
      createShopperPoseRig(),
    );
    const checkingOut = solveShopperPose(
      {
        activity: 'checking_out',
        propKind: 'none',
        leaving: false,
        isMoving: false,
        stridePhase: 0,
        gaitAmplitude: 0,
        idlePhase: 0.75, // sin(idlePhase*2.15) > 0
        pickProgress: 0,
        variantSeed: 9,
      },
      createShopperPoseRig(),
    );
    const exiting = solveShopperPose(
      {
        activity: 'exiting',
        propKind: 'bag',
        leaving: true,
        isMoving: true,
        stridePhase: Math.PI / 2,
        gaitAmplitude: 1,
        idlePhase: 1.0,
        pickProgress: 0,
        variantSeed: 8, // two bags
      },
      createShopperPoseRig(),
    );

    // Browsing raises left inspecting hand higher than queuing
    expect(browsing.left.handY).toBeGreaterThan(queuing.left.handY + 0.1);
    // Checking out reaches forward toward checkout belt
    expect(checkingOut.left.handZ).toBeGreaterThan(0.32);
    expect(checkingOut.torsoLeanZ).toBeGreaterThan(0.02);
    // Exiting keeps both arms holding bags at hip while walking briskly
    expect(Math.abs(exiting.right.handX)).toBeGreaterThan(0.22);
    expect(exiting.right.ankleZ).toBeGreaterThan(0.15);
  });

  it('cashier pose animates scanning wave when serving and stays upright when idle', () => {
    const servingRig = solveCashierPose(true, 0.35, 0, createCashierPoseRig());
    const idleRig = solveCashierPose(false, 0.35, 0, createCashierPoseRig());
    assertFiniteLimb(servingRig.left);
    assertFiniteLimb(servingRig.right);
    expect(servingRig.right.handZ).toBeGreaterThan(idleRig.right.handZ + 0.12);
    expect(servingRig.right.handY).toBeGreaterThan(idleRig.right.handY + 0.08);
  });
});
