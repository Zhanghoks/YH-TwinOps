import type {SameSkuFillRequest} from './sameSkuFill';
import { RetailFixturePreview } from './RetailFixturePreview';
import { RefrigerationFixturePreview } from './RefrigerationFixturePreview';
import { DimensionedShelfPreview } from './DimensionedShelfPreview';
import { StoreCustomers } from './StoreCustomers';
import { RuntimeCustomers } from './RuntimeCustomers';
import { isHolidayProfile } from '@yh/operating-runtime';
import { DepartmentFloor } from './DepartmentFloor';
import { useCityGroundTexture } from './CityGround';
import { CityTraffic } from './CityTraffic';
import { WeatherScene } from './WeatherScene';
import { WEATHER_PRESETS,type SimulatedWeather } from './weatherModel';
import { buildComponentSample, type ComponentSampleId } from './componentCatalog';
import { buildReferenceCheckoutSigns } from './referenceSignage';
import { REFERENCE_SERVICE_LABELS } from './referenceArchitecture';
import { buildReferenceDisplayFixtures, type ReferenceRegion } from './planningLayout';
/** StoreLayout-driven single-canvas scene; procedural detail never changes business geometry. */
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { buildEntranceSiteCamera, buildSceneCamera, fitTopViewHeight, type CameraView } from './sceneCamera';
import { DetailedFixtures, StoreEnvelope } from './DetailedStore';
import type { RoofMode } from './buildingEnvelope';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import { OrbitControls, useGLTF } from '@react-three/drei';
import { SceneHtml } from './SceneHtml';
import { isDecisionUsable, METRICS, type Fixture, type RuntimeView, type StoreLayout, type TwinSnapshot, type ZoneState } from '@yh/contracts';
import { useWorkbench, type ViewLayer } from '../state';
import type { ActiveTwinFaultOverlay, PresetFaultScenarioId } from '../ui/controls/presetIncidentLibrary';
import type { ScenarioPreview3DModel } from './scenarioPreview3d';
import {
  buildLiveAgentResponse3DModel,
  type AgentResponse3DFocus,
  type LiveAgentResponse3DModel,
} from './agentResponse3d';
import {
  evaluateLiveZoneCongestion,
  type CongestionSeverity,
  type LiveZoneCongestionState,
  type LiveZoneCrowdSample,
} from './liveCongestion';
import {
  buildZoneDensityOverlayModel,
  type ZoneDensityEntry,
} from './zoneDensityOverlay';
import { ZoneDensityOverlay3D } from './ZoneDensityOverlay3D';
import { DensityOverlayHud } from '../ui/controls/DensityOverlayHud';

export interface AssetManifest {
  /** assetId → 单设施 GLB URL（仅 approved 资产，白膜模式的换皮来源）。 */
  approved: Map<string, string>;
  /** 整店外壳 GLB URL（role=store-shell 且 approved）；缺省时走白膜模式。 */
  shellUrl?: string;
}

/** One extra demand frame after camera/HTML mounts, without a permanent render loop. */
function SettleView({ revision }: { revision: string }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => invalidate()); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [invalidate, revision]);
  return null;
}

let cachedSoftwareGl: boolean | null = null;
function isSoftwareWebGlRenderer(): boolean {
  if (cachedSoftwareGl !== null) return cachedSoftwareGl;
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!ctx) {
      cachedSoftwareGl = false;
      return false;
    }
    const dbg = ctx.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(
      (dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER)) ?? '',
    );
    cachedSoftwareGl = /swiftshader|llvmpipe|softpipe|software|mesa offscreen|basic render/i.test(renderer);
    const lose = ctx.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  } catch {
    cachedSoftwareGl = false;
  }
  return cachedSoftwareGl;
}

/** 轻量程序化 PBR 反射环境（RoomEnvironment + PMREM），为玻璃、金属、烤漆车身与抛光地砖提供真实高光反射，零外部 HDR 请求。 */
function SceneEnvironment() {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);
  const invalidate = useThree((state) => state.invalidate);

  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const envTarget = pmrem.fromScene(room, 0.04);
    scene.environment = envTarget.texture;
    scene.environmentIntensity = 0.45;
    room.dispose();
    pmrem.dispose();
    invalidate();
    return () => {
      if (scene.environment === envTarget.texture) {
        scene.environment = null;
      }
      envTarget.dispose();
    };
  }, [gl, scene, invalidate]);

  return null;
}

/**
 * 单一统一动画循环驱动器（取代多处竞争的 setInterval(invalidate, 33ms) 抖动源）：
 * - 真实 GPU：严格对齐显示器垂直同步的 requestAnimationFrame 丝滑 60/120fps 循环
 * - 软件 WebGL（SwiftShader/llvmpipe）：按 WebGL2 fenceSync 等待单帧绘制完成后暂停 80ms，避免主线程饿死
 * - 暂停或页面隐藏时彻底停转，frameloop="demand" 零空闲消耗
 */
function SceneAnimationLoop({ running }: { running: boolean }) {
  const invalidate = useThree((state) => state.invalidate);
  const gl = useThree((state) => state.gl);

  useEffect(() => {
    if (!running) return;
    let isSoftwareGl = false;
    try {
      const ctx = gl.getContext();
      const dbg = ctx.getExtension('WEBGL_debug_renderer_info');
      const renderer = String(
        (dbg ? ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER)) ?? '',
      );
      isSoftwareGl = /swiftshader|llvmpipe|softpipe|software|mesa offscreen|basic render/i.test(renderer);
    } catch {
      isSoftwareGl = false;
    }

    let cancelled = false;
    let rafId = 0;
    let timeoutId = 0;

    const clearScheduled = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (timeoutId) {
        window.clearTimeout(timeoutId);
        timeoutId = 0;
      }
    };

    const scheduleNextSoftwareFrame = () => {
      if (cancelled || document.hidden) return;
      const ctx = gl.getContext();
      if (typeof WebGL2RenderingContext !== 'undefined' && ctx instanceof WebGL2RenderingContext) {
        const sync = ctx.fenceSync(ctx.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (sync) {
          ctx.flush();
          const poll = () => {
            if (cancelled) {
              ctx.deleteSync(sync);
              return;
            }
            const status = ctx.getSyncParameter(sync, ctx.SYNC_STATUS);
            if (status === ctx.UNSIGNALED) {
              timeoutId = window.setTimeout(poll, 5);
            } else {
              ctx.deleteSync(sync);
              timeoutId = window.setTimeout(() => {
                if (cancelled || document.hidden) return;
                invalidate();
                rafId = requestAnimationFrame(scheduleNextSoftwareFrame);
              }, 500);
            }
          };
          timeoutId = window.setTimeout(poll, 16);
          return;
        }
      }
      timeoutId = window.setTimeout(() => {
        if (cancelled || document.hidden) return;
        invalidate();
        rafId = requestAnimationFrame(scheduleNextSoftwareFrame);
      }, 550);
    };

    const tickGpu = () => {
      if (cancelled || document.hidden) return;
      invalidate();
      rafId = requestAnimationFrame(tickGpu);
    };

    const start = () => {
      clearScheduled();
      if (cancelled || document.hidden) return;
      if (isSoftwareGl) {
        invalidate();
        rafId = requestAnimationFrame(scheduleNextSoftwareFrame);
      } else {
        rafId = requestAnimationFrame(tickGpu);
      }
    };

    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      cancelled = true;
      clearScheduled();
      document.removeEventListener('visibilitychange', start);
    };
  }, [running, invalidate, gl]);

  return null;
}

const INITIAL_CAMERA = { fov: 42, near: .5, far: 1000 };

/** Keeping the R3F root alive prevents DOM labels being removed twice on camera changes. */
function SceneCameraRig({ position, target, revision, fitWidth, fitDepth, minDistance, maxDistance }: {
  position: readonly [number, number, number]; target: readonly [number, number, number];
  revision: number; fitWidth?: number; fitDepth?: number; minDistance: number; maxDistance: number;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const invalidate = useThree((state) => state.invalidate);
  const [x, initialY, z] = position;
  const [tx, ty, tz] = target;
  // Refit the top map after panel changes without resetting ordinary hand-operated orbit or zoom.
  const y = fitWidth !== undefined && fitDepth !== undefined && size.width > 0 && size.height > 0
    ? fitTopViewHeight(fitWidth, fitDepth, size.width, size.height)
    : initialY;

  useLayoutEffect(() => {
    const orbit = controls.current;
    if (orbit === null) return;
    const damping = orbit.enableDamping;
    orbit.enableDamping = false;
    // Reset pending drag/dolly deltas before jumping to the explicit viewport.
    orbit.reset();
    orbit.target.set(tx, ty, tz);
    camera.position.set(x, y, z);
    orbit.update();
    orbit.enableDamping = damping;
    camera.updateProjectionMatrix();
    invalidate();
  }, [camera, invalidate, revision, x, y, z, tx, ty, tz]);

  return <OrbitControls ref={controls} maxPolarAngle={Math.PI / 2.05} minDistance={minDistance} maxDistance={maxDistance} />;
}

/** Mount DOM annotations only after the initial camera and controls have settled. */
function ReadyLabels({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setReady(true)); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, []);
  return ready ? <>{children}</> : null;
}

