import { Crosshair, GitBranch, Pause, Play, X } from 'lucide-react';
import type { ScenarioComparison } from '@yh/contracts';
import type { ScenarioPreview3DModel } from '../../scene/scenarioPreview3d';
import { BeautifulButton } from '../beautiful/Button';

export interface ScenarioPreviewHudProps {
  model: ScenarioPreview3DModel;
  comparison: ScenarioComparison;
  playing: boolean;
  onTogglePlaying: () => void;
  onStepChange: (stepIndex: number) => void;
  onSelectBranch: (branchId: string) => void;
  onRefocus: () => void;
  onExit: () => void;
}

export function ScenarioPreviewHud({
  model,
  comparison,
  playing,
  onTogglePlaying,
  onStepChange,
  onSelectBranch,
  onRefocus,
  onExit,
}: ScenarioPreviewHudProps): React.JSX.Element {
  const feasibleBranches = comparison.branches.filter((b) => b.ok);
  const maxStep = Math.max(0, model.stepCount - 1);

  return (
    <aside
      className="wc-preview-hud"
      aria-label="3D 方案预演控制面板"
      data-testid="scenario-preview-hud"
      data-target-type={model.targetType}
      data-branch-id={model.branchId}
    >
      <div className="wc-preview-hud-head">
        <div className="wc-preview-hud-title-group">
          <span className="wc-preview-hud-badge">
            <GitBranch size={12} aria-hidden="true" />
            <span>3D 方案预演</span>
          </span>
          <span className="wc-preview-hud-readonly">只读推演</span>
        </div>
        <button
          type="button"
          className="wc-preview-hud-close"
          aria-label="退出 3D 方案预演"
          onClick={onExit}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="wc-preview-hud-target">
        <strong>{model.targetTitle}</strong>
        <span>{model.branchLabel}</span>
      </div>

      {feasibleBranches.length > 1 && (
        <div className="wc-preview-hud-branches" role="group" aria-label="切换预演分支">
          {feasibleBranches.map((branch) => {
            const active = branch.branchId === model.branchId;
            return (
              <button
                key={branch.branchId}
                type="button"
                className="wc-preview-branch-btn"
                aria-pressed={active}
                data-active={active ? 'true' : undefined}
                onClick={() => onSelectBranch(branch.branchId)}
              >
                {branch.label}
              </button>
            );
          })}
        </div>
      )}

      <div className="wc-preview-hud-compare" data-improved={model.barPair.improved ? 'true' : undefined}>
        <div className="wc-preview-metric-box" data-role="baseline">
          <span className="wc-preview-metric-label">{model.barPair.baselineLabel}</span>
          <strong className="wc-preview-metric-val">
            {model.barPair.baselineValue}
            <small>{model.barPair.unit}</small>
          </strong>
        </div>
        <div className="wc-preview-metric-arrow" aria-hidden="true">→</div>
        <div className="wc-preview-metric-box" data-role="preview" data-improved={model.barPair.improved ? 'true' : undefined}>
          <span className="wc-preview-metric-label">{model.barPair.metricLabel}</span>
          <strong className="wc-preview-metric-val">
            {model.barPair.previewValue}
            <small>{model.barPair.unit}</small>
          </strong>
        </div>
      </div>

      <p className="wc-preview-hud-summary">{model.barPair.summaryText}</p>
      <p className="wc-preview-hud-sub">{model.secondaryMetricLine}</p>

      <div className="wc-preview-timeline-box">
        <div className="wc-preview-timeline-head">
          <button
            type="button"
            className="wc-preview-play-btn"
            aria-label={playing ? '暂停预演推进' : '播放预演推进'}
            onClick={onTogglePlaying}
          >
            {playing ? <Pause size={12} aria-hidden="true" /> : <Play size={12} aria-hidden="true" />}
            <span>{playing ? '暂停' : '推演'}</span>
          </button>
          <span className="wc-preview-clock" data-testid="preview-hud-time">
            T+{model.tMin}m / {model.horizonMin}m
          </span>
        </div>
        <input
          type="range"
          className="wc-preview-slider"
          aria-label="预演推演时间进度"
          min={0}
          max={maxStep}
          step={1}
          value={Math.min(model.stepIndex, maxStep)}
          disabled={maxStep <= 0}
          onChange={(e) => onStepChange(Number(e.target.value))}
        />
      </div>

      <div className="wc-preview-hud-actions">
        <BeautifulButton size="xs" variant="accent" onClick={onRefocus}>
          <Crosshair size={12} aria-hidden="true" />
          定位预演现场
        </BeautifulButton>
        <BeautifulButton size="xs" variant="ghost" onClick={onExit}>
          退出预演
        </BeautifulButton>
      </div>
    </aside>
  );
}
