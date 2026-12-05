/**
 * 预置故障注入 3D 短暂闪烁警告光环（Ring Indicator）纯计算模块：
 * - 无副作用、确定性：输入脉冲元数据与当前毫秒时间戳，输出每一帧的双波扩散、高频警告闪烁与淡出曲线
 * - 支持 reducedMotion：减弱闪烁频率并保持稳态高对比警告环，随后平滑退出
 */
import type {
  PresetFaultScenario,
  PresetFaultScenarioId,
  PresetFaultSeverity,
} from '../ui/controls/presetIncidentLibrary';

export const FAULT_TRIGGER_RING_DURATION_MS = 3800;

export interface FaultTriggerRingPulse {
  readonly pulseId: string;
  readonly presetId: PresetFaultScenarioId;
  readonly code: string;
  readonly title: string;
  readonly zoneLabel: string;
  readonly severity: PresetFaultSeverity;
  readonly position: readonly [number, number, number];
  readonly baseRadiusM: number;
  readonly startedAtMs: number;
  readonly durationMs: number;
}

export interface RingShockwaveFrame {
  readonly scale: number;
  readonly opacity: number;
  readonly visible: boolean;
}

export interface FaultRingPulseFrame {
  readonly active: boolean;
  readonly progress: number;
  readonly flashIntensity: number;
  readonly coreScale: number;
  readonly coreOpacity: number;
  readonly highlightOpacity: number;
  readonly floorFlashOpacity: number;
  readonly wallScaleY: number;
  readonly wallOpacity: number;
  readonly shockwaves: readonly [RingShockwaveFrame, RingShockwaveFrame];
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

export function createFaultTriggerRingPulse(
  preset: PresetFaultScenario,
  nowMs: number,
  sequence: number,
  durationMs: number = FAULT_TRIGGER_RING_DURATION_MS,
): FaultTriggerRingPulse {
  return {
    pulseId: `fault-ring-${preset.id}-${sequence}-${Math.round(nowMs)}`,
    presetId: preset.id,
    code: preset.code,
    title: preset.title,
    zoneLabel: preset.twinSync.beaconZoneLabel,
    severity: preset.severity,
    position: preset.twinSync.beaconPosition,
    baseRadiusM: preset.twinSync.ringRadiusM,
    startedAtMs: nowMs,
    durationMs: Math.max(600, durationMs),
  };
}

export function pruneExpiredFaultRingPulses(
  pulses: readonly FaultTriggerRingPulse[],
  nowMs: number,
): FaultTriggerRingPulse[] {
  return pulses.filter((pulse) => nowMs - pulse.startedAtMs < pulse.durationMs);
}

function evaluateShockwave(
  elapsedSec: number,
  cycleSec: number,
  phaseOffset: number,
  envelope: number,
  reducedMotion: boolean,
): RingShockwaveFrame {
  if (envelope <= 0.005) {
    return { scale: 1, opacity: 0, visible: false };
  }
  if (reducedMotion) {
    const fixedScale = phaseOffset === 0 ? 1.24 : 1.56;
    const fixedOpacity = Number(((phaseOffset === 0 ? 0.58 : 0.34) * envelope).toFixed(3));
    return { scale: fixedScale, opacity: fixedOpacity, visible: fixedOpacity > 0.01 };
  }
  const shifted = elapsedSec / cycleSec - phaseOffset;
  if (shifted < 0) {
    return { scale: 0.9, opacity: 0, visible: false };
  }
  const localT = shifted % 1;
  const eased = easeOutCubic(localT);
  const scale = Number((0.92 + eased * 1.32).toFixed(3));
  const fade = Math.pow(1 - localT, 1.35);
  const opacity = Number((fade * 0.92 * envelope).toFixed(3));
  return { scale, opacity, visible: opacity > 0.015 };
}

/**
 * 确定性计算任意时刻的 3D 警告光环渲染帧状态。
 */
export function evaluateFaultRingPulse(
  pulse: FaultTriggerRingPulse,
  nowMs: number,
  reducedMotion: boolean = false,
): FaultRingPulseFrame {
  const elapsedMs = Math.max(0, nowMs - pulse.startedAtMs);
  if (elapsedMs >= pulse.durationMs) {
    return {
      active: false,
      progress: 1,
      flashIntensity: 0,
      coreScale: 1,
      coreOpacity: 0,
      highlightOpacity: 0,
      floorFlashOpacity: 0,
      wallScaleY: 0,
      wallOpacity: 0,
      shockwaves: [
        { scale: 1, opacity: 0, visible: false },
        { scale: 1, opacity: 0, visible: false },
      ],
    };
  }

  const progress = clamp01(elapsedMs / pulse.durationMs);
  const elapsedSec = elapsedMs / 1000;

  // 快速起亮（前 6%）+ 饱满持续（6%~72%）+ 平滑退场（后 28%）
  const fadeIn = clamp01(progress / 0.06);
  const fadeOut = progress <= 0.72 ? 1 : 1 - easeOutCubic((progress - 0.72) / 0.28);
  const envelope = fadeIn * fadeOut;

  // 3.4Hz 高辨识度警告闪烁波（高危告警略快、对比更尖锐）
  const flashHz = pulse.severity === 'CRITICAL' ? 3.6 : 2.9;
  const rawWave = 0.5 + 0.5 * Math.sin(elapsedSec * Math.PI * 2 * flashHz);
  const flashIntensity = reducedMotion
    ? Number((0.82 * envelope).toFixed(3))
    : Number(((0.22 + 0.78 * Math.pow(rawWave, 0.75)) * envelope).toFixed(3));

  const coreScale = reducedMotion
    ? 1.06
    : Number((1.0 + 0.12 * Math.sin(elapsedSec * Math.PI * 2 * flashHz)).toFixed(3));
  const coreOpacity = Number(clamp01(0.35 * envelope + 0.65 * flashIntensity).toFixed(3));
  const highlightOpacity = Number(clamp01(flashIntensity * 0.95).toFixed(3));
  const floorFlashOpacity = Number(clamp01(0.14 * envelope + 0.34 * flashIntensity).toFixed(3));
  const wallScaleY = Number((0.65 + 0.55 * flashIntensity).toFixed(3));
  const wallOpacity = Number(clamp01((0.12 + 0.36 * flashIntensity) * envelope).toFixed(3));

  const cycleSec = pulse.severity === 'CRITICAL' ? 0.92 : 1.08;
  const wave1 = evaluateShockwave(elapsedSec, cycleSec, 0, envelope, reducedMotion);
  const wave2 = evaluateShockwave(elapsedSec, cycleSec, 0.48, envelope, reducedMotion);

  return {
    active: true,
    progress: Number(progress.toFixed(4)),
    flashIntensity,
    coreScale,
    coreOpacity,
    highlightOpacity,
    floorFlashOpacity,
    wallScaleY,
    wallOpacity,
    shockwaves: [wave1, wave2],
  };
}
