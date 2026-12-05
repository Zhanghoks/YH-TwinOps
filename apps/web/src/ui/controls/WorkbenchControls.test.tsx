import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createRunConfig, createRuntimeState, projectRuntimeView } from '@yh/operating-runtime';
import type { RuntimeView } from '@yh/contracts';
import { layout as baselineLayout } from '../../data';
import { generatePlanningLayout } from '../../scene/planningLayout';
import type { LiveRuntimeController } from '../../runtime/useLiveRuntime';
import { CameraViewSelect } from './CameraViewSelect';
import { DataLayerSelect } from './DataLayerSelect';
import { DisplaySettingsPopover } from './DisplaySettingsPopover';
import { SceneSettingsPopover } from './SceneSettingsPopover';
import { SimulationTransportBar } from './SimulationTransportBar';
import { IncidentInjectionDialog } from './IncidentInjectionDialog';
import { PresetIncidentLibraryPopover } from './PresetIncidentLibraryPopover';
import { deriveActiveTwinFaultOverlays } from './presetIncidentLibrary';

function createSampleRuntimeView(overrides?: Partial<RuntimeView>): RuntimeView {
  const layout = generatePlanningLayout(baselineLayout).layout;
  const cfg = createRunConfig(layout, { mode: 'AUTO_INCIDENTS', seed: 42, autoLoop: true });
  const state = createRuntimeState(layout, cfg, 'test-run-1').state;
  const view = projectRuntimeView(
    { ...state, simMinute: 120, revision: 12, executionMode: 'RUNNING', speed: 60 },
    layout,
  );
  return { ...view, ...overrides };
}

function createMockRuntime(
  liveView: RuntimeView,
  overrides?: Partial<LiveRuntimeController>,
): LiveRuntimeController {
  return {
    status: 'connected',
    active: true,
    isOfflineLocal: false,
    view: liveView,
    liveView,
    timelineMode: 'live',
    replaySimMinute: null,
    preview: null,
    error: null,
    busy: false,
    dayScenario: 'normal',
    enableOfflineLocal: vi.fn(),
    reconnect: vi.fn(async () => {}),
    pause: vi.fn(async () => liveView),
    resume: vi.fn(async () => liveView),
    step: vi.fn(async () => liveView),
    setSpeed: vi.fn(async () => liveView),
    setAutoLoop: vi.fn(async () => liveView),
    switchDayScenario: vi.fn(async () => {}),
    resetRun: vi.fn(async () => {}),
    injectIncident: vi.fn(async () => liveView),
    endIncident: vi.fn(async () => liveView),
    restoreFeed: vi.fn(async () => liveView),
    ackAlert: vi.fn(async () => liveView),
    enterReplay: vi.fn(async () => {}),
    returnToLive: vi.fn(),
    runSimulation: vi.fn(async () => {
      throw new Error('unused');
    }),
    startPreview: vi.fn(),
    stopPreview: vi.fn(),
    applyOfflineAction: vi.fn(async () => liveView),
    updateAgentPolicy: vi.fn(async () => liveView),
    ...overrides,
  };
}

