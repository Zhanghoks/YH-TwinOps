import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AlertEpisode, RuntimeView, ScenarioComparison } from '@yh/contracts';
import { advanceRuntime, createRunConfig, createRuntimeState, projectRuntimeView } from '@yh/operating-runtime';
import type { ApprovalsClient } from '../api';
import { layout as baselineLayout } from '../data';
import { generatePlanningLayout } from '../scene/planningLayout';
import { AlertsPanel } from './AlertsPanel';

function buildRuntimeViewWithEpisodes(episodes: AlertEpisode[]): RuntimeView {
  const layout = generatePlanningLayout(baselineLayout).layout;
  const cfg = createRunConfig(layout, {
    mode: 'NORMAL',
    seed: 42,
    startAt: '2026-11-13T02:00:00.000Z',
  });
  const state = advanceRuntime(createRuntimeState(layout, cfg, 'run-panel-test').state, layout, 2).state;
  const view = projectRuntimeView(state, layout);
  return {
    ...view,
    alertEpisodes: episodes,
  };
}

function makeCriticalQueueEpisode(status: AlertEpisode['status']): AlertEpisode {
  return {
    episodeId: 'ep-crit-queue',
    runId: 'run-panel-test',
    rule: 'QUEUE_HIGH',
    severity: 'CRITICAL',
    status,
    targetId: 'zone-checkout_n',
    zoneId: 'zone-checkout_n',
    metric: 'queue_length',
    reason: '北收银台排队长度 24 人（当前开台 2/6）',
    suggestedRole: '收银主管',
    firstSeenAt: '2026-11-13T02:00:00.000Z',
    lastSeenAt: '2026-11-13T02:05:00.000Z',
    resolvedAt: null,
    peakValue: 25,
    currentValue: 24,
    evidenceIds: ['sig-q-1'],
    relatedIncidentId: 'inc-q-1',
    relatedPlanIds: [],
  };
}

