import { describe, expect, it } from 'vitest';
import type { RenderShopperSample, RuntimeCheckoutView, StoreLayout } from '@yh/contracts';
import {
  applyShopperSeparation,
  assignShopperProp,
  buildBrowseStops,
  buildCheckoutCashierPoses,
  buildExpandedObstacles,
  buildReferenceArchObstacles,
  buildStoreNavGrid,
  computeZoneBox,
  findAislePath,
  isPointClear,
  isSegmentClear,
  resolveSafeShopperTarget,
  resolveStoreDoors,
  stepTrackedShopper,
  syncTrackedShoppers,
  walkSpeedForSimSpeed,
} from './runtimeCustomerMotion';
import { layout as baselineLayout } from '../data';
import { generatePlanningLayout } from './planningLayout';

const TEST_LAYOUT: StoreLayout = {
  storeId: 'test-store',
  name: '测试门店',
  synthetic: true,
  widthM: 60,
  depthM: 40,
  zones: [
    {
      zoneId: 'zone-grocery',
      name: '包装食品区',
      zoneType: 'GROCERY',
      polygonM: [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
      ],
    },
    {
      zoneId: 'zone-checkout',
      name: '北侧收银区',
      zoneType: 'CHECKOUT',
      polygonM: [
        [0, 22],
        [20, 22],
        [20, 30],
        [0, 30],
      ],
    },
  ],
  fixtures: [
    {
      fixtureId: 'F-SHELF-1',
      zoneId: 'zone-grocery',
      fixtureType: 'GONDOLA',
      assetId: 'gondola',
      x: 10,
      y: 0,
      z: 10,
      rotationY: 0,
      widthM: 4,
      depthM: 1.4,
      heightM: 2,
      fixed: false,
      categoryIds: ['grocery'],
    },
  ],
};

