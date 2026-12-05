import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ClipboardCheck,
  Eye,
  FlaskConical,
  MessageSquare,
  Play,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { RuntimeView, ScenarioComparison } from '@yh/contracts';
import type { ApprovalsClient } from '../api';
import type { RuntimeSimulationRequest } from '../runtime/runtimeClient';
import { BeautifulButton } from './beautiful/Button';
import { ReviewNotice } from './ReviewTabs';
import {
  buildRehearsalAgentPrompt,
  buildRehearsalRequest,
  REHEARSAL_HORIZONS,
  selectWorkflowCandidates,
  summarizeRehearsalComparison,
  type AlertRemediationPreset,
  type RehearsalComparisonSummary,
  type RehearsalHorizonMin,
} from './alertWorkflow';
import './AlertRemediationWorkflow.css';

interface RehearsalSession {
  episodeId: string;
  preset: AlertRemediationPreset;
  comparison: ScenarioComparison;
}

function RehearsalTrendChart({ summary }: { summary: RehearsalComparisonSummary }): React.JSX.Element | null {
  const basePts = summary.baseline.timeline;
  const remPts = summary.remediation.timeline;
  if (basePts.length < 2 || remPts.length < 2) return null;

  const isCheckout = summary.targetType === 'CHECKOUT';
  const metricLabel = isCheckout ? '排队长度趋势（人）' : '货架可用量趋势（件）';
  const pickValue = (pt: { queueLength: number; shelfAvailable: number | null }): number =>
    isCheckout ? pt.queueLength : (pt.shelfAvailable ?? 0);

  const allValues = [...basePts.map(pickValue), ...remPts.map(pickValue)];
  const maxVal = Math.max(4, ...allValues);
  const maxT = Math.max(1, ...basePts.map((p) => p.tMin), ...remPts.map((p) => p.tMin));

  const W = 480;
  const H = 88;
  const padX = 8;
  const padTop = 8;
  const padBottom = 10;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;

  const toPolyline = (pts: typeof basePts): string =>
    pts
      .map((p) => {
        const x = padX + (p.tMin / maxT) * plotW;
        const y = padTop + plotH - (pickValue(p) / maxVal) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  return (
    <div className="yh-workflow-chart-card" aria-label={metricLabel}>
      <div className="yh-workflow-chart-head">
        <strong>{metricLabel}</strong>
        <div className="yh-workflow-legend">
          <span>
            <i className="yh-workflow-legend-line is-baseline" aria-hidden="true" />
            维持现状
          </span>
          <span>
            <i className="yh-workflow-legend-line" aria-hidden="true" />
            执行预定纠偏
          </span>
        </div>
      </div>
      <svg className="yh-workflow-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={metricLabel}>
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + plotH * ratio;
          return <line key={ratio} x1={padX} x2={W - padX} y1={y} y2={y} stroke="#e2e8e4" strokeWidth="1" vectorEffect="non-scaling-stroke" />;
        })}
        <polyline
          points={toPolyline(basePts)}
          fill="none"
          stroke="#b45309"
          strokeWidth="2"
          strokeDasharray="5 4"
          vectorEffect="non-scaling-stroke"
        />
        <polyline
          points={toPolyline(remPts)}
          fill="none"
          stroke="#16735b"
          strokeWidth="2.4"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="yh-workflow-chart-axis">
        <span>0 分（当前）</span>
        <span>+{Math.round(maxT / 2)} 分 · 峰值 {Math.round(maxVal)}</span>
        <span>+{maxT} 分</span>
      </div>
    </div>
  );
}

export interface AlertRemediationWorkflowProps {
  runtimeView: RuntimeView;
  runSimulation?: (req: RuntimeSimulationRequest) => Promise<ScenarioComparison>;
  onAckAlert?: (episodeId: string) => void;
  client?: ApprovalsClient | null;
  onProposed?: (planId: string) => void;
  onStartPreview?: (comparison: ScenarioComparison, branchId: string) => void;
  onAskAbout?: (question: string) => void;
  selectedEpisodeId: string | null;
  onSelectEpisode: (episodeId: string | null) => void;
  autoTriggerToken: number;
}

