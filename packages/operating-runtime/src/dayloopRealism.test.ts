import { describe, expect, it } from 'vitest';
import { parseStoreLayout, type StoreLayout } from '@yh/contracts';
import {
  SINGLE_DAY_HOLIDAY_PROFILE_ID,
  SINGLE_DAY_NORMAL_PROFILE_ID,
  advanceRuntime,
  createRunConfig,
  createRuntimeState,
  orderRouteZonesClockwise,
  projectRuntimeView,
  verifyConservation,
} from './index';

const RETAIL_ZONE_IDS = [
  'zone-produce',
  'zone-packaged',
  'zone-frozen',
  'zone-household',
  'zone-daily',
  'zone-beverages',
  'zone-meat',
  'zone-seafood',
  'zone-deli',
  'zone-bakery',
  'zone-bulk',
  'zone-featured',
  'zone-rest',
] as const;

function buildFull13DeptLayout(): StoreLayout {
  return parseStoreLayout({
    storeId: 'yh-concept-001',
    name: 'YH 13部门全景测试布局',
    synthetic: true,
    widthM: 130,
    depthM: 100,
    zones: [
      { zoneId: 'zone-entrance', name: '入口通道', zoneType: 'ENTRANCE', polygonM: [[-56, 30], [-42, 30], [-42, 42], [-56, 42]] },
      { zoneId: 'zone-rest', name: '顾客休息区', zoneType: 'SERVICE', polygonM: [[-56, 10], [-42, 10], [-42, 28], [-56, 28]] },
      { zoneId: 'zone-produce', name: '蔬果区', zoneType: 'PRODUCE', polygonM: [[-40, -10], [-14, -10], [-14, 24], [-40, 24]] },
      { zoneId: 'zone-deli', name: '熟食区', zoneType: 'DELI', polygonM: [[-56, -24], [-34, -24], [-34, -12], [-56, -12]] },
      { zoneId: 'zone-seafood', name: '水产区', zoneType: 'SEAFOOD', polygonM: [[-56, -38], [-34, -38], [-34, -26], [-56, -26]] },
      { zoneId: 'zone-meat', name: '生肉区', zoneType: 'MEAT', polygonM: [[-32, -38], [-10, -38], [-10, -18], [-32, -18]] },
      { zoneId: 'zone-beverages', name: '饮料区', zoneType: 'BEVERAGE', polygonM: [[-12, -16], [4, -16], [4, 24], [-12, 24]] },
      { zoneId: 'zone-packaged', name: '包装食品区', zoneType: 'GROCERY', polygonM: [[6, -16], [28, -16], [28, 24], [6, 24]] },
      { zoneId: 'zone-bulk', name: '散称粮油区', zoneType: 'GROCERY', polygonM: [[6, 26], [24, 26], [24, 34], [6, 34]] },
      { zoneId: 'zone-featured', name: '精选商品区', zoneType: 'FEATURED', polygonM: [[-12, 26], [4, 26], [4, 34], [-12, 34]] },
      { zoneId: 'zone-frozen', name: '冻品区', zoneType: 'FROZEN', polygonM: [[-8, -38], [26, -38], [26, -18], [-8, -18]] },
      { zoneId: 'zone-bakery', name: '烘焙区', zoneType: 'BAKERY', polygonM: [[28, -30], [44, -30], [44, -10], [28, -10]] },
      { zoneId: 'zone-daily', name: '日配区', zoneType: 'DAIRY', polygonM: [[46, -30], [60, -30], [60, 4], [46, 4]] },
      { zoneId: 'zone-household', name: '洗化百货区', zoneType: 'HOUSEHOLD', polygonM: [[30, -8], [58, -8], [58, 24], [30, 24]] },
      { zoneId: 'zone-checkout_n', name: '收银 01', zoneType: 'CHECKOUT', polygonM: [[-34, 34], [-12, 34], [-12, 46], [-34, 46]] },
      { zoneId: 'zone-checkout_m', name: '收银 02', zoneType: 'CHECKOUT', polygonM: [[-6, 34], [18, 34], [18, 46], [-6, 46]] },
      { zoneId: 'zone-checkout_s', name: '收银 03', zoneType: 'CHECKOUT', polygonM: [[24, 34], [48, 34], [48, 46], [24, 46]] },
      { zoneId: 'zone-backroom', name: '后场/库房', zoneType: 'BACKROOM', polygonM: [[-20, -48], [56, -48], [56, -38], [-20, -38]] },
    ],
    fixtures: [
      { fixtureId: 'F029', zoneId: 'zone-produce', fixtureType: 'PRODUCE_ISLAND', assetId: 'island', x: -26, y: 0, z: 6, rotationY: 0, widthM: 4, depthM: 2, heightM: 1, fixed: false, categoryIds: ['produce'] },
      { fixtureId: 'F077', zoneId: 'zone-packaged', fixtureType: 'GONDOLA', assetId: 'gondola', x: 16, y: 0, z: 4, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['packaged'] },
      { fixtureId: 'F107', zoneId: 'zone-household', fixtureType: 'GONDOLA', assetId: 'gondola', x: 44, y: 0, z: 8, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['household'] },
      { fixtureId: 'F050', zoneId: 'zone-frozen', fixtureType: 'FREEZER', assetId: 'freezer', x: 8, y: 0, z: -28, rotationY: 0, widthM: 4, depthM: 1.8, heightM: 1.2, fixed: false, categoryIds: ['frozen'] },
      { fixtureId: 'F074', zoneId: 'zone-daily', fixtureType: 'FREEZER', assetId: 'chiller', x: 52, y: 0, z: -12, rotationY: 0, widthM: 4, depthM: 1.2, heightM: 2, fixed: false, categoryIds: ['dairy'] },
      { fixtureId: 'C-N', zoneId: 'zone-checkout_n', fixtureType: 'CHECKOUT', assetId: 'checkout', x: -22, y: 0, z: 40, rotationY: 0, widthM: 12, depthM: 3, heightM: 1.2, fixed: true, capacity: 8, categoryIds: [] },
      { fixtureId: 'C-M', zoneId: 'zone-checkout_m', fixtureType: 'CHECKOUT', assetId: 'checkout', x: 6, y: 0, z: 40, rotationY: 0, widthM: 12, depthM: 3, heightM: 1.2, fixed: true, capacity: 8, categoryIds: [] },
      { fixtureId: 'C-S', zoneId: 'zone-checkout_s', fixtureType: 'CHECKOUT', assetId: 'checkout', x: 36, y: 0, z: 40, rotationY: 0, widthM: 12, depthM: 3, heightM: 1.2, fixed: true, capacity: 8, categoryIds: [] },
    ],
  });
}