describe('runtimeCustomerMotion', () => {
  it('pushes SHOPPING targets out of fixtures and decorations into collision-free aisle space', () => {
    const decorations = [
      { x: 10, z: 12, widthM: 3, depthM: 1.2, rotationY: 0 },
    ];
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures, decorations);
    const zoneBox = computeZoneBox(TEST_LAYOUT.zones[0]!);

    const sample: RenderShopperSample = {
      visitId: 'v-101',
      zoneId: 'zone-grocery',
      phase: 'SHOPPING',
      x: 10,
      z: 10, // right inside F-SHELF-1
      yaw: 0,
      walking: true,
      hasBasket: true,
      variantSeed: 7,
    };

    const resolved = resolveSafeShopperTarget(sample, zoneBox, obstacles);
    expect(isPointClear(resolved.x, resolved.z, obstacles)).toBe(true);
    expect(resolved.x).toBeGreaterThanOrEqual(0);
    expect(resolved.x).toBeLessThanOrEqual(20);
    expect(resolved.z).toBeGreaterThanOrEqual(0);
    expect(resolved.z).toBeLessThanOrEqual(20);
  });

  it('preserves exact checkout FIFO coordinates for QUEUED and IN_SERVICE shoppers', () => {
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures);
    const zoneBox = computeZoneBox(TEST_LAYOUT.zones[1]!);

    const queued: RenderShopperSample = {
      visitId: 'v-q1',
      zoneId: 'zone-checkout',
      phase: 'QUEUED',
      x: 6.5,
      z: 25.1,
      yaw: Math.PI,
      walking: false,
      hasBasket: true,
      checkoutZoneId: 'zone-checkout',
      queueIndex: 0,
      variantSeed: 12,
    };

    const resolved = resolveSafeShopperTarget(queued, zoneBox, obstacles);
    expect(resolved).toEqual({ x: 6.5, z: 25.1, yaw: Math.PI });
  });

  it('faces actual movement heading while walking and stops stride when stationary', () => {
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures);
    const initial: RenderShopperSample = {
      visitId: 'v-walk',
      zoneId: 'zone-checkout',
      phase: 'QUEUED',
      x: 4,
      z: 26,
      yaw: Math.PI,
      walking: false,
      hasBasket: true,
      checkoutZoneId: 'zone-checkout',
      queueIndex: 2,
      variantSeed: 3,
    };

    const map0 = syncTrackedShoppers(new Map(), [initial], TEST_LAYOUT, obstacles, 120, true);
    const movedSample: RenderShopperSample = { ...initial, x: 9, z: 26, queueIndex: 0 };
    const map1 = syncTrackedShoppers(map0, [movedSample], TEST_LAYOUT, obstacles, 120, false);
    const shopper = map1.get('v-walk')!;

    // Walk toward +X (yaw should rotate toward +Math.PI/2)
    for (let i = 0; i < 12; i += 1) {
      stepTrackedShopper(shopper, 0.05, 60);
    }
    expect(shopper.x).toBeGreaterThan(4.5);
    expect(shopper.isMoving).toBe(true);
    expect(shopper.gaitAmplitude).toBeGreaterThan(0.5);
    expect(Math.abs(shopper.yaw - Math.PI / 2)).toBeLessThan(0.35);

    // Continue stepping until arrival -> stride decays cleanly back to 0 (no treadmill walking)
    for (let i = 0; i < 80; i += 1) {
      stepTrackedShopper(shopper, 0.05, 60);
    }
    expect(Math.abs(shopper.x - 9)).toBeLessThan(0.06);
    expect(shopper.gaitAmplitude).toBe(0);
    expect(shopper.isMoving).toBe(false);
  });

  it('scales walking speed monotonically with simulation playback speed', () => {
    expect(walkSpeedForSimSpeed(1)).toBeLessThan(walkSpeedForSimSpeed(60));
    expect(walkSpeedForSimSpeed(60)).toBeLessThan(walkSpeedForSimSpeed(120));
    expect(walkSpeedForSimSpeed(120)).toBeLessThan(walkSpeedForSimSpeed(360));
  });

  it('projects uniformed cashiers matching live openLanes and excludes offline feeds', () => {
    const checkouts: RuntimeCheckoutView[] = [
      {
        zoneId: 'zone-checkout',
        name: '北侧收银区',
        openLanes: 3,
        totalLanes: 6,
        inServiceCount: 1,
        queueLength: 4,
        avgCompletedWaitMin: 2.5,
        longestCurrentWaitMin: 4.0,
        estimatedWaitMin: 2.5,
        arrivalRatePerMin: 1.2,
        serviceRatePerLanePerMin: 0.5,
        qualifiedAvailableStaff: 2,
        assignedStaffIds: ['staff-1', 'staff-2', 'staff-3'],
        transactionsToday: 24,
        abandonedToday: 0,
        feedOnline: true,
        overflowCount: 0,
      },
    ];
    const samples: RenderShopperSample[] = [
      {
        visitId: 'v-svc',
        zoneId: 'zone-checkout',
        phase: 'IN_SERVICE',
        x: 3.5,
        z: 23.2,
        yaw: 0,
        walking: false,
        hasBasket: true,
        checkoutZoneId: 'zone-checkout',
        laneIndex: 0,
        variantSeed: 5,
      },
    ];

    const cashiers = buildCheckoutCashierPoses(checkouts, samples, TEST_LAYOUT);
    expect(cashiers).toHaveLength(3);
    expect(cashiers[0]?.serving).toBe(true);
    expect(cashiers[1]?.serving).toBe(false);
    expect(cashiers[2]?.serving).toBe(false);

    const offlineCashiers = buildCheckoutCashierPoses(
      [{ ...checkouts[0]!, feedOnline: false }],
      samples,
      TEST_LAYOUT,
    );
    expect(offlineCashiers).toHaveLength(0);
  });

  it('findAislePath navigates around a blocking shelf without intersecting its footprint', () => {
    const navGrid = buildStoreNavGrid(TEST_LAYOUT);
    // Start north of F-SHELF-1 (x=10, z=6), goal south of F-SHELF-1 (x=10, z=14)
    const path = findAislePath(navGrid, 10, 6, 10, 14);
    expect(path.length).toBeGreaterThanOrEqual(2);
    let prevX = 10;
    let prevZ = 6;
    for (const wp of path) {
      expect(isSegmentClear(prevX, prevZ, wp.x, wp.z, navGrid.navObstacles)).toBe(true);
      prevX = wp.x;
      prevZ = wp.z;
    }
    const last = path[path.length - 1]!;
    expect(Math.hypot(last.x - 10, last.z - 14)).toBeLessThan(0.5);
  });

  it('buildBrowseStops places shoppers alongside shelves facing the fixture', () => {
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures);
    const zoneBox = computeZoneBox(TEST_LAYOUT.zones[0]!);
    const stops = buildBrowseStops('v-browse-1', 10, 8, zoneBox, TEST_LAYOUT.fixtures, obstacles);
    expect(stops.length).toBeGreaterThanOrEqual(2);
    for (const st of stops) {
      expect(isPointClear(st.x, st.z, obstacles)).toBe(true);
    }
    // Anchor at (10, 8) north of shelf at (10, 10) should face +Z (yaw ≈ 0)
    expect(Math.abs(stops[0]!.shelfYaw)).toBeLessThan(0.25);
  });

  it('assignShopperProp increases shopping cart ratio on holiday and assigns bags on exit', () => {
    expect(assignShopperProp(5, 'EXITING', false, false)).toBe('bag');
    let normalCarts = 0;
    let holidayCarts = 0;
    for (let seed = 0; seed < 100; seed += 1) {
      if (assignShopperProp(seed, 'SHOPPING', true, false) === 'cart') normalCarts += 1;
      if (assignShopperProp(seed, 'SHOPPING', true, true) === 'cart') holidayCarts += 1;
    }
    expect(holidayCarts).toBeGreaterThan(normalCarts);
  });

  it('transitions checked-out shoppers into graceful exit walk carrying bags instead of popping out', () => {
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures);
    const navGrid = buildStoreNavGrid(TEST_LAYOUT);
    const serviceSample: RenderShopperSample = {
      visitId: 'v-checkout-done',
      zoneId: 'zone-checkout',
      phase: 'IN_SERVICE',
      x: 8,
      z: 24,
      yaw: 0,
      walking: false,
      hasBasket: true,
      checkoutZoneId: 'zone-checkout',
      laneIndex: 0,
      variantSeed: 19,
    };
    const map0 = syncTrackedShoppers(new Map(), [serviceSample], TEST_LAYOUT, obstacles, 120, true, { navGrid });
    const map1 = syncTrackedShoppers(map0, [], TEST_LAYOUT, obstacles, 120, false, { navGrid });
    const leaving = map1.get('v-checkout-done');
    expect(leaving).toBeDefined();
    expect(leaving?.leaving).toBe(true);
    expect(leaving?.propKind).toBe('bag');
    expect(leaving?.waypoints.length).toBeGreaterThan(0);
  });

  it('distributes bulk scenario switches across departments instead of piling shoppers at the entrance', () => {
    const centeredLayout: StoreLayout = {
      ...TEST_LAYOUT,
      widthM: 130,
      depthM: 100,
      zones: [
        {
          zoneId: 'zone-far-east',
          name: '洗化百货',
          zoneType: 'HOUSEHOLD',
          polygonM: [[10, -10], [45, -10], [45, 25], [10, 25]],
        },
        {
          zoneId: 'zone-west',
          name: '果蔬',
          zoneType: 'PRODUCE',
          polygonM: [[-55, -10], [-20, -10], [-20, 25], [-55, 25]],
        },
      ],
      fixtures: [],
    };
    const archObstacles = buildReferenceArchObstacles(centeredLayout);
    expect(archObstacles.some((o) => Math.abs(o.x - -25) < 1 && Math.abs(o.z - 38.6) < 1)).toBe(true);
    const doors = resolveStoreDoors(centeredLayout);
    expect(doors.entrance.x).toBeCloseTo(-22.5, 1);

    const obstacles = buildExpandedObstacles(centeredLayout.fixtures, archObstacles);
    const navGrid = buildStoreNavGrid(centeredLayout);
    const prevSamples: RenderShopperSample[] = Array.from({ length: 8 }, (_, i) => ({
      visitId: `normal-${i}`,
      zoneId: 'zone-west',
      phase: 'SHOPPING',
      x: -40 + i,
      z: 5,
      yaw: 0,
      walking: false,
      hasBasket: true,
      variantSeed: 10 + i,
    }));
    const holidaySamples: RenderShopperSample[] = Array.from({ length: 10 }, (_, i) => ({
      visitId: `holiday-${i}`,
      zoneId: 'zone-far-east',
      phase: 'SHOPPING',
      x: 20 + i,
      z: 8,
      yaw: 0,
      walking: false,
      hasBasket: true,
      variantSeed: 100 + i,
    }));
    const map0 = syncTrackedShoppers(new Map(), prevSamples, centeredLayout, obstacles, 120, true, { navGrid });
    const map1 = syncTrackedShoppers(map0, holidaySamples, centeredLayout, obstacles, 120, false, { navGrid, isHoliday: true });
    for (const shopper of map1.values()) {
      expect(shopper.x).toBeGreaterThan(10);
      expect(shopper.presence).toBe(1);
    }
  });

  it('navigates narrow 1.65m parallel shelf aisles without clipping any shelf or corner', () => {
    const narrowLayout: StoreLayout = {
      ...TEST_LAYOUT,
      fixtures: [
        {
          fixtureId: 'S1',
          zoneId: 'zone-grocery',
          fixtureType: 'GONDOLA',
          assetId: 'gondola',
          x: 10,
          y: 0,
          z: 8,
          rotationY: 0,
          widthM: 8,
          depthM: 1.2,
          heightM: 2,
          fixed: false,
          categoryIds: ['grocery'],
        },
        {
          fixtureId: 'S2',
          zoneId: 'zone-grocery',
          fixtureType: 'GONDOLA',
          assetId: 'gondola',
          x: 10,
          y: 0,
          z: 10.85, // 2.85m pitch -> 1.65m clear aisle between S1 and S2
          rotationY: 0,
          widthM: 8,
          depthM: 1.2,
          heightM: 2,
          fixed: false,
          categoryIds: ['grocery'],
        },
      ],
    };
    const navGrid = buildStoreNavGrid(narrowLayout);
    // Walk from west end of the 1.65m aisle (x=4, z=9.42) to east end (x=16, z=9.42)
    const path = findAislePath(navGrid, 4, 9.42, 16, 9.42);
    expect(path.length).toBeGreaterThanOrEqual(1);
    let px = 4;
    let pz = 9.42;
    for (const wp of path) {
      expect(isSegmentClear(px, pz, wp.x, wp.z, navGrid.navObstacles)).toBe(true);
      px = wp.x;
      pz = wp.z;
    }
    expect(Math.hypot(px - 16, pz - 9.42)).toBeLessThan(0.6);
  });

  it('separates overlapping stationary browsing shoppers and enforces per-frame obstacle clearance', () => {
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures);
    const navGrid = buildStoreNavGrid(TEST_LAYOUT);
    const s1: RenderShopperSample = {
      visitId: 'v-dup-1',
      zoneId: 'zone-grocery',
      phase: 'SHOPPING',
      x: 5,
      z: 5,
      yaw: 0,
      walking: false,
      hasBasket: true,
      variantSeed: 2,
    };
    const s2: RenderShopperSample = { ...s1, visitId: 'v-dup-2', variantSeed: 3 };
    const tracked = syncTrackedShoppers(new Map(), [s1, s2], TEST_LAYOUT, obstacles, 120, true, { navGrid });
    const list = Array.from(tracked.values());
    // Force both stationary at the exact same spot
    list[0]!.x = 5;
    list[0]!.z = 5;
    list[0]!.waypoints = [];
    list[0]!.isMoving = false;
    list[1]!.x = 5;
    list[1]!.z = 5;
    list[1]!.waypoints = [];
    list[1]!.isMoving = false;

    for (let i = 0; i < 10; i += 1) {
      for (const sh of list) stepTrackedShopper(sh, 0.05, 30, navGrid, obstacles);
      applyShopperSeparation(list, obstacles, 0.05, 0.78);
    }
    expect(Math.hypot(list[0]!.x - list[1]!.x, list[0]!.z - list[1]!.z)).toBeGreaterThan(0.65);
    expect(isPointClear(list[0]!.x, list[0]!.z, obstacles)).toBe(true);
    expect(isPointClear(list[1]!.x, list[1]!.z, obstacles)).toBe(true);
  });

  it('places cashiers outside solid longitudinal checkout counter footprints', () => {
    const checkoutLayout: StoreLayout = {
      ...TEST_LAYOUT,
      fixtures: [
        {
          fixtureId: 'CO-1',
          zoneId: 'zone-checkout',
          fixtureType: 'CHECKOUT',
          assetId: 'checkout',
          x: 5,
          y: 0,
          z: 26,
          rotationY: 0,
          widthM: 1.5,
          depthM: 5.5,
          heightM: 1.1,
          fixed: true,
          categoryIds: [],
        },
        {
          fixtureId: 'CO-2',
          zoneId: 'zone-checkout',
          fixtureType: 'CHECKOUT',
          assetId: 'checkout',
          x: 7.5,
          y: 0,
          z: 26,
          rotationY: 0,
          widthM: 1.5,
          depthM: 5.5,
          heightM: 1.1,
          fixed: true,
          categoryIds: [],
        },
      ],
    };
    const checkouts: RuntimeCheckoutView[] = [
      {
        zoneId: 'zone-checkout',
        name: '北侧收银区',
        openLanes: 2,
        totalLanes: 2,
        inServiceCount: 0,
        queueLength: 0,
        avgCompletedWaitMin: 0,
        longestCurrentWaitMin: 0,
        estimatedWaitMin: 0,
        arrivalRatePerMin: 0,
        serviceRatePerLanePerMin: 1,
        qualifiedAvailableStaff: 0,
        assignedStaffIds: ['s1', 's2'],
        transactionsToday: 0,
        abandonedToday: 0,
        feedOnline: true,
        overflowCount: 0,
      },
    ];
    const cashiers = buildCheckoutCashierPoses(checkouts, [], checkoutLayout);
    expect(cashiers).toHaveLength(2);
    const counterFootprints = buildExpandedObstacles(checkoutLayout.fixtures, [], 0.05);
    for (const c of cashiers) {
      expect(isPointClear(c.x, c.z, counterFootprints)).toBe(true);
    }
  });

  it('caches closed-loop browseSegments on first lap and loops forever without consuming A* budget', () => {
    const obstacles = buildExpandedObstacles(TEST_LAYOUT.fixtures);
    const navGrid = buildStoreNavGrid(TEST_LAYOUT);
    const sample: RenderShopperSample = {
      visitId: 'v-loop-1',
      zoneId: 'zone-grocery',
      phase: 'SHOPPING',
      x: 4,
      z: 4,
      yaw: 0,
      walking: false,
      hasBasket: true,
      variantSeed: 11,
    };
    const tracked = syncTrackedShoppers(new Map(), [sample], TEST_LAYOUT, obstacles, 120, true, { navGrid });
    const shopper = tracked.get('v-loop-1')!;
    expect(shopper.browseStops.length).toBeGreaterThanOrEqual(2);

    // Run enough frames (~75s at 1.0m/s) for the shopper to complete >= 1 full closed loop at 1x speed
    const warmupBudget = { remaining: 20 };
    for (let f = 0; f < 1500; f += 1) {
      stepTrackedShopper(shopper, 0.05, 1, navGrid, obstacles, warmupBudget);
    }
    // All legs of the closed loop should now be cached
    expect(shopper.loopSegments.every((seg) => seg !== null)).toBe(true);

    // Lap 2+: with ZERO remaining A* budget, shopper keeps walking & cycling smoothly forever
    const zeroBudget = { remaining: 0 };
    const startBrowseIdx = shopper.browseIndex;
    let sawMovement = false;
    let sawBrowseAdvance = false;
    for (let f = 0; f < 400; f += 1) {
      stepTrackedShopper(shopper, 0.05, 1, navGrid, obstacles, zeroBudget);
      if (shopper.isMoving) sawMovement = true;
      if (shopper.browseIndex !== startBrowseIdx) sawBrowseAdvance = true;
    }
    expect(sawMovement).toBe(true);
    expect(sawBrowseAdvance).toBe(true);
    expect(zeroBudget.remaining).toBe(0);
  });

  it('matches brute-force OBB clearance when spatial obstacle index activates (>=16 obstacles)', () => {
    const manyFixtures = Array.from({ length: 24 }, (_, idx) => ({
      x: 2 + (idx % 6) * 5,
      z: 2 + Math.floor(idx / 6) * 5,
      widthM: 1.8,
      depthM: 1.2,
      rotationY: (idx % 3) * 0.25,
    }));
    const obstacles = buildExpandedObstacles(manyFixtures, [], 0.42);
    // Point inside fixture #7
    expect(isPointClear(manyFixtures[7]!.x, manyFixtures[7]!.z, obstacles)).toBe(false);
    // Point clearly in aisle between rows
    expect(isPointClear(4.5, 4.5, obstacles)).toBe(true);
    // Point outside bounds
    expect(isPointClear(120, 120, obstacles)).toBe(true);
  });

  it('keeps all 24 checkout exit aisles unobstructed and narrow front zones walkable on the full planning layout', () => {
    const fullLayout = generatePlanningLayout(baselineLayout).layout;
    const archObstacles = buildReferenceArchObstacles(fullLayout);
    const obstacles = buildExpandedObstacles(fullLayout.fixtures, archObstacles);
    const navGrid = buildStoreNavGrid(fullLayout, archObstacles);

    const checkoutFixtures = fullLayout.fixtures.filter((f) => f.fixtureType === 'CHECKOUT');
    expect(checkoutFixtures.length).toBeGreaterThanOrEqual(24);
    for (const cf of checkoutFixtures) {
      const aisleX = cf.x + 1.25;
      // Both counter middle and south separator zone (z=44.15) must stay completely clear for checkout exit
      expect(isPointClear(aisleX, cf.z, obstacles), `${cf.fixtureId} mid-aisle blocked`).toBe(true);
      expect(isPointClear(aisleX, 44.15, obstacles), `${cf.fixtureId} south exit aisle blocked`).toBe(true);
    }

    // Narrow front strips must expand into adjacent aisles so shoppers never jam in tight pockets
    expect(navGrid.zoneWalkablePoints.get('zone-featured')?.length ?? 0).toBeGreaterThanOrEqual(40);
    expect(navGrid.zoneWalkablePoints.get('zone-rest')?.length ?? 0).toBeGreaterThanOrEqual(40);

    // South doorway exit lies cleanly in the open glass doorway gap
    const doors = resolveStoreDoors(fullLayout);
    expect(isPointClear(doors.exit.x, doors.exit.z, obstacles)).toBe(true);
  });
});


