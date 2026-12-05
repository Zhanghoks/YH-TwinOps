import type { ArchitecturePart } from './storeArchitecture';

/**
 * 建筑屋顶显示模式：
 * - cutaway: 剖面透视（保留完整外围建筑立面、入口木格栅门头与东侧停车场，掀开屋顶直视卖场客流）
 * - translucent: 半透屋顶（同时呈现完整商业屋顶体量、天窗、冷机设备与室内人流）
 * - closed: 完整屋顶（完整商业建筑体、双大天窗、采光罩、东北机房、多风机冷机阵列与屋顶安全走道线）
 */
export type RoofMode = 'cutaway' | 'translucent' | 'closed';

export interface BuildingEnvelopeOptions {
  entryX?: number;
  roofMode?: RoofMode;
}

/**
 * 构建 1:1 参考建筑外围、完整立面、东侧停车场、南侧街景与商业屋顶系统（纯函数、确定性、无真实品牌 Logo）。
 * 几何全部位于经营地坪外围或屋顶高度（y >= 5.6m），不改变 StoreLayout 业务坐标与碰撞体。
 */
export function buildBuildingEnvelope(
  width: number,
  depth: number,
  options: BuildingEnvelopeOptions = {},
): ArchitecturePart[] {
  if (![width, depth].every((v) => Number.isFinite(v) && v >= 40)) {
    throw new RangeError('Building envelope requires finite dimensions >= 40m');
  }

  const entryX = options.entryX ?? -22.5;
  const roofMode: RoofMode = options.roofMode ?? 'cutaway';
  const parts: ArchitecturePart[] = [];

  const add = (
    id: string,
    position: ArchitecturePart['position'],
    size: ArchitecturePart['size'],
    color: string,
    extra: Partial<Pick<ArchitecturePart, 'primitive' | 'emissive' | 'transparent'>> = {},
  ): void => {
    parts.push({ id: `env-${id}`, primitive: 'box', position, size, color, ...extra });
  };

  const w = width / 2;
  const d = depth / 2;
  const wallH = roofMode === 'cutaway' ? 4.4 : 6.45;
  const wallT = 0.56;
  const stone = '#ddd9ce';
  const stoneSeam = '#c8c3b6';
  const parapetCap = '#b7bcba';
  const charcoal = '#343a3d';
  const timberDark = '#543e2e';
  const timberWarm = '#8f6b4b';
  const glassTint = '#b4d1d0';
  const coveGlow = '#ffe6aa';
  const roofDeck = '#cfd5d4';

  // ── 1. 西 / 北 / 东三面完整建筑外墙、石材分缝、暖光灯带与女儿墙压顶 ────────────
  // 西立面 (x = -w - wallT/2)
  const westX = -w - wallT / 2;
  add('wall-west-body', [westX, wallH / 2, 0], [wallT, wallH, depth + wallT * 2], stone);
  add('wall-west-plinth', [westX - 0.04, 0.28, 0], [wallT + 0.08, 0.56, depth + wallT * 2 + 0.1], charcoal);
  add('wall-west-cap', [westX, wallH + 0.12, 0], [wallT + 0.24, 0.24, depth + wallT * 2 + 0.24], parapetCap);
  add('wall-west-cove', [westX - wallT / 2 - 0.03, wallH - 1.25, 0], [0.06, 0.09, depth], coveGlow, { emissive: true });

  // 东立面 (x = +w + wallT/2)
  const eastX = w + wallT / 2;
  add('wall-east-body', [eastX, wallH / 2, 0], [wallT, wallH, depth + wallT * 2], stone);
  add('wall-east-plinth', [eastX + 0.04, 0.28, 0], [wallT + 0.08, 0.56, depth + wallT * 2 + 0.1], charcoal);
  add('wall-east-cap', [eastX, wallH + 0.12, 0], [wallT + 0.24, 0.24, depth + wallT * 2 + 0.24], parapetCap);
  add('wall-east-cove', [eastX + wallT / 2 + 0.03, wallH - 1.25, 0], [0.06, 0.09, depth], coveGlow, { emissive: true });

  // 东西外墙立面石材竖向分缝与低位条窗
  const sidePanels = Math.max(8, Math.round(depth / 8));
  for (let i = 1; i < sidePanels; i += 1) {
    const z = -d + (i * depth) / sidePanels;
    add(`wall-west-seam-${i}`, [westX - wallT / 2 - 0.02, wallH / 2, z], [0.04, wallH - 0.4, 0.12], stoneSeam);
    add(`wall-east-seam-${i}`, [eastX + wallT / 2 + 0.02, wallH / 2, z], [0.04, wallH - 0.4, 0.12], stoneSeam);
  }

  // 北立面 (z = -d - wallT/2)，预留东北角两个卸货月台门洞
  const northZ = -d - wallT / 2;
  add('wall-north-body', [0, wallH / 2, northZ], [width + wallT * 2, wallH, wallT], stone);
  add('wall-north-plinth', [0, 0.28, northZ - 0.04], [width + wallT * 2, 0.56, wallT + 0.08], charcoal);
  add('wall-north-cap', [0, wallH + 0.12, northZ], [width + wallT * 2 + 0.24, 0.24, wallT + 0.24], parapetCap);

  // 东北卸货月台门框、独立混凝土泊位与两辆停靠卸货厢式货车（紧贴北墙不侵占北路）
  add('dock-apron-pad', [w - 13, 0.015, northZ - 3.1], [22, 0.05, 6.2], '#c6c5bc');
  for (const [idx, dockX] of [w - 18, w - 7.5].entries()) {
    add(`dock-frame-${idx}`, [dockX, 2.0, northZ - 0.18], [4.4, 3.8, 0.36], charcoal);
    add(`dock-shutter-${idx}`, [dockX, 2.0, northZ - 0.28], [3.6, 3.3, 0.12], '#8e9698');
    add(`dock-canopy-${idx}`, [dockX, 4.05, northZ - 0.95], [4.8, 0.18, 1.5], '#535c5e');
    // 停靠厢式货车（车尾紧贴防撞胶垫，整体位于北路南侧月台泊位内）
    const truckZ = northZ - 2.95;
    add(`dock-truck-${idx}-box`, [dockX, 2.0, truckZ], [2.4, 2.55, 4.7], '#f1f3ef');
    add(`dock-truck-${idx}-stripe`, [dockX, 2.15, truckZ], [2.45, 0.26, 4.5], '#5a786d');
    add(`dock-truck-${idx}-cab`, [dockX, 1.48, truckZ - 3.15], [2.28, 1.98, 1.55], '#dfe4e1');
    add(`dock-truck-${idx}-windshield`, [dockX, 1.82, truckZ - 3.94], [1.96, 0.8, 0.08], '#465e69', { transparent: true });
    for (const wx of [-1.02, 1.02]) {
      for (const wz of [-3.2, -1.2, 1.4]) {
        add(`dock-truck-${idx}-wheel-${wx}-${wz}`, [dockX + wx, 0.44, truckZ + wz], [0.34, 0.86, 0.86], '#2a2f31', { primitive: 'sphere' });
      }
    }
  }

  // ── 2. 南主立面：深色竖向木格栅入口门头 + 两侧通高玻璃橱窗（对应参考图 1 & 2）──
  const southZ = d + wallT / 2;
  const portalHalfW = 15.5; // 31m 宽深色木纹格栅门头
  const portalLeft = Math.max(-w + 8, entryX - portalHalfW);
  const portalRight = Math.min(w - 8, entryX + portalHalfW);
  const portalCenterX = (portalLeft + portalRight) / 2;
  const portalW = portalRight - portalLeft;
  const portalH = wallH + (roofMode === 'cutaway' ? 0.35 : 0.65);

  // 门头外框与深色背板（仅在门洞上方 y >= 3.55m 封闭，下方保持 13m 宽通透玻璃入口）
  const portalTopH = Math.max(1.2, portalH - 3.55);
  add('portal-header-back', [portalCenterX, 3.55 + portalTopH / 2, southZ + 0.22], [portalW, portalTopH, 0.55], timberDark);
  add('portal-top-cap', [portalCenterX, portalH + 0.14, southZ + 0.26], [portalW + 0.4, 0.28, 0.72], charcoal);
  // 门头两侧深色包边立柱
  for (const [sideIdx, px] of [portalLeft + 0.4, portalRight - 0.4].entries()) {
    add(`portal-pillar-${sideIdx}`, [px, portalH / 2, southZ + 0.26], [0.8, portalH, 0.72], charcoal);
  }
  // 30 根高对比暖木色竖向建筑格栅（复刻参考图 2 门头木纹立面质感，无真实品牌商标）
  const slatCount = 30;
  for (let i = 0; i < slatCount; i += 1) {
    const sx = portalLeft + 1.1 + (i / (slatCount - 1)) * (portalW - 2.2);
    add(
      `portal-slat-${i}`,
      [sx, 3.58 + portalTopH / 2, southZ + 0.54],
      [0.26, portalTopH - 0.16, 0.18],
      i % 2 === 0 ? timberWarm : '#75573d',
    );
  }
  // 门头中性建筑暖光横条装饰（替代商标，保留参考图 2 门头明亮视觉重心）
  add('portal-accent-bar', [portalCenterX, 3.55 + portalTopH * 0.54, southZ + 0.66], [portalW * 0.46, 0.22, 0.09], '#ffefc2', { emissive: true });
  add('portal-accent-frame', [portalCenterX, 3.55 + portalTopH * 0.54, southZ + 0.62], [portalW * 0.5, 0.52, 0.06], '#2d3336');

  // 入口悬挑深色金属雨棚 + 底面暖光灯槽（突出于南立面）
  const canopyW = 18.4;
  add('portal-canopy-deck', [portalCenterX, 3.72, southZ + 2.0], [canopyW, 0.34, 3.2], charcoal);
  add('portal-canopy-trim', [portalCenterX, 3.88, southZ + 3.58], [canopyW + 0.2, 0.12, 0.16], '#8f9694');
  add('portal-canopy-glow', [portalCenterX, 3.53, southZ + 1.9], [canopyW - 1.2, 0.05, 1.9], '#fff0c7', { emissive: true });

  // 入口多扇落地玻璃自动门立柱与通透玻璃（在完整屋顶模式下加入室内暖光透射板）
  const doorBays = 6;
  const doorSpan = portalW - 1.6;
  const doorBayW = doorSpan / doorBays;
  for (let i = 0; i <= doorBays; i += 1) {
    const mx = portalLeft + 0.8 + i * doorBayW;
    add(`portal-door-mullion-${i}`, [mx, 1.78, southZ + 0.24], [0.1, 3.56, 0.14], charcoal);
  }
  if (roofMode === 'closed') {
    add('portal-interior-glow', [portalCenterX, 1.75, southZ - 0.12], [doorSpan - 0.4, 3.3, 0.08], '#ffdca0', { emissive: true });
  }
  // 入口前排不锈钢防撞柱（bollards）
  for (let i = 0; i < 8; i += 1) {
    const bx = portalCenterX - 10.5 + i * 3.0;
    add(`entry-bollard-${i}`, [bx, 0.42, southZ + 4.4], [0.14, 0.84, 0.14], '#525b5d');
  }

  // 南立面左右两翼：上部实墙女儿墙 + 连续暖光槽 + 通高落地玻璃橱窗
  const wings: ReadonlyArray<{ id: string; x0: number; x1: number }> = [
    { id: 'left', x0: -w - wallT, x1: portalLeft },
    { id: 'right', x0: portalRight, x1: w + wallT },
  ];
  const storefrontH = 3.55;
  const upperBandH = Math.max(0.85, wallH - storefrontH);
  for (const wing of wings) {
    const span = wing.x1 - wing.x0;
    if (span <= 1) continue;
    const cx = (wing.x0 + wing.x1) / 2;
    add(`south-${wing.id}-upper`, [cx, storefrontH + upperBandH / 2, southZ], [span, upperBandH, wallT], stone);
    add(`south-${wing.id}-cap`, [cx, wallH + 0.12, southZ], [span + 0.16, 0.24, wallT + 0.24], parapetCap);
    add(`south-${wing.id}-cove`, [cx, storefrontH + 0.12, southZ + wallT / 2 + 0.03], [span - 0.3, 0.09, 0.06], coveGlow, { emissive: true });
    add(`south-${wing.id}-sill`, [cx, 0.16, southZ], [span, 0.32, wallT], charcoal);
    add(`south-${wing.id}-glass`, [cx, 1.88, southZ], [span - 0.3, 3.15, 0.08], glassTint, { transparent: true });
    // 通高橱窗内侧暖色照明带（完整屋顶模式下整面橱窗暖光通透，剖面模式下仅保留顶部暖灯槽）
    add(`south-${wing.id}-interior-top-glow`, [cx, 3.22, southZ - 0.16], [span - 0.8, 0.24, 0.06], '#ffe8b4', { emissive: true });
    if (roofMode === 'closed') {
      add(`south-${wing.id}-warm-backing`, [cx, 1.72, southZ - 0.18], [span - 0.8, 2.95, 0.08], '#ffe4a8', { emissive: true });
    }
    const bays = Math.max(2, Math.round(span / 4.2));
    for (let i = 0; i <= bays; i += 1) {
      const mx = wing.x0 + (i * span) / bays;
      add(`south-${wing.id}-mullion-${i}`, [mx, storefrontH / 2, southZ + 0.06], [0.11, storefrontH, 0.18], charcoal);
    }
  }

  // 南立面前排精致方形树池与灌木花箱（紧贴橱窗外侧）
  const planterXs = [-58, -46, -4, 12, 28, 44, 58];
  planterXs.forEach((px, idx) => {
    add(`front-box-planter-${idx}`, [px, 0.26, southZ + 1.5], [2.6, 0.52, 1.15], '#b9b2a1');
    add(`front-box-shrub-${idx}-a`, [px - 0.65, 0.68, southZ + 1.5], [0.95, 0.72, 0.9], '#567f45', { primitive: 'sphere' });
    add(`front-box-shrub-${idx}-b`, [px + 0.65, 0.74, southZ + 1.5], [1.05, 0.8, 0.92], '#6d944c', { primitive: 'sphere' });
  });

  // ── 3. 东侧大面积划线露天停车场 + 12 辆停放车辆 + 绿化端岛（复刻参考图 1 & 2 右侧）──
  const lotCenterX = w + 18.5;
  const lotW = 24;
  add('east-lot-asphalt', [lotCenterX, -0.025, 0], [lotW, 0.07, depth + 16], '#4d5559');
  add('east-lot-curb-east', [lotCenterX + lotW / 2 + 0.35, 0.1, 0], [0.7, 0.22, depth + 16], '#cfccc0');
  // 东侧车道导向箭头与中线
  for (let i = 0; i < 4; i += 1) {
    const az = -32 + i * 22;
    add(`east-lot-arrow-stem-${i}`, [w + 12.2, 0.02, az], [0.24, 0.015, 3.2], '#e6eae6');
    add(`east-lot-arrow-head-${i}`, [w + 12.2, 0.02, az - 1.7], [0.95, 0.015, 0.7], '#e6eae6');
  }
  // 16 个垂直清晰白线车位（东侧排） + 11 辆精细停放轿车/SUV
  const carColors = ['#eef0ed', '#8b969c', '#3c464f', '#d5d2c7', '#4d6478', '#2f363a', '#c9d1d4', '#6d7873'];
  const bayCount = 15;
  const bayStartZ = -d + 5;
  const bayStepZ = (depth - 12) / bayCount;
  for (let i = 0; i <= bayCount; i += 1) {
    const bz = bayStartZ + i * bayStepZ;
    add(`east-bay-line-${i}`, [w + 23.6, 0.02, bz], [6.4, 0.016, 0.12], '#ebeee9');
  }
  add('east-bay-stop-bar', [w + 26.8, 0.02, -1], [0.14, 0.016, depth - 12], '#ebeee9');

  const occupiedBays = [0, 1, 3, 4, 6, 8, 9, 11, 12, 13, 14];
  occupiedBays.forEach((bayIdx, n) => {
    const cz = bayStartZ + (bayIdx + 0.5) * bayStepZ;
    const cx = w + 23.4;
    const bodyColor = carColors[n % carColors.length]!;
    add(`lot-car-${bayIdx}-body`, [cx, 0.58, cz], [4.45, 0.72, 1.82], bodyColor);
    add(`lot-car-${bayIdx}-cabin`, [cx + 0.18, 1.12, cz], [2.25, 0.58, 1.56], '#4d6069', { transparent: true });
    add(`lot-car-${bayIdx}-roof`, [cx + 0.18, 1.42, cz], [1.95, 0.08, 1.5], bodyColor);
    for (const dx of [-1.42, 1.42]) {
      for (const dz of [-0.88, 0.88]) {
        add(`lot-car-${bayIdx}-wheel-${dx}-${dz}`, [cx + dx, 0.31, cz + dz], [0.62, 0.62, 0.24], '#252a2c', { primitive: 'sphere' });
      }
    }
  });
  // 停车场南北两端绿植端岛 + 斑马线入口
  for (const [endIdx, ez] of [-d - 3.2, d + 4.4].entries()) {
    add(`lot-island-curb-${endIdx}`, [w + 23.5, 0.14, ez], [7.2, 0.28, 3.2], '#d2cfc2');
    add(`lot-island-grass-${endIdx}`, [w + 23.5, 0.3, ez], [6.6, 0.06, 2.6], '#5e8449');
    add(`lot-island-shrub-${endIdx}-a`, [w + 21.8, 0.68, ez], [1.6, 0.9, 1.5], '#4f7a42', { primitive: 'sphere' });
    add(`lot-island-shrub-${endIdx}-b`, [w + 25.2, 0.72, ez], [1.7, 0.96, 1.5], '#6b944d', { primitive: 'sphere' });
  }
  for (let i = 0; i < 6; i += 1) {
    add(`lot-entry-cross-${i}`, [w + 10.5 + i * 1.1, 0.02, d + 11.2], [0.5, 0.018, 3.8], '#ecece0');
  }
  // 东侧停车场外缘林荫行道树与路灯（x = w + 32.6，完全避开车位与车辆，呼应参考图右侧林荫带）
  for (let i = 0; i < 8; i += 1) {
    const tz = -d + 5 + (i * (depth - 10)) / 7;
    const tx = w + 32.6;
    add(`east-tree-${i}-bed`, [tx, 0.16, tz], [2.4, 0.32, 2.4], '#b0aa96');
    add(`east-tree-${i}-trunk`, [tx, 1.85, tz], [0.32, 3.4, 0.32], '#78664d');
    add(`east-tree-${i}-crown`, [tx, 4.15, tz], [3.6, 3.5, 3.6], '#5e854d', { primitive: 'sphere' });
    add(`east-tree-${i}-crown-hi`, [tx + 0.55, 4.65, tz - 0.3], [2.5, 2.4, 2.5], '#7ca05a', { primitive: 'sphere' });
  }
  for (let i = 0; i < 4; i += 1) {
    const lz = (-0.38 + (i * 0.76) / 3) * depth;
    const lx = w + 30.9;
    add(`east-lot-lamp-pole-${i}`, [lx, 2.75, lz], [0.13, 5.5, 0.13], '#46534b');
    add(`east-lot-lamp-head-${i}`, [lx - 0.35, 5.5, lz], [0.85, 0.12, 0.45], '#f5e8c4', { emissive: true });
  }

  // ── 4. 前景南侧林荫绿化带、花灌木与现代公交候车亭（复刻参考图 1 & 2 左下角）──
  const medianZ = d + 21.2;
  add('south-median-walk', [0, 0.06, medianZ + 3.2], [width + 38, 0.12, 3.0], '#cfcdc1');
  // 粉色与淡紫花丛点缀林荫带 + 西侧路口斑马线（呼应参考图左下角街景）
  for (const [idx, fx] of [-58, -42, -26, -8, 10, 28, 46].entries()) {
    add(`median-flower-${idx}-a`, [fx, 0.68, medianZ + 0.5], [1.9, 1.05, 1.7], idx % 2 === 0 ? '#dc8ea8' : '#ab8eca', { primitive: 'sphere' });
    add(`median-flower-${idx}-b`, [fx + 1.5, 0.58, medianZ - 0.35], [1.5, 0.86, 1.4], '#648f48', { primitive: 'sphere' });
  }
  for (let i = 0; i < 6; i += 1) {
    add(`west-cross-${i}`, [-w - 9.5 + i * 1.05, 0.02, d + 14], [0.48, 0.018, 5.2], '#ecece0');
  }
  // 现代钢构玻璃公交候车亭（西南前景处）
  const busX = -46;
  const busZ = d + 23.8;
  add('front-bus-roof', [busX, 2.85, busZ], [7.6, 0.16, 2.4], '#3c4547');
  add('front-bus-back', [busX, 1.45, busZ + 1.05], [7.2, 2.6, 0.1], '#a6c4c6', { transparent: true });
  add('front-bus-lightbox', [busX + 2.5, 1.45, busZ + 0.95], [1.8, 2.1, 0.24], '#ffe8b8', { emissive: true });
  add('front-bus-bench', [busX - 1.0, 0.52, busZ + 0.55], [4.0, 0.12, 0.56], '#a8895e');
  for (const dx of [-3.4, 0, 3.4]) {
    add(`front-bus-post-${dx}`, [busX + dx, 1.42, busZ - 0.95], [0.12, 2.84, 0.12], '#3c4547');
  }

  // ── 5. 完整商业平屋顶系统（参考图 2：双大型采光天窗 + 中央采光罩 + 东北机房 + 三组多风机冷机 + 安全线）──
  if (roofMode === 'closed' || roofMode === 'translucent') {
    const isGlassRoof = roofMode === 'translucent';
    const roofY = 5.95;

    // 主屋面混凝土/TPO 防水板（内嵌于 6.45m 女儿墙内侧）
    add('roof-main-slab', [0, roofY, 0], [width - 0.2, 0.28, depth - 0.2], roofDeck, { transparent: isGlassRoof });

    // 屋面分格伸缩缝线条
    for (let i = -4; i <= 4; i += 1) {
      add(`roof-seam-x-${i}`, [i * 14, roofY + 0.15, 0], [0.09, 0.02, depth - 2], '#b7bebe');
    }
    for (let j = -3; j <= 3; j += 1) {
      add(`roof-seam-z-${j}`, [0, roofY + 0.15, j * 14], [width - 2, 0.02, 0.09], '#b7bebe');
    }

    // 黄色屋面检修安全通道标线（参考图 2 鲜明建筑细节）
    const yellow = '#dfc24f';
    add('roof-walk-n', [0, roofY + 0.16, -d + 6.5], [width - 14, 0.02, 0.34], yellow);
    add('roof-walk-s', [0, roofY + 0.16, d - 6.5], [width - 14, 0.02, 0.34], yellow);
    add('roof-walk-w', [-w + 7, roofY + 0.16, 0], [0.34, 0.02, depth - 13], yellow);
    add('roof-walk-e', [w - 7, roofY + 0.16, 0], [0.34, 0.02, depth - 13], yellow);
    add('roof-walk-mid', [0, roofY + 0.16, 2], [0.34, 0.02, depth - 22], yellow);

    // 屋顶周边金属检修护栏
    const railY = roofY + 0.68;
    add('roof-rail-n', [0, railY, -d + 1.4], [width - 3, 0.07, 0.07], '#8f9897');
    add('roof-rail-s', [0, railY, d - 1.4], [width - 3, 0.07, 0.07], '#8f9897');
    add('roof-rail-w', [-w + 1.4, railY, 0], [0.07, 0.07, depth - 3], '#8f9897');
    add('roof-rail-e', [w - 1.4, railY, 0], [0.07, 0.07, depth - 3], '#8f9897');

    // 两座大型钢结构玻璃采光天窗（西侧 + 东侧，复刻参考图 2 双天窗布局）
    const skylights: ReadonlyArray<{ id: string; x: number; z: number; sx: number; sz: number }> = [
      { id: 'west', x: -26, z: 3, sx: 11.2, sz: 31 },
      { id: 'east', x: 24, z: 7, sx: 11.2, sz: 31 },
    ];
    for (const sky of skylights) {
      // 天窗抬高基座围框
      add(`skylight-${sky.id}-curb-w`, [sky.x - sky.sx / 2, roofY + 0.42, sky.z], [0.45, 0.62, sky.sz], '#aeb6b6');
      add(`skylight-${sky.id}-curb-e`, [sky.x + sky.sx / 2, roofY + 0.42, sky.z], [0.45, 0.62, sky.sz], '#aeb6b6');
      add(`skylight-${sky.id}-curb-n`, [sky.x, roofY + 0.42, sky.z - sky.sz / 2], [sky.sx, 0.62, 0.45], '#aeb6b6');
      add(`skylight-${sky.id}-curb-s`, [sky.x, roofY + 0.42, sky.z + sky.sz / 2], [sky.sx, 0.62, 0.45], '#aeb6b6');
      // 采光天窗玻璃面 + 室内暖光映衬
      add(`skylight-${sky.id}-glass`, [sky.x, roofY + 0.72, sky.z], [sky.sx - 0.4, 0.09, sky.sz - 0.4], '#9bc0ce', { transparent: true });
      add(`skylight-${sky.id}-glow`, [sky.x, roofY + 0.48, sky.z], [sky.sx - 1.0, 0.06, sky.sz - 1.0], '#ffe3a3', { emissive: true });
      // 纵向 + 横向钢龙骨网格
      for (let c = -2; c <= 2; c += 1) {
        add(`skylight-${sky.id}-rib-x-${c}`, [sky.x + c * (sky.sx / 5), roofY + 0.78, sky.z], [0.12, 0.14, sky.sz - 0.3], '#465054');
      }
      for (let r = 0; r <= 10; r += 1) {
        const rz = sky.z - sky.sz / 2 + (r * sky.sz) / 10;
        add(`skylight-${sky.id}-rib-z-${r}`, [sky.x, roofY + 0.78, rz], [sky.sx - 0.3, 0.14, 0.12], '#465054');
      }
    }

    // 中央 2×4 方形采光罩阵列（位于两大天窗之间，复刻参考图 2）
    for (const [cxIdx, hx] of [-6.5, 5.5].entries()) {
      for (let r = 0; r < 4; r += 1) {
        const hz = -13 + r * 9.5;
        add(`hatch-${cxIdx}-${r}-base`, [hx, roofY + 0.38, hz], [3.2, 0.5, 3.2], '#a8b1b1');
        add(`hatch-${cxIdx}-${r}-glass`, [hx, roofY + 0.74, hz], [2.7, 0.28, 2.7], '#9fc4d1', { transparent: true });
        add(`hatch-${cxIdx}-${r}-frame`, [hx, roofY + 0.65, hz], [2.95, 0.09, 2.95], '#5c6668');
      }
    }

    // 东北角大型压型钢板屋顶设备机房（参考图 2 右上方核心体量）
    const phX = 34;
    const phZ = -26;
    const phW = 26;
    const phD = 15.5;
    const phH = 3.9;
    add('penthouse-body', [phX, roofY + phH / 2 + 0.1, phZ], [phW, phH, phD], '#b3b9bb');
    add('penthouse-cap', [phX, roofY + phH + 0.22, phZ], [phW + 0.5, 0.26, phD + 0.5], '#969e9f');
    for (let i = 0; i < 8; i += 1) {
      const rx = phX - phW / 2 + 1.8 + i * 3.2;
      add(`penthouse-rib-s-${i}`, [rx, roofY + phH / 2 + 0.1, phZ + phD / 2 + 0.06], [0.12, phH - 0.3, 0.1], '#90989a');
    }
    add('penthouse-louver-w', [phX - phW / 2 - 0.06, roofY + 2.2, phZ], [0.12, 2.1, 7.2], '#4b5558');
    add('penthouse-door', [phX - 9.5, roofY + 1.35, phZ + phD / 2 + 0.08], [1.4, 2.3, 0.1], '#586264');
    // 机房顶部小排气箱
    add('penthouse-unit-0', [phX - 5, roofY + phH + 0.75, phZ - 2], [3.6, 0.9, 2.4], '#c4cac9');
    add('penthouse-unit-1', [phX + 5.5, roofY + phH + 0.75, phZ + 1.5], [4.2, 0.9, 2.6], '#c4cac9');

    // 北中楼梯间/电梯机房 + 双立柱通讯桅杆（参考图 2 中上部）
    add('headhouse-n-body', [-13, roofY + 1.65, -34], [9.6, 3.1, 7.6], '#d2d6d3');
    add('headhouse-n-cap', [-13, roofY + 3.28, -34], [10.0, 0.2, 8.0], '#9ea6a6');
    add('headhouse-n-door', [-13, roofY + 1.3, -30.14], [1.3, 2.2, 0.12], '#525b5e');
    for (const [mIdx, mx] of [-15.2, -13.6].entries()) {
      add(`headhouse-mast-${mIdx}`, [mx, roofY + 5.5, -35.8], [0.16, 4.4, 0.16], '#7b8486');
    }

    // 南中检修出屋面间（参考图 2 中下部）
    add('headhouse-s-body', [-8, roofY + 1.35, 25], [10.2, 2.5, 6.4], '#d2d6d3');
    add('headhouse-s-cap', [-8, roofY + 2.68, 25], [10.6, 0.18, 6.8], '#9ea6a6');
    add('headhouse-s-door', [-8, roofY + 1.2, 28.25], [1.4, 2.1, 0.12], '#525b5e');

    // 三组工业多风机冷机/空调主机阵列 + 镀锌风管管廊（参考图 2 屋顶三处冷机群）
    const hvacBanks: ReadonlyArray<{ id: string; x: number; z: number; sx: number; sz: number; cols: number; rows: number }> = [
      { id: 'north', x: 7, z: -32, sx: 14.5, sz: 6.2, cols: 4, rows: 2 },
      { id: 'west', x: -46, z: 17, sx: 9.2, sz: 5.4, cols: 3, rows: 2 },
      { id: 'se', x: 24, z: 33, sx: 11.4, sz: 5.8, cols: 3, rows: 2 },
    ];
    for (const bank of hvacBanks) {
      add(`hvac-${bank.id}-base`, [bank.x, roofY + 0.35, bank.z], [bank.sx + 0.8, 0.45, bank.sz + 0.8], '#9ea6a6');
      add(`hvac-${bank.id}-body`, [bank.x, roofY + 1.45, bank.z], [bank.sx, 1.85, bank.sz], '#c2c8c7');
      add(`hvac-${bank.id}-louver`, [bank.x, roofY + 1.35, bank.z + bank.sz / 2 + 0.05], [bank.sx - 0.8, 1.25, 0.08], '#6a7476');
      for (let c = 0; c < bank.cols; c += 1) {
        for (let r = 0; r < bank.rows; r += 1) {
          const fx = bank.x - bank.sx / 2 + ((c + 0.5) * bank.sx) / bank.cols;
          const fz = bank.z - bank.sz / 2 + ((r + 0.5) * bank.sz) / bank.rows;
          add(`hvac-${bank.id}-fan-${c}-${r}`, [fx, roofY + 2.46, fz], [1.65, 0.22, 1.65], '#2e3538', { primitive: 'sphere' });
        }
      }
    }
    // 镀锌风管连接北冷机群 -> 东北大机房
    add('roof-duct-main-0', [17.5, roofY + 1.05, -31.2], [7.2, 1.15, 1.6], '#b8c0bf');
    add('roof-duct-main-1', [17.5, roofY + 1.05, -28.8], [7.2, 1.15, 1.4], '#b0b8b7');
    add('roof-duct-east', [49.5, roofY + 0.95, -18], [1.4, 1.0, 14], '#b8c0bf');
    add('roof-duct-south', [-46, roofY + 0.85, 24.5], [1.4, 0.9, 9.5], '#b8c0bf');
  }

  return parts;
}