const WHITE = '#eceff1';
const SELECTED = '#f59e0b';
const GLASS = '#b3cfe0';

/** 图层着色与告警阈值统一口径（SPEC §9.3：队列 ≥8 警告、≥15 严重）。 */
const QUEUE_VISUAL_BANDS = { warn: 8, critical: 15 };

function queueColor(value: number, warn = QUEUE_VISUAL_BANDS.warn, crit = QUEUE_VISUAL_BANDS.critical): string {
  if (value >= crit) return '#ef4444';
  if (value >= warn) return '#f59e0b';
  return '#22c55e';
}

function trafficColor(value: number): string {
  if (value > 100) return '#ef4444';
  if (value > 40) return '#f59e0b';
  return '#22c55e';
}

function severityFillColor(severity: CongestionSeverity): string {
  if (severity === 'critical') return '#ef4444';
  if (severity === 'warn') return '#f59e0b';
  if (severity === 'unknown') return '#cbd5e1';
  return '#22c55e';
}

function salesColor(cents15m: number): string {
  if (cents15m >= 180_000) return '#f59e0b';
  if (cents15m >= 60_000) return '#fcd34d';
  return '#bbf7d0';
}

export type SceneMode = 'detail' | 'shell' | 'white';

interface LayerColors {
  zoneFill: (zone: ZoneState) => string;
  zoneBadge: (zone: ZoneState) => string;
  zoneSeverity: (zone: ZoneState) => CongestionSeverity | undefined;
}

function layerColors(
  layer: ViewLayer,
  runtimeView?: RuntimeView | null,
  liveCongestionMap?: ReadonlyMap<string, LiveZoneCongestionState> | null,
  densityByZone?: ReadonlyMap<string, ZoneDensityEntry> | null,
): LayerColors {
  const rtZoneMap = runtimeView ? new Map(runtimeView.zoneStates.map((z) => [z.zoneId, z])) : null;
  const rtCheckoutMap = runtimeView ? new Map(runtimeView.checkoutStates.map((c) => [c.zoneId, c])) : null;
  const warnQueue = runtimeView?.agentPolicy?.checkoutWarnQueue ?? QUEUE_VISUAL_BANDS.warn;
  const critQueue = Math.max(warnQueue + 6, QUEUE_VISUAL_BANDS.critical);

  if (layer === 'queue') {
    return {
      zoneFill: (z) => {
        const rtc = rtCheckoutMap?.get(z.zoneId);
        if (rtc) {
          if (!rtc.feedOnline || rtc.queueLength === null) return '#cbd5e1';
          return queueColor(rtc.queueLength, warnQueue, critQueue);
        }
        const live = liveCongestionMap?.get(z.zoneId);
        if (live && (live.severity === 'critical' || live.severity === 'warn')) {
          return severityFillColor(live.severity);
        }
        const q = z.kpis[METRICS.queueLength];
        return isDecisionUsable(q) ? queueColor(q.value, warnQueue, critQueue) : '#e2e8f0';
      },
      zoneBadge: (z) => {
        const rtc = rtCheckoutMap?.get(z.zoneId);
        if (rtc) {
          if (!rtc.feedOnline || rtc.queueLength === null) return 'UNKNOWN（离线）';
          return `队列 ${rtc.queueLength} 人 · 开 ${rtc.openLanes}/${rtc.totalLanes} 台`;
        }
        const density = densityByZone?.get(z.zoneId);
        const live = liveCongestionMap?.get(z.zoneId);
        if (density && (density.tier === 'congested' || density.tier === 'busy') && density.densityPer100Sqm !== null) {
          const prefix = density.tier === 'congested' ? '实时拥堵' : '客流偏忙';
          return `${prefix} · ${density.densityPer100Sqm.toFixed(1)} 人/100m²`;
        }
        if (live && live.occupancy !== null && (live.severity === 'critical' || live.severity === 'warn')) {
          return live.severity === 'critical'
            ? `实时拥堵 · ${live.occupancy} 人 (${live.ratioPct}%)`
            : `客流偏忙 · ${live.occupancy} 人 (${live.ratioPct}%)`;
        }
        if (z.zoneType !== 'CHECKOUT') return '';
        const q = z.kpis[METRICS.queueLength];
        return isDecisionUsable(q) ? `队列 ${q.value} 人` : '无数据';
      },
      zoneSeverity: (z) => {
        const rtc = rtCheckoutMap?.get(z.zoneId);
        if (rtc) {
          if (!rtc.feedOnline || rtc.queueLength === null) return 'unknown';
          if (rtc.queueLength >= critQueue) return 'critical';
          if (rtc.queueLength >= warnQueue) return 'warn';
          return 'normal';
        }
        const density = densityByZone?.get(z.zoneId);
        if (density) {
          if (density.tier === 'congested') return 'critical';
          if (density.tier === 'busy') return 'warn';
        }
        const live = liveCongestionMap?.get(z.zoneId);
        if (live && (live.severity === 'critical' || live.severity === 'warn')) {
          return live.severity;
        }
        return undefined;
      },
    };
  }
  if (layer === 'traffic') {
    return {
      zoneFill: (z) => {
        const density = densityByZone?.get(z.zoneId);
        if (density) return density.fillHex;
        const live = liveCongestionMap?.get(z.zoneId);
        if (live) {
          return severityFillColor(live.severity);
        }
        const rtz = rtZoneMap?.get(z.zoneId);
        if (rtz) {
          if (!rtz.feedOnline || rtz.occupancy === null) return '#cbd5e1';
          return trafficColor(rtz.occupancy);
        }
        const t = z.kpis[METRICS.trafficCount];
        return isDecisionUsable(t) ? trafficColor(t.value) : '#e2e8f0';
      },
      zoneBadge: (z) => {
        const density = densityByZone?.get(z.zoneId);
        const live = liveCongestionMap?.get(z.zoneId);
        const rtz = rtZoneMap?.get(z.zoneId);
        if (rtz) {
          if (!rtz.feedOnline || rtz.occupancy === null) return 'UNKNOWN（离线）';
          if (density && density.densityPer100Sqm !== null) {
            return `${density.densityPer100Sqm.toFixed(1)} 人/100m² · ${density.tierLabel}`;
          }
          const tag = live?.severity === 'critical' ? ' · 拥堵' : live?.severity === 'warn' ? ' · 偏忙' : '';
          return rtz.capacityLimit !== null
            ? `在场 ${rtz.occupancy}/${rtz.capacityLimit} 人${tag}`
            : `在场 ${rtz.occupancy} 人${tag}`;
        }
        const t = z.kpis[METRICS.trafficCount];
        return isDecisionUsable(t) ? `客流 ${t.value} 人` : t !== undefined && t.stale ? '信号过期' : '无数据';
      },
      zoneSeverity: (z) => {
        const density = densityByZone?.get(z.zoneId);
        if (density) {
          if (density.tier === 'congested') return 'critical';
          if (density.tier === 'busy') return 'warn';
          if (density.tier === 'unknown') return 'unknown';
          return 'normal';
        }
        return liveCongestionMap?.get(z.zoneId)?.severity;
      },
    };
  }
  if (layer === 'stock') {
    return {
      zoneFill: (z) => {
        if (!runtimeView) return '#e2e8f0';
        const readings = runtimeView.stockReadings.filter((r) => r.key.zoneId === z.zoneId);
        if (readings.length === 0) return '#e2e8f0';
        if (readings.some((r) => r.status === 'UNKNOWN')) return '#cbd5e1';
        if (readings.some((r) => r.status === 'SHELF_OUT_BACKROOM_OK' || r.status === 'STORE_OUT')) return '#fca5a5';
        if (readings.some((r) => r.status === 'LOW')) return '#fcd34d';
        return '#bbf7d0';
      },
      zoneBadge: (z) => {
        if (!runtimeView) return '库存未覆盖';
        const readings = runtimeView.stockReadings.filter((r) => r.key.zoneId === z.zoneId);
        if (readings.length === 0) return '库存未覆盖';
        if (readings.some((r) => r.status === 'UNKNOWN')) return '库存 UNKNOWN';
        const outCount = readings.filter((r) => r.status === 'SHELF_OUT_BACKROOM_OK' || r.status === 'STORE_OUT').length;
        const lowCount = readings.filter((r) => r.status === 'LOW').length;
        if (outCount > 0) return `缺货 ${outCount} SKU`;
        if (lowCount > 0) return `低库存 ${lowCount} SKU`;
        return `库存正常 (${readings.length})`;
      },
      zoneSeverity: () => undefined,
    };
  }
  if (layer === 'sales') {
    return {
      zoneFill: (z) => {
        const rtz = rtZoneMap?.get(z.zoneId);
        if (rtz) {
          if (!rtz.feedOnline) return '#cbd5e1';
          if (rtz.recentRevenueCents15m === null) return '#e2e8f0';
          return salesColor(rtz.recentRevenueCents15m);
        }
        const s = z.kpis[METRICS.salesAmount];
        return isDecisionUsable(s) ? salesColor(Math.round(s.value * 100)) : '#e2e8f0';
      },
      zoneBadge: (z) => {
        const rtz = rtZoneMap?.get(z.zoneId);
        if (rtz) {
          if (!rtz.feedOnline) return '销售 UNKNOWN';
          return `今日 ¥${Math.round(rtz.revenueCentsToday / 100)}`;
        }
        const s = z.kpis[METRICS.salesAmount];
        return isDecisionUsable(s) ? `¥${Math.round(s.value)}` : '无销售数据';
      },
      zoneSeverity: () => undefined,
    };
  }
  if (layer === 'coverage') {
    return {
      zoneFill: (z) => (z.coverage.unknownCount > 0 || z.coverage.staleCount > 0 ? '#fde68a' : '#bbf7d0'),
      zoneBadge: (z) => (z.coverage.unknownCount > 0 || z.coverage.staleCount > 0 ? `缺口 ${z.coverage.unknownCount + z.coverage.staleCount}` : '覆盖正常'),
      zoneSeverity: () => undefined,
    };
  }
  return {
    zoneFill: () => '#eef2f6',
    zoneBadge: () => '',
    zoneSeverity: () => undefined,
  };
}