describe('Single-day realistic crowd distribution & checkout balance', () => {
  const layout = buildFull13DeptLayout();

  it('keeps >=78% of shoppers & 3D avatars actively shopping across ALL 13 retail departments while normal checkout queues stay realistic', () => {
    const cfg = createRunConfig(layout, {
      seed: 42,
      mode: 'NORMAL',
      autoLoop: true,
      profileId: SINGLE_DAY_NORMAL_PROFILE_ID,
    });
    const init = createRuntimeState(layout, cfg, 'realism-normal').state;
    // Advance 180 min (08:00 -> 11:00 mid-morning peak)
    const state = advanceRuntime(init, layout, 180).state;
    const view = projectRuntimeView(state, layout);

    const activeTotal = state.activeShoppers.length;
    const checkoutShoppers = state.activeShoppers.filter(
      (s) => s.phase === 'QUEUED' || s.phase === 'IN_SERVICE',
    ).length;
    const floorShoppers = activeTotal - checkoutShoppers;

    expect(activeTotal).toBeGreaterThanOrEqual(240);
    expect(floorShoppers / activeTotal).toBeGreaterThanOrEqual(0.78);

    // Every single checkout bank stays realistic (no 100+ person jam in normal mode) AND checkout is actively serving
    let totalInService = 0;
    let totalQueued = 0;
    for (const bank of view.checkoutStates) {
      expect(bank.queueLength ?? 0).toBeLessThanOrEqual(22);
      totalInService += bank.inServiceCount ?? 0;
      totalQueued += bank.queueLength ?? 0;
    }
    expect(totalInService).toBeGreaterThanOrEqual(4);
    expect(totalQueued).toBeGreaterThanOrEqual(2);

    // 3D render samples: abundant store crowd (>= 220 visible avatars) with >= 78% in retail floor zones
    expect(view.renderSamples.length).toBeGreaterThanOrEqual(220);
    const retailSamples = view.renderSamples.filter(
      (s) => s.phase !== 'QUEUED' && s.phase !== 'IN_SERVICE',
    );
    expect(retailSamples.length / view.renderSamples.length).toBeGreaterThanOrEqual(0.78);

    // Zero empty retail departments! Every one of the 13 retail zones has active shoppers and 3D avatars
    for (const zid of RETAIL_ZONE_IDS) {
      const zoneState = view.zoneStates.find((z) => z.zoneId === zid);
      expect(zoneState?.occupancy ?? 0, `Zone ${zid} should have active shoppers`).toBeGreaterThanOrEqual(4);
      const renderedInZone = view.renderSamples.filter((s) => s.zoneId === zid).length;
      expect(renderedInZone, `Zone ${zid} should have visible 3D avatars`).toBeGreaterThanOrEqual(3);
    }

    expect(checkoutShoppers).toBeLessThan(floorShoppers * 0.35);
    expect(verifyConservation(state).ok).toBe(true);
  });

  it('holiday peak creates a noticeably denser full-store crowd than normal day without starving retail zones', () => {
    const normalState = advanceRuntime(
      createRuntimeState(
        layout,
        createRunConfig(layout, { seed: 42, mode: 'NORMAL', autoLoop: true, profileId: SINGLE_DAY_NORMAL_PROFILE_ID }),
        'cmp-norm',
      ).state,
      layout,
      180,
    ).state;

    const holidayState = advanceRuntime(
      createRuntimeState(
        layout,
        createRunConfig(layout, { seed: 42, mode: 'AUTO_INCIDENTS', autoLoop: true, profileId: SINGLE_DAY_HOLIDAY_PROFILE_ID }),
        'cmp-hol',
      ).state,
      layout,
      180,
    ).state;

    const normalView = projectRuntimeView(normalState, layout);
    const holidayView = projectRuntimeView(holidayState, layout);

    expect(holidayState.activeShoppers.length).toBeGreaterThan(normalState.activeShoppers.length * 1.35);
    expect(holidayView.renderSamples.length).toBeGreaterThanOrEqual(360);

    const holidayRetailSamples = holidayView.renderSamples.filter(
      (s) => s.phase !== 'QUEUED' && s.phase !== 'IN_SERVICE',
    );
    expect(holidayRetailSamples.length / holidayView.renderSamples.length).toBeGreaterThanOrEqual(0.78);

    for (const zid of RETAIL_ZONE_IDS) {
      const renderedInZone = holidayView.renderSamples.filter((s) => s.zoneId === zid).length;
      expect(renderedInZone, `Holiday zone ${zid} should be bustling`).toBeGreaterThanOrEqual(5);
    }

    expect(verifyConservation(holidayState).ok).toBe(true);
  });

  it('orders multi-department routes in clockwise supermarket progression', () => {
    const unordered = ['zone-household', 'zone-produce', 'zone-bakery', 'zone-meat', 'zone-packaged'];
    const cw = orderRouteZonesClockwise(unordered, false);
    expect(cw).toEqual(['zone-produce', 'zone-meat', 'zone-bakery', 'zone-packaged', 'zone-household']);
    const ccw = orderRouteZonesClockwise(unordered, true);
    expect(ccw).toEqual([...cw].reverse());
  });
});
