import { describe, expect, it } from 'vitest';
import {
  AGENT_MOCK_DEMO_SCENARIOS,
  MOCK_DEMO_STAGES,
  advanceMockDemoSession,
  createMockDemoSession,
  formatMockDemoStepHint,
  getMockDemoScenario,
  getNextMockDemoScenarioId,
  getSelectedMockBranch,
  getStageDelayMs,
  getStageSceneFocus,
  jumpMockDemoStage,
  resolveMockDemoDecision,
  selectMockDemoBranch,
  setMockDemoQuestion,
} from './agentMockDemo';

describe('agentMockDemo pure state machine & scenarios', () => {
  it('provides 4 complete scenarios with explicit synthetic provenance and valid 5-stage structure', () => {
    expect(MOCK_DEMO_STAGES).toHaveLength(5);
    expect(AGENT_MOCK_DEMO_SCENARIOS).toHaveLength(4);

    for (const scenario of AGENT_MOCK_DEMO_SCENARIOS) {
      expect(scenario.syntheticDisclosure).toContain('Mock');
      expect(scenario.stage1Incident.metrics.length).toBeGreaterThanOrEqual(4);
      expect(scenario.stage3Diagnose.toolCalls.length).toBe(3);
      expect(scenario.stage3Diagnose.evidence.length).toBeGreaterThanOrEqual(2);
      expect(scenario.stage3Diagnose.evidence.every((ev) => ev.synthetic === true)).toBe(true);
      expect(scenario.stage3Diagnose.cannotJudge.length).toBeGreaterThanOrEqual(1);
      expect(scenario.stage4Plan.branches.length).toBeGreaterThanOrEqual(2);
      expect(scenario.stage4Plan.branches.some((b) => b.recommended)).toBe(true);
    }
  });

  it('enforces blindspot guardrail integrity in sensor-blindspot-mock', () => {
    const blindspot = getMockDemoScenario('sensor-blindspot-mock');
    expect(blindspot.stage1Incident.severity).toBe('GUARDRAIL');
    expect(blindspot.stage4Plan.guardrailBlocked).not.toBeNull();
    expect(blindspot.stage4Plan.guardrailBlocked?.title).toContain('拦截');
    expect(blindspot.stage3Diagnose.cannotJudge.length).toBeGreaterThanOrEqual(2);
  });

  it('steps cleanly from Stage 1 through progressive tool calls in Stage 3 and pauses at Stage 4 for manager approval', () => {
    let session = createMockDemoSession('checkout-surge-mock', 'auto', 1);
    expect(session.stage).toBe(1);
    expect(session.isPlaying).toBe(true);
    expect(session.revealedToolCount).toBe(0);
    expect(session.selectedBranchId).toBe('open-1');

    session = advanceMockDemoSession(session);
    expect(session.stage).toBe(2);

    session = advanceMockDemoSession(session);
    expect(session.stage).toBe(3);
    expect(session.revealedToolCount).toBe(1);

    session = advanceMockDemoSession(session);
    expect(session.stage).toBe(3);
    expect(session.revealedToolCount).toBe(2);

    session = advanceMockDemoSession(session);
    expect(session.stage).toBe(3);
    expect(session.revealedToolCount).toBe(3);

    session = advanceMockDemoSession(session);
    expect(session.stage).toBe(4);
    expect(session.isPlaying).toBe(false);
    expect(formatMockDemoStepHint(session)).toContain('04');
  });

  it('supports branch switching, custom question presets, and Approve/Reject outcomes', () => {
    let session = createMockDemoSession('checkout-surge-mock', 'manual', 2);
    expect(getStageDelayMs(session)).toBeLessThan(getStageDelayMs({ ...session, speed: 1 }));

    session = setMockDemoQuestion(session, '开 1 条还是开 2 条收银道更划算？');
    expect(session.activeQuestion).toBe('开 1 条还是开 2 条收银道更划算？');

    session = jumpMockDemoStage(session, 4);
    expect(session.stage).toBe(4);
    expect(session.revealedToolCount).toBe(3);

    session = selectMockDemoBranch(session, 'open-2');
    expect(getSelectedMockBranch(session).branchId).toBe('open-2');

    const approved = resolveMockDemoDecision(session, 'APPROVED');
    expect(approved.stage).toBe(5);
    expect(approved.decision).toBe('APPROVED');
    expect(getSelectedMockBranch(approved).executionOutcome.auditId).toBe('MOCK-AUD-0924-B');

    const rejected = resolveMockDemoDecision(session, 'REJECTED');
    expect(rejected.stage).toBe(5);
    expect(rejected.decision).toBe('REJECTED');
    expect(formatMockDemoStepHint(rejected)).toContain('暂不执行');
  });

  it('prevents jumping directly to Stage 5 before a decision is made and switches scene focus on plan stage', () => {
    const stockSession = createMockDemoSession('stockout-replenish-mock', 'manual', 1);
    expect(getStageSceneFocus(stockSession).cameraView).toBe('F077');

    const clamped = jumpMockDemoStage(stockSession, 5);
    expect(clamped.stage).toBe(4);
    expect(getStageSceneFocus(clamped).cameraView).toBe('backroom');

    expect(getNextMockDemoScenarioId('density-relief-mock')).toBe('checkout-surge-mock');
  });
});
