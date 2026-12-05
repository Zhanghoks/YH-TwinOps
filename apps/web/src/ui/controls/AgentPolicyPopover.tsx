import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from '@ui-sdk/react/slider';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import {
  Bot,
  Crosshair,
  Package,
  RotateCcw,
  ShoppingCart,
  Sliders,
  Users,
  Zap,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_AGENT_RESPONSE_POLICY,
  type AgentResponsePolicy,
  type RuntimeView,
} from '@yh/contracts';
import type {
  AgentResponse3DFocus,
  LiveAgentResponse3DModel,
} from '../../scene/agentResponse3d';
import { BeautifulButton } from '../beautiful/Button';
import {
  AGENT_POLICY_PRESETS,
  clampAgentPolicyPatch,
  computeAgentPolicyLiveImpact,
  detectActiveAgentPreset,
  isDefaultAgentPolicy,
} from './agentPolicyPanel';

export interface AgentPolicyPopoverProps {
  isLiveRuntime: boolean;
  runtimeView: RuntimeView | null;
  liveAgentResponses: LiveAgentResponse3DModel;
  timelineMode: 'live' | 'replay' | 'preview';
  busy: boolean;
  disabled?: boolean;
  onUpdatePolicy: (patch: Partial<AgentResponsePolicy>) => Promise<RuntimeView | null> | void;
  onFocusResponse: (focus: AgentResponse3DFocus) => void;
  onReturnToLive?: () => void;
}