/** 按 fixtureType 语义化的白膜组合体（原点底部中心，Y 轴向上）——仅白膜模式使用。 */
function WhiteFixture({ fixture: f, selected }: { fixture: Fixture; selected: boolean }) {
  const color = selected ? SELECTED : WHITE;
  const soft = selected ? SELECTED : '#f8fafc';
  switch (f.fixtureType) {
    case 'GONDOLA':
      return (
        <group>
          <mesh position={[0, 0.05, 0]}>
            <boxGeometry args={[f.widthM, 0.1, f.depthM]} />
            <meshStandardMaterial color={color} />
          </mesh>
          {[0.5, 0.95, 1.4].map((y) => (
            <mesh key={y} position={[0, y, 0]}>
              <boxGeometry args={[f.widthM, 0.06, f.depthM]} />
              <meshStandardMaterial color={soft} />
            </mesh>
          ))}
          <mesh position={[0, f.heightM / 2, -f.depthM / 2 + 0.03]}>
            <boxGeometry args={[f.widthM, f.heightM, 0.06]} />
            <meshStandardMaterial color={color} />
          </mesh>
        </group>
      );
    case 'CHECKOUT':
      return (
        <group>
          <mesh position={[0, 0.45, 0]}>
            <boxGeometry args={[f.widthM, 0.9, f.depthM]} />
            <meshStandardMaterial color={color} />
          </mesh>
          <mesh position={[-f.widthM * 0.2, 1.0, 0]}>
            <boxGeometry args={[f.widthM * 0.6, 0.2, f.depthM * 0.7]} />
            <meshStandardMaterial color={selected ? SELECTED : '#cbd5e1'} />
          </mesh>
          <mesh position={[f.widthM * 0.32, 1.15, 0]}>
            <boxGeometry args={[0.35, 0.5, 0.4]} />
            <meshStandardMaterial color={selected ? SELECTED : '#94a3b8'} />
          </mesh>
        </group>
      );
    case 'FREEZER':
      return (
        <group>
          <mesh position={[0, f.heightM / 2, -0.05]}>
            <boxGeometry args={[f.widthM, f.heightM, f.depthM]} />
            <meshStandardMaterial color={color} />
          </mesh>
          <mesh position={[0, f.heightM / 2, f.depthM / 2 + 0.01]}>
            <boxGeometry args={[f.widthM * 0.94, f.heightM * 0.85, 0.02]} />
            <meshStandardMaterial color={GLASS} transparent opacity={0.55} />
          </mesh>
        </group>
      );
    case 'PRODUCE_ISLAND':
      return (
        <group>
          <mesh position={[0, 0.35, 0]}>
            <boxGeometry args={[f.widthM, 0.7, f.depthM]} />
            <meshStandardMaterial color={color} />
          </mesh>
          <mesh position={[0, 0.78, 0]}>
            <boxGeometry args={[f.widthM * 1.05, 0.12, f.depthM * 1.05]} />
            <meshStandardMaterial color={selected ? SELECTED : '#d1e7dd'} />
          </mesh>
        </group>
      );
    case 'DELI_COUNTER':
      return (
        <group>
          <mesh position={[0, 0.5, 0]}>
            <boxGeometry args={[f.widthM, 1.0, f.depthM]} />
            <meshStandardMaterial color={color} />
          </mesh>
          <mesh position={[0, 1.2, f.depthM * 0.15]}>
            <boxGeometry args={[f.widthM * 0.96, 0.4, f.depthM * 0.5]} />
            <meshStandardMaterial color={GLASS} transparent opacity={0.5} />
          </mesh>
        </group>
      );
    case 'DOOR':
      return (
        <mesh position={[0, f.heightM / 2, 0]}>
          <boxGeometry args={[f.widthM, f.heightM, Math.max(f.depthM, 0.12)]} />
          <meshStandardMaterial color={selected ? SELECTED : '#cfd8dc'} />
        </mesh>
      );
    default:
      return (
        <mesh position={[0, f.heightM / 2, 0]}>
          <boxGeometry args={[f.widthM, f.heightM, f.depthM]} />
          <meshStandardMaterial color={color} />
        </mesh>
      );
  }
}

/** approved GLB：按布局高度统一缩放、底部中心对齐（资产换皮不改业务 ID）。 */
function AssetModel({ url, fixture }: { url: string; fixture?: Fixture }) {
  const gltf = useGLTF(url);
  const model = useMemo(() => {
    const inner = gltf.scene.clone(true);
    if (fixture === undefined) return inner; // 整店外壳：原生尺寸原点，不做缩放
    inner.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(inner);
    const size = box.getSize(new THREE.Vector3());
    const scale = size.y > 0 ? fixture.heightM / size.y : 1;
    inner.scale.setScalar(scale);
    inner.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(inner);
    const center = scaledBox.getCenter(new THREE.Vector3());
    inner.position.set(-center.x, -scaledBox.min.y, -center.z);
    return inner;
  }, [gltf, fixture]);
  return <primitive object={model} />;
}

function FixtureNode({ fixture: f, selected, glbUrl, onSelect }: { fixture: Fixture; selected: boolean; glbUrl?: string; onSelect: (id: string) => void }) {
  const handleClick = (e: ThreeEvent<MouseEvent>): void => {
    e.stopPropagation();
    onSelect(f.fixtureId);
  };
  return (
    <group position={[f.x, 0, f.z]} rotation={[0, f.rotationY, 0]} onPointerDown={handleClick}>
      {glbUrl === undefined ? (
        <WhiteFixture fixture={f} selected={selected} />
      ) : (
        <Suspense fallback={<WhiteFixture fixture={f} selected={selected} />}>
          <AssetModel url={glbUrl} fixture={f} />
        </Suspense>
      )}
    </group>
  );
}

/**
 * 整店外壳：点击网格按节点名前缀拾取设施（F001__… → fixtureId F001）；
 * 非设施网格（SHELL 地板/墙）不拦截事件，让下层的分区平面/地面接住。
 */
function ShellModel({ url, onSelect }: { url: string; onSelect: (id: string | null) => void }) {
  const handleClick = (e: ThreeEvent<MouseEvent>): void => {
    const name = e.object.name ?? '';
    const fixtureId = /^((F\d+))__/.exec(name)?.[1];
    if (fixtureId !== undefined) {
      e.stopPropagation();
      onSelect(fixtureId);
    }
    // 非设施网格不 stopPropagation：事件继续交给分区平面与地面。
  };
  return (
    <Suspense fallback={null}>
      <group onPointerDown={handleClick}>
        <AssetModel url={url} />
      </group>
    </Suspense>
  );
}

