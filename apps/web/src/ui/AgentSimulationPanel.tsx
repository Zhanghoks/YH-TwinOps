import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Crosshair,
  Eye,
  MessageSquare,
  PackageX,
  Pause,
  Play,
  RadioTower,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  StepForward,
  Users,
} from 'lucide-react';
import {
  ScrollArea,
  ScrollAreaContent,
  ScrollAreaScrollToEnd,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
} from '@ui-sdk/react/scroll-area';
import { createAgentTools } from '@yh/agent/tools';
import { answerLocally, type AgentAnswer } from '@yh/agent/rules';
import type { AlertEpisode, RuntimeView, ScenarioBranchResult, ScenarioComparison } from '@yh/contracts';
import { askStoreAgent, type ApprovalsClient, type StoreAgentAnswer } from '../api';
import type { LiveRuntimeController } from '../runtime/useLiveRuntime';
import { formatSimClock } from '../runtime/runtimeAdapter';
import type { CameraView } from '../scene/sceneCamera';
import type { Selection, ViewLayer } from '../state';
import { BeautifulButton } from './beautiful/Button';
import ContextCards from './beautiful-agent/ContextCards';
import ThinkingState from './beautiful-agent/ThinkingState';
import type { RehearsalComparisonSummary } from './alertWorkflow';
import {
  AGENT_SIM_SCENARIOS,
  AGENT_SIM_STAGES,
  buildScenarioWhatIfRequest,
  captureScenarioMetrics,
  computeScenarioOutcomeDiff,
  findRelatedAlertEpisode,
  getAgentSimScenario,
  hasDuplicateActiveIncident,
  resolveScenarioTarget,
  selectRecommendedPlan,
  type AgentSimMetricDiff,
  type AgentSimMetricItem,
  type AgentSimResolvedTarget,
  type AgentSimScenarioDefinition,
  type AgentSimScenarioId,
} from './agentSimulation';
import './AgentSimulationPanel.css';

export interface SceneFocusRequest {
  cameraView: CameraView;
  layer: ViewLayer;
  selection: Selection;
}

export interface AgentSimulationPanelProps {
  runtimeView: RuntimeView | null;
  runtime?: LiveRuntimeController;
  client: ApprovalsClient | null;
  onFocusScene?: (focus: SceneFocusRequest) => void;
  onApprovalsChanged?: () => void;
  onContinueInChat?: (question: string) => void;
  onReturnLiveRuntime?: () => void;
}

interface SimExecutionRecord {
  status: 'EXECUTED' | 'SKIPPED';
  planId?: string;
  actionLabel: string;
  completedClock: string;
  beforeMetrics: AgentSimMetricItem[];
  afterMetrics: AgentSimMetricItem[];
  diffs: AgentSimMetricDiff[];
  note: string;
}

interface ActiveSimSession {
  runToken: number;
  scenario: AgentSimScenarioDefinition;
  mode: 'auto' | 'manual';
  stage: 0 | 1 | 2 | 3 | 4 | 5;
  target: AgentSimResolvedTarget | null;
  startedClock: string | null;
  incidentClock: string | null;
  incidentReused: boolean;
  beforeIncidentMetrics: AgentSimMetricItem[];
  afterIncidentMetrics: AgentSimMetricItem[];
  relatedAlert: AlertEpisode | null;
  questionClock: string | null;
  diagnosis: StoreAgentAnswer | null;
  diagnosisClock: string | null;
  comparison: ScenarioComparison | null;
  recommendedBranch: ScenarioBranchResult | null;
  planSummary: RehearsalComparisonSummary | null;
  planIndirectNote?: string;
  planSkippedReason?: string;
  execution: SimExecutionRecord | null;
  error: string | null;
}

function renderScenarioIcon(id: AgentSimScenarioId): React.JSX.Element {
  switch (id) {
    case 'checkout-surge':
      return <Clock size={15} aria-hidden="true" />;
    case 'sku-stockout':
      return <PackageX size={15} aria-hidden="true" />;
    case 'sensor-offline':
      return <RadioTower size={15} aria-hidden="true" />;
    case 'zone-crowding':
      return <Users size={15} aria-hidden="true" />;
  }
}

function nextStageLabel(stage: ActiveSimSession['stage'], scenario: AgentSimScenarioDefinition): string {
  switch (stage) {
    case 0:
      return '第 1 步：触发突发异常';
    case 1:
      return '第 2 步：店长向 Agent 提问';
    case 2:
      return '第 3 步：Agent 查证与诊断';
    case 3:
      return scenario.actionKind === 'RESTORE_FEED'
        ? '第 4 步：生成盲区处置方案'
        : '第 4 步：运行分叉推演对比';
    default:
      return '等待店长审批拍板';
  }
}

