import { useState, type KeyboardEvent } from 'react';
import {
  FastForward,
  History,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  StepForward,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import type { IncidentType, RuntimeMode } from '@yh/contracts';
import type { LiveRuntimeController } from '../runtime/useLiveRuntime';
import { formatPhaseLabel, formatSimClock } from '../runtime/runtimeAdapter';
import './RuntimeControls.css';

const SPEEDS = [1, 60, 120, 360] as const;

const MODE_LABELS: Record<RuntimeMode, string> = {
  AUTO_INCIDENTS: '自动异常',
  NORMAL: '平稳营业',
  SCRIPTED_DEMO: '剧本演示',
};

const INCIDENT_ACTIONS: { type: IncidentType; label: string; targetId?: string }[] = [
  { type: 'CHECKOUT_SURGE', label: '收银高峰冲击（北收银）', targetId: 'zone-checkout_n' },
  { type: 'SKU_STOCKOUT', label: 'F077 爆款货架缺货', targetId: 'F077' },
  { type: 'ZONE_CROWDING', label: '蔬果区客流拥堵', targetId: 'zone-produce' },
  { type: 'SENSOR_OFFLINE', label: '蔬果区传感器离线', targetId: 'zone-produce' },
];

const cnyFormatter = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 0 });

function closeMenu(el: HTMLDetailsElement): void {
  el.open = false;
  el.querySelector('summary')?.focus();
}

function onMenuKeyDown(e: KeyboardEvent<HTMLDetailsElement>): void {
  if (e.key === 'Escape' && e.currentTarget.open) {
    e.stopPropagation();
    closeMenu(e.currentTarget);
  }
}

