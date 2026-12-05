import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import { ArrowLeft, Building2, Flame, Maximize2, Minimize2 } from 'lucide-react';
import type { AgentResponsePolicy, RuntimeView } from '@yh/contracts';
import type {
  AgentResponse3DFocus,
  LiveAgentResponse3DModel,
} from '../../scene/agentResponse3d';
import type { RoofMode } from '../../scene/buildingEnvelope';
import type { CameraView } from '../../scene/sceneCamera';
import type { SceneMode } from '../../scene/Scene';
import type { SimulatedWeather } from '../../scene/weatherModel';
import type { ComponentSampleId } from '../../scene/componentCatalog';
import type { SameSkuFillRequest } from '../../scene/sameSkuFill';
import type { ViewLayer } from '../../state';
import { AgentPolicyPopover } from './AgentPolicyPopover';
import { CameraViewSelect, type PrimaryCameraView } from './CameraViewSelect';
import { DataLayerSelect } from './DataLayerSelect';
import { DisplaySettingsPopover } from './DisplaySettingsPopover';
import { PresetIncidentLibraryPopover } from './PresetIncidentLibraryPopover';
import type { ActiveTwinFaultOverlay, PresetFaultScenarioId } from './presetIncidentLibrary';
import { SceneSettingsPopover, type PilotTrialId } from './SceneSettingsPopover';

const NEXT_ROOF_MODE: Record<RoofMode, RoofMode> = {
  cutaway: 'closed',
  closed: 'translucent',
  translucent: 'cutaway',
};

const ROOF_MODE_LABEL: Record<RoofMode, string> = {
  cutaway: '剖面透视',
  closed: '完整屋顶',
  translucent: '半透屋顶',
};

export interface SceneToolbarProps {
  cameraView: CameraView;
  onSelectCamera: (view: PrimaryCameraView) => void;
  layer: ViewLayer;
  isLiveRuntime: boolean;
  onLayerChange: (layer: ViewLayer) => void;
  densityOverlayEnabled?: boolean;
  onToggleDensityOverlay?: () => void;
  runtimeView?: RuntimeView | null;
  timelineMode?: 'live' | 'replay' | 'preview';
  runtimeBusy?: boolean;
  injectingPresetId?: PresetFaultScenarioId | null;
  activeFaultOverlays?: readonly ActiveTwinFaultOverlay[];
  onInjectPresetFault?: (presetId: PresetFaultScenarioId) => Promise<void> | void;
  onFocusPresetFault?: (presetId: PresetFaultScenarioId) => void;
  onRecoverPresetFault?: (presetId: PresetFaultScenarioId) => Promise<void> | void;
  onAskAgentPresetFault?: (presetId: PresetFaultScenarioId) => void;
  liveAgentResponses?: LiveAgentResponse3DModel;
  onUpdateAgentPolicy?: (patch: Partial<AgentResponsePolicy>) => Promise<RuntimeView | null> | void;
  onFocusAgentResponse?: (focus: AgentResponse3DFocus) => void;
  onReturnToLive?: () => void;
  onOpenCustomIncidentDialog?: () => void;
  sceneMode: SceneMode;
  shellDisabled: boolean;
  onSceneModeChange: (mode: SceneMode) => void;
  roofMode?: RoofMode;
  onRoofModeChange?: (mode: RoofMode) => void;
  showLabels: boolean;
  onShowLabelsChange: (show: boolean) => void;
  stocked: boolean;
  stockDisabled: boolean;
  onStockedChange: (stocked: boolean) => void;
  showCustomers: boolean;
  onShowCustomersChange: (show: boolean) => void;
  customersPaused: boolean;
  onCustomersPausedChange: (paused: boolean) => void;
  reducedMotion: boolean;
  economy: boolean;
  onEconomyChange: (economy: boolean) => void;
  weather: SimulatedWeather;
  onWeatherChange: (weather: SimulatedWeather) => void;
  rainPaused: boolean;
  onRainPausedChange: (paused: boolean) => void;
  cityPaused: boolean;
  onCityPausedChange: (paused: boolean) => void;
  cloudQuality: 'off' | 'low' | 'high';
  onCloudQualityChange: (quality: 'off' | 'low' | 'high') => void;
  showLayoutReview: boolean;
  onToggleLayoutReview: () => void;
  componentId: ComponentSampleId | undefined;
  onToggleComponentInspect: () => void;
  onExitComponentInspect: () => void;
  showPerfStats: boolean;
  onShowPerfStatsChange: (show: boolean) => void;
  planning: boolean;
  f032Trial: boolean;
  onToggleF032Trial: () => void;
  onFocusF032: () => void;
  pilotTrials: readonly string[];
  onTogglePilotTrial: (id: PilotTrialId) => void;
  fillRequest: SameSkuFillRequest | undefined;
  onRevertFillRequest: () => void;
  modelFocused: boolean;
  onToggleModelFocused: () => void;
}

