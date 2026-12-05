import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import {
  AlertTriangle,
  Bot,
  Crosshair,
  MessageSquare,
  RotateCcw,
  ShoppingBag,
  SlidersHorizontal,
  Snowflake,
  Users,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import type { RuntimeView } from '@yh/contracts';
import { BeautifulButton } from '../beautiful/Button';
import {
  PRESET_FAULT_SCENARIOS,
  buildPresetFaultLiveMetric,
  type ActiveTwinFaultOverlay,
  type PresetFaultScenarioId,
} from './presetIncidentLibrary';

export interface PresetIncidentLibraryPopoverProps {
  isLiveRuntime: boolean;
  runtimeView: RuntimeView | null;
  timelineMode: 'live' | 'replay' | 'preview';
  busy: boolean;
  injectingPresetId: PresetFaultScenarioId | null;
  activeOverlays: readonly ActiveTwinFaultOverlay[];
  disabled?: boolean;
  onInjectPreset: (presetId: PresetFaultScenarioId) => Promise<void> | void;
  onFocusPreset: (presetId: PresetFaultScenarioId) => void;
  onRecoverPreset: (presetId: PresetFaultScenarioId) => Promise<void> | void;
  onAskAgentPreset: (presetId: PresetFaultScenarioId) => void;
  onReturnToLive?: () => void;
  onOpenCustomIncidentDialog?: () => void;
}

function renderScenarioIcon(id: PresetFaultScenarioId): React.JSX.Element {
  switch (id) {
    case 'cold-chain-c05':
      return <Snowflake size={15} aria-hidden="true" />;
    case 'online-order-surge-25':
      return <ShoppingBag size={15} aria-hidden="true" />;
    case 'warehouse-amr-offline':
      return <Bot size={15} aria-hidden="true" />;
    case 'produce-peak-crowding':
      return <Users size={15} aria-hidden="true" />;
  }
}

export function PresetIncidentLibraryPopover({
  isLiveRuntime,
  runtimeView,
  timelineMode,
  busy,
  injectingPresetId,
  activeOverlays,
  disabled = false,
  onInjectPreset,
  onFocusPreset,
  onRecoverPreset,
  onAskAgentPreset,
  onReturnToLive,
  onOpenCustomIncidentDialog,
}: PresetIncidentLibraryPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const activeById = new Map(activeOverlays.map((item) => [item.id, item]));
  const activeCount = activeOverlays.length;
  const isReadOnlyTimeline = isLiveRuntime && timelineMode !== 'live';

  const handleInjectClick = async (presetId: PresetFaultScenarioId): Promise<void> => {
    await onInjectPreset(presetId);
    setOpen(false);
  };

  const handleFocusClick = (presetId: PresetFaultScenarioId): void => {
    onFocusPreset(presetId);
    setOpen(false);
  };

  const handleAskClick = (presetId: PresetFaultScenarioId): void => {
    onAskAgentPreset(presetId);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              className={`wc-toolbar-btn wc-preset-library-trigger${activeCount > 0 ? ' wc-preset-library-has-active' : ''}`}
              aria-label="预置异常情景库"
              data-testid="preset-incident-library-trigger"
              data-active-count={activeCount}
              disabled={disabled}
            >
              <AlertTriangle size={14} aria-hidden="true" />
              <span>异常情景库</span>
              {activeCount > 0 && (
                <span className="wc-count-dot wc-count-dot-alert" aria-label={`当前激活 ${activeCount} 个异常情景`}>
                  {activeCount}
                </span>
              )}
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
          预置异常情景库：一键注入冷链故障、线上单量激增、补货机器人断连等运维故障并自动同步 3D 视图
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        className="wc-popover-content wc-preset-library-popover"
        data-testid="preset-incident-library-popover"
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
      >
        <div className="wc-popover-header">
          <div className="wc-row-between">
            <PopoverTitle className="wc-popover-title">预置异常情景库</PopoverTitle>
            <span className="wc-preset-header-meta">
              {activeCount > 0 ? `已注入 ${activeCount} 项` : `${PRESET_FAULT_SCENARIOS.length} 项典型故障`}
            </span>
          </div>
          <PopoverDescription className="wc-popover-desc">
            一键注入门店典型运维故障至实时仿真内核，自动切换对应数据图层、聚焦 3D 现场并标注故障信标。
          </PopoverDescription>
        </div>

        {isReadOnlyTimeline && (
          <div className="wc-preset-notice" role="status">
            <span>当前处于历史回放/预演模式，返回实时营业态后可注入故障。</span>
            {onReturnToLive && (
              <BeautifulButton size="xs" variant="accent" onClick={onReturnToLive}>
                返回实时态
              </BeautifulButton>
            )}
          </div>
        )}

        <div className="wc-popover-scroll wc-preset-list" role="list" aria-label="典型运维故障列表">
          {PRESET_FAULT_SCENARIOS.map((preset) => {
            const activeOverlay = activeById.get(preset.id);
            const isActive = Boolean(activeOverlay);
            const isInjectingThis = injectingPresetId === preset.id;
            const liveMetric = activeOverlay?.liveMetric ?? buildPresetFaultLiveMetric(preset, runtimeView);

            return (
              <article
                key={preset.id}
                role="listitem"
                className={`wc-preset-item${isActive ? ' is-active' : ''}`}
                data-severity={preset.severity}
                data-testid={`preset-scenario-${preset.id}`}
              >
                <div className="wc-preset-item-head">
                  <span className="wc-preset-icon" data-severity={preset.severity}>
                    {renderScenarioIcon(preset.id)}
                  </span>
                  <div className="wc-preset-title-block">
                    <div className="wc-preset-title-row">
                      <strong className="wc-preset-title">{preset.title}</strong>
                      <span className="wc-preset-code">{preset.code}</span>
                    </div>
                    <span className="wc-preset-submeta">
                      {preset.category} · {preset.twinSync.beaconZoneLabel}
                    </span>
                  </div>
                  <span
                    className={`wc-preset-status${isActive ? ' is-active' : ''}`}
                    data-severity={preset.severity}
                  >
                    {isActive ? '故障激活' : preset.severity === 'CRITICAL' ? '高危' : '预警'}
                  </span>
                </div>

                <p className="wc-preset-summary">{preset.summary}</p>

                <div className="wc-preset-kernel-line" title={preset.kernelMappingNote}>
                  {isActive ? `实时态：${liveMetric}` : preset.kernelMappingNote}
                </div>

                <div className="wc-preset-actions">
                  {!isActive ? (
                    <BeautifulButton
                      size="xs"
                      variant="accent"
                      data-testid={`inject-preset-${preset.id}`}
                      disabled={busy || isReadOnlyTimeline || injectingPresetId !== null}
                      onClick={() => {
                        void handleInjectClick(preset.id);
                      }}
                    >
                      <Zap size={12} aria-hidden="true" />
                      {isInjectingThis ? '注入并同步中…' : '一键注入并同步 3D'}
                    </BeautifulButton>
                  ) : (
                    <>
                      <BeautifulButton
                        size="xs"
                        variant="accent"
                        data-testid={`focus-preset-${preset.id}`}
                        onClick={() => handleFocusClick(preset.id)}
                      >
                        <Crosshair size={12} aria-hidden="true" />
                        定位 3D
                      </BeautifulButton>
                      <BeautifulButton
                        size="xs"
                        variant="ghost"
                        data-testid={`ask-preset-${preset.id}`}
                        onClick={() => handleAskClick(preset.id)}
                      >
                        <MessageSquare size={12} aria-hidden="true" />
                        问 Agent
                      </BeautifulButton>
                      <BeautifulButton
                        size="xs"
                        variant="ghost"
                        data-testid={`recover-preset-${preset.id}`}
                        disabled={busy}
                        onClick={() => {
                          void onRecoverPreset(preset.id);
                        }}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        解除故障
                      </BeautifulButton>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>

        <div className="wc-preset-footer">
          <span className="wc-preset-footer-note">合成教学情景 · 经营业内核真实因果演化</span>
          {isLiveRuntime && onOpenCustomIncidentDialog && (
            <button
              type="button"
              className="wc-preset-custom-link"
              onClick={() => {
                setOpen(false);
                onOpenCustomIncidentDialog();
              }}
            >
              <SlidersHorizontal size={12} aria-hidden="true" />
              自定义参数
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