function ZoneNode({
  zone,
  name,
  labelVisible,
  planeVisible,
  rect,
  fill,
  badge,
  severity,
  isCheckout = false,
  selected,
  shellMode,
  onSelect,
}: {
  zone: ZoneState;
  name: string;
  labelVisible: boolean;
  planeVisible: boolean;
  rect: readonly [number, number, number, number];
  fill: string;
  badge: string;
  severity?: CongestionSeverity;
  isCheckout?: boolean;
  selected: boolean;
  shellMode: boolean;
  onSelect: (id: string) => void;
}) {
  const [x0, z0, x1, z1] = rect;
  const w = Math.max(0.5, x1 - x0);
  const d = Math.max(0.5, z1 - z0);
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const handleClick = (e: ThreeEvent<MouseEvent>): void => {
    e.stopPropagation();
    onSelect(zone.zoneId);
  };
  const showCongestionBorder = shellMode && planeVisible && (severity === 'critical' || severity === 'warn');
  const borderColor = severity === 'critical' ? '#dc2626' : '#d97706';
  const borderThickness = severity === 'critical' ? 0.36 : 0.26;
  // shell 模式：按实时拥堵等级分级透显地面热力（严重拥堵醒目泛红、偏忙琥珀、顺畅柔和淡绿），避免「标红却白地」的视觉脱节
  const opacity = shellMode
    ? selected
      ? 0.5
      : severity === 'critical'
        ? 0.36
        : severity === 'warn'
          ? 0.24
          : severity === 'normal'
            ? 0.09
            : severity === 'unknown'
              ? 0.18
              : badge === '' && !selected
                ? 0.02
                : 0.22
    : selected
      ? 0.98
      : 0.8;
  // 收银区标签落在南侧出口边缘，避免挡住台前实时排队人群；其他分区居中悬浮
  const labelPos: [number, number, number] = isCheckout
    ? [cx, shellMode ? 2.05 : 0.6, z1 + 1.4]
    : [cx, shellMode ? 2.6 : 0.6, cz];
  return (
    <group>
      <mesh position={[cx, 0.034, cz]} rotation={[-Math.PI / 2, 0, 0]} visible={planeVisible} renderOrder={2} onPointerDown={planeVisible ? handleClick : undefined}>
        <planeGeometry args={[w, d]} />
        <meshBasicMaterial
          color={fill}
          transparent
          opacity={opacity}
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-1}
          polygonOffsetUnits={-1}
        />
      </mesh>
      {showCongestionBorder && (
        <group position={[cx, 0.048, cz]}>
          <mesh position={[0, 0, -d / 2 + borderThickness / 2]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[w, borderThickness]} />
            <meshBasicMaterial color={borderColor} transparent opacity={0.88} depthWrite={false} />
          </mesh>
          <mesh position={[0, 0, d / 2 - borderThickness / 2]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[w, borderThickness]} />
            <meshBasicMaterial color={borderColor} transparent opacity={0.88} depthWrite={false} />
          </mesh>
          <mesh position={[-w / 2 + borderThickness / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[borderThickness, d]} />
            <meshBasicMaterial color={borderColor} transparent opacity={0.88} depthWrite={false} />
          </mesh>
          <mesh position={[w / 2 - borderThickness / 2, 0, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={3}>
            <planeGeometry args={[borderThickness, d]} />
            <meshBasicMaterial color={borderColor} transparent opacity={0.88} depthWrite={false} />
          </mesh>
        </group>
      )}
      <SceneHtml position={labelPos} center zIndexRange={[10, 0]} style={{visibility:labelVisible ? 'visible' : 'hidden'}}>
        <div
          className={`zone-label${selected ? ' is-selected' : ''}`}
          data-severity={severity ?? 'none'}
          style={{ pointerEvents: 'none' }}
        >
          <strong>{name.split(' / ')[0]}</strong>
          {badge !== '' && <span>{badge}</span>}
        </div>
      </SceneHtml>
    </group>
  );
}

function FaultBeaconNode({
  overlay,
  visible,
  onFocus,
}: {
  overlay: ActiveTwinFaultOverlay;
  visible: boolean;
  onFocus?: (id: PresetFaultScenarioId) => void;
}) {
  const [x, y, z] = overlay.beaconPosition;
  const ringColor = overlay.severity === 'CRITICAL' ? '#dc2626' : '#d97706';
  const discColor = overlay.severity === 'CRITICAL' ? '#ef4444' : '#f59e0b';
  const outerRadius = overlay.ringRadiusM;
  const innerRadius = Math.max(1.2, outerRadius - 0.55);

  return (
    <group visible={visible}>
      <mesh position={[x, y, z]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
        <circleGeometry args={[innerRadius, 40]} />
        <meshBasicMaterial color={discColor} transparent opacity={0.16} depthWrite={false} />
      </mesh>
      <mesh position={[x, y + 0.02, z]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={5}>
        <ringGeometry args={[innerRadius, outerRadius, 44]} />
        <meshBasicMaterial color={ringColor} transparent opacity={0.9} depthWrite={false} />
      </mesh>
      <mesh position={[x, 2.25, z]}>
        <cylinderGeometry args={[0.13, 0.13, 4.3, 20]} />
        <meshStandardMaterial color={ringColor} emissive={ringColor} emissiveIntensity={0.45} roughness={0.28} metalness={0.35} />
      </mesh>
      <mesh position={[x, 4.5, z]}>
        <octahedronGeometry args={[0.45, 1]} />
        <meshPhysicalMaterial color={ringColor} emissive={ringColor} emissiveIntensity={0.55} roughness={0.18} metalness={0.22} clearcoat={1} clearcoatRoughness={0.12} />
      </mesh>
      <SceneHtml
        position={[x, 5.45, z]}
        center
        zIndexRange={[14, 0]}
        style={{ visibility: visible ? 'visible' : 'hidden' }}
      >
        <button
          type="button"
          className="scene-fault-beacon"
          data-severity={overlay.severity}
          data-testid={`scene-fault-beacon-${overlay.id}`}
          onClick={() => onFocus?.(overlay.id)}
        >
          <span className="scene-fault-beacon-head">
            <span className="scene-fault-beacon-code">{overlay.code}</span>
            <strong>{overlay.title}</strong>
          </span>
          <span className="scene-fault-beacon-metric">{overlay.liveMetric}</span>
        </button>
      </SceneHtml>
    </group>
  );
}

/** 3D 方案预演空间叠层：现状 vs 预演对比柱、目标光环、增援通道标牌与补货轨迹，完全由真实分叉推演数据驱动。 */
function ScenarioPreviewOverlay3D({
  model,
  visible,
}: {
  model: ScenarioPreview3DModel;
  visible: boolean;
}) {
  const [ax, ay, az] = model.anchorPosition;
  const { barPair, laneMarkers, replenishRoute, zoneBounds } = model;
  const baselineColor = barPair.improved ? '#e11d48' : '#64748b';
  const previewColor = barPair.improved ? '#10b981' : '#7c3aed';
  const pillarOffsetX = 1.85;
  // 货架预演柱体放在货架侧前方通道内，避免与货架实体穿插；收银预演柱体放在收银区中心上方
  const pillarZ = model.targetType === 'STOCK' ? az + 2.4 : az;
  const pillarBaseY = ay + 0.08;
  const calloutY = Math.max(barPair.baselineHeightM, barPair.previewHeightM) + 3.15;

  const routeSegments = useMemo(() => {
    if (!replenishRoute || replenishRoute.waypoints.length < 2) return [];
    const segs: Array<{
      key: string;
      mid: [number, number, number];
      length: number;
      rotY: number;
    }> = [];
    for (let i = 0; i < replenishRoute.waypoints.length - 1; i += 1) {
      const a = replenishRoute.waypoints[i]!;
      const b = replenishRoute.waypoints[i + 1]!;
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      segs.push({
        key: `seg-${i}`,
        mid: [(a[0] + b[0]) / 2, 0.16, (a[2] + b[2]) / 2],
        length: len,
        rotY: Math.atan2(dx, dz),
      });
    }
    return segs;
  }, [replenishRoute]);

  return (
    <group visible={visible}>
      {/* 目标区域半透明紫罗兰底衬 */}
      {zoneBounds && (
        <mesh
          position={[(zoneBounds[0] + zoneBounds[2]) / 2, 0.07, (zoneBounds[1] + zoneBounds[3]) / 2]}
          rotation={[-Math.PI / 2, 0, 0]}
        >
          <planeGeometry args={[Math.max(2, zoneBounds[2] - zoneBounds[0]), Math.max(2, zoneBounds[3] - zoneBounds[1])]} />
          <meshBasicMaterial color="#7c3aed" transparent opacity={0.14} depthWrite={false} />
        </mesh>
      )}

      {/* 双层全息定位光环 */}
      <mesh position={[ax, 0.095, az]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[Math.max(1.2, model.ringRadiusM - 0.55), model.ringRadiusM, 48]} />
        <meshBasicMaterial color="#7c3aed" transparent opacity={0.84} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[ax, 0.088, az]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[Math.max(1.1, model.ringRadiusM - 0.55), 48]} />
        <meshBasicMaterial color="#a78bfa" transparent opacity={0.18} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>

      {/* 对比底座平台 */}
      <mesh position={[ax, pillarBaseY, pillarZ]}>
        <boxGeometry args={[5.8, 0.14, 2.0]} />
        <meshStandardMaterial color="#1e1b4b" roughness={0.45} metalness={0.15} />
      </mesh>

      {/* 左柱：维持现状（Baseline） */}
      <mesh position={[ax - pillarOffsetX, pillarBaseY + barPair.baselineHeightM / 2 + 0.07, pillarZ]} castShadow>
        <boxGeometry args={[1.3, barPair.baselineHeightM, 1.3]} />
        <meshStandardMaterial
          color={baselineColor}
          emissive={baselineColor}
          emissiveIntensity={0.28}
          transparent
          opacity={0.88}
          roughness={0.32}
        />
      </mesh>
      <SceneHtml
        position={[ax - pillarOffsetX, pillarBaseY + barPair.baselineHeightM + 0.72, pillarZ]}
        center
        zIndexRange={[12, 0]}
        style={{ visibility: visible ? 'visible' : 'hidden' }}
      >
        <div className="scene-preview-bar-chip" data-role="baseline">
          <span>现状</span>
          <strong>
            {barPair.baselineValue}
            {barPair.unit}
          </strong>
        </div>
      </SceneHtml>

      {/* 右柱：当前预演方案（Preview） */}
      <mesh position={[ax + pillarOffsetX, pillarBaseY + barPair.previewHeightM / 2 + 0.07, pillarZ]} castShadow>
        <boxGeometry args={[1.3, barPair.previewHeightM, 1.3]} />
        <meshStandardMaterial
          color={previewColor}
          emissive={previewColor}
          emissiveIntensity={0.38}
          transparent
          opacity={0.94}
          roughness={0.26}
        />
      </mesh>
      <SceneHtml
        position={[ax + pillarOffsetX, pillarBaseY + barPair.previewHeightM + 0.72, pillarZ]}
        center
        zIndexRange={[12, 0]}
        style={{ visibility: visible ? 'visible' : 'hidden' }}
      >
        <div
          className="scene-preview-bar-chip"
          data-role="preview"
          data-improved={barPair.improved ? 'true' : undefined}
        >
          <span>预演</span>
          <strong>
            {barPair.previewValue}
            {barPair.unit}
          </strong>
        </div>
      </SceneHtml>

      {/* 增开收银台 3D 通道激活标牌 */}
      {laneMarkers.map((marker) => (
        <group key={marker.id} position={[marker.position[0], 0, marker.position[2]]}>
          <mesh position={[0, 0.11, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.75, 1.2, 24]} />
            <meshBasicMaterial color="#10b981" transparent opacity={0.9} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, 1.7, 0]}>
            <cylinderGeometry args={[0.14, 0.24, 3.2, 16]} />
            <meshStandardMaterial
              color="#10b981"
              emissive="#059669"
              emissiveIntensity={0.65}
              transparent
              opacity={0.85}
              roughness={0.25}
            />
          </mesh>
          <SceneHtml
            position={[0, 3.65, 0]}
            center
            zIndexRange={[12, 0]}
            style={{ visibility: visible ? 'visible' : 'hidden' }}
          >
            <div className="scene-preview-lane-chip">{marker.label}</div>
          </SceneHtml>
        </group>
      ))}

      {/* 加急补货 3D 后仓→货架补货走廊与移动托盘 */}
      {replenishRoute && (
        <group>
          {routeSegments.map((seg) => (
            <mesh key={seg.key} position={seg.mid} rotation={[0, seg.rotY, 0]}>
              <boxGeometry args={[0.45, 0.08, seg.length]} />
              <meshStandardMaterial
                color="#8b5cf6"
                emissive="#7c3aed"
                emissiveIntensity={0.6}
                transparent
                opacity={0.82}
              />
            </mesh>
          ))}
          {/* 后仓起点标记 */}
          <mesh position={[replenishRoute.from[0], 0.14, replenishRoute.from[2]]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.9, 1.4, 24]} />
            <meshBasicMaterial color="#7c3aed" transparent opacity={0.85} side={THREE.DoubleSide} />
          </mesh>
          {/* 动态补货托盘推车 */}
          <group position={[replenishRoute.carrierPosition[0], replenishRoute.carrierPosition[1], replenishRoute.carrierPosition[2]]}>
            <mesh castShadow>
              <boxGeometry args={[1.35, 0.9, 1.0]} />
              <meshStandardMaterial
                color="#10b981"
                emissive="#059669"
                emissiveIntensity={0.45}
                roughness={0.3}
              />
            </mesh>
            <SceneHtml
              position={[0, 1.2, 0]}
              center
              zIndexRange={[12, 0]}
              style={{ visibility: visible ? 'visible' : 'hidden' }}
            >
              <div className="scene-preview-route-chip">{replenishRoute.qtyLabel}</div>
            </SceneHtml>
          </group>
        </group>
      )}

      {/* 顶部悬浮 3D 预演总览标牌 */}
      <SceneHtml
        position={[ax, calloutY, pillarZ]}
        center
        zIndexRange={[13, 0]}
        style={{ visibility: visible ? 'visible' : 'hidden' }}
      >
        <div
          className="scene-preview-callout"
          data-improved={barPair.improved ? 'true' : undefined}
          data-testid="scene-preview-callout"
        >
          <div className="scene-preview-callout-head">
            <span className="scene-preview-callout-tag">3D 预演 · T+{model.tMin}m</span>
            <strong>{model.targetTitle}</strong>
          </div>
          <div className="scene-preview-callout-summary">{barPair.summaryText}</div>
        </div>
      </SceneHtml>
    </group>
  );
}