export function AlertRemediationWorkflow({
  runtimeView,
  runSimulation,
  onAckAlert,
  client,
  onProposed,
  onStartPreview,
  onAskAbout,
  selectedEpisodeId,
  onSelectEpisode,
  autoTriggerToken,
}: AlertRemediationWorkflowProps): React.JSX.Element {
  const candidates = useMemo(() => selectWorkflowCandidates(runtimeView), [runtimeView]);
  const ackedCandidates = useMemo(() => candidates.filter((c) => c.canRehearse), [candidates]);
  const openActionableCandidates = useMemo(
    () => candidates.filter((c) => !c.isAcknowledged && c.presets.length > 0),
    [candidates],
  );

  const effectiveEpisodeId = useMemo(() => {
    if (selectedEpisodeId && ackedCandidates.some((c) => c.episode.episodeId === selectedEpisodeId)) {
      return selectedEpisodeId;
    }
    return ackedCandidates[0]?.episode.episodeId ?? null;
  }, [ackedCandidates, selectedEpisodeId]);

  const activeCandidate = useMemo(
    () => ackedCandidates.find((c) => c.episode.episodeId === effectiveEpisodeId) ?? null,
    [ackedCandidates, effectiveEpisodeId],
  );

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [horizonMin, setHorizonMin] = useState<RehearsalHorizonMin>(30);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<RehearsalSession | null>(null);
  const [proposeNotice, setProposeNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const activePreset = useMemo(() => {
    if (!activeCandidate) return null;
    if (selectedPresetId) {
      const found = activeCandidate.presets.find((p) => p.id === selectedPresetId);
      if (found) return found;
    }
    return activeCandidate.presets[0] ?? null;
  }, [activeCandidate, selectedPresetId]);

  const runRehearsal = useCallback(
    async (episodeId: string, preset: AlertRemediationPreset, horizon: RehearsalHorizonMin) => {
      if (!runSimulation) {
        setError('当前模式未挂载 liveRuntime 分叉推演接口，请切换到持续营业仿真模式。');
        return;
      }
      setLoading(true);
      setError(null);
      setProposeNotice(null);
      try {
        const req = buildRehearsalRequest(preset, runtimeView, { horizonMin: horizon, replications: 5 });
        const comparison = await runSimulation(req);
        setSession({ episodeId, preset, comparison });
      } catch (err) {
        setError(`临时仿真预演失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoading(false);
      }
    },
    [runSimulation, runtimeView],
  );

  // 从告警卡片点击「仿真预演对比」时自动触发一次临时预演
  const lastHandledTokenRef = useRef(0);
  useEffect(() => {
    if (autoTriggerToken === 0 || autoTriggerToken === lastHandledTokenRef.current) return;
    if (!activeCandidate || !activePreset) return;
    lastHandledTokenRef.current = autoTriggerToken;
    void runRehearsal(activeCandidate.episode.episodeId, activePreset, horizonMin);
  }, [activeCandidate, activePreset, autoTriggerToken, horizonMin, runRehearsal]);

  const activeSession =
    session && activeCandidate && session.episodeId === activeCandidate.episode.episodeId ? session : null;

  const summary = useMemo(
    () => (activeSession ? summarizeRehearsalComparison(activeSession.comparison, runtimeView.ref.revision) : null),
    [activeSession, runtimeView.ref.revision],
  );

  const handlePropose = (): void => {
    if (!activeSession || !summary || !summary.remediation.ok) return;
    if (!client) {
      setProposeNotice({ kind: 'error', text: '审批沙盒尚未就绪，请稍候再试。' });
      return;
    }
    const { comparison } = activeSession;
    const branch = summary.remediation;
    const planId = `plan-${comparison.resultId.slice(-8)}-${branch.branchId}`;
    setProposeNotice(null);
    client
      .propose({
        planId,
        scenarioId: branch.branchId,
        scenarioName: branch.label,
        snapshotId: comparison.baselineRef.snapshotId,
        seed: comparison.seed,
        runId: comparison.runId,
        baselineRevision: comparison.baselineRef.revision,
        resultId: comparison.resultId,
        branchId: branch.branchId,
        intervention: branch.intervention,
        summary: {
          avgWaitMean: branch.metrics?.avgWaitMin.mean ?? null,
          p95WaitMean: branch.metrics?.p95WaitMin.mean ?? null,
          maxBacklogMean: branch.metrics?.maxBacklog.mean ?? null,
          unmetDemandMean: branch.metrics?.unmetDemand.mean ?? null,
          endShelfMean: branch.metrics?.endShelfAvailable.mean ?? null,
          extraStaffHours: branch.extraStaffHours,
          extraCostCny: branch.extraCostCny,
          note: '来自告警中心异常处理工作流的临时分叉预演（合成）',
        },
      })
      .then(() => {
        setProposeNotice({ kind: 'ok', text: `纠偏草案已送入审批沙盒（${planId}），需店长亲自批准后生效。` });
        onProposed?.(planId);
      })
      .catch((err: unknown) => {
        setProposeNotice({ kind: 'error', text: `送审失败：${err instanceof Error ? err.message : String(err)}` });
      });
  };

  const step1State: 'done' | 'active' | 'idle' = ackedCandidates.length > 0 ? 'done' : 'active';
  const step2State: 'done' | 'active' | 'idle' =
    summary !== null ? 'done' : ackedCandidates.length > 0 ? 'active' : 'idle';
  const step3State: 'done' | 'active' | 'idle' = summary !== null ? 'active' : 'idle';

  return (
    <section className="yh-workflow" aria-label="异常处理工作流" data-testid="alert-remediation-workflow">
      <div className="yh-workflow-head">
        <div className="yh-workflow-title-wrap">
          <span className="yh-workflow-icon" aria-hidden="true">
            <FlaskConical size={16} />
          </span>
          <div>
            <h4>异常处理工作流 · 临时仿真预演</h4>
            <p>对已确认（ACK）的关键告警发起隔离分叉预演，对比「维持现状」与「执行预定纠偏方案」</p>
          </div>
        </div>
        <span className="yh-review-tag" data-tone={ackedCandidates.length > 0 ? 'approved' : 'info'}>
          {ackedCandidates.length > 0 ? `${ackedCandidates.length} 条已 ACK 可预演` : '等待确认告警'}
        </span>
      </div>

      <ol className="yh-workflow-stepper" aria-label="异常处理步骤">
        <li className="yh-workflow-step" data-state={step1State}>
          <span className="yh-workflow-step-num">1</span>
          确认关键告警（ACK）
        </li>
        <span className="yh-workflow-step-sep" aria-hidden="true">→</span>
        <li className="yh-workflow-step" data-state={step2State}>
          <span className="yh-workflow-step-num">2</span>
          触发临时仿真预演
        </li>
        <span className="yh-workflow-step-sep" aria-hidden="true">→</span>
        <li className="yh-workflow-step" data-state={step3State}>
          <span className="yh-workflow-step-num">3</span>
          对比指标变化与送审
        </li>
      </ol>

      {ackedCandidates.length === 0 ? (
        openActionableCandidates.length > 0 ? (
          <div className="yh-workflow-candidates">
            <span className="yh-workflow-label">待确认（ACK）告警 · 确认后立即解锁临时仿真预演</span>
            <div className="yh-workflow-candidate-list">
              {openActionableCandidates.slice(0, 3).map((c) => (
                <div key={c.episode.episodeId} className="yh-workflow-pending-row">
                  <div>
                    <strong>
                      [{c.episode.severity}] {c.episode.reason}
                    </strong>
                    <small>
                      目标 {c.episode.targetId} · 预定方案：{c.presets[0]?.title ?? '—'}
                    </small>
                  </div>
                  {onAckAlert && (
                    <BeautifulButton
                      type="button"
                      size="xs"
                      variant="primary"
                      onClick={() => {
                        onSelectEpisode(c.episode.episodeId);
                        onAckAlert(c.episode.episodeId);
                      }}
                    >
                      <Check size={12} aria-hidden="true" />
                      确认并进入预演
                    </BeautifulButton>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <ReviewNotice>
            当前暂无已确认（ACK）的可预演关键告警。发生收银拥堵或货架缺货告警后，点击「确认已读」即可在此触发「维持现状 vs 预定纠偏」临时分叉预演。
          </ReviewNotice>
        )
      ) : (
        <>
          <div className="yh-workflow-candidates">
            <span className="yh-workflow-label">选择已 ACK 告警（关键告警优先）</span>
            <div className="yh-workflow-candidate-list" role="radiogroup" aria-label="已确认告警选择">
              {ackedCandidates.map((c) => {
                const selected = c.episode.episodeId === activeCandidate?.episode.episodeId;
                return (
                  <button
                    key={c.episode.episodeId}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className="yh-workflow-candidate"
                    data-selected={selected ? 'true' : undefined}
                    onClick={() => {
                      onSelectEpisode(c.episode.episodeId);
                      setSelectedPresetId(null);
                      setError(null);
                      setProposeNotice(null);
                    }}
                  >
                    <div className="yh-workflow-candidate-main">
                      <strong>{c.episode.reason}</strong>
                      <span>
                        规则 {c.episode.rule} · 目标 {c.episode.targetId} · 当前 {c.episode.currentValue ?? 'UNKNOWN'} / 峰值 {c.episode.peakValue ?? '—'}
                      </span>
                    </div>
                    <span className="yh-review-tag" data-tone={c.isCritical ? 'critical' : 'warning'}>
                      {c.isCritical ? '关键 · 已 ACK' : '预警 · 已 ACK'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {activeCandidate && activePreset && (
            <div className="yh-workflow-config">
              <span className="yh-workflow-label">预定纠偏方案（与「维持现状」同种子配对分叉对比）</span>
              <div className="yh-workflow-presets" role="radiogroup" aria-label="预定纠偏方案">
                {activeCandidate.presets.map((preset) => {
                  const checked = preset.id === activePreset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      className="yh-workflow-preset-card"
                      data-checked={checked ? 'true' : undefined}
                      onClick={() => setSelectedPresetId(preset.id)}
                    >
                      <strong>{preset.title}</strong>
                      <span>{preset.description}</span>
                    </button>
                  );
                })}
              </div>

              {activePreset.indirectNote && <ReviewNotice tone="warning">{activePreset.indirectNote}</ReviewNotice>}

              <div className="yh-workflow-toolbar">
                <div className="yh-workflow-horizon">
                  <span>预演窗口</span>
                  <div className="yh-workflow-horizon-chips" role="radiogroup" aria-label="预演窗口时长">
                    {REHEARSAL_HORIZONS.map((min) => (
                      <BeautifulButton
                        key={min}
                        type="button"
                        size="xs"
                        variant={horizonMin === min ? 'primary' : 'secondary'}
                        role="radio"
                        aria-checked={horizonMin === min}
                        onClick={() => setHorizonMin(min)}
                      >
                        {min} 分钟
                      </BeautifulButton>
                    ))}
                  </div>
                </div>

                <BeautifulButton
                  type="button"
                  size="sm"
                  variant="accent"
                  disabled={loading || !runSimulation}
                  data-testid="trigger-rehearsal-button"
                  onClick={() => void runRehearsal(activeCandidate.episode.episodeId, activePreset, horizonMin)}
                >
                  <Play size={13} aria-hidden="true" />
                  {loading ? '正在分叉预演…' : '触发临时仿真预演'}
                </BeautifulButton>
              </div>
            </div>
          )}

          {error && <ReviewNotice tone="danger">{error}</ReviewNotice>}

          {activeSession && summary && (
            <article className="yh-workflow-result" data-testid="rehearsal-comparison-result">
              <header className="yh-workflow-result-head" data-verdict={summary.verdict}>
                <div className="yh-workflow-result-title">
                  <strong>
                    预演结论：{summary.verdictLabel}（维持现状 vs {activeSession.preset.title}）
                  </strong>
                  <span>{summary.verdictDetail}</span>
                </div>
                <div className="yh-workflow-result-meta">
                  <span className="yh-review-tag" data-tone={summary.verdict === 'improved' ? 'approved' : summary.verdict === 'rejected' || summary.verdict === 'worsened' ? 'critical' : 'warning'}>
                    {summary.verdictLabel}
                  </span>
                  <span>
                    基线 rev #{activeSession.comparison.baselineRef.revision} · {activeSession.comparison.horizonMin} 分 · {activeSession.comparison.replications} 次配对
                  </span>
                </div>
              </header>

              <div className="yh-workflow-result-body">
                {summary.isStale && (
                  <ReviewNotice tone="warning">
                    实时门店已继续运行（当前 rev #{runtimeView.ref.revision}，较预演基线推进 +{summary.revisionLag}），建议点击下方「按最新状态重演」获取最新预测。
                  </ReviewNotice>
                )}

                {summary.verdict === 'rejected' ? (
                  <ReviewNotice tone="danger">
                    <ShieldAlert size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 5 }} />
                    内核约束拒绝该纠偏方案：{summary.verdictDetail}
                  </ReviewNotice>
                ) : (
                  <>
                    <div className="yh-workflow-table-wrap">
                      <table className="yh-workflow-table" aria-label="维持现状与纠偏方案指标预测对比">
                        <thead>
                          <tr>
                            <th scope="col">核心指标</th>
                            <th scope="col">维持现状</th>
                            <th scope="col">执行预定纠偏</th>
                            <th scope="col">变化预测</th>
                          </tr>
                        </thead>
                        <tbody>
                          {summary.deltas.map((row) => (
                            <tr key={row.key}>
                              <th scope="row">{row.label}</th>
                              <td>
                                <span className="yh-workflow-cell-val">{row.formattedBaseline}</span>
                                <span className="yh-workflow-cell-std">±{row.baselineStd}</span>
                              </td>
                              <td>
                                <span className="yh-workflow-cell-val">{row.formattedRemediation}</span>
                                <span className="yh-workflow-cell-std">±{row.remediationStd}</span>
                              </td>
                              <td>
                                <span className="yh-workflow-delta" data-direction={row.direction}>
                                  {row.direction === 'improved' && <TrendingDown size={12} aria-hidden="true" />}
                                  {row.direction === 'worsened' && <TrendingUp size={12} aria-hidden="true" />}
                                  {row.formattedDelta}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <RehearsalTrendChart summary={summary} />

                    <div className="yh-workflow-cost-strip">
                      <span>
                        预计恢复（维持现状 → 纠偏）：
                        <strong>
                          {summary.baselineRecoveryMin !== null ? `${summary.baselineRecoveryMin} 分` : '窗口内未恢复'} →{' '}
                          {summary.remediationRecoveryMin !== null ? `${summary.remediationRecoveryMin} 分` : '窗口内未恢复'}
                        </strong>
                      </span>
                      <span>
                        预计投入：
                        <strong>
                          {summary.extraStaffHours} 工时 /{' '}
                          {summary.extraCostCny === null ? '未核算' : `${summary.extraCostCny} 元（合成教学时薪）`}
                        </strong>
                      </span>
                    </div>
                  </>
                )}

                <ReviewNotice>
                  隔离分叉预演（<code>{summary.resultId}</code>）：仅基于冻结基线运行合成教学内核，绝不修改当前实时门店状态；正式执行仍需店长审批。
                </ReviewNotice>

                {proposeNotice && (
                  <ReviewNotice tone={proposeNotice.kind === 'ok' ? 'success' : 'danger'}>{proposeNotice.text}</ReviewNotice>
                )}
              </div>

              <footer className="yh-workflow-result-footer">
                <BeautifulButton
                  type="button"
                  size="xs"
                  variant="quiet"
                  disabled={loading}
                  onClick={() => void runRehearsal(activeSession.episodeId, activeSession.preset, horizonMin)}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  按最新状态重演
                </BeautifulButton>
                <div className="yh-workflow-result-actions">
                  {summary.remediation.ok && onStartPreview && (
                    <BeautifulButton
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => onStartPreview(activeSession.comparison, summary.remediation.branchId)}
                    >
                      <Eye size={12} aria-hidden="true" />
                      查看 3D 预演
                    </BeautifulButton>
                  )}
                  {onAskAbout && activeCandidate && (
                    <BeautifulButton
                      type="button"
                      size="xs"
                      variant="secondary"
                      onClick={() => onAskAbout(buildRehearsalAgentPrompt(activeCandidate.episode, activeSession.preset, summary))}
                    >
                      <MessageSquare size={12} aria-hidden="true" />
                      带结果问 Agent
                    </BeautifulButton>
                  )}
                  {summary.remediation.ok && client && (
                    <BeautifulButton type="button" size="xs" variant="primary" onClick={handlePropose}>
                      <ClipboardCheck size={12} aria-hidden="true" />
                      送店长审批
                    </BeautifulButton>
                  )}
                </div>
              </footer>
            </article>
          )}
        </>
      )}
    </section>
  );
}
