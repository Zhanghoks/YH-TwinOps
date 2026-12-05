import { describe, expect, it } from 'vitest';
import {
  advanceRuntime,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  projectRuntimeView,
  simulateWhatIf,
} from '@yh/operating-runtime';
import { layout as baselineLayout } from '../data';
import { generatePlanningLayout } from './planningLayout';
import { buildScenarioPreview3DModel } from './scenarioPreview3d';

function createRuntimeWithIncidents() {
  const layout = generatePlanningLayout(baselineLayout).layout;
  const config = createRunConfig(layout, {
    mode: 'NORMAL',
    seed: 42,
    autoLoop: true,
    profileId: 'dayloop-normal',
    startAt: '2026-04-20T10:30:00+08:00',
  });
  let state = createRuntimeState(layout, config, 'preview-3d-test').state;
  state = advanceRuntime(state, layout, 4).state;
  return { layout, state };
}

describe('scenarioPreview3d pure 3D projection', () => {
  it('projects CHECKOUT OPEN_LANE_WITH_STAFF comparison into 3D lane markers, proportional bars, and checkout focus', () => {
    const { layout, state: baseState } = createRuntimeWithIncidents();
    let state = dispatchCommand(baseState, layout, {
      schemaVersion: 1,
      runId: baseState.runId,
      commandId: 'cmd-surge',
      issuedAt: '2026-04-20T10:34:00+08:00',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'CHECKOUT_SURGE', targetId: 'zone-checkout_n', durationMin: 25, intensity: 2.6 },
    }).state;
    state = advanceRuntime(state, layout, 6).state;
    const view = projectRuntimeView(state, layout);

    const comparison = simulateWhatIf(createCheckpoint(state), layout, {
      targetType: 'CHECKOUT',
      targetId: 'zone-checkout_n',
      horizonMin: 20,
      replications: 2,
      actions: [
        { kind: 'KEEP_CURRENT', label: '维持现状' },
        {
          kind: 'OPEN_LANE_WITH_STAFF',
          label: '增开 2 台收银并调派支援',
          checkoutZoneId: 'zone-checkout_n',
          extraLanes: 2,
          durationMin: 20,
        },
      ],
    });

    const remediation = comparison.branches.find((b) => b.intervention.kind === 'OPEN_LANE_WITH_STAFF')!;
    const model = buildScenarioPreview3DModel(
      { comparison, branchId: remediation.branchId },
      layout,
      view,
      remediation.timeline.length - 1,
    );

    expect(model).not.toBeNull();
    expect(model!.targetType).toBe('CHECKOUT');
    expect(model!.focus.cameraView).toBe('checkout');
    expect(model!.focus.layer).toBe('queue');
    expect(model!.focus.selection).toEqual({ kind: 'zone', id: 'zone-checkout_n' });
    expect(model!.laneMarkers).toHaveLength(2);
    expect(model!.replenishRoute).toBeNull();
    expect(model!.barPair.unit).toBe('人');
    expect(model!.barPair.baselineHeightM).toBeGreaterThanOrEqual(0.65);
    expect(model!.barPair.previewHeightM).toBeGreaterThanOrEqual(0.65);
    expect(model!.secondaryMetricLine).toContain('平均等待');
  });

  it('projects STOCK REPLENISH_SHELF comparison into 3D backroom->fixture route and shelf bars', () => {
    const { layout, state: baseState } = createRuntimeWithIncidents();
    const view0 = projectRuntimeView(baseState, layout);
    const f077Stock = view0.stockReadings.find((s) => s.key.fixtureId === 'F077' && s.key.sku === 'YH-DEMO-001')!;

    let state = dispatchCommand(baseState, layout, {
      schemaVersion: 1,
      runId: baseState.runId,
      commandId: 'cmd-stock',
      issuedAt: '2026-04-20T10:34:00+08:00',
      type: 'INJECT_INCIDENT',
      payload: { incidentType: 'SKU_STOCKOUT', targetId: f077Stock.stockId, durationMin: 35, intensity: 3.4 },
    }).state;
    state = advanceRuntime(state, layout, 8).state;
    const view = projectRuntimeView(state, layout);

    const comparison = simulateWhatIf(createCheckpoint(state), layout, {
      targetType: 'STOCK',
      targetId: f077Stock.stockId,
      horizonMin: 20,
      replications: 2,
      actions: [
        { kind: 'KEEP_CURRENT', label: '维持现状' },
        {
          kind: 'REPLENISH_SHELF',
          label: 'F077 加急补货 30 件',
          stockId: f077Stock.stockId,
          quantity: 30,
          expedited: true,
        },
      ],
    });

    const replenishBranch = comparison.branches.find((b) => b.intervention.kind === 'REPLENISH_SHELF')!;
    const model = buildScenarioPreview3DModel(
      { comparison, branchId: replenishBranch.branchId },
      layout,
      view,
      Math.floor(replenishBranch.timeline.length / 2),
    );

    expect(model).not.toBeNull();
    expect(model!.targetType).toBe('STOCK');
    expect(model!.focus.cameraView).toBe('F077');
    expect(model!.focus.layer).toBe('stock');
    expect(model!.focus.selection).toEqual({ kind: 'fixture', id: 'F077' });
    expect(model!.replenishRoute).not.toBeNull();
    expect(model!.replenishRoute!.waypoints.length).toBeGreaterThan(2);
    expect(model!.replenishRoute!.qtyLabel).toContain('+30 件');
    expect(model!.barPair.unit).toBe('件');
  });
});
