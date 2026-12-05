import { describe, expect, it } from 'vitest';
import { getPresetFaultScenario } from '../ui/controls/presetIncidentLibrary';
import {
  createFaultTriggerRingPulse,
  evaluateFaultRingPulse,
  FAULT_TRIGGER_RING_DURATION_MS,
  pruneExpiredFaultRingPulses,
} from './faultRingIndicator';

describe('faultRingIndicator pure animation model', () => {
  const coldChain = getPresetFaultScenario('cold-chain-c05');
  const amrOffline = getPresetFaultScenario('warehouse-amr-offline');

  it('creates a pulse anchored to the preset fault 3D zone coordinates', () => {
    const pulse = createFaultTriggerRingPulse(coldChain, 10_000, 1);
    expect(pulse.presetId).toBe('cold-chain-c05');
    expect(pulse.position).toEqual(coldChain.twinSync.beaconPosition);
    expect(pulse.baseRadiusM).toBe(coldChain.twinSync.ringRadiusM);
    expect(pulse.durationMs).toBe(FAULT_TRIGGER_RING_DURATION_MS);
  });

  it('flashes and expands concentric shockwaves while active, then deactivates cleanly on expiry', () => {
    const pulse = createFaultTriggerRingPulse(coldChain, 1_000, 1, 3_600);

    const early = evaluateFaultRingPulse(pulse, 1_350, false);
    expect(early.active).toBe(true);
    expect(early.coreOpacity).toBeGreaterThan(0.5);
    expect(early.shockwaves[0].visible).toBe(true);
    expect(early.shockwaves[0].scale).toBeGreaterThan(1.0);

    // 采样半个闪烁周期内的两个点，验证存在明显闪烁起伏
    const sampleA = evaluateFaultRingPulse(pulse, 1_500, false);
    const sampleB = evaluateFaultRingPulse(pulse, 1_640, false);
    expect(Math.abs(sampleA.flashIntensity - sampleB.flashIntensity)).toBeGreaterThan(0.15);

    // 接近结束时平滑淡出
    const tail = evaluateFaultRingPulse(pulse, 4_420, false);
    expect(tail.active).toBe(true);
    expect(tail.coreOpacity).toBeLessThan(early.coreOpacity);

    // 到期后彻底停用
    const ended = evaluateFaultRingPulse(pulse, 4_600, false);
    expect(ended.active).toBe(false);
    expect(ended.coreOpacity).toBe(0);
    expect(ended.shockwaves[0].visible).toBe(false);
    expect(ended.shockwaves[1].visible).toBe(false);
  });

  it('provides steady non-strobing high-contrast rings when reducedMotion is enabled', () => {
    const pulse = createFaultTriggerRingPulse(amrOffline, 2_000, 2, 3_600);
    const a = evaluateFaultRingPulse(pulse, 2_800, true);
    const b = evaluateFaultRingPulse(pulse, 3_100, true);
    expect(a.active).toBe(true);
    expect(a.flashIntensity).toBeCloseTo(b.flashIntensity, 3);
    expect(a.coreScale).toBe(b.coreScale);
    expect(a.shockwaves[0].visible).toBe(true);
    expect(a.shockwaves[1].visible).toBe(true);
  });

  it('prunes expired pulses while preserving active ones', () => {
    const p1 = createFaultTriggerRingPulse(coldChain, 1_000, 1, 2_000);
    const p2 = createFaultTriggerRingPulse(amrOffline, 2_500, 2, 2_000);
    const remaining = pruneExpiredFaultRingPulses([p1, p2], 3_500);
    expect(remaining.map((p) => p.presetId)).toEqual(['warehouse-amr-offline']);
  });
});