/**
 * 实时 Agent 响应 3D 空间可视化（直接投影运行内核 activeTasks 与 alertEpisodes，零虚构数据）：
 * - 补货任务：后仓→货架发光正交补货走廊 + 3D 补货手推车（含货箱与警示灯）+ 可点击定位标签
 * - 收银支援开台：翡翠绿开台通道光柱与地环 + 可点击定位标签
 * - 区域拥堵导流：地面警戒光环与实时占比标签
 */
function LiveAgentResponses3D({
  model,
  visible,
  showCrowdingRings,
  showCrowdingChips = true,
  onFocus,
}: {
  model: LiveAgentResponse3DModel;
  visible: boolean;
  showCrowdingRings: boolean;
  showCrowdingChips?: boolean;
  onFocus?: (focus: AgentResponse3DFocus) => void;
}) {
  const routeSegmentGroups = useMemo(() => {
    return model.replenishRoutes.map((route) => {
      const segments: {
        key: string;
        mid: [number, number, number];
        length: number;
        rotY: number;
      }[] = [];
      for (let i = 0; i < route.waypoints.length - 1; i += 1) {
        const a = route.waypoints[i]!;
        const b = route.waypoints[i + 1]!;
        const dx = b[0] - a[0];
        const dz = b[2] - a[2];
        const length = Math.hypot(dx, dz);
        if (length < 0.08) continue;
        segments.push({
          key: `${route.taskId}-seg-${i}`,
          mid: [(a[0] + b[0]) / 2, 0.13, (a[2] + b[2]) / 2],
          length,
          rotY: Math.atan2(dx, dz),
        });
      }
      return { route, segments };
    });
  }, [model.replenishRoutes]);

  if (!visible || model.totalActiveCount === 0) return null;

  return (
    <group name="live-agent-responses-3d">
      {/* 1. 活跃补货走廊与 3D 补货推车 */}
      {routeSegmentGroups.map(({ route, segments }, routeIndex) => {
        const corridorColor = route.expedited ? '#f59e0b' : route.isAgentDriven ? '#0ea5e9' : '#14b8a6';
        const corridorEmissive = route.expedited ? '#d97706' : route.isAgentDriven ? '#0284c7' : '#0d9488';
        const crateColor = route.expedited ? '#fbbf24' : '#38bdf8';
        const chipHeight = 2.05 + (routeIndex % 3) * 0.9;
        return (
          <group key={route.taskId}>
            {segments.map((seg) => (
              <mesh key={seg.key} position={seg.mid} rotation={[0, seg.rotY, 0]}>
                <boxGeometry args={[0.38, 0.07, seg.length]} />
                <meshStandardMaterial
                  color={corridorColor}
                  emissive={corridorEmissive}
                  emissiveIntensity={0.62}
                  transparent
                  opacity={0.86}
                  roughness={0.32}
                />
              </mesh>
            ))}

            {/* 后仓发车点光环 */}
            <mesh position={[route.from[0], 0.14, route.from[2]]} rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[0.65, 1.05, 24]} />
              <meshBasicMaterial color={corridorColor} transparent opacity={0.85} side={THREE.DoubleSide} />
            </mesh>

            {/* 目标货架落位光环 */}
            <mesh position={[route.to[0], 0.14, route.to[2]]} rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[0.85, 1.35, 28]} />
              <meshBasicMaterial color={corridorColor} transparent opacity={0.9} side={THREE.DoubleSide} />
            </mesh>

            {/* 3D 补货推车实体（底盘 + 扶手 + 货箱 + 顶部状态灯） */}
            <group position={[route.carrierPosition[0], 0, route.carrierPosition[2]]} rotation={[0, route.carrierYaw, 0]}>
              {/* 推车底盘 */}
              <mesh position={[0, 0.24, 0]} castShadow>
                <boxGeometry args={[0.92, 0.12, 1.32]} />
                <meshStandardMaterial color="#334155" metalness={0.55} roughness={0.38} />
              </mesh>
              {/* 四轮 */}
              {(
                [
                  [-0.36, 0.1, -0.48],
                  [0.36, 0.1, -0.48],
                  [-0.36, 0.1, 0.48],
                  [0.36, 0.1, 0.48],
                ] as const
              ).map(([wx, wy, wz], idx) => (
                <mesh key={idx} position={[wx, wy, wz]} rotation={[0, 0, Math.PI / 2]}>
                  <cylinderGeometry args={[0.1, 0.1, 0.08, 12]} />
                  <meshStandardMaterial color="#0f172a" roughness={0.75} />
                </mesh>
              ))}
              {/* 推杆扶手 */}
              <mesh position={[-0.38, 0.72, -0.6]}>
                <cylinderGeometry args={[0.03, 0.03, 0.92, 8]} />
                <meshStandardMaterial color="#cbd5e1" metalness={0.75} roughness={0.25} />
              </mesh>
              <mesh position={[0.38, 0.72, -0.6]}>
                <cylinderGeometry args={[0.03, 0.03, 0.92, 8]} />
                <meshStandardMaterial color="#cbd5e1" metalness={0.75} roughness={0.25} />
              </mesh>
              <mesh position={[0, 1.15, -0.6]} rotation={[0, 0, Math.PI / 2]}>
                <cylinderGeometry args={[0.032, 0.032, 0.8, 8]} />
                <meshStandardMaterial color="#e2e8f0" metalness={0.7} roughness={0.28} />
              </mesh>
              {/* 堆叠补货周转箱 */}
              <mesh position={[0, 0.54, 0.06]} castShadow>
                <boxGeometry args={[0.78, 0.48, 0.96]} />
                <meshStandardMaterial color={crateColor} roughness={0.42} metalness={0.08} />
              </mesh>
              <mesh position={[0, 0.94, 0.02]} castShadow>
                <boxGeometry args={[0.66, 0.34, 0.78]} />
                <meshStandardMaterial
                  color={route.expedited ? '#fef3c7' : '#e0f2fe'}
                  emissive={corridorEmissive}
                  emissiveIntensity={0.22}
                  roughness={0.48}
                />
              </mesh>
              {/* 顶部响应信标 */}
              <mesh position={[0, 1.24, 0.02]}>
                <cylinderGeometry args={[0.11, 0.14, 0.22, 16]} />
                <meshStandardMaterial
                  color={corridorColor}
                  emissive={corridorEmissive}
                  emissiveIntensity={0.85}
                  roughness={0.22}
                />
              </mesh>

              <SceneHtml position={[0, chipHeight, 0]} center zIndexRange={[11, 0]}>
                <button
                  type="button"
                  className="scene-agent-chip"
                  data-kind={route.expedited ? 'expedited' : 'replenish'}
                  data-testid={`scene-agent-replenish-${route.taskId}`}
                  onClick={() => onFocus?.(route.focus)}
                >
                  <span className="scene-agent-chip-dot" aria-hidden="true" />
                  <span>{route.label}</span>
                  <span className="scene-agent-chip-meta">{route.remainingMin}m</span>
                </button>
              </SceneHtml>
            </group>
          </group>
        );
      })}

      {/* 2. 活跃收银支援开台信标 */}
      {model.checkoutSupports.map((support) => (
        <group key={support.taskId} position={[support.position[0], 0, support.position[2]]}>
          <mesh position={[0, 0.11, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.85, 1.35, 28]} />
            <meshBasicMaterial color="#10b981" transparent opacity={0.92} side={THREE.DoubleSide} />
          </mesh>
          <mesh position={[0, 1.65, 0]}>
            <cylinderGeometry args={[0.13, 0.22, 3.1, 16]} />
            <meshStandardMaterial
              color="#10b981"
              emissive="#059669"
              emissiveIntensity={0.75}
              transparent
              opacity={0.82}
              roughness={0.22}
            />
          </mesh>
          <mesh position={[0, 3.3, 0]}>
            <octahedronGeometry args={[0.32, 0]} />
            <meshStandardMaterial
              color="#6ee7b7"
              emissive="#10b981"
              emissiveIntensity={0.85}
              roughness={0.2}
            />
          </mesh>
          <SceneHtml position={[0, 3.95, 0]} center zIndexRange={[11, 0]}>
            <button
              type="button"
              className="scene-agent-chip"
              data-kind="checkout"
              data-testid={`scene-agent-checkout-${support.taskId}`}
              onClick={() => onFocus?.(support.focus)}
            >
              <span className="scene-agent-chip-dot" aria-hidden="true" />
              <span>{support.label}</span>
              <span className="scene-agent-chip-meta">
                {support.openLanes}/{support.totalLanes}台
              </span>
            </button>
          </SceneHtml>
        </group>
      ))}

      {/* 3. 实时人群密集簇地面警戒光环（直接套在人群最密集的位置；当分区标签已显示拥堵数据时隐藏重复浮动卡片避免文字重叠） */}
      {showCrowdingRings && model.crowdingRings.slice(0, 3).map((ring) => {
        const isCritical = ring.severity === 'CRITICAL';
        const ringColor = isCritical ? '#ef4444' : '#f59e0b';
        const innerR = Math.max(1.6, ring.radiusM - 0.55);
        return (
          <group key={ring.episodeId} position={[ring.center[0], 0, ring.center[2]]}>
            <mesh position={[0, 0.095, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={5}>
              <ringGeometry args={[innerR, ring.radiusM, 44]} />
              <meshBasicMaterial
                color={ringColor}
                transparent
                opacity={0.9}
                side={THREE.DoubleSide}
                depthWrite={false}
                polygonOffset
                polygonOffsetFactor={-1}
                polygonOffsetUnits={-1}
              />
            </mesh>
            <mesh position={[0, 0.09, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={5}>
              <ringGeometry args={[Math.max(0.8, innerR * 0.55), Math.max(1.05, innerR * 0.55 + 0.22), 36]} />
              <meshBasicMaterial color={ringColor} transparent opacity={0.62} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>
            <mesh position={[0, 0.075, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
              <circleGeometry args={[innerR, 36]} />
              <meshBasicMaterial color={ringColor} transparent opacity={isCritical ? 0.22 : 0.14} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>
            {showCrowdingChips && (
              <SceneHtml position={[0, 4.9, 0]} center zIndexRange={[11, 0]}>
                <button
                  type="button"
                  className="scene-agent-chip"
                  data-kind={isCritical ? 'crowding-critical' : 'crowding'}
                  data-testid={`scene-agent-crowding-${ring.zoneId}`}
                  onClick={() => onFocus?.(ring.focus)}
                >
                  <span className="scene-agent-chip-dot" aria-hidden="true" />
                  <span>{ring.label}</span>
                </button>
              </SceneHtml>
            )}
          </group>
        );
      })}
    </group>
  );
}

export function Scene({ snapshot, layout, manifest, mode = 'detail', roofMode = 'cutaway', cameraView = 'overview', cameraRevision = 0, showLabels = true, fixedCenter, referenceRegions, componentId, weather = 'sunny', reducedMotion = false, cityPaused = false, cloudQuality = 'low', economy = true, showCustomers = true, customersPaused = false, operatingOccupancy, operatingOccupancyLabel = '平均在场估算', active = true, stocked = true, f032Trial = false, pilotTrials = [], fillRequest, runtimeView, runtimePaused = false, showPerfStats = false, activeFaultOverlays = [], onFocusFaultOverlay, scenarioPreview = null, liveAgentResponses, onFocusAgentResponse, densityOverlayEnabled = true, onCloseDensityOverlay }: { snapshot: TwinSnapshot; layout: StoreLayout; manifest: AssetManifest; mode?: SceneMode; roofMode?: RoofMode; cameraView?: CameraView; cameraRevision?: number; showLabels?: boolean; fixedCenter?: readonly [number, number]; referenceRegions?: ReferenceRegion[]; componentId?: ComponentSampleId; weather?: SimulatedWeather; reducedMotion?: boolean; cityPaused?: boolean; cloudQuality?: 'off'|'low'|'high'; economy?: boolean; showCustomers?: boolean; customersPaused?: boolean; operatingOccupancy?: Record<string,number>; operatingOccupancyLabel?: string; active?: boolean; stocked?: boolean; f032Trial?: boolean; pilotTrials?: readonly string[]; fillRequest?:SameSkuFillRequest; runtimeView?: RuntimeView | null; runtimePaused?: boolean; showPerfStats?: boolean; activeFaultOverlays?: readonly ActiveTwinFaultOverlay[]; onFocusFaultOverlay?: (id: PresetFaultScenarioId) => void; scenarioPreview?: ScenarioPreview3DModel | null; liveAgentResponses?: LiveAgentResponse3DModel; onFocusAgentResponse?: (focus: AgentResponse3DFocus) => void; densityOverlayEnabled?: boolean; onCloseDensityOverlay?: () => void }) {
  const [perfMetrics, setPerfMetrics] = useState<string | null>(null);
  const [liveCrowdByZone, setLiveCrowdByZone] = useState<ReadonlyMap<string, LiveZoneCrowdSample> | null>(null);
  useEffect(() => {
    if (!runtimeView) setLiveCrowdByZone(null);
  }, [runtimeView]);
  const liveCongestionMap = useMemo(() => {
    if (!runtimeView) return null;
    const list = evaluateLiveZoneCongestion(runtimeView, layout, liveCrowdByZone);
    return new Map<string, LiveZoneCongestionState>(list.map((item) => [item.zoneId, item]));
  }, [runtimeView, layout, liveCrowdByZone]);
  const densityOverlayModel = useMemo(
    () =>
      densityOverlayEnabled
        ? buildZoneDensityOverlayModel(layout, runtimeView ?? null, snapshot, liveCrowdByZone, operatingOccupancy)
        : null,
    [densityOverlayEnabled, layout, runtimeView, snapshot, liveCrowdByZone, operatingOccupancy],
  );
  const realtimeAgentResponses = useMemo(() => {
    if (!runtimeView) return liveAgentResponses;
    return buildLiveAgentResponse3DModel(runtimeView, layout, liveCrowdByZone);
  }, [runtimeView, layout, liveCrowdByZone, liveAgentResponses]);
  const layer = useWorkbench((s) => s.layer);
  const selection = useWorkbench((s) => s.selection);
  const select = useWorkbench((s) => s.select);
  const colors = layerColors(layer, runtimeView, liveCongestionMap, densityOverlayModel?.byZoneId ?? null);
  const shellMode = mode === 'shell' && manifest.shellUrl !== undefined;
  const detailed = mode === 'detail';
  // These image-inferred shelves are visual skins only; never enter snapshot or selection.
  const checkoutSigns = useMemo(() => referenceRegions ? buildReferenceCheckoutSigns(layout.fixtures) : [], [layout, referenceRegions]);
  const referenceDisplays = useMemo(() => referenceRegions ? buildReferenceDisplayFixtures(layout) : [], [layout, referenceRegions]);
  const zoneById = useMemo(() => Object.fromEntries(Object.values(snapshot.zones).map((z) => [z.zoneId, z])), [snapshot]);

  const zoneRects = useMemo(
    () =>
      new Map(
        layout.zones.map((z) => {
          const poly = z.polygonM ?? [];
          const xs = poly.map((p) => p[0]);
          const zs = poly.map((p) => p[1]);
          return [z.zoneId, [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] as const];
        }),
      ),
    [layout],
  );

  // 布局坐标为居中原点（老概念店坐标系）或角点坐标系（生成布局）：地面中心随之取齐。
  const groundCenter = useMemo(() => {
    if (fixedCenter) return fixedCenter;
    const rects = [...zoneRects.values()];
    if (rects.length === 0) return [layout.widthM / 2, layout.depthM / 2] as const;
    const xs = rects.flatMap((r) => [r[0], r[2]]);
    const zs = rects.flatMap((r) => [r[1], r[3]]);
    return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2] as const;
  }, [zoneRects, layout, fixedCenter]);

  const cityGround = useCityGroundTexture(layout.widthM,layout.depthM);
  const distantGround = useCityGroundTexture(layout.widthM,layout.depthM,true);
  const sample = useMemo(() => componentId ? buildComponentSample(componentId) : undefined, [componentId]);
  const lighting=WEATHER_PRESETS[sample ? 'sunny' : weather];
  const sampleSpan = sample ? Math.max(sample.widthM, sample.depthM, sample.heightM) : 1;
  const camera = sample ? { position: [sampleSpan*1.65, sampleSpan*1.15, sampleSpan*1.65] as [number, number, number], target: [0, sample.heightM*.45, 0] as [number, number, number] } : referenceRegions && cameraView === 'entrance' ? buildEntranceSiteCamera(groundCenter,layout.depthM,-22.5) : buildSceneCamera(cameraView, groundCenter, layout.depthM, layout.widthM);
  const fitTop = !sample && !!referenceRegions && cameraView === 'top';
  const roofClosed = detailed && !!referenceRegions && roofMode === 'closed';
  const drawReferenceLabels = !sample && showLabels && !!referenceRegions && layer === 'none' && !roofClosed;
  const referenceLabelStyle = useMemo(
    () => ({ visibility: drawReferenceLabels ? 'visible' : 'hidden' }) as const,
    [drawReferenceLabels],
  );
  const handleSelectFixture = useCallback((id: string) => select({ kind: 'fixture', id }), [select]);
  const handleClearSelection = useCallback(() => select(null), [select]);
  const customersAnimating = detailed && showCustomers && !(customersPaused || (runtimeView ? runtimePaused : false));
  const rainAnimating = weather === 'rain' && !reducedMotion;
  const sceneAnimating = active && !sample && (customersAnimating || !cityPaused || rainAnimating);

  const allowShadowMap = useMemo(() => !isSoftwareWebGlRenderer(), []);

  return (
    <><Canvas className="scene-canvas" shadows={allowShadowMap} frameloop={active ? "demand" : "never"} camera={INITIAL_CAMERA} dpr={economy ? 1 : [1, 1.5]} gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.92 }}>
      <SceneEnvironment />
      <SceneAnimationLoop running={sceneAnimating} />
      <SettleView revision={`${cameraView}-${cameraRevision}-${showLabels}-${!!referenceRegions}-${roofMode}-${densityOverlayEnabled}-${scenarioPreview?.branchId ?? 'none'}-${scenarioPreview?.stepIndex ?? -1}-${liveAgentResponses?.totalActiveCount ?? 0}`} />
      <color attach="background" args={['#dde4e8']} />
      {!sample&&<fog attach="fog" args={[lighting.horizon,cameraView==='site'?500:350,900]}/>}
      {!sample && <WeatherScene cloudQuality={cloudQuality} weather={weather} width={layout.widthM} depth={layout.depthM} center={groundCenter} reducedMotion={reducedMotion} />}
      {!sample && <CityTraffic width={layout.widthM} depth={layout.depthM} center={groundCenter} paused={cityPaused} onMetrics={showPerfStats ? setPerfMetrics : undefined} />}
      {/* 均衡 PBR 建筑日光体系：避免叠加 RoomEnvironment 过曝，呈现暖阳高光与清晰建筑阴影 */}
      <hemisphereLight args={[shellMode ? '#e5fff0' : '#eaf3fc', shellMode ? '#34413e' : '#4a534c', shellMode ? 1.85 : lighting.ambient * 0.48]} />
      <directionalLight position={[-38, 56, 48]} intensity={shellMode ? 1.9 : lighting.sun * 0.68} color={weather === 'sunny' ? '#ffe4be' : lighting.sunColor} castShadow shadow-mapSize={economy ? [1024, 1024] : [2048, 2048]} shadow-camera-left={referenceRegions ? -105 : -60} shadow-camera-right={referenceRegions ? 105 : 60} shadow-camera-top={referenceRegions ? 105 : 60} shadow-camera-bottom={referenceRegions ? -105 : -60} shadow-camera-far={210} shadow-normalBias={0.06} shadow-bias={-0.0003} />
      <directionalLight position={[44, 34, -38]} intensity={shellMode ? 0.25 : 0.28} color="#bdd9f7" />
      <SceneCameraRig position={camera.position} target={camera.target} revision={cameraRevision} fitWidth={fitTop ? layout.widthM : undefined} fitDepth={fitTop ? layout.depthM : undefined} minDistance={sample ? 1 : 5} maxDistance={Math.max(220, layout.depthM * 4)} />

      {sample && <>
        {componentId === 'retail-produce' || componentId === 'retail-service' || componentId === 'retail-checkout' ? <RetailFixturePreview kind={componentId === 'retail-produce' ? 'produce' : componentId === 'retail-service' ? 'service' : 'checkout'} /> : componentId === 'refrigeration-island' || componentId === 'refrigeration-upright' || componentId === 'refrigeration-open' ? <RefrigerationFixturePreview kind={componentId === 'refrigeration-island' ? 'island' : componentId === 'refrigeration-upright' ? 'upright' : 'open'} /> : componentId === 'dimensioned-wall' || componentId === 'dimensioned-gondola' ? <DimensionedShelfPreview kind={componentId === 'dimensioned-wall' ? 'wall' : 'gondola'} /> : <DetailedFixtures stocked={stocked} fixtures={[]} decorations={[sample]} onSelect={() => {}} />}
        <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.015,0]} receiveShadow><planeGeometry args={[12,12]}/><meshStandardMaterial color="#e5e1d8" /></mesh>
      </>}
      {!sample && <>
      {/* 地面（白膜模式）与取消选择热区 */}
      <mesh position={[groundCenter[0],-.4,groundCenter[1]]} rotation={[-Math.PI/2,0,0]}><planeGeometry args={[layout.widthM+900,layout.depthM+900]}/><meshStandardMaterial map={distantGround} roughness={0.92} metalness={0.02}/></mesh>
      <mesh position={[groundCenter[0], detailed ? -0.25 : -0.01, groundCenter[1]]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow onPointerDown={handleClearSelection}>
        <planeGeometry args={[layout.widthM + 260, layout.depthM + 300]} />
        <meshStandardMaterial map={cityGround} color={shellMode ? '#cfd6dd' : '#ffffff'} roughness={0.78} metalness={0.06} envMapIntensity={0.68} />
      </mesh>
      {!shellMode && !detailed && (
        <gridHelper args={[layout.widthM, layout.widthM / 2, '#c4ccd4', '#d8dee4']} position={[groundCenter[0], 0.005, groundCenter[1]]} />
      )}

      {shellMode && <ShellModel url={manifest.shellUrl as string} onSelect={(id) => (id === null ? select(null) : select({ kind: 'fixture', id }))} />}

      {detailed && <>
        {referenceRegions&&<DepartmentFloor regions={referenceRegions}/>}
        <StoreEnvelope layout={layout} center={groundCenter} reference={!!referenceRegions} roofMode={roofMode} />
        {showCustomers && (runtimeView ? (
          <RuntimeCustomers
            samples={runtimeView.renderSamples}
            checkouts={runtimeView.checkoutStates}
            layout={layout}
            decorations={referenceDisplays}
            simSpeed={runtimeView.speed}
            isHoliday={isHolidayProfile(runtimeView.config.profileId)}
            paused={customersPaused || runtimePaused}
            hideOverflowBadges={roofClosed}
            onLiveCrowdChange={setLiveCrowdByZone}
          />
        ) : (
          <StoreCustomers layout={layout} decorations={referenceDisplays} paused={customersPaused} />
        ))}
        <DetailedFixtures fillRequest={fillRequest} pilotTrials={pilotTrials} f032Trial={f032Trial} stocked={stocked} compactFaces={economy} fixtures={layout.fixtures} decorations={referenceDisplays} selectedId={selection?.kind === 'fixture' ? selection.id : undefined} onSelect={handleSelectFixture} />
      </>}
      </>}

      {/* Visibility toggles must not destroy subordinate React roots owned by SceneHtml. */}
      <ReadyLabels>
      {referenceRegions && checkoutSigns.map((sign) => <SceneHtml wrapperClass="reference-html-anchor" style={referenceLabelStyle} key={`sign-${sign.fixtureId}`} position={sign.position} center zIndexRange={[8,0]}><span className="reference-checkout-number" aria-label={`图示收银通道 ${sign.text}，非业务编号`}>{sign.text}</span></SceneHtml>)}
      {referenceRegions && referenceRegions.filter((region) => region.code !== 'BACK').map((region) => <SceneHtml wrapperClass="reference-html-anchor" style={referenceLabelStyle} key={region.code} position={[(region.bounds.x0 + region.bounds.x1) / 2, 3, (region.bounds.z0 + region.bounds.z1) / 2]} center zIndexRange={[10, 0]}>
        <div className="zone-label reference-label"><strong>{region.label}</strong><span>{region.code === 'BACK' ? '参考图后勤带' : region.code} · 图面分区</span></div>
      </SceneHtml>)}

      {referenceRegions && REFERENCE_SERVICE_LABELS.filter((item) => item.id !== 'service' && item.id !== 'entry').map((item) => <SceneHtml wrapperClass="reference-html-anchor" style={referenceLabelStyle} key={item.id} position={[...item.position]} center zIndexRange={[10, 0]}><div className="zone-label reference-label"><strong>{item.id === 'chilled' ? '冷藏' : item.id === 'frozen' ? '冷冻' : item.text}</strong><span>图面推定</span></div></SceneHtml>)}

      </ReadyLabels>

      {/* 实时瞬时密度连续热力覆盖层（与动态仿真数据 1:1 实时同步） */}
      {!sample && densityOverlayModel && (
        <ZoneDensityOverlay3D
          model={densityOverlayModel}
          visible={densityOverlayEnabled && !roofClosed && !scenarioPreview}
          selectedZoneId={selection?.kind === 'zone' ? selection.id : undefined}
          reducedMotion={reducedMotion}
          onSelectZone={(id) => select({ kind: 'zone', id })}
        />
      )}

      {/* 分区数据叠加层与标签 */}
      {layout.zones.map((z) => {
        const state = zoneById[z.zoneId];
        const rect = zoneRects.get(z.zoneId);
        if (state === undefined || rect === undefined) return null;
        const coveredByDensityOverlay =
          densityOverlayEnabled &&
          !roofClosed &&
          !scenarioPreview &&
          Boolean(densityOverlayModel?.byZoneId.has(z.zoneId));
        return (
          <ZoneNode
            key={z.zoneId}
            zone={state}
            name={z.name}
            labelVisible={!sample && showLabels && !roofClosed && (!referenceRegions || layer !== 'none' || densityOverlayEnabled)}
            planeVisible={!sample && !coveredByDensityOverlay}
            rect={rect}
            fill={!runtimeView && layer === 'traffic' && operatingOccupancy ? trafficColor(operatingOccupancy[z.zoneId] ?? 0) : colors.zoneFill(state)}
            badge={!runtimeView && layer === 'traffic' && operatingOccupancy ? `${operatingOccupancyLabel} ${operatingOccupancy[z.zoneId] ?? 0} 人（合成）` : colors.zoneBadge(state)}
            severity={runtimeView || densityOverlayEnabled ? colors.zoneSeverity(state) : undefined}
            isCheckout={z.zoneType === 'CHECKOUT'}
            selected={selection?.kind === 'zone' && selection.id === z.zoneId}
            shellMode={shellMode || detailed}
            onSelect={(id) => select({ kind: 'zone', id })}
          />
        );
      })}

      {/* 白膜模式的设施渲染（shell 模式下设施视觉来自外壳模型，点击拾取走节点名） */}
      {!sample && !shellMode && !detailed &&
        layout.fixtures.map((f) => (
          <FixtureNode
            key={f.fixtureId}
            fixture={f}
            selected={selection?.kind === 'fixture' && selection.id === f.fixtureId}
            glbUrl={manifest.approved.get(f.assetId)}
            onSelect={(id) => select({ kind: 'fixture', id })}
          />
        ))}
      {/* 预置异常情景 3D 空间故障信标（与运行内核实时同步） */}
      {!sample &&
        activeFaultOverlays.map((overlay) => (
          <FaultBeaconNode
            key={overlay.id}
            overlay={overlay}
            visible={!roofClosed}
            onFocus={onFocusFaultOverlay}
          />
        ))}
      {/* 3D 方案预演全息叠层（只读分叉推演，不修改实时门店状态） */}
      {!sample && scenarioPreview && (
        <ScenarioPreviewOverlay3D model={scenarioPreview} visible={!roofClosed} />
      )}
      {/* 实时 Agent 阈值响应 3D 空间动态（补货走廊与推车 + 收银开台信标 + 实时人群密集簇拥堵光环） */}
      {!sample && !scenarioPreview && realtimeAgentResponses && realtimeAgentResponses.totalActiveCount > 0 && (
        <LiveAgentResponses3D
          model={realtimeAgentResponses}
          visible={!roofClosed}
          showCrowdingRings={
            densityOverlayEnabled ||
            layer === 'traffic' ||
            layer === 'queue' ||
            Boolean(runtimeView?.agentPolicy?.autoResponseEnabled) ||
            Math.abs((runtimeView?.agentPolicy?.zoneCrowdingWarnRatio ?? 0.8) - 0.8) >= 0.01
          }
          showCrowdingChips={!showLabels || (!densityOverlayEnabled && layer !== 'traffic' && layer !== 'queue')}
          onFocus={onFocusAgentResponse}
        />
      )}
    </Canvas>
    {!sample && densityOverlayEnabled && densityOverlayModel && !scenarioPreview && !roofClosed && (
      <DensityOverlayHud
        model={densityOverlayModel}
        selectedZoneId={selection?.kind === 'zone' ? selection.id : undefined}
        onSelectZone={(zoneId) => select({ kind: 'zone', id: zoneId })}
        onClose={() => onCloseDensityOverlay?.()}
      />
    )}
    {!sample && showPerfStats && !scenarioPreview && (
      <div className="scene-perf-badge" role="status" data-testid="scene-perf-stats">
        {perfMetrics ? `城市模拟 · ${perfMetrics}` : '性能采样中…'}
      </div>
    )}
    {!sample && runtimeView && runtimeView.renderSampleBudget.observedInStore === null && !scenarioPreview && (
      <div className="runtime-scene-budget" data-testid="runtime-scene-budget">
        部分分区传感器离线（UNKNOWN） · 3D 可视样本 {runtimeView.renderSampleBudget.sampledCount} 人
      </div>
    )}</>
  );
}