export function AgentPolicyPopover({
  isLiveRuntime,
  runtimeView,
  liveAgentResponses,
  timelineMode,
  busy,
  disabled = false,
  onUpdatePolicy,
  onFocusResponse,
  onReturnToLive,
}: AgentPolicyPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const committedPolicy: AgentResponsePolicy =
    runtimeView?.agentPolicy ?? DEFAULT_AGENT_RESPONSE_POLICY;

  // 本地草稿用于平滑拖动滑块，松手 commit 时立即下发至实时仿真内核
  const [draft, setDraft] = useState<AgentResponsePolicy>(committedPolicy);

  useEffect(() => {
    setDraft(committedPolicy);
  }, [
    committedPolicy.autoResponseEnabled,
    committedPolicy.stockReorderRatio,
    committedPolicy.expeditedReplenish,
    committedPolicy.checkoutWarnQueue,
    committedPolicy.checkoutAutoOpenQueue,
    committedPolicy.zoneCrowdingWarnRatio,
  ]);

  const isReadOnlyTimeline = isLiveRuntime && timelineMode !== 'live';
  const controlsDisabled = disabled || busy || isReadOnlyTimeline || !runtimeView;
  const activePreset = detectActiveAgentPreset(draft);
  const isDefault = isDefaultAgentPolicy(committedPolicy);

  const impact = useMemo(
    () => computeAgentPolicyLiveImpact(runtimeView, draft),
    [runtimeView, draft],
  );

  const commitPatch = (patch: Partial<AgentResponsePolicy>): void => {
    const next = clampAgentPolicyPatch(draft, patch);
    setDraft(next);
    void onUpdatePolicy(patch);
  };

  const handleApplyPreset = (policy: AgentResponsePolicy): void => {
    setDraft(policy);
    void onUpdatePolicy(policy);
  };

  const handleResetDefault = (): void => {
    setDraft(DEFAULT_AGENT_RESPONSE_POLICY);
    void onUpdatePolicy(DEFAULT_AGENT_RESPONSE_POLICY);
  };

  const handleFocusClick = (focus: AgentResponse3DFocus): void => {
    onFocusResponse(focus);
    setOpen(false);
  };

  const activeResponseCount = liveAgentResponses.totalActiveCount;
  const isAgentActive = committedPolicy.autoResponseEnabled || !isDefault;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              className={`wc-toolbar-btn wc-agent-policy-trigger${isAgentActive ? ' is-agent-active' : ''}`}
              aria-label="Agent 模拟参数"
              data-testid="agent-policy-trigger"
              data-auto-enabled={committedPolicy.autoResponseEnabled ? 'true' : 'false'}
              data-active-responses={activeResponseCount}
              disabled={disabled}
            >
              <Sliders size={14} aria-hidden="true" />
              <span>Agent 参数</span>
              {activeResponseCount > 0 && (
                <span
                  className="wc-count-dot wc-count-dot-agent"
                  aria-label={`当前有 ${activeResponseCount} 项 3D 响应进行中`}
                >
                  {activeResponseCount}
                </span>
              )}
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
          Agent 模拟参数：动态调整补货、排队与拥堵响应阈值，实时观察 3D 门店补货推车与开台支援演变
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        className="wc-popover-content wc-agent-policy-popover"
        data-testid="agent-policy-popover"
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
      >
        <div className="wc-popover-header">
          <div className="wc-row-between">
            <div className="wc-agent-policy-title-wrap">
              <PopoverTitle className="wc-popover-title">Agent 模拟参数</PopoverTitle>
              <span
                className={`wc-agent-mode-badge${committedPolicy.autoResponseEnabled ? ' is-auto' : ''}`}
                data-testid="agent-policy-mode-badge"
              >
                {committedPolicy.autoResponseEnabled ? '自主响应中' : '仅预警建议'}
              </span>
            </div>
            <BeautifulButton
              size="xs"
              variant="ghost"
              disabled={controlsDisabled || isDefault}
              data-testid="agent-policy-reset"
              onClick={handleResetDefault}
            >
              <RotateCcw size={12} aria-hidden="true" />
              恢复默认
            </BeautifulButton>
          </div>
          <PopoverDescription className="wc-popover-desc">
            调节 AI 助手对缺货、排队与客流拥堵的触发阈值，内核即时重算并在 3D 场景中呈现补货路线与开台响应。
          </PopoverDescription>
        </div>

        <div className="wc-agent-kpi-strip" aria-label="当前 3D 响应实况" data-testid="agent-live-kpi-strip">
          <div className="wc-agent-kpi-cell">
            <span>在途补货车</span>
            <strong>{impact.activeReplenishTasks} 车</strong>
          </div>
          <div className="wc-agent-kpi-cell">
            <span>自动支援开台</span>
            <strong>{impact.activeCheckoutSupports} 台</strong>
          </div>
          <div className="wc-agent-kpi-cell">
            <span>拥堵导流区</span>
            <strong>{impact.activeCrowdingAlerts} 区</strong>
          </div>
        </div>

        {isReadOnlyTimeline && (
          <div className="wc-preset-notice" role="status">
            <span>当前处于历史回放/预演模式，返回实时营业态后可动态调节 Agent 参数。</span>
            {onReturnToLive && (
              <BeautifulButton size="xs" variant="accent" onClick={onReturnToLive}>
                返回实时态
              </BeautifulButton>
            )}
          </div>
        )}

        <div className="wc-popover-scroll wc-agent-policy-body">
          {/* 快捷策略预设 */}
          <section className="wc-agent-section" aria-label="Agent 策略预设">
            <div className="wc-agent-section-head">
              <span className="wc-agent-section-label">响应风格预设</span>
              <span className="wc-agent-section-meta">
                {activePreset === 'custom' ? '自定义阈值' : '已匹配预设'}
              </span>
            </div>
            <div className="wc-agent-preset-grid" role="group" aria-label="选择 Agent 响应风格预设">
              {AGENT_POLICY_PRESETS.map((preset) => {
                const selected = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`wc-agent-preset-btn${selected ? ' is-selected' : ''}`}
                    aria-pressed={selected}
                    disabled={controlsDisabled}
                    data-testid={`agent-preset-${preset.id}`}
                    title={preset.description}
                    onClick={() => handleApplyPreset(preset.policy)}
                  >
                    <strong>{preset.label}</strong>
                    <span>{preset.badge}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 总开关：AI 自主响应执行 */}
          <section className="wc-agent-card wc-agent-master-card">
            <label className="wc-agent-switch-row">
              <div className="wc-agent-switch-copy">
                <span className="wc-agent-card-title">
                  <Bot size={14} aria-hidden="true" />
                  AI 自主响应执行
                </span>
                <span className="wc-agent-card-hint">
                  开启后越过阈值自动派发补货任务并调配收银员增开通道；关闭时仅记录预警。
                </span>
              </div>
              <Switch
                className="wc-ui-switch"
                checked={draft.autoResponseEnabled}
                disabled={controlsDisabled}
                aria-label="AI 自主响应执行"
                data-testid="agent-auto-response-switch"
                onCheckedChange={(checked) => {
                  commitPatch({ autoResponseEnabled: checked });
                }}
              >
                <SwitchThumb className="wc-ui-switch-thumb" />
              </Switch>
            </label>
          </section>

          {/* 1. 货架补货触发阈值 */}
          <section className="wc-agent-card" aria-label="货架补货响应参数">
            <div className="wc-agent-card-head">
              <span className="wc-agent-card-title">
                <Package size={14} aria-hidden="true" />
                货架补货触发阈值
              </span>
              <strong className="wc-agent-value-readout" data-testid="agent-stock-ratio-value">
                ≤ {Math.round(draft.stockReorderRatio * 100)}%
              </strong>
            </div>

            <Slider
              className="wc-ui-slider"
              value={Math.round(draft.stockReorderRatio * 100)}
              min={20}
              max={90}
              step={5}
              disabled={controlsDisabled}
              onValueChange={(val) => {
                const ratio = Number((val / 100).toFixed(2));
                setDraft((prev) => ({ ...prev, stockReorderRatio: ratio }));
              }}
              onValueCommit={(val) => {
                const ratio = Number((val / 100).toFixed(2));
                commitPatch({ stockReorderRatio: ratio });
              }}
            >
              <SliderControl className="wc-ui-slider-control">
                <SliderTrack className="wc-ui-slider-track">
                  <SliderIndicator className="wc-ui-slider-indicator" />
                  <SliderThumb
                    className="wc-ui-slider-thumb"
                    aria-label="货架补货触发水位百分比"
                  />
                </SliderTrack>
              </SliderControl>
            </Slider>

            <div className="wc-agent-slider-scale">
              <span>20% 极低水位</span>
              <span>当前低库存 {impact.lowStockCount}/{impact.trackedStockCount} · 在途 {impact.activeReplenishTasks} 车</span>
              <span>90% 高位预补</span>
            </div>

            <label className="wc-agent-subtoggle-row">
              <span className="wc-agent-subtoggle-label">
                <Zap size={12} aria-hidden="true" />
                启用加急补货通道（3 分钟到架，突破常规延迟）
              </span>
              <Switch
                className="wc-ui-switch wc-ui-switch-sm"
                checked={draft.expeditedReplenish}
                disabled={controlsDisabled}
                aria-label="启用加急补货通道"
                data-testid="agent-expedited-switch"
                onCheckedChange={(checked) => {
                  commitPatch({ expeditedReplenish: checked });
                }}
              >
                <SwitchThumb className="wc-ui-switch-thumb" />
              </Switch>
            </label>
          </section>

          {/* 2. 收银排队响应阈值 */}
          <section className="wc-agent-card" aria-label="收银排队响应参数">
            <div className="wc-agent-card-head">
              <span className="wc-agent-card-title">
                <ShoppingCart size={14} aria-hidden="true" />
                收银排队预警阈值
              </span>
              <strong className="wc-agent-value-readout" data-testid="agent-queue-warn-value">
                ≥ {draft.checkoutWarnQueue} 人
              </strong>
            </div>

            <Slider
              className="wc-ui-slider"
              value={draft.checkoutWarnQueue}
              min={3}
              max={15}
              step={1}
              disabled={controlsDisabled}
              onValueChange={(val) => {
                setDraft((prev) => ({ ...prev, checkoutWarnQueue: Math.round(val) }));
              }}
              onValueCommit={(val) => {
                commitPatch({ checkoutWarnQueue: Math.round(val) });
              }}
            >
              <SliderControl className="wc-ui-slider-control">
                <SliderTrack className="wc-ui-slider-track">
                  <SliderIndicator className="wc-ui-slider-indicator" />
                  <SliderThumb
                    className="wc-ui-slider-thumb"
                    aria-label="收银排队预警人数"
                  />
                </SliderTrack>
              </SliderControl>
            </Slider>

            <div className="wc-agent-card-head wc-agent-subslider-head">
              <span className="wc-agent-sublabel">
                自动支援开台阈值
                {!draft.autoResponseEnabled && <em className="wc-agent-muted-tag">（需开启自主响应）</em>}
              </span>
              <strong className="wc-agent-value-readout" data-testid="agent-queue-auto-value">
                ≥ {draft.checkoutAutoOpenQueue} 人
              </strong>
            </div>

            <Slider
              className="wc-ui-slider"
              value={draft.checkoutAutoOpenQueue}
              min={2}
              max={18}
              step={1}
              disabled={controlsDisabled}
              onValueChange={(val) => {
                setDraft((prev) => ({ ...prev, checkoutAutoOpenQueue: Math.round(val) }));
              }}
              onValueCommit={(val) => {
                commitPatch({ checkoutAutoOpenQueue: Math.round(val) });
              }}
            >
              <SliderControl className="wc-ui-slider-control">
                <SliderTrack className="wc-ui-slider-track">
                  <SliderIndicator className="wc-ui-slider-indicator wc-ui-slider-indicator-emerald" />
                  <SliderThumb
                    className="wc-ui-slider-thumb"
                    aria-label="收银自动支援开台排队人数"
                  />
                </SliderTrack>
              </SliderControl>
            </Slider>

            <div className="wc-agent-slider-scale">
              <span>当前最长排队 {impact.maxQueueLength ?? '—'} 人</span>
              <span>机动收银员 {impact.availableCashiers} 人 · 已支援 {impact.activeCheckoutSupports} 台</span>
            </div>
          </section>

          {/* 3. 区域拥堵预警阈值 */}
          <section className="wc-agent-card" aria-label="区域拥堵预警参数">
            <div className="wc-agent-card-head">
              <span className="wc-agent-card-title">
                <Users size={14} aria-hidden="true" />
                区域拥堵导流阈值
              </span>
              <strong className="wc-agent-value-readout" data-testid="agent-crowd-ratio-value">
                ≥ {Math.round(draft.zoneCrowdingWarnRatio * 100)}%
              </strong>
            </div>

            <Slider
              className="wc-ui-slider"
              value={Math.round(draft.zoneCrowdingWarnRatio * 100)}
              min={50}
              max={100}
              step={5}
              disabled={controlsDisabled}
              onValueChange={(val) => {
                const ratio = Number((val / 100).toFixed(2));
                setDraft((prev) => ({ ...prev, zoneCrowdingWarnRatio: ratio }));
              }}
              onValueCommit={(val) => {
                const ratio = Number((val / 100).toFixed(2));
                commitPatch({ zoneCrowdingWarnRatio: ratio });
              }}
            >
              <SliderControl className="wc-ui-slider-control">
                <SliderTrack className="wc-ui-slider-track">
                  <SliderIndicator className="wc-ui-slider-indicator wc-ui-slider-indicator-amber" />
                  <SliderThumb
                    className="wc-ui-slider-thumb"
                    aria-label="区域拥堵预警容量占比"
                  />
                </SliderTrack>
              </SliderControl>
            </Slider>

            <div className="wc-agent-slider-scale">
              <span>50% 提前导流</span>
              <span>
                峰值占用 {impact.peakZoneOccupancyPct !== null ? `${impact.peakZoneOccupancyPct}%` : '—'} · 活跃导流 {impact.activeCrowdingAlerts} 区
              </span>
              <span>100% 满载</span>
            </div>
          </section>

          {/* 实时 3D 响应演变活动列表 */}
          <section className="wc-agent-activity" aria-label="3D 门店实时响应演变">
            <div className="wc-agent-section-head">
              <span className="wc-agent-section-label">3D 实时响应演变</span>
              <span className="wc-agent-section-meta" data-testid="agent-live-response-count">
                {activeResponseCount > 0 ? `${activeResponseCount} 项进行中` : '待触发'}
              </span>
            </div>

            {activeResponseCount === 0 ? (
              <p className="wc-agent-empty-note">
                当前门店暂无进行中的补货车或支援开台；尝试点击「敏捷主动」或拉高补货阈值，即可在 3D 门店中实时观察补货路径与开台响应。
              </p>
            ) : (
              <ul className="wc-agent-activity-list" data-testid="agent-activity-list">
                {liveAgentResponses.replenishRoutes.slice(0, 4).map((route) => (
                  <li key={route.taskId} className="wc-agent-activity-item" data-kind="replenish">
                    <span className="wc-agent-activity-dot" data-kind={route.expedited ? 'expedited' : 'replenish'} />
                    <div className="wc-agent-activity-copy">
                      <strong>{route.label}</strong>
                      <span>
                        后仓 → {route.targetId} · 进度 {Math.round(route.progressRatio * 100)}% · 剩 {route.remainingMin} 分
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wc-agent-focus-btn"
                      aria-label={`在 3D 中定位 ${route.skuName} 补货路线`}
                      onClick={() => handleFocusClick(route.focus)}
                    >
                      <Crosshair size={12} aria-hidden="true" />
                      定位
                    </button>
                  </li>
                ))}
                {liveAgentResponses.checkoutSupports.slice(0, 3).map((sup) => (
                  <li key={sup.taskId} className="wc-agent-activity-item" data-kind="checkout">
                    <span className="wc-agent-activity-dot" data-kind="checkout" />
                    <div className="wc-agent-activity-copy">
                      <strong>{sup.label}</strong>
                      <span>
                        已开 {sup.openLanes}/{sup.totalLanes} 台 · 排队 {sup.queueLength ?? '—'} 人 · 租约剩 {sup.remainingMin} 分
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wc-agent-focus-btn"
                      aria-label={`在 3D 中定位 ${sup.zoneName} 支援通道`}
                      onClick={() => handleFocusClick(sup.focus)}
                    >
                      <Crosshair size={12} aria-hidden="true" />
                      定位
                    </button>
                  </li>
                ))}
                {liveAgentResponses.crowdingRings.slice(0, 2).map((ring) => (
                  <li key={ring.episodeId} className="wc-agent-activity-item" data-kind="crowding">
                    <span className="wc-agent-activity-dot" data-kind="crowding" />
                    <div className="wc-agent-activity-copy">
                      <strong>{ring.zoneName} 客流拥堵导流</strong>
                      <span>
                        在场 {ring.occupancy}/{ring.capacity} 人（{ring.ratioPct}% ≥ 阈值 {ring.thresholdPct}%）
                      </span>
                    </div>
                    <button
                      type="button"
                      className="wc-agent-focus-btn"
                      aria-label={`在 3D 中定位 ${ring.zoneName} 拥堵导流区`}
                      onClick={() => handleFocusClick(ring.focus)}
                    >
                      <Crosshair size={12} aria-hidden="true" />
                      定位
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="wc-preset-footer">
          <span className="wc-preset-footer-note">所有动作严格受库存与排班守恒约束</span>
        </div>
      </PopoverContent>
    </Popover>
  );
}
