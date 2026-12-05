/**
 * 门店运营 Agent Mock 演示工作台面板。
 * - 100% 离线确定性合成剧本，不修改实时运行态，所有指标均明确标注「Mock 合成」。
 * - 支持自动演示（1×/2×）、单步讲解、可点击 5 阶段导航、工具调用轨迹展开、What-If 分支切换与审批前后复盘。
 * - 每阶段自动联动 3D 孪生相机视角、分析图层与区域选中。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Crosshair,
  Database,
  MessageSquare,
  PackageX,
  Pause,
  Play,
  RadioTower,
  RotateCcw,
  ShieldAlert,
  StepForward,
  Terminal,
  Users,
  Waves,
} from 'lucide-react';
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from '@ui-sdk/react/scroll-area';
import type { SceneFocusRequest } from './AgentSimulationPanel';
import {
  AGENT_MOCK_DEMO_SCENARIOS,
  MOCK_DEMO_STAGES,
  advanceMockDemoSession,
  createMockDemoSession,
  formatMockDemoStepHint,
  getMockDemoScenario,
  getNextMockDemoScenarioId,
  getSelectedMockBranch,
  getStageDelayMs,
  getStageSceneFocus,
  jumpMockDemoStage,
  resolveMockDemoDecision,
  selectMockDemoBranch,
  setMockDemoQuestion,
  type MockDemoPlaybackMode,
  type MockDemoScenario,
  type MockDemoScenarioId,
  type MockDemoSession,
  type MockDemoSpeed,
  type MockDemoStage,
} from './agentMockDemo';
import './AgentMockDemoPanel.css';

export interface AgentMockDemoPanelProps {
  onFocusScene?: (focus: SceneFocusRequest) => void;
  onContinueInChat?: (question: string) => void;
}

function renderScenarioIcon(id: MockDemoScenarioId): React.JSX.Element {
  switch (id) {
    case 'checkout-surge-mock':
      return <Users size={15} aria-hidden="true" />;
    case 'stockout-replenish-mock':
      return <PackageX size={15} aria-hidden="true" />;
    case 'sensor-blindspot-mock':
      return <RadioTower size={15} aria-hidden="true" />;
    case 'density-relief-mock':
      return <Waves size={15} aria-hidden="true" />;
  }
}

function severityLabel(severity: MockDemoScenario['stage1Incident']['severity']): string {
  if (severity === 'CRITICAL') return '严重异常';
  if (severity === 'GUARDRAIL') return '盲区护栏';
  return '高优预警';
}

export function AgentMockDemoPanel({
  onFocusScene,
  onContinueInChat,
}: AgentMockDemoPanelProps): React.JSX.Element {
  const [session, setSession] = useState<MockDemoSession | null>(null);
  const [expandedEvidence, setExpandedEvidence] = useState(false);
  const timelineEndRef = useRef<HTMLDivElement | null>(null);
  const lastFocusKeyRef = useRef<string | null>(null);

  const activeScenario = useMemo(
    () => (session ? getMockDemoScenario(session.scenarioId) : null),
    [session],
  );

  const selectedBranch = useMemo(
    () => (session ? getSelectedMockBranch(session) : null),
    [session],
  );

  const syncSceneFocus = useCallback(
    (nextSession: MockDemoSession, force = false) => {
      if (!onFocusScene) return;
      const focus = getStageSceneFocus(nextSession);
      const key = `${focus.cameraView}|${focus.layer}|${focus.selection?.kind ?? ''}:${focus.selection?.id ?? ''}`;
      if (!force && lastFocusKeyRef.current === key) return;
      lastFocusKeyRef.current = key;
      onFocusScene({
        cameraView: focus.cameraView,
        layer: focus.layer,
        selection: focus.selection,
      });
    },
    [onFocusScene],
  );

  const startScenario = useCallback(
    (scenarioId: MockDemoScenarioId, mode: MockDemoPlaybackMode) => {
      const next = createMockDemoSession(scenarioId, mode, session?.speed ?? 1);
      setExpandedEvidence(false);
      setSession(next);
      syncSceneFocus(next, true);
    },
    [session?.speed, syncSceneFocus],
  );

  // 自动播放定时推进（在 Stage 4 自动停下等待店长审批）
  useEffect(() => {
    if (!session || !session.isPlaying || session.stage >= 4) return;
    const delay = getStageDelayMs(session);
    const timer = window.setTimeout(() => {
      setSession((prev) => {
        if (!prev || !prev.isPlaying || prev.stage >= 4) return prev;
        return advanceMockDemoSession(prev);
      });
    }, delay);
    return () => window.clearTimeout(timer);
  }, [session]);

  // 当阶段变化导致镜头目标切换时，自动同步 3D 场景视角
  useEffect(() => {
    if (!session) return;
    syncSceneFocus(session, false);
  }, [session, syncSceneFocus]);

  // 新阶段或新工具步展开时温和滚动至底部可见区域
  useEffect(() => {
    if (!session) return;
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [session?.stage, session?.revealedToolCount, session?.decision]);

  const handleTogglePlay = useCallback(() => {
    setSession((prev) => {
      if (!prev || prev.stage >= 4) return prev;
      return {
        ...prev,
        playbackMode: prev.isPlaying ? prev.playbackMode : 'auto',
        isPlaying: !prev.isPlaying,
      };
    });
  }, []);

  const handleStepForward = useCallback(() => {
    setSession((prev) => {
      if (!prev) return prev;
      return advanceMockDemoSession({ ...prev, isPlaying: false });
    });
  }, []);

  const handleSpeedChange = useCallback((speed: MockDemoSpeed) => {
    setSession((prev) => (prev ? { ...prev, speed } : prev));
  }, []);

  const handleReplay = useCallback(() => {
    setSession((prev) => {
      if (!prev) return prev;
      const next = createMockDemoSession(prev.scenarioId, prev.playbackMode, prev.speed);
      syncSceneFocus(next, true);
      return next;
    });
    setExpandedEvidence(false);
  }, [syncSceneFocus]);

  const handleJumpStage = useCallback((stage: MockDemoStage) => {
    setSession((prev) => {
      if (!prev) return prev;
      return jumpMockDemoStage(prev, stage);
    });
  }, []);

  const handleSelectBranch = useCallback((branchId: string) => {
    setSession((prev) => (prev ? selectMockDemoBranch(prev, branchId) : prev));
  }, []);

  const handleSwitchQuestion = useCallback((question: string) => {
    setSession((prev) => (prev ? setMockDemoQuestion(prev, question) : prev));
  }, []);

  const handleDecision = useCallback((decision: 'APPROVED' | 'REJECTED') => {
    setSession((prev) => (prev ? resolveMockDemoDecision(prev, decision) : prev));
  }, []);

  const handleNextScenario = useCallback(() => {
    if (!session) return;
    const nextId = getNextMockDemoScenarioId(session.scenarioId);
    startScenario(nextId, 'auto');
  }, [session, startScenario]);

  const handleExitToCatalog = useCallback(() => {
    lastFocusKeyRef.current = null;
    setSession(null);
    setExpandedEvidence(false);
  }, []);

  if (!session || !activeScenario || !selectedBranch) {
    return (
      <section className="mock-demo-panel" aria-label="Agent Mock 演示剧本库">
        <ScrollArea className="mock-demo-scroll">
          <ScrollAreaViewport className="mock-demo-viewport">
            <ScrollAreaContent className="mock-demo-catalog">
              <header className="mock-demo-hero">
                <div className="mock-demo-hero-top">
                  <span className="mock-demo-tag">Mock 合成演示</span>
                  <span className="mock-demo-offline-note">离线可用 · 零真实写操作</span>
                </div>
                <h2 className="mock-demo-hero-title">门店运营 Agent 交互演练剧本</h2>
                <p className="mock-demo-hero-desc">
                  选取任一门店典型场景，按「异常触发 → 店长发问 → 工具查证 → 推演对比 → 审批复盘」5 步完整回放，并实时联动左侧 3D 孪生镜头。
                </p>
              </header>

              <div className="mock-demo-card-list" role="list">
                {AGENT_MOCK_DEMO_SCENARIOS.map((scenario) => (
                  <article
                    key={scenario.id}
                    className="mock-demo-card"
                    role="listitem"
                    data-scenario-id={scenario.id}
                  >
                    <div className="mock-demo-card-meta">
                      <span className="mock-demo-card-cat">
                        {renderScenarioIcon(scenario.id)}
                        <span>
                          {scenario.code} · {scenario.category}
                        </span>
                      </span>
                      <span className="mock-demo-card-duration">
                        <Clock size={12} aria-hidden="true" />
                        {scenario.durationLabel}
                      </span>
                    </div>

                    <h3 className="mock-demo-card-title">{scenario.title}</h3>
                    <p className="mock-demo-card-subtitle">{scenario.subtitle}</p>

                    <div className="mock-demo-card-focus">
                      <Crosshair size={12} aria-hidden="true" />
                      <span>联动视角：{scenario.sceneFocus.focusLabel}</span>
                    </div>

                    <div className="mock-demo-card-actions">
                      <button
                        type="button"
                        className="mock-demo-btn mock-demo-btn-primary"
                        onClick={() => startScenario(scenario.id, 'auto')}
                      >
                        <Play size={13} aria-hidden="true" />
                        自动演示
                      </button>
                      <button
                        type="button"
                        className="mock-demo-btn mock-demo-btn-secondary"
                        onClick={() => startScenario(scenario.id, 'manual')}
                      >
                        <StepForward size={13} aria-hidden="true" />
                        单步讲解
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar orientation="vertical" className="mock-demo-scrollbar">
            <ScrollAreaThumb className="mock-demo-thumb" />
          </ScrollAreaScrollbar>
        </ScrollArea>
      </section>
    );
  }

  const totalTools = activeScenario.stage3Diagnose.toolCalls.length;
  const toolsCompleted = session.stage > 3 || session.revealedToolCount >= totalTools;
  const visibleTools = activeScenario.stage3Diagnose.toolCalls.slice(0, session.revealedToolCount);
  const currentFocus = getStageSceneFocus(session);

  return (
    <section className="mock-demo-panel" aria-label={`Agent Mock 演示：${activeScenario.title}`}>
      <header className="mock-demo-header">
        <div className="mock-demo-header-row">
          <button
            type="button"
            className="mock-demo-icon-btn"
            onClick={handleExitToCatalog}
            aria-label="返回剧本列表"
            title="返回剧本列表"
          >
            <ArrowLeft size={14} aria-hidden="true" />
          </button>
          <div className="mock-demo-header-title-wrap">
            <h2 className="mock-demo-header-title">{activeScenario.title}</h2>
            <span className="mock-demo-header-sub">
              {activeScenario.code} · Mock 合成剧本
            </span>
          </div>
          <div className="mock-demo-header-tools">
            <div className="mock-demo-speed-group" role="group" aria-label="演示倍速">
              <button
                type="button"
                className={`mock-demo-speed-btn ${session.speed === 1 ? 'is-active' : ''}`}
                onClick={() => handleSpeedChange(1)}
              >
                1×
              </button>
              <button
                type="button"
                className={`mock-demo-speed-btn ${session.speed === 2 ? 'is-active' : ''}`}
                onClick={() => handleSpeedChange(2)}
              >
                2×
              </button>
            </div>
            <button
              type="button"
              className="mock-demo-icon-btn"
              onClick={handleReplay}
              aria-label="重播当前剧本"
              title="重播当前剧本"
            >
              <RotateCcw size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        <nav className="mock-demo-stepper" aria-label="演示阶段进度">
          {MOCK_DEMO_STAGES.map((item) => {
            const isActive = session.stage === item.stage;
            const isCompleted = session.stage > item.stage;
            const isLocked = item.stage === 5 && session.decision === null;
            return (
              <button
                key={item.stage}
                type="button"
                className={`mock-demo-step ${isActive ? 'is-active' : ''} ${isCompleted ? 'is-done' : ''}`}
                disabled={isLocked}
                onClick={() => handleJumpStage(item.stage)}
                title={isLocked ? '完成第 4 步店长审批后解锁复盘' : `跳转到 ${item.code} ${item.label}`}
              >
                <span className="mock-demo-step-num">
                  {isCompleted ? <Check size={10} aria-hidden="true" /> : item.code}
                </span>
                <span className="mock-demo-step-label">{item.shortLabel}</span>
              </button>
            );
          })}
        </nav>

        <div className="mock-demo-disclosure-bar">
          <span className="mock-demo-disclosure-text">{activeScenario.syntheticDisclosure}</span>
          <button
            type="button"
            className="mock-demo-focus-btn"
            onClick={() => syncSceneFocus(session, true)}
          >
            <Crosshair size={12} aria-hidden="true" />
            聚焦 3D（{currentFocus.focusLabel}）
          </button>
        </div>
      </header>

      <ScrollArea className="mock-demo-scroll">
        <ScrollAreaViewport className="mock-demo-viewport">
          <ScrollAreaContent className="mock-demo-timeline">
            {/* Stage 1: 异常触发 */}
            <section className="mock-stage-block" data-stage="1">
              <div className="mock-stage-head">
                <span className="mock-stage-index">01 异常触发</span>
                <span className="mock-stage-clock">{activeScenario.stage1Incident.clockRange}</span>
                <span
                  className={`mock-severity-label is-${activeScenario.stage1Incident.severity.toLowerCase()}`}
                >
                  {severityLabel(activeScenario.stage1Incident.severity)}
                </span>
              </div>

              <h3 className="mock-stage-title">{activeScenario.stage1Incident.headline}</h3>
              <p className="mock-stage-text">{activeScenario.stage1Incident.summary}</p>

              <div className="mock-kpi-grid">
                {activeScenario.stage1Incident.metrics.map((metric) => (
                  <div key={metric.key} className="mock-kpi-cell">
                    <span className="mock-kpi-label">{metric.label}</span>
                    <div className="mock-kpi-values">
                      <span className="mock-kpi-before">{metric.beforeText}</span>
                      <ArrowRight size={11} className="mock-kpi-arrow" aria-hidden="true" />
                      <span className={`mock-kpi-after is-${metric.tone}`}>{metric.afterText}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="mock-alert-strip">
                <AlertTriangle size={14} aria-hidden="true" />
                <div className="mock-alert-body">
                  <span className="mock-alert-code">{activeScenario.stage1Incident.alertCode}</span>
                  <span className="mock-alert-reason">{activeScenario.stage1Incident.alertReason}</span>
                </div>
              </div>
            </section>

            {/* Stage 2: 店长发问 */}
            {session.stage >= 2 && (
              <section className="mock-stage-block mock-stage-question" data-stage="2">
                <div className="mock-stage-head">
                  <span className="mock-stage-index">02 店长发问</span>
                  <span className="mock-stage-clock">{activeScenario.stage2Question.clock}</span>
                  <span className="mock-role-label">{activeScenario.stage2Question.managerRole}</span>
                </div>

                <div className="mock-manager-bubble">
                  <p className="mock-manager-text">{session.activeQuestion}</p>
                </div>

                {activeScenario.stage2Question.alternateQuestions.length > 0 && (
                  <div className="mock-alt-questions">
                    <span className="mock-alt-label">切换提问视角：</span>
                    <div className="mock-alt-list">
                      {[
                        activeScenario.stage2Question.defaultQuestion,
                        ...activeScenario.stage2Question.alternateQuestions,
                      ].map((q) => (
                        <button
                          key={q}
                          type="button"
                          className={`mock-alt-btn ${session.activeQuestion === q ? 'is-active' : ''}`}
                          onClick={() => handleSwitchQuestion(q)}
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Stage 3: Agent 工具查证与研判 */}
            {session.stage >= 3 && (
              <section className="mock-stage-block" data-stage="3">
                <div className="mock-stage-head">
                  <span className="mock-stage-index">03 工具查证</span>
                  <span className="mock-stage-clock">{activeScenario.stage3Diagnose.clock}</span>
                  <span className="mock-role-label">
                    <Bot size={12} aria-hidden="true" />
                    门店运营 Agent
                  </span>
                </div>

                <p className="mock-thought-line">{activeScenario.stage3Diagnose.thoughtSummary}</p>

                <div className="mock-tool-list" aria-label="Agent 工具调用轨迹">
                  {visibleTools.map((tool, index) => (
                    <details key={tool.id} className="mock-tool-item" open={index === visibleTools.length - 1 && !toolsCompleted}>
                      <summary className="mock-tool-summary">
                        <span className="mock-tool-status">
                          <CheckCircle2 size={13} aria-hidden="true" />
                        </span>
                        <span className="mock-tool-name">
                          <Terminal size={12} aria-hidden="true" />
                          {tool.toolName}
                        </span>
                        <span className="mock-tool-latency">{tool.latencyMs}ms</span>
                        <ChevronDown size={13} className="mock-tool-chevron" aria-hidden="true" />
                      </summary>
                      <div className="mock-tool-detail">
                        <p className="mock-tool-purpose">{tool.purpose}</p>
                        <div className="mock-tool-kv">
                          <span className="mock-tool-k">调用参数</span>
                          <code className="mock-tool-code">{tool.argsJson}</code>
                        </div>
                        <div className="mock-tool-kv">
                          <span className="mock-tool-k">返回结果</span>
                          <span className="mock-tool-result">{tool.resultSummary}</span>
                        </div>
                        <div className="mock-tool-footer">
                          <span>信号源：{tool.signalTag}</span>
                          <span>Mock 合成</span>
                        </div>
                      </div>
                    </details>
                  ))}

                  {!toolsCompleted && (
                    <div className="mock-tool-pending">
                      <span>
                        正在执行第 {session.revealedToolCount + 1} / {totalTools} 个查证工具…
                      </span>
                    </div>
                  )}
                </div>

                {toolsCompleted && (
                  <>
                    <div className="mock-answer-box">
                      {activeScenario.stage3Diagnose.answerParagraphs.map((paragraph, idx) => (
                        <p key={idx} className="mock-answer-paragraph">
                          {paragraph}
                        </p>
                      ))}
                    </div>

                    {activeScenario.stage3Diagnose.cannotJudge.length > 0 && (
                      <div className="mock-boundary-box">
                        <div className="mock-boundary-head">
                          <ShieldAlert size={14} aria-hidden="true" />
                          <span>不可判断边界（护栏声明）</span>
                        </div>
                        <ul className="mock-boundary-list">
                          {activeScenario.stage3Diagnose.cannotJudge.map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="mock-evidence-drawer">
                      <button
                        type="button"
                        className="mock-evidence-toggle"
                        onClick={() => setExpandedEvidence((v) => !v)}
                        aria-expanded={expandedEvidence}
                      >
                        <span className="mock-evidence-toggle-left">
                          <Database size={13} aria-hidden="true" />
                          <span>
                            引用证据（{activeScenario.stage3Diagnose.evidence.length} 条 Mock 合成信号）
                          </span>
                        </span>
                        <ChevronDown
                          size={13}
                          className={`mock-evidence-chevron ${expandedEvidence ? 'is-open' : ''}`}
                          aria-hidden="true"
                        />
                      </button>

                      {expandedEvidence && (
                        <div className="mock-evidence-list">
                          {activeScenario.stage3Diagnose.evidence.map((ev) => (
                            <div key={ev.id} className="mock-evidence-row">
                              <div className="mock-evidence-top">
                                <span className="mock-evidence-source">{ev.sourceLabel}</span>
                                <span className="mock-evidence-time">{ev.observedAt}</span>
                              </div>
                              <div className="mock-evidence-bottom">
                                <span className="mock-evidence-metric">{ev.metricLabel}</span>
                                <span className="mock-evidence-val">{ev.valueText}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}

            {/* Stage 4: What-If 方案推演对比与审批闸门 */}
            {session.stage >= 4 && (
              <section className="mock-stage-block" data-stage="4">
                <div className="mock-stage-head">
                  <span className="mock-stage-index">04 推演对比</span>
                  <span className="mock-stage-clock">
                    {activeScenario.stage4Plan.replications > 0
                      ? `未来 ${activeScenario.stage4Plan.horizonMin} 分钟 · ${activeScenario.stage4Plan.replications} 次合成推演`
                      : '护栏安全处置选项'}
                  </span>
                </div>

                {activeScenario.stage4Plan.guardrailBlocked && (
                  <div className="mock-guardrail-card">
                    <div className="mock-guardrail-head">
                      <ShieldAlert size={15} aria-hidden="true" />
                      <strong>{activeScenario.stage4Plan.guardrailBlocked.title}</strong>
                    </div>
                    <p className="mock-guardrail-reason">
                      {activeScenario.stage4Plan.guardrailBlocked.reason}
                    </p>
                    <div className="mock-guardrail-blocked-action">
                      已阻断动作：{activeScenario.stage4Plan.guardrailBlocked.blockedActionLabel}
                    </div>
                  </div>
                )}

                <div className="mock-branch-tabs" role="tablist" aria-label="可选处置方案">
                  {activeScenario.stage4Plan.branches.map((branch) => {
                    const isSelected = branch.branchId === selectedBranch.branchId;
                    return (
                      <button
                        key={branch.branchId}
                        type="button"
                        role="tab"
                        aria-selected={isSelected}
                        className={`mock-branch-tab ${isSelected ? 'is-selected' : ''}`}
                        onClick={() => handleSelectBranch(branch.branchId)}
                      >
                        {branch.shortLabel}
                      </button>
                    );
                  })}
                </div>

                <div className="mock-branch-card">
                  <div className="mock-branch-card-head">
                    <div>
                      <h4 className="mock-branch-title">{selectedBranch.label}</h4>
                      <p className="mock-branch-summary">{selectedBranch.summary}</p>
                    </div>
                    <span
                      className={`mock-branch-verdict ${selectedBranch.recommended ? 'is-rec' : ''}`}
                    >
                      {selectedBranch.verdictLabel}
                    </span>
                  </div>

                  <table className="mock-compare-table">
                    <thead>
                      <tr>
                        <th>关键指标</th>
                        <th>维持现状</th>
                        <th>所选方案</th>
                        <th>预计变化</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedBranch.rows.map((row) => (
                        <tr key={row.label}>
                          <td>{row.label}</td>
                          <td className="is-num">{row.baselineText}</td>
                          <td className="is-num is-strong">{row.optionText}</td>
                          <td className={`is-num is-trend-${row.trend}`}>{row.deltaText}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  <div className="mock-branch-cost">
                    <span>资源投入：{selectedBranch.extraCostText}</span>
                    <span>数据来源：Mock 确定性推演</span>
                  </div>
                </div>

                {session.decision === null && (
                  <div className="mock-decision-gate">
                    <div className="mock-decision-head">
                      <strong>店长审批闸门</strong>
                      <span>Agent 仅提供建议与推演，实际执行需店长明确拍板</span>
                    </div>
                    <div className="mock-decision-actions">
                      <button
                        type="button"
                        className="mock-demo-btn mock-demo-btn-primary"
                        onClick={() => handleDecision('APPROVED')}
                      >
                        <Check size={14} aria-hidden="true" />
                        {activeScenario.stage5Decision.approveLabel}
                      </button>
                      <button
                        type="button"
                        className="mock-demo-btn mock-demo-btn-secondary"
                        onClick={() => handleDecision('REJECTED')}
                      >
                        {activeScenario.stage5Decision.rejectLabel}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Stage 5: 审批落地与前后对比复盘 */}
            {session.stage === 5 && session.decision !== null && (
              <section className="mock-stage-block mock-stage-outcome" data-stage="5">
                <div className="mock-stage-head">
                  <span className="mock-stage-index">05 审批复盘</span>
                  <span className="mock-stage-clock">
                    {session.decision === 'APPROVED'
                      ? selectedBranch.executionOutcome.completedClock
                      : activeScenario.stage5Decision.rejectedOutcome.completedClock}
                  </span>
                  <span
                    className={`mock-outcome-badge ${session.decision === 'APPROVED' ? 'is-approved' : 'is-rejected'}`}
                  >
                    {session.decision === 'APPROVED' ? '模拟已批准落地' : '已暂缓执行'}
                  </span>
                </div>

                {session.decision === 'APPROVED' ? (
                  <>
                    <div className="mock-outcome-meta">
                      <h3 className="mock-stage-title">
                        {selectedBranch.executionOutcome.actionLabel}
                      </h3>
                      <span className="mock-audit-id">
                        审计单号：{selectedBranch.executionOutcome.auditId}
                      </span>
                    </div>
                    <p className="mock-stage-text">{selectedBranch.executionOutcome.summary}</p>

                    <table className="mock-compare-table">
                      <thead>
                        <tr>
                          <th>复盘指标（Mock 合成）</th>
                          <th>处置前</th>
                          <th>处置后</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedBranch.executionOutcome.diffs.map((diff) => (
                          <tr key={diff.key}>
                            <td>{diff.label}</td>
                            <td className="is-num">{diff.beforeText}</td>
                            <td className={`is-num is-strong is-tone-${diff.tone}`}>
                              {diff.afterText}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                ) : (
                  <>
                    <h3 className="mock-stage-title">
                      {activeScenario.stage5Decision.rejectedOutcome.actionLabel}
                    </h3>
                    <p className="mock-stage-text">
                      {activeScenario.stage5Decision.rejectedOutcome.summary}
                    </p>
                    <p className="mock-outcome-note">
                      {activeScenario.stage5Decision.rejectedOutcome.note}
                    </p>
                  </>
                )}

                <div className="mock-outcome-actions">
                  {onContinueInChat && (
                    <button
                      type="button"
                      className="mock-demo-btn mock-demo-btn-secondary"
                      onClick={() => onContinueInChat(activeScenario.stage5Decision.followUpQuestion)}
                    >
                      <MessageSquare size={13} aria-hidden="true" />
                      在自由对话中追问
                    </button>
                  )}
                  <button
                    type="button"
                    className="mock-demo-btn mock-demo-btn-primary"
                    onClick={handleNextScenario}
                  >
                    演练下一个剧本
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              </section>
            )}

            <div ref={timelineEndRef} className="mock-timeline-anchor" />
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar orientation="vertical" className="mock-demo-scrollbar">
          <ScrollAreaThumb className="mock-demo-thumb" />
        </ScrollAreaScrollbar>
      </ScrollArea>

      <footer className="mock-demo-dock">
        <span className="mock-demo-dock-hint">{formatMockDemoStepHint(session)}</span>
        <div className="mock-demo-dock-actions">
          {session.stage < 4 && (
            <>
              <button
                type="button"
                className="mock-demo-btn mock-demo-btn-secondary mock-demo-btn-sm"
                onClick={handleTogglePlay}
              >
                {session.isPlaying ? (
                  <>
                    <Pause size={12} aria-hidden="true" />
                    暂停
                  </>
                ) : (
                  <>
                    <Play size={12} aria-hidden="true" />
                    继续
                  </>
                )}
              </button>
              <button
                type="button"
                className="mock-demo-btn mock-demo-btn-primary mock-demo-btn-sm"
                onClick={handleStepForward}
              >
                <StepForward size={12} aria-hidden="true" />
                下一步
              </button>
            </>
          )}
          {session.stage === 5 && (
            <button
              type="button"
              className="mock-demo-btn mock-demo-btn-secondary mock-demo-btn-sm"
              onClick={handleReplay}
            >
              <RotateCcw size={12} aria-hidden="true" />
              重播
            </button>
          )}
        </div>
      </footer>
    </section>
  );
}