export function AgentSimulationPanel({
  runtimeView,
  runtime,
  client,
  onFocusScene,
  onApprovalsChanged,
  onContinueInChat,
  onReturnLiveRuntime,
}: AgentSimulationPanelProps): React.JSX.Element {
  const [session, setSession] = useState<ActiveSimSession | null>(null);
  const [busyStage, setBusyStage] = useState<number | null>(null);
  const [autoPaused, setAutoPaused] = useState(false);

  const runTokenRef = useRef(0);
  const latestViewRef = useRef<RuntimeView | null>(runtimeView);
  latestViewRef.current = runtimeView;
  const sessionRef = useRef<ActiveSimSession | null>(session);
  sessionRef.current = session;

  const isStaleRun = (token: number): boolean => runTokenRef.current !== token;

  const runStage = useCallback(
    async (nextStage: 1 | 2 | 3 | 4, token: number, baseSession: ActiveSimSession): Promise<ActiveSimSession | null> => {
      if (!runtime || !latestViewRef.current) return null;
      const scenario = baseSession.scenario;
      setBusyStage(nextStage);

      try {
        if (nextStage === 1) {
          const initialView = latestViewRef.current;
          const target = resolveScenarioTarget(scenario.id, initialView);
          const beforeMetrics = captureScenarioMetrics(initialView, scenario.id, target.targetId);

          onFocusScene?.({
            cameraView: target.cameraView,
            layer: target.layer,
            selection: target.selection,
          });

          const alreadyActive = hasDuplicateActiveIncident(initialView, scenario.incidentType, target.targetId);
          let viewAfterInject: RuntimeView = initialView;
          if (!alreadyActive) {
            const injected = await runtime.injectIncident(scenario.incidentType, target.targetId, {
              durationMin: scenario.durationMin,
              intensity: scenario.intensity,
            });
            if (injected) viewAfterInject = injected;
          }

          const developed = await runtime.step(scenario.developStepMin);
          const afterView = developed ?? latestViewRef.current ?? viewAfterInject;
          if (isStaleRun(token)) return null;

          const afterMetrics = captureScenarioMetrics(afterView, scenario.id, target.targetId);
          const relatedAlert = findRelatedAlertEpisode(afterView, scenario.id, target.targetId);

          const updated: ActiveSimSession = {
            ...baseSession,
            stage: 1,
            target,
            startedClock: formatSimClock(initialView.minuteOfDay),
            incidentClock: formatSimClock(afterView.minuteOfDay),
            incidentReused: alreadyActive,
            beforeIncidentMetrics: beforeMetrics,
            afterIncidentMetrics: afterMetrics,
            relatedAlert,
            error: null,
          };
          setSession(updated);
          return updated;
        }

        if (nextStage === 2) {
          const currentView = latestViewRef.current;
          if (!currentView || isStaleRun(token)) return null;
          const updated: ActiveSimSession = {
            ...baseSession,
            stage: 2,
            questionClock: formatSimClock(currentView.minuteOfDay),
            error: null,
          };
          setSession(updated);
          return updated;
        }

        if (nextStage === 3) {
          const currentView = latestViewRef.current;
          if (!currentView || isStaleRun(token)) return null;
          const sel = baseSession.target?.selection;
          let answer: StoreAgentAnswer;
          try {
            if (!runtime.isOfflineLocal) {
              answer = await askStoreAgent({
                mode: 'runtime',
                runId: currentView.ref.runId,
                revision: currentView.ref.revision,
                question: scenario.managerQuestion,
                selection:
                  sel?.kind === 'fixture'
                    ? { fixtureId: sel.id }
                    : sel?.kind === 'zone'
                      ? { zoneId: sel.id }
                      : undefined,
              });
            } else {
              const localTools = createAgentTools({
                snapshot: currentView.twinSnapshot,
                signals: currentView.signals,
                runtimeContext: {
                  view: currentView,
                  queryEvents: () => currentView.recentEvents,
                },
              });
              answer = answerLocally(scenario.managerQuestion, localTools) as AgentAnswer;
            }
          } catch {
            const localTools = createAgentTools({
              snapshot: currentView.twinSnapshot,
              signals: currentView.signals,
              runtimeContext: {
                view: currentView,
                queryEvents: () => currentView.recentEvents,
              },
            });
            const fallback = answerLocally(scenario.managerQuestion, localTools) as AgentAnswer;
            answer = {
              ...fallback,
              answer: `已切换至本地确定性规则引擎完成诊断：\n\n${fallback.answer}`,
            };
          }

          if (isStaleRun(token)) return null;
          const updated: ActiveSimSession = {
            ...baseSession,
            stage: 3,
            diagnosis: answer,
            diagnosisClock: formatSimClock(currentView.minuteOfDay),
            error: null,
          };
          setSession(updated);
          return updated;
        }

        // nextStage === 4: 真实分叉推演或盲区处置方案
        const currentView = latestViewRef.current;
        if (!currentView || !baseSession.target || isStaleRun(token)) return null;

        const whatIf = buildScenarioWhatIfRequest(scenario.id, currentView, baseSession.target.targetId);
        if (whatIf === null) {
          const updated: ActiveSimSession = {
            ...baseSession,
            stage: 4,
            comparison: null,
            recommendedBranch: null,
            planSummary: null,
            planSkippedReason:
              scenario.actionKind === 'RESTORE_FEED'
                ? '采集源处于离线盲区（UNKNOWN），Agent 严格遵守边界原则：不基于缺失数据做假推演、不建议盲目撤人，优先申请恢复采集链路并人工巡检。'
                : '当前目标采集源离线或无可用推演目标，需先恢复数据观测。',
            error: null,
          };
          setSession(updated);
          return updated;
        }

        const comparison = await runtime.runSimulation(whatIf.request);
        if (isStaleRun(token)) return null;

        const recommendation = selectRecommendedPlan(comparison, currentView.ref.revision);
        const updated: ActiveSimSession = {
          ...baseSession,
          stage: 4,
          comparison,
          recommendedBranch: recommendation?.recommendedBranch ?? null,
          planSummary: recommendation?.summary ?? null,
          planIndirectNote: whatIf.indirectNote,
          planSkippedReason: undefined,
          error: null,
        };
        setSession(updated);
        return updated;
      } catch (err) {
        if (!isStaleRun(token)) {
          setSession((prev) =>
            prev
              ? {
                  ...prev,
                  error: `演练步骤 ${nextStage} 执行失败：${err instanceof Error ? err.message : String(err)}`,
                }
              : prev,
          );
        }
        return null;
      } finally {
        if (!isStaleRun(token)) {
          setBusyStage(null);
        }
      }
    },
    [onFocusScene, runtime],
  );

  // 自动演示调度：在 auto 模式下以清晰可读节奏推进 1 → 2 → 3 → 4，到第 4 步后停下等待店长拍板审批
  useEffect(() => {
    if (!session || session.mode !== 'auto' || autoPaused || busyStage !== null || session.error) return;
    if (session.stage >= 4) return;

    const delayMs = session.stage === 0 ? 120 : 720;
    const timer = setTimeout(() => {
      const current = sessionRef.current;
      if (!current || current.runToken !== session.runToken || current.stage >= 4) return;
      const next = (current.stage + 1) as 1 | 2 | 3 | 4;
      void runStage(next, current.runToken, current);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [autoPaused, busyStage, runStage, session]);

  const startScenario = useCallback(
    (scenarioId: AgentSimScenarioId, mode: 'auto' | 'manual') => {
      const token = ++runTokenRef.current;
      const scenario = getAgentSimScenario(scenarioId);
      setAutoPaused(false);
      setBusyStage(null);
      const initial: ActiveSimSession = {
        runToken: token,
        scenario,
        mode,
        stage: 0,
        target: null,
        startedClock: null,
        incidentClock: null,
        incidentReused: false,
        beforeIncidentMetrics: [],
        afterIncidentMetrics: [],
        relatedAlert: null,
        questionClock: null,
        diagnosis: null,
        diagnosisClock: null,
        comparison: null,
        recommendedBranch: null,
        planSummary: null,
        execution: null,
        error: null,
      };
      setSession(initial);
      if (mode === 'manual') {
        void runStage(1, token, initial);
      }
    },
    [runStage],
  );

  const handleManualNext = useCallback(() => {
    const current = sessionRef.current;
    if (!current || busyStage !== null || current.stage >= 4) return;
    const next = (current.stage + 1) as 1 | 2 | 3 | 4;
    void runStage(next, current.runToken, current);
  }, [busyStage, runStage]);

  const handleApproveAndExecute = useCallback(async () => {
    const current = sessionRef.current;
    const activeView = latestViewRef.current;
    if (!current || !activeView || !runtime || !current.target || busyStage !== null) return;

    const token = current.runToken;
    setBusyStage(5);
    try {
      const beforeMetrics = captureScenarioMetrics(activeView, current.scenario.id, current.target.targetId);

      if (current.scenario.actionKind === 'RESTORE_FEED') {
        await runtime.restoreFeed(current.target.targetId);
        const latestAlert = findRelatedAlertEpisode(activeView, current.scenario.id, current.target.targetId);
        if (latestAlert && latestAlert.status === 'OPEN') {
          await runtime.ackAlert(latestAlert.episodeId);
        }
        const afterView = (await runtime.step(current.scenario.verifyStepMin)) ?? latestViewRef.current ?? activeView;
        if (isStaleRun(token)) return;
        const afterMetrics = captureScenarioMetrics(afterView, current.scenario.id, current.target.targetId);
        const diffs = computeScenarioOutcomeDiff(beforeMetrics, afterMetrics);
        setSession((prev) =>
          prev && prev.runToken === token
            ? {
                ...prev,
                stage: 5,
                execution: {
                  status: 'EXECUTED',
                  actionLabel: `恢复 ${current.target?.targetLabel ?? current.target?.targetId} 采集源并复核现场`,
                  completedClock: formatSimClock(afterView.minuteOfDay),
                  beforeMetrics,
                  afterMetrics,
                  diffs,
                  note: `数据源已重新上线，并推进 ${current.scenario.verifyStepMin} 分钟确认恢复真实观测读数。`,
                },
                error: null,
              }
            : prev,
        );
        return;
      }

      const comparison = current.comparison;
      const branch = current.recommendedBranch;
      if (!comparison || !branch || !branch.ok) {
        setSession((prev) =>
          prev && prev.runToken === token
            ? { ...prev, error: '当前方案未通过内核约束校验，不能批准执行。' }
            : prev,
        );
        return;
      }

      const latestAlert = findRelatedAlertEpisode(activeView, current.scenario.id, current.target.targetId);
      if (latestAlert && latestAlert.status === 'OPEN') {
        await runtime.ackAlert(latestAlert.episodeId);
      }

      const planId = `sim-${comparison.resultId.slice(-8)}-${branch.branchId}`;
      if (runtime.isOfflineLocal) {
        await runtime.applyOfflineAction(planId, branch.intervention);
      } else if (client) {
        await client.propose({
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
            source: 'agent-simulation',
            avgWaitMean: branch.metrics?.avgWaitMin.mean ?? null,
            maxBacklogMean: branch.metrics?.maxBacklog.mean ?? null,
            unmetDemandMean: branch.metrics?.unmetDemand.mean ?? null,
            endShelfMean: branch.metrics?.endShelfAvailable.mean ?? null,
            extraStaffHours: branch.extraStaffHours,
            extraCostCny: branch.extraCostCny,
          },
        });
        await client.decide(planId, 'APPROVED');
        onApprovalsChanged?.();
      } else {
        throw new Error('审批沙盒尚未就绪，无法提交审批单');
      }

      const afterView = (await runtime.step(current.scenario.verifyStepMin)) ?? latestViewRef.current ?? activeView;
      if (isStaleRun(token)) return;
      const afterMetrics = captureScenarioMetrics(afterView, current.scenario.id, current.target.targetId);
      const diffs = computeScenarioOutcomeDiff(beforeMetrics, afterMetrics);

      setSession((prev) =>
        prev && prev.runToken === token
          ? {
              ...prev,
              stage: 5,
              execution: {
                status: 'EXECUTED',
                planId,
                actionLabel: branch.label,
                completedClock: formatSimClock(afterView.minuteOfDay),
                beforeMetrics,
                afterMetrics,
                diffs,
                note: `店长审批通过后已下发至实时仿真内核（${planId}），并推进 ${current.scenario.verifyStepMin} 分钟采集真实落地指标。`,
              },
              error: null,
            }
          : prev,
      );
    } catch (err) {
      if (!isStaleRun(token)) {
        setSession((prev) =>
          prev && prev.runToken === token
            ? { ...prev, error: `审批落地失败：${err instanceof Error ? err.message : String(err)}` }
            : prev,
        );
      }
    } finally {
      if (!isStaleRun(token)) {
        setBusyStage(null);
      }
    }
  }, [busyStage, client, onApprovalsChanged, runtime]);

  const handleSkipExecution = useCallback(() => {
    const current = sessionRef.current;
    const activeView = latestViewRef.current;
    if (!current || !activeView || !current.target) return;
    const snapshot = captureScenarioMetrics(activeView, current.scenario.id, current.target.targetId);
    setSession({
      ...current,
      stage: 5,
      execution: {
        status: 'SKIPPED',
        actionLabel: '店长决定暂不执行干预，继续观察现场',
        completedClock: formatSimClock(activeView.minuteOfDay),
        beforeMetrics: snapshot,
        afterMetrics: snapshot,
        diffs: [],
        note: 'Agent 遵守人机边界，未改动门店运行状态；你可以稍后在「经营看板 → 审批沙盒」或再次演练中发起处置。',
      },
    });
  }, []);

  const handleBackToCatalog = useCallback(() => {
    runTokenRef.current += 1;
    setBusyStage(null);
    setAutoPaused(false);
    setSession(null);
  }, []);

  const nextScenarioInList = useMemo(() => {
    if (!session) return AGENT_SIM_SCENARIOS[0]!;
    const idx = AGENT_SIM_SCENARIOS.findIndex((s) => s.id === session.scenario.id);
    return AGENT_SIM_SCENARIOS[(idx + 1) % AGENT_SIM_SCENARIOS.length]!;
  }, [session]);

  if (!runtimeView || !runtime) {
    return (
      <section className="agent-sim-panel agent-sim-unavailable" aria-label="Agent 闭环演练">
        <div className="agent-sim-empty-card">
          <h4>需要实时仿真内核支持</h4>
          <p>
            Agent 情景演练会向持续营业内核注入真实异常、调用证据工具并运行分叉推演。当前处于静态时钟视图，请先切回实时仿真模式。
          </p>
          <div className="agent-sim-empty-actions">
            {onReturnLiveRuntime && (
              <BeautifulButton size="sm" variant="accent" onClick={onReturnLiveRuntime}>
                切回实时仿真内核
              </BeautifulButton>
            )}
            {runtime && !runtime.active && (
              <BeautifulButton size="sm" variant="secondary" onClick={runtime.enableOfflineLocal}>
                开启离线仿真演练
              </BeautifulButton>
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="agent-sim-panel" aria-label="Agent 闭环演练" data-testid="agent-simulation-panel">
      {session === null ? (
        <ScrollArea className="agent-sim-scroll">
          <ScrollAreaViewport tabIndex={0}>
            <ScrollAreaContent>
              <div className="agent-sim-catalog">
                <header className="agent-sim-intro">
                  <span className="agent-sim-kicker">真实内核联动 · 合成教学演练</span>
                  <h3>门店异常与 Agent 处置模拟</h3>
                  <p>
                    任选一个典型突发状况，完整演示「异常爆发 → 店长提问 → Agent 查证工具 → 分叉对比推演 → 店长拍板落地与效果复盘」。
                  </p>
                </header>

                <div className="agent-sim-list" role="list" aria-label="可演练异常剧本">
                  {AGENT_SIM_SCENARIOS.map((item) => (
                    <article key={item.id} className="agent-sim-card" role="listitem" data-testid={`sim-scenario-${item.id}`}>
                      <div className="agent-sim-card-head">
                        <span className="agent-sim-card-icon">{renderScenarioIcon(item.id)}</span>
                        <div className="agent-sim-card-title-wrap">
                          <strong>{item.title}</strong>
                          <span className="agent-sim-card-meta">
                            {item.category} · 推进 {item.developStepMin} 分 · {item.actionKind === 'RESTORE_FEED' ? '盲区核查' : '分叉推演'}
                          </span>
                        </div>
                      </div>

                      <dl className="agent-sim-card-story">
                        <div>
                          <dt>突发问题</dt>
                          <dd>{item.problemHeadline}</dd>
                        </div>
                        <div>
                          <dt>店长发问</dt>
                          <dd>“{item.managerQuestion}”</dd>
                        </div>
                        <div>
                          <dt>Agent 处理</dt>
                          <dd>{item.actionSummary}</dd>
                        </div>
                      </dl>

                      <div className="agent-sim-card-actions">
                        <BeautifulButton
                          size="xs"
                          variant="accent"
                          onClick={() => startScenario(item.id, 'auto')}
                          data-testid={`start-auto-${item.id}`}
                        >
                          <Play size={12} aria-hidden="true" />
                          自动演练全流程
                        </BeautifulButton>
                        <BeautifulButton
                          size="xs"
                          variant="secondary"
                          onClick={() => startScenario(item.id, 'manual')}
                          data-testid={`start-manual-${item.id}`}
                        >
                          <StepForward size={12} aria-hidden="true" />
                          单步讲解
                        </BeautifulButton>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar orientation="vertical">
            <ScrollAreaThumb />
          </ScrollAreaScrollbar>
        </ScrollArea>
      ) : (
        <>
          <header className="agent-sim-run-head">
            <div className="agent-sim-run-top">
              <div className="agent-sim-run-title">
                <strong>{session.scenario.title}</strong>
                <span>
                  {session.mode === 'auto' ? '自动演练' : '单步讲解'} · {session.target?.targetLabel ?? '准备现场中'}
                </span>
              </div>
              <BeautifulButton size="xs" variant="quiet" onClick={handleBackToCatalog}>
                <RotateCcw size={12} aria-hidden="true" />
                切换剧本
              </BeautifulButton>
            </div>

            <ol className="agent-sim-stepper" aria-label="演练进度">
              {AGENT_SIM_STAGES.map((st) => {
                const state =
                  busyStage === st.index
                    ? 'working'
                    : session.stage >= st.index
                      ? 'done'
                      : session.stage + 1 === st.index
                        ? 'next'
                        : 'idle';
                return (
                  <li key={st.id} className="agent-sim-step" data-state={state}>
                    <span className="agent-sim-step-idx">{st.index}</span>
                    <span>{st.label}</span>
                  </li>
                );
              })}
            </ol>
          </header>

          <ScrollArea className="agent-sim-scroll" stickToEnd>
            <ScrollAreaViewport role="log" aria-label="Agent 演练过程" tabIndex={0}>
              <ScrollAreaContent>
                <div className="agent-sim-timeline">
                  {/* Stage 1: 突发异常现场 */}
                  {(session.stage >= 1 || busyStage === 1) && (
                    <article className="agent-sim-block" data-testid="sim-stage-incident">
                      <div className="agent-sim-block-head">
                        <span className="agent-sim-block-tag">
                          <AlertTriangle size={13} aria-hidden="true" />
                          01. 突发异常现场
                        </span>
                        <span className="agent-sim-clock">
                          {session.incidentClock
                            ? `${session.startedClock ?? ''} → ${session.incidentClock}`
                            : '正在向内核注入异常…'}
                        </span>
                      </div>

                      {busyStage === 1 && session.stage < 1 ? (
                        <p className="agent-sim-loading">
                          正在向运行内核注入「{session.scenario.title}」并推进 {session.scenario.developStepMin} 分钟，联动 3D 镜头定位现场…
                        </p>
                      ) : (
                        <>
                          <p className="agent-sim-summary">
                            {session.scenario.problemHeadline}
                            {session.incidentReused ? '（复用当前进行中的同类异常，避免重复叠加）' : ''}
                          </p>

                          {session.afterIncidentMetrics.length > 0 && (
                            <div className="agent-sim-kpi-grid">
                              {session.afterIncidentMetrics.map((metric) => {
                                const before = session.beforeIncidentMetrics.find((b) => b.key === metric.key);
                                return (
                                  <div key={metric.key} className="agent-sim-kpi-cell">
                                    <span className="agent-sim-kpi-label">{metric.label}</span>
                                    <strong className="agent-sim-kpi-val">{metric.formatted}</strong>
                                    {before && before.formatted !== metric.formatted && (
                                      <span className="agent-sim-kpi-prev">事发前 {before.formatted}</span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {session.relatedAlert && (
                            <div className="agent-sim-alert-line">
                              <span>
                                触发告警（{session.relatedAlert.severity}）：{session.relatedAlert.reason}
                              </span>
                            </div>
                          )}

                          {session.target && onFocusScene && (
                            <div className="agent-sim-inline-actions">
                              <BeautifulButton
                                size="xs"
                                variant="quiet"
                                onClick={() =>
                                  onFocusScene({
                                    cameraView: session.target!.cameraView,
                                    layer: session.target!.layer,
                                    selection: session.target!.selection,
                                  })
                                }
                              >
                                <Crosshair size={12} aria-hidden="true" />
                                重新聚焦 3D 现场
                              </BeautifulButton>
                            </div>
                          )}
                        </>
                      )}
                    </article>
                  )}

                  {/* Stage 2: 店长发问 */}
                  {session.stage >= 2 && (
                    <article className="agent-sim-turn-manager" data-testid="sim-stage-question">
                      <div className="agent-sim-turn-meta">
                        <strong>02. 店长提问</strong>
                        <span>{session.questionClock ?? ''}</span>
                      </div>
                      <div className="chat-bubble chat-bubble-user">{session.scenario.managerQuestion}</div>
                    </article>
                  )}

                  {/* Stage 3: Agent 查证与诊断 */}
                  {(session.stage >= 3 || busyStage === 3) && (
                    <article className="agent-sim-block agent-sim-diagnosis" data-testid="sim-stage-diagnose">
                      <div className="agent-sim-block-head">
                        <span className="agent-sim-block-tag">
                          <Bot size={13} aria-hidden="true" />
                          03. Agent 查证与证据诊断
                        </span>
                        <span className="agent-sim-clock">{session.diagnosisClock ?? '查询实时工具中…'}</span>
                      </div>

                      {busyStage === 3 && !session.diagnosis ? (
                        <ThinkingState working rows={[]} />
                      ) : session.diagnosis ? (
                        <div className="agent-sim-diagnosis-body">
                          <div className="answer-text">{session.diagnosis.answer}</div>
                          {session.diagnosis.cannotJudge.length > 0 && (
                            <div className="cannot-judge">
                              <strong>不可判断边界：</strong>
                              <ul>
                                {session.diagnosis.cannotJudge.map((item) => (
                                  <li key={item}>{item}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          <ThinkingState
                            working={false}
                            rows={session.diagnosis.toolCalls.map((call, idx) => ({
                              id: `${call.tool}-${idx}`,
                              primary: call.tool,
                              secondary: JSON.stringify(call.args, null, 2),
                            }))}
                          >
                            <p className="ba-engine-record">
                              {session.diagnosis.mode === 'pi-llm'
                                ? `模型 · ${session.diagnosis.model}`
                                : '回答引擎 · 确定性本地规则'}
                            </p>
                            {session.diagnosis.evidence.length > 0 ? (
                              <ContextCards
                                labels={{ header: '查证依据', count: String(session.diagnosis.evidence.length) }}
                                chunks={session.diagnosis.evidence.map((e, i) => ({
                                  id: `${e.signalId}-${i}`,
                                  title: e.metric,
                                  chars: e.synthetic ? '合成信号' : e.kind,
                                  source: e.sourceId,
                                  badge: e.synthetic ? 'S' : 'D',
                                  body: (
                                    <>
                                      <code className="ba-signal-id">{e.signalId}</code>
                                      <dl className="ba-evidence-fields">
                                        <div>
                                          <dt>来源</dt>
                                          <dd>{e.sourceId}</dd>
                                        </div>
                                        <div>
                                          <dt>时间</dt>
                                          <dd>{e.observedAt}</dd>
                                        </div>
                                        <div>
                                          <dt>类型</dt>
                                          <dd>{e.kind}</dd>
                                        </div>
                                      </dl>
                                    </>
                                  ),
                                }))}
                              />
                            ) : (
                              <p className="muted">（本次查证无附加原始信号引用）</p>
                            )}
                          </ThinkingState>
                        </div>
                      ) : null}
                    </article>
                  )}

                  {/* Stage 4: Agent 方案推演与处置建议 */}
                  {(session.stage >= 4 || busyStage === 4) && (
                    <article className="agent-sim-block" data-testid="sim-stage-plan">
                      <div className="agent-sim-block-head">
                        <span className="agent-sim-block-tag">
                          <ClipboardCheck size={13} aria-hidden="true" />
                          04. Agent 推演方案与量化评估
                        </span>
                        <span className="agent-sim-clock">
                          {session.comparison
                            ? `${session.comparison.horizonMin} 分 · ${session.comparison.replications} 次配对`
                            : session.scenario.actionKind === 'RESTORE_FEED'
                              ? '盲区保护规则'
                              : '分叉推演中…'}
                        </span>
                      </div>

                      {busyStage === 4 && session.stage < 4 ? (
                        <p className="agent-sim-loading">正在冻结当前内核基线，运行「维持现状 vs 纠偏方案」配对仿真…</p>
                      ) : session.planSkippedReason ? (
                        <div className="agent-sim-guard-box">
                          <ShieldAlert size={15} aria-hidden="true" />
                          <div>
                            <strong>禁止在盲区上编造推演</strong>
                            <p>{session.planSkippedReason}</p>
                          </div>
                        </div>
                      ) : session.planSummary && session.recommendedBranch ? (
                        <>
                          <div className="agent-sim-plan-headline">
                            <strong>推荐方案：{session.recommendedBranch.label}</strong>
                            <span className="agent-sim-verdict" data-verdict={session.planSummary.verdict}>
                              {session.planSummary.verdictLabel}
                            </span>
                          </div>
                          <p className="agent-sim-summary">{session.planSummary.verdictDetail}</p>

                          {session.planIndirectNote && (
                            <p className="agent-sim-note">{session.planIndirectNote}</p>
                          )}

                          {session.planSummary.deltas.length > 0 && (
                            <table className="agent-sim-table" aria-label="维持现状与推荐方案预测对比">
                              <thead>
                                <tr>
                                  <th scope="col">指标</th>
                                  <th scope="col">维持现状</th>
                                  <th scope="col">推荐方案</th>
                                  <th scope="col">预计变化</th>
                                </tr>
                              </thead>
                              <tbody>
                                {session.planSummary.deltas.slice(0, 4).map((row) => (
                                  <tr key={row.key}>
                                    <th scope="row">{row.label}</th>
                                    <td>{row.formattedBaseline}</td>
                                    <td>{row.formattedRemediation}</td>
                                    <td className="agent-sim-delta" data-direction={row.direction}>
                                      {row.formattedDelta}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}

                          <div className="agent-sim-plan-meta">
                            <span>
                              增配人力：{session.planSummary.extraStaffHours} 工时
                              {session.planSummary.extraCostCny !== null ? ` · 约 ¥${session.planSummary.extraCostCny}` : ''}
                            </span>
                            {session.comparison && session.recommendedBranch.ok && (
                              <BeautifulButton
                                size="xs"
                                variant="quiet"
                                onClick={() => runtime.startPreview(session.comparison!, session.recommendedBranch!.branchId)}
                              >
                                <Eye size={12} aria-hidden="true" />
                                查看 3D 预演
                              </BeautifulButton>
                            )}
                          </div>
                        </>
                      ) : null}
                    </article>
                  )}

                  {/* Stage 5: 店长拍板审批与执行复盘 */}
                  {session.stage >= 4 && (
                    <article className="agent-sim-block agent-sim-approval" data-testid="sim-stage-execute">
                      <div className="agent-sim-block-head">
                        <span className="agent-sim-block-tag">
                          <CheckCircle2 size={13} aria-hidden="true" />
                          05. 店长拍板审批与效果复盘
                        </span>
                        <span className="agent-sim-clock">
                          {session.execution ? `完成于 ${session.execution.completedClock}` : '等待店长确认'}
                        </span>
                      </div>

                      {!session.execution ? (
                        <>
                          <p className="agent-sim-summary">
                            Agent 仅提供诊断与量化推演，无权直接修改门店排班或库存。请以店长身份决定是否立即下发执行：
                          </p>
                          <div className="agent-sim-approval-actions">
                            <BeautifulButton
                              size="sm"
                              variant="accent"
                              disabled={
                                busyStage !== null ||
                                (session.scenario.actionKind === 'APPROVE_INTERVENTION' &&
                                  (!session.recommendedBranch || !session.recommendedBranch.ok))
                              }
                              onClick={() => void handleApproveAndExecute()}
                              data-testid="sim-approve-execute"
                            >
                              {busyStage === 5 ? (
                                <>
                                  <RefreshCw size={13} className="ba-spinner" aria-hidden="true" />
                                  正在下发并观察 {session.scenario.verifyStepMin} 分钟…
                                </>
                              ) : (
                                <>
                                  <Check size={13} aria-hidden="true" />
                                  {session.scenario.actionKind === 'RESTORE_FEED'
                                    ? '模拟店长确认：恢复数据源'
                                    : '模拟店长批准并执行'}
                                </>
                              )}
                            </BeautifulButton>
                            <BeautifulButton
                              size="sm"
                              variant="secondary"
                              disabled={busyStage !== null}
                              onClick={handleSkipExecution}
                            >
                              暂不执行
                            </BeautifulButton>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="agent-sim-outcome-head">
                            <strong>{session.execution.actionLabel}</strong>
                            <span>{session.execution.status === 'EXECUTED' ? '已真实下发内核' : '仅观察记录'}</span>
                          </div>
                          <p className="agent-sim-summary">{session.execution.note}</p>

                          {session.execution.diffs.length > 0 && (
                            <table className="agent-sim-table" aria-label="处置前后实时指标复盘">
                              <thead>
                                <tr>
                                  <th scope="col">核心指标</th>
                                  <th scope="col">处置前</th>
                                  <th scope="col">处置后</th>
                                  <th scope="col">真实变化</th>
                                </tr>
                              </thead>
                              <tbody>
                                {session.execution.diffs.map((d) => (
                                  <tr key={d.key}>
                                    <th scope="row">{d.label}</th>
                                    <td>{d.beforeText}</td>
                                    <td>{d.afterText}</td>
                                    <td className="agent-sim-delta" data-direction={d.direction}>
                                      {d.deltaText}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}

                          <div className="agent-sim-post-actions">
                            {onContinueInChat && (
                              <BeautifulButton
                                size="xs"
                                variant="secondary"
                                onClick={() => onContinueInChat(session.scenario.followUpQuestion)}
                              >
                                <MessageSquare size={12} aria-hidden="true" />
                                继续自由追问
                              </BeautifulButton>
                            )}
                            <BeautifulButton
                              size="xs"
                              variant="accent"
                              onClick={() => startScenario(nextScenarioInList.id, 'auto')}
                            >
                              演练下一个：{nextScenarioInList.title}
                              <ArrowRight size={12} aria-hidden="true" />
                            </BeautifulButton>
                          </div>
                        </>
                      )}
                    </article>
                  )}

                  {session.error && (
                    <div className="agent-sim-error" role="alert">
                      {session.error}
                    </div>
                  )}
                </div>
              </ScrollAreaContent>
            </ScrollAreaViewport>
            <ScrollAreaScrollbar orientation="vertical">
              <ScrollAreaThumb />
            </ScrollAreaScrollbar>
            <ScrollAreaScrollToEnd aria-label="跳到最新步骤">最新</ScrollAreaScrollToEnd>
          </ScrollArea>

          <footer className="agent-sim-controls">
            {session.stage < 4 ? (
              session.mode === 'auto' ? (
                <div className="agent-sim-control-row">
                  <span className="agent-sim-control-hint">
                    {busyStage !== null
                      ? `正在执行第 ${busyStage} 步…`
                      : autoPaused
                        ? '已暂停自动推进'
                        : '正在自动推进至店长拍板环节…'}
                  </span>
                  <div className="agent-sim-control-btns">
                    <BeautifulButton size="xs" variant="secondary" onClick={() => setAutoPaused((v) => !v)}>
                      {autoPaused ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
                      {autoPaused ? '继续自动' : '暂停'}
                    </BeautifulButton>
                    {autoPaused && (
                      <BeautifulButton size="xs" variant="accent" disabled={busyStage !== null} onClick={handleManualNext}>
                        <StepForward size={12} aria-hidden="true" />
                        下一步
                      </BeautifulButton>
                    )}
                  </div>
                </div>
              ) : (
                <div className="agent-sim-control-row">
                  <span className="agent-sim-control-hint">单步讲解模式 · 当前第 {session.stage}/5 步</span>
                  <BeautifulButton
                    size="xs"
                    variant="accent"
                    disabled={busyStage !== null}
                    onClick={handleManualNext}
                    data-testid="sim-next-step"
                  >
                    <StepForward size={12} aria-hidden="true" />
                    {nextStageLabel(session.stage, session.scenario)}
                  </BeautifulButton>
                </div>
              )
            ) : (
              <div className="agent-sim-control-row">
                <span className="agent-sim-control-hint">
                  {session.stage === 5 ? '本次闭环演练已完成' : '推演已就绪，请在上方以店长身份拍板'}
                </span>
                <BeautifulButton size="xs" variant="quiet" onClick={() => startScenario(session.scenario.id, session.mode)}>
                  <RotateCcw size={12} aria-hidden="true" />
                  重演本场景
                </BeautifulButton>
              </div>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
