import { describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_RESPONSE_POLICY } from '@yh/contracts';
import {
  AGENT_POLICY_PRESETS,
  clampAgentPolicyPatch,
  computeAgentPolicyLiveImpact,
  detectActiveAgentPreset,
  isDefaultAgentPolicy,
} from './agentPolicyPanel';

describe('agentPolicyPanel pure helpers', () => {
  it('detects presets and custom configurations accurately', () => {
    for (const preset of AGENT_POLICY_PRESETS) {
      expect(detectActiveAgentPreset(preset.policy)).toBe(preset.id);
    }
    const custom = { ...DEFAULT_AGENT_RESPONSE_POLICY, stockReorderRatio: 0.65 };
    expect(detectActiveAgentPreset(custom)).toBe('custom');
    expect(isDefaultAgentPolicy(DEFAULT_AGENT_RESPONSE_POLICY)).toBe(true);
    expect(isDefaultAgentPolicy(custom)).toBe(false);
  });

  it('clamps out-of-range patches to valid contract bounds', () => {
    const clamped = clampAgentPolicyPatch(DEFAULT_AGENT_RESPONSE_POLICY, {
      stockReorderRatio: 1.4,
      checkoutWarnQueue: 1,
      checkoutAutoOpenQueue: 99,
      zoneCrowdingWarnRatio: 0.2,
    });
    expect(clamped.stockReorderRatio).toBe(0.9);
    expect(clamped.checkoutWarnQueue).toBe(3);
    expect(clamped.checkoutAutoOpenQueue).toBe(18);
    expect(clamped.zoneCrowdingWarnRatio).toBe(0.5);
  });

  it('returns zeroed impact metrics when runtimeView is null', () => {
    const impact = computeAgentPolicyLiveImpact(null, DEFAULT_AGENT_RESPONSE_POLICY);
    expect(impact.trackedStockCount).toBe(0);
    expect(impact.maxQueueLength).toBeNull();
    expect(impact.peakZoneOccupancyPct).toBeNull();
  });
});