function makeComparison(options?: { rejected?: boolean }): ScenarioComparison {
  return {
    resultId: 'simres-rehearsal01',
    runId: 'run-panel-test',
    baselineRef: {
      runId: 'run-panel-test',
      revision: 3,
      simAt: '2026-11-13T02:05:00.000Z',
      layoutRevision: 'dense-v1',
      modelVersion: 'yh-live-runtime-3.2.0',
      snapshotId: 'snap-3',
    },
    modelVersion: 'yh-live-runtime-3.2.0',
    seed: 42,
    horizonMin: 30,
    replications: 5,
    synthetic: true,
    targetType: 'CHECKOUT',
    targetId: 'zone-checkout_n',
    note: '合成配对分叉推演',
    branches: [
      {
        branchId: 'branch-1-keep_current',
        label: '维持现状（不调整开台）',
        intervention: { kind: 'KEEP_CURRENT', label: '维持现状（不调整开台）' },
        ok: true,
        metrics: {
          avgWaitMin: { mean: 9.2, std: 0.8, min: 8.1, max: 10.4 },
          p95WaitMin: { mean: 15.0, std: 1.2, min: 13.5, max: 16.5 },
          maxBacklog: { mean: 24, std: 1.9, min: 21, max: 26 },
          endBacklog: { mean: 18, std: 1.5, min: 16, max: 20 },
          completedCheckouts: { mean: 46, std: 2.0, min: 43, max: 49 },
          abandonedCount: { mean: 5.0, std: 0.7, min: 4, max: 6 },
          stockoutMinutes: { mean: 0, std: 0, min: 0, max: 0 },
          unmetDemand: { mean: 0, std: 0, min: 0, max: 0 },
          endShelfAvailable: { mean: 0, std: 0, min: 0, max: 0 },
          endBackroomAvailable: { mean: 0, std: 0, min: 0, max: 0 },
          recoveryMin: null,
        },
        extraStaffHours: 0,
        extraCostCny: 0,
        timeline: [
          { tMin: 0, queueLength: 24, shelfAvailable: null, unmetDemand: 0 },
          { tMin: 15, queueLength: 21, shelfAvailable: null, unmetDemand: 0 },
          { tMin: 30, queueLength: 18, shelfAvailable: null, unmetDemand: 0 },
        ],
        assumptions: {},
      },
      options?.rejected
        ? {
            branchId: 'branch-2-open_lane_with_staff',
            label: '纠偏：增开 1 条收银通道（30 分钟）',
            intervention: {
              kind: 'OPEN_LANE_WITH_STAFF',
              label: '纠偏：增开 1 条收银通道（30 分钟）',
              checkoutZoneId: 'zone-checkout_n',
              extraLanes: 1,
              durationMin: 30,
            },
            ok: false,
            rejectedReason: '当前合格空闲收银员为 0 人，不满足增开 1 条通道约束',
            extraStaffHours: 0.5,
            extraCostCny: 22.5,
            timeline: [],
            assumptions: {},
          }
        : {
            branchId: 'branch-2-open_lane_with_staff',
            label: '纠偏：增开 1 条收银通道（30 分钟）',
            intervention: {
              kind: 'OPEN_LANE_WITH_STAFF',
              label: '纠偏：增开 1 条收银通道（30 分钟）',
              checkoutZoneId: 'zone-checkout_n',
              extraLanes: 1,
              durationMin: 30,
            },
            ok: true,
            metrics: {
              avgWaitMin: { mean: 4.6, std: 0.5, min: 4.0, max: 5.3 },
              p95WaitMin: { mean: 8.2, std: 0.9, min: 7.1, max: 9.4 },
              maxBacklog: { mean: 15, std: 1.4, min: 13, max: 17 },
              endBacklog: { mean: 6, std: 1.0, min: 5, max: 8 },
              completedCheckouts: { mean: 58, std: 2.2, min: 55, max: 61 },
              abandonedCount: { mean: 1.0, std: 0.3, min: 0, max: 2 },
              stockoutMinutes: { mean: 0, std: 0, min: 0, max: 0 },
              unmetDemand: { mean: 0, std: 0, min: 0, max: 0 },
              endShelfAvailable: { mean: 0, std: 0, min: 0, max: 0 },
              endBackroomAvailable: { mean: 0, std: 0, min: 0, max: 0 },
              recoveryMin: 12,
            },
            extraStaffHours: 0.5,
            extraCostCny: 22.5,
            timeline: [
              { tMin: 0, queueLength: 24, shelfAvailable: null, unmetDemand: 0 },
              { tMin: 15, queueLength: 11, shelfAvailable: null, unmetDemand: 0 },
              { tMin: 30, queueLength: 6, shelfAvailable: null, unmetDemand: 0 },
            ],
            assumptions: {},
          },
    ],
  };
}

