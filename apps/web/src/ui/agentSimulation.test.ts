import { describe, expect, it } from 'vitest';
import {
  SINGLE_DAY_NORMAL_PROFILE_ID,
  advanceRuntime,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
  simulateWhatIf,
} from '@yh/operating-runtime';
import { layout as baselineLayout } from '../data';
import { generatePlanningLayout } from '../scene/planningLayout';
import {
  AGENT_SIM_SCENARIOS,
  buildScenarioWhatIfRequest,
  captureScenarioMetrics,
  computeScenarioOutcomeDiff,
  findRelatedAlertEpisode,
  hasDuplicateActiveIncident,
  resolveScenarioTarget,
  selectRecommendedPlan,
} from './agentSimulation';

const planningLayout = generatePlanningLayout(baselineLayout).layout;

function createWarmedRuntime() {
  const cfg = createRunConfig(planningLayout, {
    mode: 'NORMAL',
    seed: 42,
    autoLoop: true,
    profileId: SINGLE_DAY_NORMAL_PROFILE_ID,
  });
  const init = createRuntimeState(planningLayout, cfg, 'test-agent-sim').state;
  const warmed = advanceRuntime(init, planningLayout, 150).state;
  return { state: warmed, view: projectRuntimeView(warmed, planningLayout) };
}

describe('agentSimulation pure playbook helpers', () => {
  it('resolves valid real targets for all 4 built-in scenarios', () => {
    const { view } = createWarmedRuntime();
    expect(AGENT_SIM_SCENARIOS).toHaveLength(4);

    const checkoutTarget = resolveScenarioTarget('checkout-surge', view);
    expect(checkoutTarget.targetId).toBe('zone-checkout_n');
    expect(checkoutTarget.layer).toBe('queue');

    const stockTarget = resolveScenarioTarget('sku-stockout', view);
    expect(stockTarget.targetId).toContain('F077');
    expect(stockTarget.layer).toBe('stock');

    const sensorTarget = resolveScenarioTarget('sensor-offline', view);
    expect(sensorTarget.targetId).toBe('zone-produce');
    expect(sensorTarget.layer).toBe('coverage');

    const crowdTarget = resolveScenarioTarget('zone-crowding', view);
    expect(crowdTarget.targetId).toBe('zone-produce');
    expect(crowdTarget.layer).toBe('traffic');
  });

  it('refuses to build What-If simulation on sensor-offline blind spot (UNKNOWN guard)', () => {
    const { view } = createWarmedRuntime();
    const target = resolveScenarioTarget('sensor-offline', view);
    const whatIf = buildScenarioWhatIfRequest('sensor-offline', view, target.targetId);
    expect(whatIf).toBeNull();
  });

  it('injects checkout surge, detects duplicate, simulates real paired branches, and picks a valid plan', () => {
    const { state: warmed, view: beforeView } = createWarmedRuntime();
    const target = resolveScenarioTarget('checkout-surge', beforeView);

    expect(hasDuplicateActiveIncident(beforeView, 'CHECKOUT_SURGE', target.targetId)).toBe(false);

    const injected = dispatchCommand(warmed, planningLayout, {
      commandId: 'cmd-surge-1',
      runId: warmed.runId,
      type: 'INJECT_INCIDENT',
      payload: {
        incidentType: 'CHECKOUT_SURGE',
        targetId: target.targetId,
        durationMin: 25,
        intensity: 3.0,
      },
    });
    expect(injected.status).toBe('ACCEPTED');

    const developed = advanceRuntime(injected.state, planningLayout, 6).state;
    const afterIncidentView = projectRuntimeView(developed, planningLayout);
    expect(hasDuplicateActiveIncident(afterIncidentView, 'CHECKOUT_SURGE', target.targetId)).toBe(true);

    const whatIf = buildScenarioWhatIfRequest('checkout-surge', afterIncidentView, target.targetId);
    expect(whatIf).not.toBeNull();
    expect(whatIf?.request.targetType).toBe('CHECKOUT');
    expect(whatIf?.request.actions.length).toBeGreaterThanOrEqual(2);

    const comparison = simulateWhatIf(createCheckpoint(developed), planningLayout, whatIf!.request);
    const recommendation = selectRecommendedPlan(comparison, afterIncidentView.ref.revision);
    expect(recommendation).not.toBeNull();
    expect(recommendation?.recommendedBranch.ok).toBe(true);
    expect(recommendation?.summary).not.toBeNull();
    expect(recommendation?.summary?.deltas.length).toBeGreaterThan(0);

    const beforeMetrics = captureScenarioMetrics(beforeView, 'checkout-surge', target.targetId);
    const afterMetrics = captureScenarioMetrics(afterIncidentView, 'checkout-surge', target.targetId);
    const diff = computeScenarioOutcomeDiff(beforeMetrics, afterMetrics);
    expect(diff.map((d) => d.key)).toContain('queueLength');
  });

  it('builds real stock replenishment What-If and tracks sensor offline -> restore diff honestly', () => {
    const { state: warmed, view } = createWarmedRuntime();

    // Stockout What-If
    const stockTarget = resolveScenarioTarget('sku-stockout', view);
    const stockWhatIf = buildScenarioWhatIfRequest('sku-stockout', view, stockTarget.targetId);
    expect(stockWhatIf).not.toBeNull();
    expect(stockWhatIf?.request.targetType).toBe('STOCK');
    const stockComparison = simulateWhatIf(createCheckpoint(warmed), planningLayout, stockWhatIf!.request);
    const stockPlan = selectRecommendedPlan(stockComparison, view.ref.revision);
    expect(stockPlan?.recommendedBranch.intervention.kind).toBe('REPLENISH_SHELF');

    // Sensor offline -> restore cycle
    const sensorTarget = resolveScenarioTarget('sensor-offline', view);
    const offCmd = dispatchCommand(warmed, planningLayout, {
      commandId: 'cmd-off-1',
      runId: warmed.runId,
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'SENSOR_OFFLINE', targetId: sensorTarget.targetId, durationMin: 20 },
    });
    const offState = advanceRuntime(offCmd.state, planningLayout, 2).state;
    const offView = projectRuntimeView(offState, planningLayout);
    expect(findRelatedAlertEpisode(offView, 'sensor-offline', sensorTarget.targetId)).not.toBeNull();

    const offlineMetrics = captureScenarioMetrics(offView, 'sensor-offline', sensorTarget.targetId);
    expect(offlineMetrics.find((m) => m.key === 'feedStatus')?.formatted).toContain('OFFLINE');
    expect(offlineMetrics.find((m) => m.key === 'occupancy')?.formatted).toBe('UNKNOWN');

    const restoreCmd = dispatchCommand(offState, planningLayout, {
      commandId: 'cmd-restore-1',
      runId: offState.runId,
      type: 'RESTORE_FEED',
      payload: { scopeId: sensorTarget.targetId },
    });
    const restoredState = advanceRuntime(restoreCmd.state, planningLayout, 2).state;
    const restoredView = projectRuntimeView(restoredState, planningLayout);
    const restoredMetrics = captureScenarioMetrics(restoredView, 'sensor-offline', sensorTarget.targetId);
    const outcome = computeScenarioOutcomeDiff(offlineMetrics, restoredMetrics);
    expect(outcome.find((d) => d.key === 'feedStatus')?.direction).toBe('improved');
    expect(outcome.find((d) => d.key === 'occupancy')?.deltaText).toBe('已恢复观测');
  });
});