export function RuntimeControls({
  runtime,
  onSwitchLegacy,
}: {
  runtime: LiveRuntimeController;
  onSwitchLegacy: () => void;
}): React.JSX.Element | null {
  const [confirmReset, setConfirmReset] = useState(false);
  const view = runtime.view;
  const liveView = runtime.liveView;
  if (!view || !liveView) return null;

  const isRunning = liveView.executionMode === 'RUNNING';
  const isReplay = runtime.timelineMode === 'replay';
  const isPreview = runtime.timelineMode === 'preview';
  const currentSimMinute = liveView.ref.revision > 0 ? Math.max(0, liveView.minuteOfDay - liveView.config.openMinute + (liveView.dayIndex - 1) * 1440) : 0;
  const displayedSimMinute = runtime.replaySimMinute ?? currentSimMinute;
  const offlineFeeds = liveView.feedHealth.filter((f) => !f.online);

  const pillTone =
    runtime.status === 'disconnected'
      ? 'disconnected'
      : isReplay
        ? 'replay'
        : isPreview
          ? 'preview'
          : isRunning
            ? 'running'
            : 'paused';

  const pillLabel =
    runtime.status === 'disconnected'
      ? '连接断开（已冻结）'
      : isReplay
        ? '历史回放中'
        : isPreview
          ? '方案预演中'
          : runtime.isOfflineLocal
            ? isRunning
              ? '本地离线仿真'
              : '本地已暂停'
            : isRunning
              ? '模拟营业中'
              : '已暂停';

  return (
    <div className="runtime-bar-shell" aria-label="持续营业仿真控制栏">
      <div className="runtime-bar" data-timeline={runtime.timelineMode}>
        <div className="runtime-clock-group">
          <span className="runtime-pill" data-tone={pillTone} data-testid="runtime-status-pill">
            {pillLabel}
          </span>
          <span className="runtime-clock-time" data-testid="runtime-clock">
            第 {view.dayIndex} 天 · {view.weekdayLabel} {formatSimClock(view.minuteOfDay)}
          </span>
          <span className="runtime-phase">
            {formatPhaseLabel(view.phase)} · seed {view.config.seed}
          </span>
        </div>

        <div className="runtime-controls-cluster" role="group" aria-label="仿真时钟控制">
          <button
            type="button"
            className="runtime-btn runtime-btn-primary"
            disabled={runtime.busy || runtime.status === 'disconnected'}
            onClick={() => {
              void (isRunning ? runtime.pause() : runtime.resume());
            }}
          >
            {isRunning ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            {isRunning ? '暂停' : '继续'}
          </button>
          <button
            type="button"
            className="runtime-btn"
            disabled={runtime.busy || runtime.status === 'disconnected'}
            onClick={() => {
              void runtime.step(1);
            }}
          >
            <StepForward size={12} aria-hidden="true" />+1分
          </button>
          <button
            type="button"
            className="runtime-btn"
            disabled={runtime.busy || runtime.status === 'disconnected'}
            onClick={() => {
              void runtime.step(10);
            }}
          >
            <FastForward size={12} aria-hidden="true" />+10分
          </button>

          <select
            className="runtime-select"
            aria-label="仿真倍速"
            value={String(liveView.speed)}
            disabled={runtime.busy || runtime.status === 'disconnected'}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (!Number.isNaN(next)) void runtime.setSpeed(next);
            }}
          >
            {SPEEDS.map((sp) => (
              <option key={sp} value={sp}>
                {sp}× 倍速
              </option>
            ))}
          </select>

          <button
            type="button"
            className="runtime-btn"
            aria-pressed={liveView.config.autoLoop}
            disabled={runtime.busy || runtime.status === 'disconnected'}
            onClick={() => {
              void runtime.setAutoLoop(!liveView.config.autoLoop);
            }}
          >
            跨天循环
          </button>

          <select
            className="runtime-select"
            aria-label="仿真模式"
            value={liveView.config.mode}
            disabled={runtime.busy || runtime.status === 'disconnected'}
            onChange={(e) => {
              const next = e.target.value as RuntimeMode;
              void runtime.resetRun({ mode: next });
            }}
          >
            {(Object.keys(MODE_LABELS) as RuntimeMode[]).map((m) => (
              <option key={m} value={m}>
                {MODE_LABELS[m]}
              </option>
            ))}
          </select>
        </div>

        <div className="runtime-replay-wrap" aria-label="历史回放控制">
          <History size={13} aria-hidden="true" />
          <input
            type="range"
            aria-label="历史回放进度"
            min={0}
            max={Math.max(1, currentSimMinute)}
            value={Math.min(displayedSimMinute, Math.max(1, currentSimMinute))}
            disabled={currentSimMinute <= 0 || runtime.status === 'disconnected'}
            onChange={(e) => {
              const target = Number(e.target.value);
              if (target >= currentSimMinute) {
                runtime.returnToLive();
              } else {
                void runtime.enterReplay(target);
              }
            }}
          />
          {isReplay && (
            <button type="button" className="runtime-btn runtime-btn-primary" onClick={runtime.returnToLive}>
              回到当前
            </button>
          )}
        </div>

        <details className="runtime-menu" onKeyDown={onMenuKeyDown}>
          <summary>
            <TriangleAlert size={13} aria-hidden="true" />
            注入异常
          </summary>
          <div className="runtime-menu-list">
            {INCIDENT_ACTIONS.map((item) => (
              <button
                key={item.type}
                type="button"
                className="runtime-btn"
                disabled={runtime.busy || runtime.status === 'disconnected'}
                onClick={(e) => {
                  void runtime.injectIncident(item.type, item.targetId);
                  const d = e.currentTarget.closest('details');
                  if (d) closeMenu(d);
                }}
              >
                {item.label}
              </button>
            ))}
            {offlineFeeds.length > 0 && (
              <>
                <hr style={{ margin: '4px 0', border: 'none', borderTop: '1px solid var(--line)' }} />
                {offlineFeeds.map((f) => (
                  <button
                    key={f.scopeId}
                    type="button"
                    className="runtime-btn runtime-btn-primary"
                    onClick={(e) => {
                      void runtime.restoreFeed(f.scopeId);
                      const d = e.currentTarget.closest('details');
                      if (d) closeMenu(d);
                    }}
                  >
                    恢复数据源 {f.scopeId}
                  </button>
                ))}
              </>
            )}
          </div>
        </details>

        {!confirmReset ? (
          <button
            type="button"
            className="runtime-btn"
            disabled={runtime.busy}
            onClick={() => setConfirmReset(true)}
            title="重置并开启新的一次运行"
          >
            <RotateCcw size={12} aria-hidden="true" />
            重置
          </button>
        ) : (
          <span className="runtime-controls-cluster">
            <button
              type="button"
              className="runtime-btn runtime-btn-danger"
              onClick={() => {
                setConfirmReset(false);
                void runtime.resetRun();
              }}
            >
              确认重置
            </button>
            <button type="button" className="runtime-btn" onClick={() => setConfirmReset(false)}>
              取消
            </button>
          </span>
        )}

        <button type="button" className="runtime-btn" onClick={onSwitchLegacy}>
          静态教学模式
        </button>

        <div className="runtime-kpis-inline" aria-label="实时摘要指标">
          <span>
            在场 <strong>{view.dailyKpis.inStore}</strong> 人
          </span>
          <span>
            进店 <strong>{view.dailyKpis.entrants}</strong>
          </span>
          <span>
            成交 <strong>{view.dailyKpis.transactions}</strong> 单
          </span>
          <span>
            销售 <strong>{cnyFormatter.format(view.dailyKpis.revenueCents / 100)}</strong>
          </span>
          {view.stockCoverage.shelfOutCount > 0 && (
            <span style={{ color: '#b91c1c' }}>
              货架缺货 <strong>{view.stockCoverage.shelfOutCount}</strong>
            </span>
          )}
        </div>
      </div>

      {runtime.status === 'disconnected' && (
        <div className="runtime-banner" data-tone="error" role="status">
          <span>
            <WifiOff size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />
            {runtime.error ?? '与实时仿真服务断连，当前冻结在最后权威快照（不会伪造本地数据）。'}
          </span>
          <button type="button" className="runtime-btn" onClick={() => void runtime.reconnect()}>
            <RefreshCw size={12} aria-hidden="true" />
            重新连接
          </button>
        </div>
      )}

      {isReplay && (
        <div className="runtime-banner" role="status">
          <span>
            历史回放中（只读）：当前展示第 {view.dayIndex} 天 {formatSimClock(view.minuteOfDay)} 的重放状态，实时营业仍在后台按原时钟运行。
          </span>
          <button type="button" className="runtime-btn runtime-btn-primary" onClick={runtime.returnToLive}>
            回到当前（{formatSimClock(liveView.minuteOfDay)}）
          </button>
        </div>
      )}

      {isPreview && runtime.preview && (
        <div className="runtime-banner" data-tone="preview" role="status">
          <span>
            方案预演中（只读分叉推演，未改变当前门店）：目标 {runtime.preview.comparison.targetId} · 分支 {runtime.preview.branchId}
          </span>
          <button type="button" className="runtime-btn runtime-btn-primary" onClick={runtime.stopPreview}>
            退出预演
          </button>
        </div>
      )}

      {runtime.error && runtime.status !== 'disconnected' && (
        <div className="runtime-banner" data-tone="error" role="alert">
          <span>{runtime.error}</span>
        </div>
      )}
    </div>
  );
}