describe('workbench refactored controls', () => {
  it('CameraViewSelect switches camera view and closes on Escape', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<CameraViewSelect value="overview" onSelect={onSelect} />);

    const trigger = screen.getByTestId('camera-view-select');
    expect(trigger.textContent).toContain('全店视角');

    await user.click(trigger);
    await user.click(screen.getByRole('option', { name: /俯视布局/ }));
    expect(onSelect).toHaveBeenCalledWith('top');

    await user.click(trigger);
    expect(screen.getByRole('option', { name: /街区内部/ })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /街区内部/ })).toBeNull();
    });
  });

  it('DataLayerSelect switches layers and disables live-only layers in static mode', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <DataLayerSelect value="queue" isLiveRuntime={true} onChange={onChange} />,
    );

    await user.click(screen.getByTestId('data-layer-select'));
    const stockOpt = screen.getByRole('option', { name: /库存/ });
    expect(stockOpt.getAttribute('aria-disabled')).not.toBe('true');
    await user.click(stockOpt);
    expect(onChange).toHaveBeenCalledWith('stock');

    rerender(<DataLayerSelect value="queue" isLiveRuntime={false} onChange={onChange} />);
    await user.click(screen.getByTestId('data-layer-select'));
    expect(screen.getByRole('option', { name: /库存/ }).getAttribute('aria-disabled')).toBe('true');
  });

  it('DisplaySettingsPopover controls model style, roof mode, labels, stocked, and customers', async () => {
    const user = userEvent.setup();
    const onSceneModeChange = vi.fn();
    const onRoofModeChange = vi.fn();
    const onShowLabelsChange = vi.fn();
    const onStockedChange = vi.fn();
    const onShowCustomersChange = vi.fn();

    render(
      <DisplaySettingsPopover
        sceneMode="detail"
        shellDisabled={true}
        onSceneModeChange={onSceneModeChange}
        roofMode="cutaway"
        onRoofModeChange={onRoofModeChange}
        showLabels={true}
        onShowLabelsChange={onShowLabelsChange}
        stocked={true}
        stockDisabled={false}
        onStockedChange={onStockedChange}
        showCustomers={true}
        onShowCustomersChange={onShowCustomersChange}
        customersPaused={false}
        onCustomersPausedChange={vi.fn()}
        reducedMotion={false}
        isLiveRuntime={true}
      />,
    );

    await user.click(screen.getByTestId('display-settings-trigger'));
    await user.click(screen.getByRole('radio', { name: '完整屋顶' }));
    expect(onRoofModeChange).toHaveBeenCalledWith('closed');

    await user.click(screen.getByRole('radio', { name: '白膜' }));
    expect(onSceneModeChange).toHaveBeenCalledWith('white');

    await user.click(screen.getByRole('button', { name: '隐藏分区' }));
    expect(onShowLabelsChange).toHaveBeenCalledWith(false);

    await user.click(screen.getByRole('radio', { name: '空货架' }));
    expect(onStockedChange).toHaveBeenCalledWith(false);

    await user.click(screen.getByRole('button', { name: '隐藏顾客' }));
    expect(onShowCustomersChange).toHaveBeenCalledWith(false);
  });

  it('SceneSettingsPopover keeps advanced inspection folded until opened', async () => {
    const user = userEvent.setup();
    const onShowPerfStatsChange = vi.fn();
    const onToggleLayoutReview = vi.fn();

    render(
      <SceneSettingsPopover
        economy={true}
        onEconomyChange={vi.fn()}
        weather="sunny"
        onWeatherChange={vi.fn()}
        rainPaused={false}
        onRainPausedChange={vi.fn()}
        cityPaused={false}
        onCityPausedChange={vi.fn()}
        cloudQuality="low"
        onCloudQualityChange={vi.fn()}
        reducedMotion={false}
        showLayoutReview={false}
        onToggleLayoutReview={onToggleLayoutReview}
        componentId={undefined}
        onToggleComponentInspect={vi.fn()}
        showPerfStats={false}
        onShowPerfStatsChange={onShowPerfStatsChange}
        planning={true}
        f032Trial={false}
        onToggleF032Trial={vi.fn()}
        onFocusF032={vi.fn()}
        pilotTrials={[]}
        onTogglePilotTrial={vi.fn()}
        fillRequest={undefined}
        onRevertFillRequest={vi.fn()}
        sceneMode="detail"
      />,
    );

    await user.click(screen.getByTestId('scene-settings-trigger'));
    const advancedSummary = screen.getByTestId('advanced-inspection-toggle');
    expect(advancedSummary.closest('details')?.open).toBe(false);

    await user.click(advancedSummary);
    expect(advancedSummary.closest('details')?.open).toBe(true);

    await user.click(screen.getByRole('button', { name: '性能统计' }));
    expect(onShowPerfStatsChange).toHaveBeenCalledWith(true);

    await user.click(screen.getByRole('button', { name: '布局检查' }));
    expect(onToggleLayoutReview).toHaveBeenCalledOnce();
  });

  it('SimulationTransportBar de-emphasizes step when playing, shows +1/+10 when paused, and keeps replay read-only', async () => {
    const user = userEvent.setup();
    const runningView = createSampleRuntimeView({ executionMode: 'RUNNING' });
    const runtime = createMockRuntime(runningView);
    const onOpenIncident = vi.fn();

    const { rerender } = render(
      <SimulationTransportBar
        isLiveRuntime={true}
        runtime={runtime}
        onOpenIncidentDialog={onOpenIncident}
        onSwitchLegacy={vi.fn()}
        onReturnLiveRuntime={vi.fn()}
        staticClockLabel="随钟模拟"
        incidentMode={false}
        onInjectLegacy={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: '+10分' })).toBeNull();
    expect(screen.getByRole('button', { name: '单步推进 1 分钟' }).getAttribute('data-deemphasized')).toBe('true');

    // Scrub timeline -> calls enterReplay only, never mutates live runtime
    const slider = screen.getByRole('slider', { name: '历史回放时间轴' });
    fireEvent.change(slider, { target: { value: '30' } });
    expect(runtime.enterReplay).toHaveBeenCalledWith(30);
    expect(runtime.pause).not.toHaveBeenCalled();
    expect(runtime.step).not.toHaveBeenCalled();

    // Paused mode -> shows +1分 and +10分
    const pausedView = createSampleRuntimeView({ executionMode: 'PAUSED' });
    const pausedRuntime = createMockRuntime(pausedView);
    rerender(
      <SimulationTransportBar
        isLiveRuntime={true}
        runtime={pausedRuntime}
        onOpenIncidentDialog={onOpenIncident}
        onSwitchLegacy={vi.fn()}
        onReturnLiveRuntime={vi.fn()}
        staticClockLabel="随钟模拟"
        incidentMode={false}
        onInjectLegacy={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: '+1分' }));
    expect(pausedRuntime.step).toHaveBeenCalledWith(1);
    await user.click(screen.getByRole('button', { name: '+10分' }));
    expect(pausedRuntime.step).toHaveBeenCalledWith(10);

    await user.click(screen.getByTestId('runtime-settings-trigger'));
    await user.click(screen.getByRole('button', { name: '已开启' }));
    expect(pausedRuntime.setAutoLoop).toHaveBeenCalledWith(false);

    await user.click(screen.getByTestId('open-incident-dialog'));
    expect(onOpenIncident).toHaveBeenCalledOnce();

    // Switching to 节假日高峰 triggers switchDayScenario('holiday')
    await user.click(screen.getByTestId('scenario-holiday'));
    expect(pausedRuntime.switchDayScenario).toHaveBeenCalledWith('holiday');
  });

  it('IncidentInjectionDialog dispatches INJECT_INCIDENT parameters through runtime kernel', async () => {
    const user = userEvent.setup();
    const liveView = createSampleRuntimeView();
    const runtime = createMockRuntime(liveView);
    const onOpenChange = vi.fn();

    render(
      <IncidentInjectionDialog
        open={true}
        onOpenChange={onOpenChange}
        runtime={runtime}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /爆款货架缺货/ }));
    await user.click(screen.getByRole('radio', { name: /重度/ }));
    await user.click(screen.getByRole('radio', { name: '40 分钟' }));
    await user.click(screen.getByTestId('submit-incident-injection'));

    await waitFor(() => {
      expect(runtime.injectIncident).toHaveBeenCalledWith(
        'SKU_STOCKOUT',
        liveView.stockReadings[0]?.stockId,
        { durationMin: 40, intensity: 3.4 },
      );
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('PresetIncidentLibraryPopover lists typical operational faults and supports one-click inject, focus, ask Agent, and recover', async () => {
    const user = userEvent.setup();
    const liveView = createSampleRuntimeView();
    const onInject = vi.fn();
    const onFocus = vi.fn();
    const onRecover = vi.fn();
    const onAskAgent = vi.fn();

    const { rerender } = render(
      <PresetIncidentLibraryPopover
        isLiveRuntime={true}
        runtimeView={liveView}
        timelineMode="live"
        busy={false}
        injectingPresetId={null}
        activeOverlays={[]}
        onInjectPreset={onInject}
        onFocusPreset={onFocus}
        onRecoverPreset={onRecover}
        onAskAgentPreset={onAskAgent}
      />,
    );

    await user.click(screen.getByTestId('preset-incident-library-trigger'));
    expect(screen.getByText('冷链门 C05 故障')).toBeTruthy();
    expect(screen.getByText('突发性线上订单激增 25%')).toBeTruthy();
    expect(screen.getByText('仓库补货机器人通信中断')).toBeTruthy();

    await user.click(screen.getByTestId('inject-preset-cold-chain-c05'));
    expect(onInject).toHaveBeenCalledWith('cold-chain-c05');

    const activeOverlays = deriveActiveTwinFaultOverlays(['cold-chain-c05'], liveView);
    rerender(
      <PresetIncidentLibraryPopover
        isLiveRuntime={true}
        runtimeView={liveView}
        timelineMode="live"
        busy={false}
        injectingPresetId={null}
        activeOverlays={activeOverlays}
        onInjectPreset={onInject}
        onFocusPreset={onFocus}
        onRecoverPreset={onRecover}
        onAskAgentPreset={onAskAgent}
      />,
    );

    expect(screen.getByTestId('preset-incident-library-trigger').getAttribute('data-active-count')).toBe('1');
    await user.click(screen.getByTestId('preset-incident-library-trigger'));
    await user.click(screen.getByTestId('focus-preset-cold-chain-c05'));
    expect(onFocus).toHaveBeenCalledWith('cold-chain-c05');

    await user.click(screen.getByTestId('preset-incident-library-trigger'));
    await user.click(screen.getByTestId('ask-preset-cold-chain-c05'));
    expect(onAskAgent).toHaveBeenCalledWith('cold-chain-c05');

    await user.click(screen.getByTestId('preset-incident-library-trigger'));
    await user.click(screen.getByTestId('recover-preset-cold-chain-c05'));
    expect(onRecover).toHaveBeenCalledWith('cold-chain-c05');
  });
});