describe('AlertsPanel 异常处理工作流（临时仿真预演）', () => {
  it('guides user to ACK open critical alerts before unlocking rehearsal', () => {
    const view = buildRuntimeViewWithEpisodes([makeCriticalQueueEpisode('OPEN')]);
    const onAckAlert = vi.fn();
    const runSimulation = vi.fn();

    render(
      <AlertsPanel
        snapshot={view.twinSnapshot}
        runtimeView={view}
        onAckAlert={onAckAlert}
        runSimulation={runSimulation}
      />,
    );

    const workflow = screen.getByTestId('alert-remediation-workflow');
    expect(within(workflow).getByText(/待确认（ACK）告警/)).toBeTruthy();
    expect(within(workflow).queryByTestId('trigger-rehearsal-button')).toBeNull();

    fireEvent.click(within(workflow).getByRole('button', { name: /确认并进入预演/ }));
    expect(onAckAlert).toHaveBeenCalledWith('ep-crit-queue');
  });

  it('runs temporary rehearsal for ACKed critical alert, compares baseline vs remediation, and supports approval submission', async () => {
    const view = buildRuntimeViewWithEpisodes([makeCriticalQueueEpisode('ACKNOWLEDGED')]);
    const comparison = makeComparison();
    const runSimulation = vi.fn<
      (req: import('../runtime/runtimeClient').RuntimeSimulationRequest) => Promise<ScenarioComparison>
    >(async () => comparison);
    const onProposed = vi.fn();
    const onStartPreview = vi.fn();
    const onAskAbout = vi.fn();
    const mockClient: ApprovalsClient = {
      mode: 'api',
      list: vi.fn(async () => []),
      propose: vi.fn(async () => ({
        planId: 'plan-rehearsal01',
        scenarioId: 'branch-2-open_lane_with_staff',
        scenarioName: '纠偏',
        snapshotId: 'snap-3',
        seed: 42,
        status: 'PENDING' as const,
        proposedAt: '2026-11-13T02:05:00.000Z',
        decidedAt: null,
        decidedBy: null,
        summary: {},
        taskSheet: null,
        rolledBackAt: null,
      })),
      decide: vi.fn(),
      rollback: vi.fn(),
    };

    render(
      <AlertsPanel
        snapshot={view.twinSnapshot}
        runtimeView={view}
        runSimulation={runSimulation}
        client={mockClient}
        onProposed={onProposed}
        onStartPreview={onStartPreview}
        onAskAbout={onAskAbout}
      />,
    );

    // Trigger temporary rehearsal from the workflow card
    fireEvent.click(screen.getByTestId('trigger-rehearsal-button'));

    await waitFor(() => {
      expect(runSimulation).toHaveBeenCalledTimes(1);
    });

    const reqArg = runSimulation.mock.calls[0]?.[0];
    expect(reqArg?.targetType).toBe('CHECKOUT');
    expect(reqArg?.targetId).toBe('zone-checkout_n');
    expect(reqArg?.actions).toHaveLength(2);
    expect(reqArg?.actions[0]?.kind).toBe('KEEP_CURRENT');
    expect(reqArg?.actions[1]?.kind).toBe('OPEN_LANE_WITH_STAFF');

    const result = await screen.findByTestId('rehearsal-comparison-result');
    expect(within(result).getAllByText(/预期改善明显/).length).toBeGreaterThanOrEqual(1);
    expect(within(result).getByText('9.2 分')).toBeTruthy();
    expect(within(result).getByText('4.6 分')).toBeTruthy();
    expect(within(result).getAllByText(/-4\.6 分 \(-50%\)/).length).toBeGreaterThanOrEqual(1);
    expect(within(result).getByRole('img', { name: '排队长度趋势（人）' })).toBeTruthy();

    fireEvent.click(within(result).getByRole('button', { name: /查看 3D 预演/ }));
    expect(onStartPreview).toHaveBeenCalledWith(comparison, 'branch-2-open_lane_with_staff');

    fireEvent.click(within(result).getByRole('button', { name: /带结果问 Agent/ }));
    expect(onAskAbout).toHaveBeenCalledWith(expect.stringContaining('simres-rehearsal01'));

    fireEvent.click(within(result).getByRole('button', { name: /送店长审批/ }));
    await waitFor(() => {
      expect(mockClient.propose).toHaveBeenCalledWith(
        expect.objectContaining({
          resultId: 'simres-rehearsal01',
          branchId: 'branch-2-open_lane_with_staff',
        }),
      );
      expect(onProposed).toHaveBeenCalledTimes(1);
    });
  });

  it('honestly surfaces kernel constraint rejection without faking deltas or allowing approval', async () => {
    const view = buildRuntimeViewWithEpisodes([makeCriticalQueueEpisode('ACKNOWLEDGED')]);
    const runSimulation = vi.fn(async () => makeComparison({ rejected: true }));

    render(
      <AlertsPanel
        snapshot={view.twinSnapshot}
        runtimeView={view}
        runSimulation={runSimulation}
      />,
    );

    // Also test inline trigger button directly from the alert card in IncidentTimeline
    const inlineButtons = screen.getAllByRole('button', { name: /临时仿真预演/ });
    fireEvent.click(inlineButtons[inlineButtons.length - 1]!);

    const result = await screen.findByTestId('rehearsal-comparison-result');
    expect(within(result).getByText(/内核约束拒绝该纠偏方案/)).toBeTruthy();
    expect(within(result).getAllByText(/合格空闲收银员为 0 人/).length).toBeGreaterThanOrEqual(1);
    expect(within(result).queryByRole('button', { name: /送店长审批/ })).toBeNull();
  });
});
