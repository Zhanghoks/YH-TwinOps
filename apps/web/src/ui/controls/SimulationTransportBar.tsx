import { useMemo, useState } from 'react';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import {
  Check,
  ChevronDown,
  FastForward,
  History,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Settings2,
  Sparkles,
  StepForward,
  Sun,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import type { RuntimeMode } from '@yh/contracts';
import type { LiveRuntimeController } from '../../runtime/useLiveRuntime';
import { formatPhaseLabel, formatSimClock } from '../../runtime/runtimeAdapter';
import { INJECT_LABELS } from '../../synthetic';
import { BeautifulButton } from '../beautiful/Button';

const SPEEDS = [1, 15, 30, 60, 120] as const;

const MODE_LABELS: Record<RuntimeMode, string> = {
  AUTO_INCIDENTS: '自动异常',
  NORMAL: '平稳营业',
  SCRIPTED_DEMO: '剧本演示',
};

const INCIDENT_TYPE_SHORT: Record<string, string> = {
  CHECKOUT_SURGE: '收银高峰',
  SKU_STOCKOUT: '货架缺货',
  ZONE_CROWDING: '分区拥堵',
  SENSOR_OFFLINE: '传感器离线',
};

const INJECT_SHORT: Record<'produce-traffic' | 'checkout-arrivals', string> = {
  'produce-traffic': '蔬果客流',
  'checkout-arrivals': '收银到达',
};

const cnyFormatter = new Intl.NumberFormat('zh-CN', {
  style: 'currency',
  currency: 'CNY',
  maximumFractionDigits: 0,
});

interface TimelineMarker {
  id: string;
  percent: number;
  label: string;
  active: boolean;
}

export interface SimulationTransportBarProps {
  isLiveRuntime: boolean;
  runtime: LiveRuntimeController;
  onOpenIncidentDialog: () => void;
  onSwitchLegacy: () => void;
  onReturnLiveRuntime: () => void;
  // 静态教学模式参数
  staticClockLabel: string;
  incidentMode: boolean;
  onInjectLegacy: (kind: 'produce-traffic' | 'checkout-arrivals') => void;
}

export function SimulationTransportBar({
  isLiveRuntime,
  runtime,
  onOpenIncidentDialog,
  onSwitchLegacy,
  onReturnLiveRuntime,
  staticClockLabel,
  incidentMode,
  onInjectLegacy,
}: SimulationTransportBarProps): React.JSX.Element {
  const [confirmReset, setConfirmReset] = useState(false);

  const view = runtime.view;
  const liveView = runtime.liveView;

  const currentSimMinute = useMemo(() => {
    if (!liveView) return 0;
    return liveView.ref.revision > 0
      ? Math.max(0, liveView.minuteOfDay - liveView.config.openMinute + (liveView.dayIndex - 1) * 1440)
      : 0;
  }, [liveView]);

  const timelineMarkers = useMemo<TimelineMarker[]>(() => {
    if (!liveView || currentSimMinute <= 0) return [];
    const seen = new Map<string, TimelineMarker>();
    const maxMin = Math.max(1, currentSimMinute);
    const activeIds = new Set(
      liveView.incidents.filter((inc) => inc.status === 'ACTIVE').map((inc) => inc.incidentId),
    );
    const summaryById = new Map(liveView.incidents.map((inc) => [inc.incidentId, inc]));

    for (const ev of liveView.recentEvents) {
      if (
        (ev.type === 'IncidentStarted' || ev.type === 'IncidentScheduled') &&
        ev.simMinute >= 0 &&
        ev.simMinute <= maxMin
      ) {
        const key = ev.incidentId ?? `ev-${ev.seq}`;
        const inc = ev.incidentId ? summaryById.get(ev.incidentId) : undefined;
        const rawType = inc?.type ?? (typeof ev.payload?.type === 'string' ? ev.payload.type : '');
        const label = inc
          ? `${INCIDENT_TYPE_SHORT[inc.type] ?? inc.type} · ${inc.summary}`
          : `${INCIDENT_TYPE_SHORT[rawType] ?? '异常事件'}（${formatSimClock(
              liveView.config.openMinute + (ev.simMinute % 1440),
            )}）`;
        seen.set(key, {
          id: key,
          percent: Math.min(100, Math.max(0, (ev.simMinute / maxMin) * 100)),
          label,
          active: ev.incidentId ? activeIds.has(ev.incidentId) : false,
        });
      }
    }

    return [...seen.values()];
  }, [liveView, currentSimMinute]);

  // 静态教学模式（独立清晰，不混用实时仿真状态）
  if (!isLiveRuntime || !view || !liveView) {
    return (
      <div className="wc-transport-dock" aria-label="静态教学模式控制台">
        <div className="wc-transport-bar wc-transport-static" data-mode="static">
          <div className="wc-mode-cluster">
            <span className="wc-status-badge" data-tone="static">
              静态教学模式
            </span>
            <span className="wc-static-clock">
              {incidentMode ? '18:00 异常教学情景' : staticClockLabel}
            </span>
          </div>

          <div className="wc-transport-actions">
            <Popover>
              <PopoverTrigger className="wc-transport-btn">
                <TriangleAlert size={14} aria-hidden="true" />
                <span>异常演示</span>
              </PopoverTrigger>
              <PopoverContent
                className="wc-popover-content wc-legacy-incident-popover"
                side="top"
                align="end"
                sideOffset={8}
              >
                <PopoverTitle className="wc-popover-title">静态异常演示</PopoverTitle>
                <PopoverDescription className="wc-popover-desc">
                  切换为预设合成异常信号（不启动持续营业内核）。
                </PopoverDescription>
                <div className="wc-chip-row">
                  {(Object.keys(INJECT_SHORT) as Array<keyof typeof INJECT_SHORT>).map((kind) => (
                    <Tooltip key={kind}>
                      <TooltipTrigger
                        render={
                          <BeautifulButton
                            size="xs"
                            aria-label={INJECT_LABELS[kind]}
                            onClick={() => onInjectLegacy(kind)}
                          >
                            {INJECT_SHORT[kind]}
                          </BeautifulButton>
                        }
                      />
                      <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
                        {INJECT_LABELS[kind]}
                      </TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              </PopoverContent>
            </Popover>

            {runtime.active && (
              <BeautifulButton size="xs" variant="accent" onClick={onReturnLiveRuntime}>
                返回持续营业仿真
              </BeautifulButton>
            )}
            {runtime.status === 'unavailable' && (
              <BeautifulButton
                size="xs"
                variant="accent"
                onClick={() => {
                  onReturnLiveRuntime();
                  runtime.enableOfflineLocal();
                }}
              >
                启动本地持续仿真
              </BeautifulButton>
            )}
          </div>
        </div>
      </div>
    );
  }

  const isRunning = liveView.executionMode === 'RUNNING';
  const isReplay = runtime.timelineMode === 'replay';
  const isPreview = runtime.timelineMode === 'preview';
  const isDisconnected = runtime.status === 'disconnected';
  const displayedSimMinute = runtime.replaySimMinute ?? currentSimMinute;
  const maxTimelineMinute = Math.max(1, currentSimMinute);
  const clampedTimelineValue = Math.min(displayedSimMinute, maxTimelineMinute);
  const progressPercent = currentSimMinute > 0 ? (clampedTimelineValue / maxTimelineMinute) * 100 : 0;
  const offlineFeeds = liveView.feedHealth.filter((f) => !f.online);

  const modeTone = isDisconnected
    ? 'disconnected'
    : isReplay
      ? 'replay'
      : isPreview
        ? 'preview'
        : isRunning
          ? 'running'
          : 'paused';

  const modeLabel = isDisconnected
    ? '连接断开'
    : isReplay
      ? '历史回放'
      : isPreview
        ? '方案预演'
        : runtime.isOfflineLocal
          ? isRunning
            ? '本地实时'
            : '本地暂停'
          : isRunning
            ? '实时模拟'
            : '已暂停';

  const speedItems = SPEEDS.map((sp) => ({ value: String(sp), label: `${sp}×` }));

  const isHoliday = runtime.dayScenario === 'holiday';
  const scenarioLabel = isHoliday ? '节假日高峰' : '常规单日';
  const clockLabel =
    view.dayIndex > 1
      ? `${scenarioLabel} · 第 ${view.dayIndex} 轮 ${formatSimClock(view.minuteOfDay)}`
      : `${scenarioLabel} ${formatSimClock(view.minuteOfDay)}`;

  return (
    <div className="wc-transport-dock" aria-label="模拟运行控制台">
      {isDisconnected && (
        <div className="wc-transport-banner" data-tone="error" role="status">
          <span>
            <WifiOff size={13} aria-hidden="true" />
            {runtime.error ?? '与实时仿真服务断连，当前冻结在最后权威快照。'}
          </span>
          <BeautifulButton size="xs" onClick={() => void runtime.reconnect()}>
            <RefreshCw size={12} aria-hidden="true" />
            重新连接
          </BeautifulButton>
        </div>
      )}

      {isReplay && (
        <div className="wc-transport-banner" data-tone="replay" role="status">
          <span>
            <History size={13} aria-hidden="true" />
            历史回放（只读）：{clockLabel}，拖动时间轴不会修改当前仿真状态。
          </span>
          <BeautifulButton size="xs" variant="accent" onClick={runtime.returnToLive}>
            回到当前（{formatSimClock(liveView.minuteOfDay)}）
          </BeautifulButton>
        </div>
      )}

      {isPreview && runtime.preview && (
        <div className="wc-transport-banner" data-tone="preview" role="status">
          <span>
            3D 方案预演（只读推演）：
            {runtime.preview.comparison.branches.find((b) => b.branchId === runtime.preview?.branchId)?.label ??
              runtime.preview.branchId}
            （目标 {runtime.preview.comparison.targetId}）
          </span>
          <BeautifulButton size="xs" variant="accent" onClick={runtime.stopPreview}>
            退出预演
          </BeautifulButton>
        </div>
      )}

      {runtime.error && !isDisconnected && (
        <div className="wc-transport-banner" data-tone="error" role="alert">
          <span>{runtime.error}</span>
        </div>
      )}

      <div
        className="wc-transport-bar"
        data-timeline={runtime.timelineMode}
        data-running={isRunning ? 'true' : 'false'}
        data-scenario={runtime.dayScenario}
        data-testid="simulation-transport-bar"
      >
        {/* 1. 播放 / 暂停 & 单步推进 */}
        <div className="wc-playback-group" role="group" aria-label="仿真时钟控制">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="wc-play-btn"
                  data-playing={isRunning ? 'true' : 'false'}
                  disabled={runtime.busy || isDisconnected}
                  aria-label={isRunning ? '暂停模拟' : '继续模拟'}
                  data-testid="transport-play-pause"
                  onClick={() => {
                    void (isRunning ? runtime.pause() : runtime.resume());
                  }}
                >
                  {isRunning ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                  <span>{isRunning ? '暂停' : '继续'}</span>
                </button>
              }
            />
            <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
              {isRunning ? '暂停持续营业仿真时钟' : '恢复持续营业仿真时钟'}
            </TooltipContent>
          </Tooltip>

          {!isRunning ? (
            <div className="wc-step-group" data-testid="transport-step-controls">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="wc-transport-btn"
                      disabled={runtime.busy || isDisconnected || isReplay}
                      onClick={() => void runtime.step(1)}
                    >
                      <StepForward size={13} aria-hidden="true" />
                      <span>+1分</span>
                    </button>
                  }
                />
                <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
                  单步推进 1 分钟
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      className="wc-transport-btn"
                      disabled={runtime.busy || isDisconnected || isReplay}
                      onClick={() => void runtime.step(10)}
                    >
                      <FastForward size={13} aria-hidden="true" />
                      <span>+10分</span>
                    </button>
                  }
                />
                <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
                  单步推进 10 分钟
                </TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    className="wc-transport-btn wc-step-deemphasized"
                    disabled={runtime.busy || isDisconnected || isReplay}
                    aria-label="单步推进 1 分钟"
                    data-deemphasized="true"
                    onClick={() => void runtime.step(1)}
                  >
                    <StepForward size={13} aria-hidden="true" />
                  </button>
                }
              />
              <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
                播放中（点击微进 +1 分；暂停后可展开 +1 分 / +10 分）
              </TooltipContent>
            </Tooltip>
          )}

          {/* 倍速选择 */}
          <Select
            items={speedItems}
            value={String(liveView.speed)}
            disabled={runtime.busy || isDisconnected}
            onValueChange={(next) => {
              const parsed = Number(next);
              if (!Number.isNaN(parsed) && parsed > 0) {
                void runtime.setSpeed(parsed);
              }
            }}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <SelectTrigger
                    className="wc-speed-trigger"
                    aria-label="仿真倍速"
                    data-testid="transport-speed-select"
                  >
                    <SelectValue>{liveView.speed}×</SelectValue>
                    <ChevronDown size={12} aria-hidden="true" />
                  </SelectTrigger>
                }
              />
              <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
                调整仿真推进倍速
              </TooltipContent>
            </Tooltip>
            <SelectContent className="wc-select-content wc-speed-content" side="top" align="start" sideOffset={6}>
              {SPEEDS.map((sp) => (
                <SelectItem key={sp} value={String(sp)} label={`${sp}×`} className="wc-select-item">
                  <span>{sp}× 倍速</span>
                  <SelectItemIndicator className="wc-item-check">
                    <Check size={13} aria-hidden="true" />
                  </SelectItemIndicator>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 1.5 单日情景切换：常规单日 / 节假日高峰 */}
        <div className="wc-scenario-toggle" role="radiogroup" aria-label="单日情景">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  role="radio"
                  aria-checked={!isHoliday}
                  className="wc-scenario-btn"
                  data-scenario="normal"
                  data-testid="scenario-normal"
                  disabled={runtime.busy || isDisconnected}
                  onClick={() => {
                    if (isHoliday) void runtime.switchDayScenario('normal');
                  }}
                >
                  <Sun size={12} aria-hidden="true" />
                  <span>常规单日</span>
                </button>
              }
            />
            <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
              08:00–22:00 常规工作日单日循环，闭店后自动清场补货并衔接次轮开门
            </TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  role="radio"
                  aria-checked={isHoliday}
                  className="wc-scenario-btn"
                  data-scenario="holiday"
                  data-testid="scenario-holiday"
                  disabled={runtime.busy || isDisconnected}
                  onClick={() => {
                    if (!isHoliday) void runtime.switchDayScenario('holiday');
                  }}
                >
                  <Sparkles size={12} aria-hidden="true" />
                  <span>节假日高峰</span>
                </button>
              }
            />
            <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
              节假日大客流特殊情景（合成模拟）：客流提升、家庭购物车增多，含早午晚高峰冲击
            </TooltipContent>
          </Tooltip>
        </div>

        {/* 2. 时间轴与营业进度 */}
        <div className="wc-timeline-section" aria-label="仿真时间轴与历史回放">
          <div className="wc-timeline-meta">
            <span className="wc-status-badge" data-tone={modeTone} data-testid="runtime-status-pill">
              {modeLabel}
            </span>
            <span className="wc-timeline-clock" data-testid="runtime-clock">
              {clockLabel}
            </span>
            <span className="wc-timeline-hours">
              {formatPhaseLabel(view.phase)} · {formatSimClock(liveView.config.openMinute)}–{formatSimClock(liveView.config.closeMinute)}
            </span>
            <span className="wc-timeline-kpis" aria-label="实时摘要指标">
              <span>在场 <strong>{view.dailyKpis.inStore}</strong></span>
              <span>成交 <strong>{view.dailyKpis.transactions}</strong></span>
              <span>{cnyFormatter.format(view.dailyKpis.revenueCents / 100)}</span>
              {view.stockCoverage.shelfOutCount > 0 && (
                <span className="wc-kpi-alert">缺货 {view.stockCoverage.shelfOutCount}</span>
              )}
            </span>
          </div>

          <div className="wc-timeline-track-wrap">
            <div className="wc-timeline-rail" aria-hidden="true">
              <div
                className="wc-timeline-fill"
                data-replay={isReplay ? 'true' : undefined}
                style={{ width: `${progressPercent}%` }}
              />
              {timelineMarkers.map((marker) => (
                <span
                  key={marker.id}
                  className="wc-timeline-marker"
                  data-active={marker.active ? 'true' : undefined}
                  style={{ left: `${marker.percent}%` }}
                  title={marker.label}
                />
              ))}
            </div>
            <input
              type="range"
              className="wc-timeline-input"
              aria-label="历史回放时间轴"
              min={0}
              max={maxTimelineMinute}
              value={clampedTimelineValue}
              disabled={currentSimMinute <= 0 || isDisconnected}
              onChange={(e) => {
                const target = Number(e.target.value);
                if (target >= currentSimMinute) {
                  runtime.returnToLive();
                } else {
                  void runtime.enterReplay(target);
                }
              }}
            />
          </div>
        </div>

        {/* 3. 跨天循环状态 / 运行设置 Popover / 异常注入 */}
        <div className="wc-transport-actions">
          <Popover>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    className="wc-transport-btn"
                    aria-label="运行设置"
                    data-testid="runtime-settings-trigger"
                  >
                    <Settings2 size={14} aria-hidden="true" />
                    <span className="wc-btn-label-md">运行设置</span>
                  </PopoverTrigger>
                }
              />
              <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
                单日循环、自动异常模式、重置与静态模式切换
              </TooltipContent>
            </Tooltip>

            <PopoverContent
              className="wc-popover-content wc-runtime-settings-popover"
              side="top"
              align="end"
              sideOffset={10}
              collisionPadding={12}
            >
              <div className="wc-popover-header">
                <PopoverTitle className="wc-popover-title">运行设置</PopoverTitle>
                <PopoverDescription className="wc-popover-desc">
                  {scenarioLabel}（合成模拟）· seed {liveView.config.seed} · 进店 {view.dailyKpis.entrants} 人
                </PopoverDescription>
              </div>

              <section className="wc-section">
                <div className="wc-row-between">
                  <span className="wc-section-label">
                    <Repeat size={13} aria-hidden="true" />
                    单日循环
                  </span>
                  <BeautifulButton
                    size="xs"
                    aria-pressed={liveView.config.autoLoop}
                    disabled={runtime.busy || isDisconnected}
                    onClick={() => void runtime.setAutoLoop(!liveView.config.autoLoop)}
                  >
                    {liveView.config.autoLoop ? '已开启' : '已关闭'}
                  </BeautifulButton>
                </div>
                <p className="wc-section-hint">
                  22:00 闭店清场结算后自动补货并衔接至次轮 08:00 开门循环营业。
                </p>
              </section>

              <section className="wc-section">
                <span className="wc-section-label">自动异常 / 仿真模式</span>
                <div className="wc-chip-row" role="radiogroup" aria-label="仿真模式">
                  {(Object.keys(MODE_LABELS) as RuntimeMode[]).map((mode) => {
                    const active = liveView.config.mode === mode;
                    return (
                      <BeautifulButton
                        key={mode}
                        size="xs"
                        role="radio"
                        aria-checked={active}
                        aria-pressed={active}
                        disabled={runtime.busy || isDisconnected}
                        onClick={() => void runtime.resetRun({ mode })}
                      >
                        {MODE_LABELS[mode]}
                      </BeautifulButton>
                    );
                  })}
                </div>
              </section>

              {offlineFeeds.length > 0 && (
                <section className="wc-section">
                  <span className="wc-section-label">离线数据源恢复</span>
                  <div className="wc-chip-row">
                    {offlineFeeds.map((feed) => (
                      <BeautifulButton
                        key={feed.scopeId}
                        size="xs"
                        variant="accent"
                        onClick={() => void runtime.restoreFeed(feed.scopeId)}
                      >
                        恢复 {feed.scopeId}
                      </BeautifulButton>
                    ))}
                  </div>
                </section>
              )}

              <section className="wc-section">
                <span className="wc-section-label">运行管理</span>
                <div className="wc-chip-row">
                  {!confirmReset ? (
                    <BeautifulButton
                      size="xs"
                      disabled={runtime.busy}
                      onClick={() => setConfirmReset(true)}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      重置运行
                    </BeautifulButton>
                  ) : (
                    <>
                      <BeautifulButton
                        size="xs"
                        className="wc-btn-danger"
                        onClick={() => {
                          setConfirmReset(false);
                          void runtime.resetRun();
                        }}
                      >
                        确认重置
                      </BeautifulButton>
                      <BeautifulButton size="xs" onClick={() => setConfirmReset(false)}>
                        取消
                      </BeautifulButton>
                    </>
                  )}
                  <BeautifulButton size="xs" onClick={onSwitchLegacy}>
                    静态教学模式
                  </BeautifulButton>
                </div>
              </section>
            </PopoverContent>
          </Popover>

          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="wc-transport-btn wc-incident-trigger"
                  disabled={runtime.busy || isDisconnected}
                  data-testid="open-incident-dialog"
                  onClick={onOpenIncidentDialog}
                >
                  <TriangleAlert size={14} aria-hidden="true" />
                  <span>异常注入</span>
                </button>
              }
            />
            <TooltipContent side="top" sideOffset={6} className="wc-tooltip">
              打开异常注入配置面板，通过运行内核触发状态变化
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
