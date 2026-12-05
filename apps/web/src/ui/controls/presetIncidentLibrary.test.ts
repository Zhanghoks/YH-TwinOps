import { describe, expect, it } from 'vitest';
import {
  advanceRuntime,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
} from '@yh/operating-runtime';
import { layout as baselineLayout } from '../../data';
import { generatePlanningLayout } from '../../scene/planningLayout';
import {
  PRESET_FAULT_SCENARIOS,
  buildPresetFaultLiveMetric,
  deriveActiveTwinFaultOverlays,
  getPresetFaultScenario,
  pruneResolvedTrackedPresetIds,
  resolvePresetFaultInjectionPlan,
  type PresetFaultScenarioId,
} from './presetIncidentLibrary';

function createBootstrappedRuntime() {
  const layout = generatePlanningLayout(baselineLayout).layout;
  const config = createRunConfig(layout, {
    mode: 'NORMAL',
    seed: 42,
    autoLoop: true,
    profileId: 'dayloop-normal',
    startAt: '2026-04-20T10:30:00+08:00',
  });
  let state = createRuntimeState(layout, config, 'preset-lib-test').state;
  state = advanceRuntime(state, layout, 5).state;
  return { layout, state, view: projectRuntimeView(state, layout) };
}

describe('presetIncidentLibrary pure logic', () => {
  it('exposes the required typical operational fault scenarios with valid 3D sync targets', () => {
    const ids = PRESET_FAULT_SCENARIOS.map((item) => item.id);
    expect(ids).toContain('cold-chain-c05');
    expect(ids).toContain('online-order-surge-25');
    expect(ids).toContain('warehouse-amr-offline');
    for (const preset of PRESET_FAULT_SCENARIOS) {
      expect(preset.actions.length).toBeGreaterThan(0);
      expect(preset.twinSync.beaconPosition).toHaveLength(3);
      expect(preset.agentPrompt.length).toBeGreaterThan(10);
    }
  });

  it('cold-chain-c05 resolves to real frozen-zone feed + F050 stockout and triggers DATA_GAP in kernel', () => {
    const { layout, state: initialState, view } = createBootstrappedRuntime();
    const plan = resolvePresetFaultInjectionPlan('cold-chain-c05', view);
    expect(plan.allActive).toBe(false);
    expect(plan.commandsToInject.map((c) => `${c.incidentType}:${c.targetId}`)).toEqual([
      'SENSOR_OFFLINE:zone-frozen',
      expect.stringContaining('SKU_STOCKOUT:'),
    ]);

    let state = initialState;
    for (const [idx, cmd] of plan.commandsToInject.entries()) {
      const res = dispatchCommand(state, layout, {
        schemaVersion: 1,
        runId: state.runId,
        commandId: `cmd-cold-${idx}`,
        issuedAt: '2026-04-20T10:35:00+08:00',
        type: 'INJECT_INCIDENT',
        payload: {
          incidentType: cmd.incidentType,
          targetId: cmd.targetId,
          durationMin: cmd.durationMin,
          intensity: cmd.intensity,
        },
      });
      expect(res.status, res.reason).toBe('ACCEPTED');
      state = res.state;
    }

    state = advanceRuntime(state, layout, plan.preset.developStepMin).state;
    const afterView = projectRuntimeView(state, layout);

    const frozenFeed = afterView.feedHealth.find((f) => f.scopeId === 'zone-frozen');
    expect(frozenFeed?.online).toBe(false);
    expect(
      afterView.alertEpisodes.some((a) => a.rule === 'DATA_GAP' && a.targetId === 'zone-frozen' && a.status !== 'RESOLVED'),
    ).toBe(true);

    // Re-resolving detects active duplicates and avoids rejected duplicate commands
    const secondPlan = resolvePresetFaultInjectionPlan('cold-chain-c05', afterView);
    expect(secondPlan.allActive).toBe(true);
    expect(secondPlan.commandsToInject).toHaveLength(0);
    expect(secondPlan.alreadyActiveTargets).toHaveLength(2);

    // Active overlay reports live metric + recovery IDs
    const overlays = deriveActiveTwinFaultOverlays(['cold-chain-c05'], afterView);
    expect(overlays).toHaveLength(1);
    expect(overlays[0]?.kernelActive).toBe(true);
    expect(overlays[0]?.offlineFeedScopes).toContain('zone-frozen');
    expect(overlays[0]?.activeIncidentIds.length).toBeGreaterThanOrEqual(2);
    expect(overlays[0]?.liveMetric).toContain('冷链采集离线');

    // Recovering feed + ending incidents clears tracked preset automatically
    let recovered = dispatchCommand(state, layout, {
      schemaVersion: 1,
      runId: state.runId,
      commandId: 'cmd-restore-frozen',
      issuedAt: '2026-04-20T10:38:00+08:00',
      type: 'RESTORE_FEED',
      payload: { scopeId: 'zone-frozen' },
    }).state;
    for (const incidentId of overlays[0]!.activeIncidentIds) {
      const endRes = dispatchCommand(recovered, layout, {
        schemaVersion: 1,
        runId: recovered.runId,
        commandId: `cmd-end-${incidentId}`,
        issuedAt: '2026-04-20T10:38:01+08:00',
        type: 'END_INCIDENT',
        payload: { incidentId },
      });
      recovered = endRes.state;
    }
    const recoveredView = projectRuntimeView(recovered, layout);
    expect(pruneResolvedTrackedPresetIds(['cold-chain-c05'], recoveredView)).toEqual([]);
  });

  it.each<PresetFaultScenarioId>([
    'online-order-surge-25',
    'warehouse-amr-offline',
    'produce-peak-crowding',
  ])('preset %s dispatches cleanly into live operating runtime and syncs live metric', (presetId) => {
    const { layout, state: initialState, view } = createBootstrappedRuntime();
    const plan = resolvePresetFaultInjectionPlan(presetId, view);
    expect(plan.commandsToInject.length).toBeGreaterThan(0);

    let state = initialState;
    for (const [idx, cmd] of plan.commandsToInject.entries()) {
      const res = dispatchCommand(state, layout, {
        schemaVersion: 1,
        runId: state.runId,
        commandId: `cmd-${presetId}-${idx}`,
        issuedAt: '2026-04-20T10:35:00+08:00',
        type: 'INJECT_INCIDENT',
        payload: {
          incidentType: cmd.incidentType,
          targetId: cmd.targetId,
          durationMin: cmd.durationMin,
          intensity: cmd.intensity,
        },
      });
      expect(res.status, res.reason).toBe('ACCEPTED');
      state = res.state;
    }

    state = advanceRuntime(state, layout, plan.preset.developStepMin).state;
    const afterView = projectRuntimeView(state, layout);
    const overlays = deriveActiveTwinFaultOverlays([presetId], afterView);
    expect(overlays[0]?.kernelActive).toBe(true);
    expect(overlays[0]?.activeIncidentIds.length).toBeGreaterThan(0);
    const metric = buildPresetFaultLiveMetric(getPresetFaultScenario(presetId), afterView);
    expect(metric).not.toContain('静态演示');
    expect(metric).not.toContain('undefined');
    expect(metric).not.toContain('NaN');
  });
});