export function SceneToolbar(props: SceneToolbarProps): React.JSX.Element {
  const {
    cameraView,
    onSelectCamera,
    layer,
    isLiveRuntime,
    onLayerChange,
    densityOverlayEnabled = false,
    onToggleDensityOverlay,
    runtimeView = null,
    timelineMode = 'live',
    runtimeBusy = false,
    injectingPresetId = null,
    activeFaultOverlays = [],
    onInjectPresetFault,
    onFocusPresetFault,
    onRecoverPresetFault,
    onAskAgentPresetFault,
    liveAgentResponses,
    onUpdateAgentPolicy,
    onFocusAgentResponse,
    onReturnToLive,
    onOpenCustomIncidentDialog,
    sceneMode,
    shellDisabled,
    onSceneModeChange,
    roofMode = 'cutaway',
    onRoofModeChange,
    showLabels,
    onShowLabelsChange,
    stocked,
    stockDisabled,
    onStockedChange,
    showCustomers,
    onShowCustomersChange,
    customersPaused,
    onCustomersPausedChange,
    reducedMotion,
    economy,
    onEconomyChange,
    weather,
    onWeatherChange,
    rainPaused,
    onRainPausedChange,
    cityPaused,
    onCityPausedChange,
    cloudQuality,
    onCloudQualityChange,
    showLayoutReview,
    onToggleLayoutReview,
    componentId,
    onToggleComponentInspect,
    onExitComponentInspect,
    showPerfStats,
    onShowPerfStatsChange,
    planning,
    f032Trial,
    onToggleF032Trial,
    onFocusF032,
    pilotTrials,
    onTogglePilotTrial,
    fillRequest,
    onRevertFillRequest,
    modelFocused,
    onToggleModelFocused,
  } = props;

  return (
    <div className="wc-scene-toolbar" role="toolbar" aria-label="3D 空间观察工具栏">
      <div className="wc-toolbar-group wc-toolbar-left">
        <CameraViewSelect
          value={cameraView}
          disabled={Boolean(componentId)}
          onSelect={onSelectCamera}
        />
        <DataLayerSelect
          value={layer}
          isLiveRuntime={isLiveRuntime}
          disabled={Boolean(componentId)}
          onChange={onLayerChange}
        />
        {onToggleDensityOverlay && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className={`wc-toolbar-btn wc-density-toggle-btn${densityOverlayEnabled ? ' is-active' : ''}`}
                  aria-pressed={densityOverlayEnabled}
                  aria-label={densityOverlayEnabled ? '隐藏分区瞬时密度覆盖层' : '开启分区瞬时密度覆盖层'}
                  data-testid="density-overlay-toggle"
                  disabled={Boolean(componentId)}
                  onClick={onToggleDensityOverlay}
                >
                  <Flame size={14} aria-hidden="true" />
                  <span>瞬时密度</span>
                </button>
              }
            />
            <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
              按动态仿真实时显示各分区瞬时密度（人/100m²），并以连续色阶高亮拥堵区域
            </TooltipContent>
          </Tooltip>
        )}
        {onInjectPresetFault && onFocusPresetFault && onRecoverPresetFault && onAskAgentPresetFault && (
          <PresetIncidentLibraryPopover
            isLiveRuntime={isLiveRuntime}
            runtimeView={runtimeView}
            timelineMode={timelineMode}
            busy={runtimeBusy}
            injectingPresetId={injectingPresetId}
            activeOverlays={activeFaultOverlays}
            disabled={Boolean(componentId)}
            onInjectPreset={onInjectPresetFault}
            onFocusPreset={onFocusPresetFault}
            onRecoverPreset={onRecoverPresetFault}
            onAskAgentPreset={onAskAgentPresetFault}
            onReturnToLive={onReturnToLive}
            onOpenCustomIncidentDialog={onOpenCustomIncidentDialog}
          />
        )}
        {liveAgentResponses && onUpdateAgentPolicy && onFocusAgentResponse && (
          <AgentPolicyPopover
            isLiveRuntime={isLiveRuntime}
            runtimeView={runtimeView}
            liveAgentResponses={liveAgentResponses}
            timelineMode={timelineMode}
            busy={runtimeBusy}
            disabled={Boolean(componentId)}
            onUpdatePolicy={onUpdateAgentPolicy}
            onFocusResponse={onFocusAgentResponse}
            onReturnToLive={onReturnToLive}
          />
        )}
        {componentId && (
          <button
            type="button"
            className="wc-toolbar-btn wc-toolbar-btn-accent"
            onClick={onExitComponentInspect}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>返回门店</span>
          </button>
        )}
      </div>

      <div className="wc-toolbar-group wc-toolbar-right">
        {planning && sceneMode === 'detail' && !componentId && onRoofModeChange && (
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className={`wc-toolbar-btn${roofMode !== 'cutaway' ? ' wc-toolbar-btn-accent' : ''}`}
                  aria-label={`切换建筑屋顶（当前：${ROOF_MODE_LABEL[roofMode]}）`}
                  data-testid="roof-mode-toggle"
                  data-roof-mode={roofMode}
                  onClick={() => onRoofModeChange(NEXT_ROOF_MODE[roofMode])}
                >
                  <Building2 size={14} aria-hidden="true" />
                  <span>{ROOF_MODE_LABEL[roofMode]}</span>
                </button>
              }
            />
            <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
              点击切换：剖面透视 / 完整商业屋顶 / 半透屋顶
            </TooltipContent>
          </Tooltip>
        )}

        <DisplaySettingsPopover
          sceneMode={sceneMode}
          shellDisabled={shellDisabled}
          onSceneModeChange={onSceneModeChange}
          roofMode={roofMode}
          onRoofModeChange={planning ? onRoofModeChange : undefined}
          showLabels={showLabels}
          onShowLabelsChange={onShowLabelsChange}
          stocked={stocked}
          stockDisabled={stockDisabled}
          onStockedChange={onStockedChange}
          showCustomers={showCustomers}
          onShowCustomersChange={onShowCustomersChange}
          customersPaused={customersPaused}
          onCustomersPausedChange={onCustomersPausedChange}
          reducedMotion={reducedMotion}
          isLiveRuntime={isLiveRuntime}
        />

        <SceneSettingsPopover
          economy={economy}
          onEconomyChange={onEconomyChange}
          weather={weather}
          onWeatherChange={onWeatherChange}
          rainPaused={rainPaused}
          onRainPausedChange={onRainPausedChange}
          cityPaused={cityPaused}
          onCityPausedChange={onCityPausedChange}
          cloudQuality={cloudQuality}
          onCloudQualityChange={onCloudQualityChange}
          reducedMotion={reducedMotion}
          showLayoutReview={showLayoutReview}
          onToggleLayoutReview={onToggleLayoutReview}
          componentId={componentId}
          onToggleComponentInspect={onToggleComponentInspect}
          showPerfStats={showPerfStats}
          onShowPerfStatsChange={onShowPerfStatsChange}
          planning={planning}
          f032Trial={f032Trial}
          onToggleF032Trial={onToggleF032Trial}
          onFocusF032={onFocusF032}
          pilotTrials={pilotTrials}
          onTogglePilotTrial={onTogglePilotTrial}
          fillRequest={fillRequest}
          onRevertFillRequest={onRevertFillRequest}
          sceneMode={sceneMode}
        />

        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="wc-toolbar-btn"
                aria-pressed={modelFocused}
                aria-label={modelFocused ? '退出专注模式' : '专注模型'}
                data-testid="focus-mode-button"
                onClick={onToggleModelFocused}
              >
                {modelFocused ? (
                  <Minimize2 size={14} aria-hidden="true" />
                ) : (
                  <Maximize2 size={14} aria-hidden="true" />
                )}
                <span>{modelFocused ? '退出专注' : '专注模型'}</span>
              </button>
            }
          />
          <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
            {modelFocused ? '退出专注模式并恢复 Agent 侧边栏' : '隐藏侧边栏以最大化 3D 观察视口'}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
