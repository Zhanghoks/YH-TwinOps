import { buildSameSkuFill, type SameSkuFillRequest } from './scene/sameSkuFill';
import { useOperatingClock } from './useOperatingClock';
import { buildLiveOperatingScenario, liveOperatingSignals } from './operatingClock';
import { buildOperatingScenario, operatingSignals, type OperatingDay } from './operatingModel';
import { OperatingAnalytics, type AnalyticsTab } from './ui/OperatingAnalytics';
import { ProductCatalog, type TrialPlacementCounts } from './ui/ProductCatalog';
import { buildProductPlacements } from './catalog/productPlacements';
import { OperationsDashboard } from './ui/OperationsDashboard';
import { AlertsPanel } from './ui/AlertsPanel';
import { ComparePanel } from './ui/ComparePanel';
import { ApprovalsPanel } from './ui/ApprovalsPanel';
import type { SimulatedWeather } from './scene/weatherModel';
import { COMPONENT_SAMPLES, type ComponentSampleId } from './scene/componentCatalog';
/** YH 全店运营工作台：单 3D 画布 + 空间观察工具栏 + 底部运行控制台 + 全高 Agent 工作区。 */
import { useEffect, useMemo, useState, useCallback } from 'react';
import { projectTwinState } from '@yh/twin-state';
import { createAgentTools, DEFAULT_AGENT_SEED } from '@yh/agent/tools';
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { Resizable, ResizableHandle, ResizablePanel } from '@ui-sdk/react/resizable';
import { DEMO_AT, layout as baselineLayout } from './data';
import { auditStoreLayout } from './scene/layoutAudit';
import { generatePlanningLayout, buildReferenceDisplayFixtures } from './scene/planningLayout';
import { useWorkbench } from './state';
import { createApprovalsClient, fetchAgentStatus, type ApprovalsClient } from './api';
import { SceneBoundary } from './scene/SceneBoundary';
import { Scene, type SceneMode, type AssetManifest } from './scene/Scene';
import type { RoofMode } from './scene/buildingEnvelope';
import type { CameraView } from './scene/sceneCamera';
import { AgentShell } from './ui/AgentShell';
import { BeautifulButton } from './ui/beautiful/Button';
import { useLiveRuntime } from './runtime/useLiveRuntime';
import { formatSimClock, runtimeViewToOperatingScenario } from './runtime/runtimeAdapter';
import { SceneToolbar } from './ui/controls/SceneToolbar';
import { SimulationTransportBar } from './ui/controls/SimulationTransportBar';
import { IncidentInjectionDialog } from './ui/controls/IncidentInjectionDialog';
import { ScenarioPreviewHud } from './ui/controls/ScenarioPreviewHud';
import { buildScenarioPreview3DModel } from './scene/scenarioPreview3d';
import { buildLiveAgentResponse3DModel } from './scene/agentResponse3d';
import type { PrimaryCameraView } from './ui/controls/CameraViewSelect';
import type { PilotTrialId } from './ui/controls/SceneSettingsPopover';
import {
  deriveActiveTwinFaultOverlays,
  getPresetFaultScenario,
  pruneResolvedTrackedPresetIds,
  resolvePresetFaultInjectionPlan,
  type PresetFaultScenarioId,
} from './ui/controls/presetIncidentLibrary';
import './ui/controls/WorkbenchControls.css';
import { AlertTriangle, Box, ChartNoAxesCombined, Crosshair, MessageSquare, Package, RotateCcw } from 'lucide-react';

interface RegistryFile {
  assets?: { assetId: string; file: string; status: string; role?: string }[];
}

function useAssetManifest(): AssetManifest {
  const [manifest, setManifest] = useState<AssetManifest>({ approved: new Map() });
  useEffect(() => {
    // 登记台账是换皮的唯一依据：只有 approved 资产才允许加载 GLB。
    const readRegistry = async (): Promise<void> => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}registry.json`);
        if (!res.ok) return;
        const registry = (await res.json()) as RegistryFile;
        if (registry.assets === undefined) return;
        const ok = registry.assets.filter((a) => a.status === 'approved');
        const approved = new Map(ok.map((a) => [a.assetId, `${import.meta.env.BASE_URL}${a.file}`]));
        const shell = ok.find((a) => a.role === 'store-shell');
        setManifest({ approved, shellUrl: shell === undefined ? undefined : `${import.meta.env.BASE_URL}${shell.file}` });
      } catch {
        setManifest({ approved: new Map() });
      }
    };
    void readRegistry();
  }, []);
  return manifest;
}

export function App(): React.JSX.Element {
  const incidentSignals = useWorkbench((s) => s.signals);
  const [operatingDay, setOperatingDay] = useState<OperatingDay>('weekday');
  const [operatingHour, setOperatingHour] = useState(18);
  const [incidentMode, setIncidentMode] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<'scene' | 'analytics' | 'products'>('scene');
  const catalogTrialCounts = useMemo(() => {
    if (workspaceView !== 'products') return undefined;
    try {
      return buildProductPlacements().reduce<TrialPlacementCounts>((counts, { sku }) => {
        counts[sku] = (counts[sku] ?? 0) + 1;
        return counts;
      }, {});
    } catch {
      return undefined;
    }
  }, [workspaceView]);
  const clock = useOperatingClock();
  const [followClock, setFollowClock] = useState(true);
  const liveOperating = useMemo(() => buildLiveOperatingScenario(clock), [clock]);
  const operating = useMemo(
    () => (followClock ? liveOperating : buildOperatingScenario(operatingDay, operatingHour)),
    [followClock, liveOperating, operatingDay, operatingHour],
  );
  const chooseDay = (day: OperatingDay) => {
    setOperatingDay(day);
    setOperatingHour(operating.hour);
    setFollowClock(false);
  };
  const chooseHour = (hour: number) => {
    setOperatingDay(operating.day);
    setOperatingHour(hour);
    setFollowClock(false);
  };
  const signals = useMemo(
    () => (incidentMode ? incidentSignals : followClock ? liveOperatingSignals(liveOperating) : operatingSignals(operating)),
    [incidentMode, incidentSignals, followClock, liveOperating, operating],
  );
  const scenarioAt = incidentMode ? DEMO_AT : operating.at;
  const operatingOccupancy = useMemo(
    () => (incidentMode ? undefined : Object.fromEntries(operating.zones.map((z) => [z.zoneId, z.occupancy]))),
    [incidentMode, operating],
  );
  const inject = useWorkbench((s) => s.inject);
  const layer = useWorkbench((s) => s.layer);
  const setLayer = useWorkbench((s) => s.setLayer);
  const [analyticsTab, setAnalyticsTab] = useState<AnalyticsTab>('overview');
  const [queuedQuestion, setQueuedQuestion] = useState<{ id: number; text: string } | null>(null);
  const [client, setClient] = useState<ApprovalsClient | null>(null);
  const [engineLabel, setEngineLabel] = useState('探测引擎…');
  const [approvalsRefresh, setApprovalsRefresh] = useState(0);
  const manifest = useAssetManifest();
  const [weather, setWeather] = useState<SimulatedWeather>('sunny');
  const [rainPaused, setRainPaused] = useState(false);
  const [cityPaused, setCityPaused] = useState(false);
  const [showCustomers, setShowCustomers] = useState(true);
  const [stocked, setStocked] = useState(true);
  const [f032Trial, setF032Trial] = useState(false);
  const [pilotTrials, setPilotTrials] = useState<string[]>([]);
  const [fillRequest, setFillRequest] = useState<SameSkuFillRequest>();
  const effectivePilotTrials = useMemo(
    () => (fillRequest && !pilotTrials.includes('F077') ? [...pilotTrials, 'F077'] : pilotTrials),
    [fillRequest, pilotTrials],
  );
  const [customersPaused, setCustomersPaused] = useState(false);
  const [economy, setEconomy] = useState(true);
  const [cloudQuality, setCloudQuality] = useState<'off' | 'low' | 'high'>('low');
  const [showPerfStats, setShowPerfStats] = useState(false);
  const [incidentDialogOpen, setIncidentDialogOpen] = useState(false);
  const [trackedPresetFaultIds, setTrackedPresetFaultIds] = useState<PresetFaultScenarioId[]>([]);
  const [injectingPresetId, setInjectingPresetId] = useState<PresetFaultScenarioId | null>(null);
  const [previewStepIndex, setPreviewStepIndex] = useState(0);
  const [previewPlaying, setPreviewPlaying] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    const q = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!q) return;
    const update = () => setReducedMotion(q.matches);
    update();
    q.addEventListener('change', update);
    return () => q.removeEventListener('change', update);
  }, []);
  const [componentId, setComponentId] = useState<ComponentSampleId | undefined>();
  const [sceneMode, setSceneMode] = useState<SceneMode>('detail');
  const [roofMode, setRoofMode] = useState<RoofMode>('cutaway');
  const [cameraView, setCameraView] = useState<CameraView>('overview');
  const [cameraRevision, setCameraRevision] = useState(0);
  const [showLabels, setShowLabels] = useState(true);
  const [densityOverlayEnabled, setDensityOverlayEnabled] = useState(true);
  const [modelFocused, setModelFocused] = useState(false);
  // Keep the user-reviewed dense reference scene as the entry view on every reload.
  const [planning, setPlanning] = useState(true);
  const [showLayoutReview, setShowLayoutReview] = useState(false);
  const select = useWorkbench((s) => s.select);
  const planningResult = useMemo(() => {
    try {
      return generatePlanningLayout(baselineLayout);
    } catch {
      return null;
    }
  }, []);
  const previewFill = useCallback(
    (request: SameSkuFillRequest) => {
      const f = planningResult?.layout.fixtures.find((item) => item.fixtureId === 'F077');
      if (!f) return { count: 0, skippedLevels: [], error: '密集版 F077 不可用' };
      const plan = buildSameSkuFill(f, request);
      return {
        count: plan.counts.products,
        skippedLevels: plan.skipped.map((s) => `${s.mountKey}: ${s.reason}`),
        error: plan.incompatibility ?? undefined,
      };
    },
    [planningResult],
  );
  const applyFill = (request: SameSkuFillRequest) => {
    const preview = previewFill(request);
    if (preview.error || !preview.count) return;
    setFillRequest({ ...request });
    setPlanning(true);
    setSceneMode('detail');
    setComponentId(undefined);
    setWorkspaceView('scene');
    setCameraView('F077');
    setCameraRevision((n) => n + 1);
    select({ kind: 'fixture', id: 'F077' });
  };
  const referenceDisplayCount = useMemo(
    () => (planningResult ? buildReferenceDisplayFixtures(planningResult.layout).length : 0),
    [planningResult],
  );
  const layout = planning && planningResult ? planningResult.layout : baselineLayout;
  const runtimeLayout = planningResult ? planningResult.layout : baselineLayout;
  const liveRuntime = useLiveRuntime(runtimeLayout);
  const [legacyMode, setLegacyMode] = useState(false);
  const isLiveRuntime = liveRuntime.active && !legacyMode && liveRuntime.view !== null;
  const activeRuntimeView = isLiveRuntime ? liveRuntime.view : null;
  const layoutAudit = useMemo(() => auditStoreLayout(layout), [layout]);
  const baselineAudit = useMemo(() => auditStoreLayout(baselineLayout), []);
  const reviewedGaps = [...layoutAudit.narrowGaps].sort((a, b) => a.gapM - b.gapM).slice(0, 5);
  const changePlan = (next: boolean): void => {
    setPlanning(next);
    setSceneMode('detail');
    setLayer('none');
    select(null);
    setCameraView('top');
    setCameraRevision((n) => n + 1);
  };

  useEffect(() => {
    createApprovalsClient().then(setClient);
  }, []);

  useEffect(() => {
    void fetchAgentStatus().then((status) => {
      if (status === null) {
        setEngineLabel('离线规则');
        return;
      }
      setEngineLabel(status.engine === 'pi-llm' ? `pi · ${status.model}` : '本地规则');
    });
  }, []);

  const legacySnapshot = useMemo(() => projectTwinState(signals, layout, scenarioAt), [signals, layout, scenarioAt]);
  const activeSnapshot = activeRuntimeView ? activeRuntimeView.twinSnapshot : legacySnapshot;
  const activeSignals = activeRuntimeView ? activeRuntimeView.signals : signals;
  const activeAt = activeRuntimeView ? activeRuntimeView.ref.simAt : scenarioAt;
  const activeOperatingScenario = useMemo(
    () => (activeRuntimeView ? runtimeViewToOperatingScenario(activeRuntimeView) : operating),
    [activeRuntimeView, operating],
  );
  const tools = useMemo(
    () =>
      createAgentTools({
        snapshot: activeSnapshot,
        signals: activeSignals,
        ...(activeRuntimeView
          ? {
              runtimeContext: {
                view: activeRuntimeView,
                queryEvents: () => activeRuntimeView.recentEvents,
              },
            }
          : {}),
      }),
    [activeRuntimeView, activeSignals, activeSnapshot],
  );

  const stockDisabled = Boolean(
    componentId?.startsWith('dimensioned-') ||
      componentId?.startsWith('refrigeration-') ||
      componentId?.startsWith('retail-'),
  );

  const handleSelectCamera = useCallback((nextView: PrimaryCameraView) => {
    setComponentId(undefined);
    setCameraView(nextView);
    setCameraRevision((n) => n + 1);
  }, []);

  const handleToggleF032Trial = useCallback(() => {
    setF032Trial((v) => !v);
    setSceneMode('detail');
    setCameraView('f032');
    setCameraRevision((n) => n + 1);
  }, []);

  const handleFocusF032 = useCallback(() => {
    setSceneMode('detail');
    setCameraView('f032');
    setCameraRevision((n) => n + 1);
  }, []);

  const handleTogglePilotTrial = useCallback((id: PilotTrialId) => {
    setPilotTrials((old) => (old.includes(id) ? old.filter((x) => x !== id) : [...old, id]));
    setSceneMode('detail');
    setCameraView(id);
    setCameraRevision((n) => n + 1);
  }, []);

  const topbarStatus = useMemo(() => {
    if (activeRuntimeView && liveRuntime.liveView) {
      const stateText =
        liveRuntime.status === 'disconnected'
          ? '已断连'
          : liveRuntime.timelineMode === 'replay'
            ? '历史回放'
            : liveRuntime.timelineMode === 'preview'
              ? '方案预演'
              : liveRuntime.liveView.executionMode === 'RUNNING'
                ? '模拟营业中'
                : '已暂停';
      const tone =
        liveRuntime.status === 'disconnected'
          ? 'disconnected'
          : liveRuntime.timelineMode === 'replay'
            ? 'replay'
            : liveRuntime.liveView.executionMode === 'RUNNING'
              ? 'running'
              : 'paused';
      const scenarioLabel = liveRuntime.dayScenario === 'holiday' ? '节假日高峰' : '常规单日';
      const cycleSuffix = activeRuntimeView.dayIndex > 1 ? ` · 第 ${activeRuntimeView.dayIndex} 轮` : '';
      return {
        tone,
        label: `${stateText} · ${scenarioLabel}${cycleSuffix} ${formatSimClock(activeRuntimeView.minuteOfDay)}`,
      };
    }
    if (incidentMode) {
      return { tone: 'paused', label: '静态教学 · 18:00 异常情景' };
    }
    return {
      tone: 'static',
      label: `${followClock ? '随钟模拟' : '手动回看'} · ${operating.day === 'weekday' ? '工作日' : '周末'} ${operating.hour}:00`,
    };
  }, [activeRuntimeView, followClock, incidentMode, liveRuntime.dayScenario, liveRuntime.liveView, liveRuntime.status, liveRuntime.timelineMode, operating.day, operating.hour]);

  const staticClockLabel = `${followClock ? '随钟模拟' : '手动回看'} · ${operating.day === 'weekday' ? '工作日' : '周末'} ${operating.hour}:00`;

  const activeAlerts = activeRuntimeView
    ? activeRuntimeView.alertEpisodes.filter((e) => e.status !== 'RESOLVED')
    : activeSnapshot.alerts;
  const alertCount = activeAlerts.length;
  const criticalAlertCount = activeRuntimeView
    ? activeRuntimeView.alertEpisodes.filter((e) => e.status !== 'RESOLVED' && e.severity === 'CRITICAL').length
    : activeSnapshot.alerts.filter((a) => a.severity === 'CRITICAL').length;
  const handleAskAgent = useCallback((question: string) => {
    setQueuedQuestion({ id: Date.now(), text: question });
  }, []);
  const handleConsumeQueuedQuestion = useCallback(() => {
    setQueuedQuestion(null);
  }, []);
  const handleFocusScene = useCallback(
    (focus: { cameraView: CameraView; layer: typeof layer; selection: Parameters<typeof select>[0] }) => {
      setWorkspaceView('scene');
      setComponentId(undefined);
      setSceneMode('detail');
      setRoofMode((prev) => (prev === 'closed' ? 'cutaway' : prev));
      setLayer(focus.layer);
      setCameraView(focus.cameraView);
      setCameraRevision((n) => n + 1);
      select(focus.selection);
    },
    [select, setLayer],
  );

  const activeRunId = activeRuntimeView?.ref.runId ?? null;
  useEffect(() => {
    setTrackedPresetFaultIds([]);
  }, [activeRunId]);

  useEffect(() => {
    if (injectingPresetId !== null || !activeRuntimeView) return;
    setTrackedPresetFaultIds((prev) => {
      if (prev.length === 0) return prev;
      const next = pruneResolvedTrackedPresetIds(prev, activeRuntimeView);
      return next.length === prev.length ? prev : next;
    });
  }, [activeRuntimeView, injectingPresetId]);

  const activeFaultOverlays = useMemo(
    () => deriveActiveTwinFaultOverlays(trackedPresetFaultIds, activeRuntimeView),
    [trackedPresetFaultIds, activeRuntimeView],
  );

  const previewResultId = liveRuntime.preview?.comparison.resultId ?? null;
  const previewBranchId = liveRuntime.preview?.branchId ?? null;

  const scenarioPreview3D = useMemo(
    () =>
      liveRuntime.timelineMode === 'preview' && liveRuntime.preview
        ? buildScenarioPreview3DModel(liveRuntime.preview, layout, activeRuntimeView, previewStepIndex)
        : null,
    [liveRuntime.timelineMode, liveRuntime.preview, layout, activeRuntimeView, previewStepIndex],
  );

  const liveAgentResponses = useMemo(
    () => buildLiveAgentResponse3DModel(activeRuntimeView, layout),
    [activeRuntimeView, layout],
  );

  // 任意入口触发方案预演（Agent 演练 / 对比面板 / 告警处置）时，自动切到 3D 场景并定位至预演现场
  useEffect(() => {
    if (!previewResultId || !previewBranchId || !liveRuntime.preview) return;
    const selectedBranch =
      liveRuntime.preview.comparison.branches.find((b) => b.branchId === previewBranchId) ??
      liveRuntime.preview.comparison.branches[0];
    const timelineLen = Math.max(1, selectedBranch?.timeline.length ?? 1);
    const isStockReplenish = selectedBranch?.intervention.kind === 'REPLENISH_SHELF';
    // 补货预演停在中程（推车位于走廊中段且货架已回升），收银预演停在期末（队列改善最直观）；用户可随时点击「推演」播放或拖动滑块
    const initialStep = isStockReplenish
      ? Math.max(0, Math.min(timelineLen - 1, Math.floor((timelineLen - 1) * 0.55)))
      : timelineLen - 1;
    setPreviewStepIndex(initialStep);
    setPreviewPlaying(false);
    setPlanning(true);
    const initialModel = buildScenarioPreview3DModel(
      liveRuntime.preview,
      runtimeLayout,
      activeRuntimeView,
      initialStep,
    );
    if (initialModel) {
      handleFocusScene(initialModel.focus);
    }
    // 仅在预演结果或分支切换时自动聚焦，避免每次仿真 tick 抢回用户手控镜头
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewResultId, previewBranchId]);

  useEffect(() => {
    if (!scenarioPreview3D || !previewPlaying || reducedMotion || scenarioPreview3D.stepCount <= 1) return;
    const stepCount = scenarioPreview3D.stepCount;
    const timer = window.setInterval(() => {
      setPreviewStepIndex((prev) => (prev + 1) % stepCount);
    }, 1600);
    return () => window.clearInterval(timer);
  }, [scenarioPreview3D?.branchId, scenarioPreview3D?.stepCount, previewPlaying, reducedMotion]);

  const handleFocusPresetFault = useCallback(
    (presetId: PresetFaultScenarioId) => {
      const preset = getPresetFaultScenario(presetId);
      setPlanning(true);
      handleFocusScene(preset.twinSync);
    },
    [handleFocusScene],
  );

  const handleInjectPresetFault = useCallback(
    async (presetId: PresetFaultScenarioId) => {
      const preset = getPresetFaultScenario(presetId);
      setInjectingPresetId(presetId);
      setPlanning(true);
      try {
        if (isLiveRuntime && liveRuntime.liveView) {
          if (liveRuntime.timelineMode === 'preview') {
            liveRuntime.stopPreview();
          } else if (liveRuntime.timelineMode === 'replay') {
            liveRuntime.returnToLive();
          }
          const plan = resolvePresetFaultInjectionPlan(presetId, liveRuntime.liveView);
          for (const cmd of plan.commandsToInject) {
            await liveRuntime.injectIncident(cmd.incidentType, cmd.targetId, {
              durationMin: cmd.durationMin,
              intensity: cmd.intensity,
            });
          }
          if (plan.commandsToInject.length > 0 && preset.developStepMin > 0) {
            await liveRuntime.step(preset.developStepMin);
          }
        } else {
          setIncidentMode(true);
          inject(preset.legacyFallbackKind);
        }
        setTrackedPresetFaultIds((prev) => (prev.includes(presetId) ? prev : [...prev, presetId]));
        handleFocusScene(preset.twinSync);
      } finally {
        setInjectingPresetId(null);
      }
    },
    [handleFocusScene, inject, isLiveRuntime, liveRuntime],
  );

  const handleRecoverPresetFault = useCallback(
    async (presetId: PresetFaultScenarioId) => {
      const overlay = activeFaultOverlays.find((item) => item.id === presetId);
      if (isLiveRuntime && overlay) {
        let latestView = liveRuntime.liveView;
        for (const scopeId of overlay.offlineFeedScopes) {
          latestView = (await liveRuntime.restoreFeed(scopeId)) ?? latestView;
        }
        for (const incidentId of overlay.activeIncidentIds) {
          const current = latestView?.incidents.find((inc) => inc.incidentId === incidentId);
          if (current?.status === 'ACTIVE') {
            latestView = (await liveRuntime.endIncident(incidentId)) ?? latestView;
          }
        }
      }
      setTrackedPresetFaultIds((prev) => prev.filter((id) => id !== presetId));
    },
    [activeFaultOverlays, isLiveRuntime, liveRuntime],
  );

  const handleAskAgentPresetFault = useCallback(
    (presetId: PresetFaultScenarioId) => {
      handleAskAgent(getPresetFaultScenario(presetId).agentPrompt);
    },
    [handleAskAgent],
  );

  return (
    <div className="workbench">
      <Resizable className={`main${modelFocused ? ' model-focused' : ''}`} autoSaveId="yh-workbench-split">
        <ResizablePanel id="yh-scene" className="scene-pane workspace-column" defaultSize={68} minSize={42}>
          <header className="topbar">
            <div className="brand">
              <span className="brand-mark" aria-hidden="true">YH</span>
              <div className="brand-copy">
                <strong className="brand-name">YH-TwinOps <span>全店运营工作台</span></strong>
                <span className="brand-meta">合成教学演示 · 非永辉官方系统 · 无真实数据</span>
              </div>
            </div>

            <div className="topbar-end">
              <SegmentedControl
                className="workspace-view-toggle"
                aria-label="工作台视图"
                value={workspaceView}
                onValueChange={(value) => {
                  if (value === 'scene' || value === 'analytics' || value === 'products') {
                    setWorkspaceView(value);
                  }
                }}
              >
                <SegmentedControlItem value="scene"><Box size={15} aria-hidden="true" />3D 孪生</SegmentedControlItem>
                <SegmentedControlItem value="analytics"><ChartNoAxesCombined size={15} aria-hidden="true" />经营看板</SegmentedControlItem>
                <SegmentedControlItem value="products"><Package size={15} aria-hidden="true" />商品目录</SegmentedControlItem>
              </SegmentedControl>

              <div className="topbar-status" data-tone={topbarStatus.tone} data-testid="topbar-status">
                <span className="status-value">{topbarStatus.label}</span>
                <span className="status-engine">{engineLabel}</span>
              </div>
            </div>
          </header>

          {isLiveRuntime && !planning && (
            <div className="runtime-banner" role="status">
              <span>当前 3D 视图为 80×50m 原型基线几何；实时仿真运行仍绑定 130×100m 密集布局（{activeRuntimeView?.config.layoutRevision}），不混用两套布局库存与设施 ID。</span>
              <BeautifulButton size="xs" variant="accent" onClick={() => changePlan(true)}>
                切回密集布局
              </BeautifulButton>
            </div>
          )}

          <main className="analytics-view analytics-workspace" aria-label="经营看板页面" hidden={workspaceView !== 'analytics'}>
            {!isLiveRuntime && incidentMode ? (
              <section className="analytics-incident">
                <h2>异常教学信号独立运行</h2>
                <p>当前不展示经营模拟图表，避免与异常信号混用。返回经营模拟可继续查看此前选择的日期与时段。</p>
                <BeautifulButton variant="accent" onClick={() => setIncidentMode(false)}>返回经营模拟</BeautifulButton>
              </section>
            ) : (
              <OperatingAnalytics
                scenario={activeOperatingScenario}
                onHourChange={(h) => {
                  if (!isLiveRuntime) chooseHour(h);
                }}
                controls={
                  isLiveRuntime ? undefined : (
                    <OperationsDashboard
                      scenario={operating}
                      onDayChange={chooseDay}
                      onHourChange={chooseHour}
                      followClock={followClock}
                      onResumeClock={() => setFollowClock(true)}
                      incidentMode={incidentMode}
                      onIncidentModeChange={setIncidentMode}
                    />
                  )
                }
                opsPanels={{
                  activeTab: analyticsTab,
                  onTabChange: setAnalyticsTab,
                  alertCount,
                  criticalAlertCount,
                  engineLabel,
                  sessionLabel: topbarStatus.label,
                  alertsPanel: (
                    <AlertsPanel
                      snapshot={activeSnapshot}
                      runtimeView={activeRuntimeView}
                      onAckAlert={(id) => {
                        void liveRuntime.ackAlert(id);
                      }}
                      onEndIncident={(id) => {
                        void liveRuntime.endIncident(id);
                      }}
                      onRestoreFeed={(scopeId) => {
                        void liveRuntime.restoreFeed(scopeId);
                      }}
                      onAskAbout={handleAskAgent}
                      runSimulation={activeRuntimeView ? liveRuntime.runSimulation : undefined}
                      client={client}
                      onProposed={() => {
                        setApprovalsRefresh((n) => n + 1);
                        setAnalyticsTab('approvals');
                      }}
                      onStartPreview={
                        activeRuntimeView
                          ? (comparison, branchId) => {
                              liveRuntime.startPreview(comparison, branchId);
                              setWorkspaceView('scene');
                            }
                          : undefined
                      }
                    />
                  ),
                  comparePanel: (
                    <ComparePanel
                      tools={tools}
                      snapshot={activeSnapshot}
                      seed={activeRuntimeView?.config.seed ?? DEFAULT_AGENT_SEED}
                      client={client}
                      onProposed={() => {
                        setApprovalsRefresh((n) => n + 1);
                        setAnalyticsTab('approvals');
                      }}
                      runtimeView={activeRuntimeView}
                      runSimulation={activeRuntimeView ? liveRuntime.runSimulation : undefined}
                      onStartPreview={activeRuntimeView ? liveRuntime.startPreview : undefined}
                    />
                  ),
                  approvalsPanel: (
                    <ApprovalsPanel
                      client={client}
                      refreshKey={approvalsRefresh}
                      onRecordsChanged={() => setApprovalsRefresh((n) => n + 1)}
                      runtimeView={activeRuntimeView}
                      onApplyOfflineAction={
                        liveRuntime.isOfflineLocal
                          ? async (planId, intervention) => {
                              await liveRuntime.applyOfflineAction(planId, intervention);
                            }
                          : undefined
                      }
                    />
                  ),
                }}
              />
            )}
          </main>

          <div className="analytics-view" hidden={workspaceView !== 'products'}>
            <ProductCatalog
              trialCounts={catalogTrialCounts}
              fillRequest={fillRequest}
              previewFill={previewFill}
              onApplyFill={applyFill}
              onRevertFill={() => setFillRequest(undefined)}
            />
          </div>

          <div className="canvas-wrap" hidden={workspaceView !== 'scene'}>
            <SceneToolbar
              cameraView={cameraView}
              onSelectCamera={handleSelectCamera}
              layer={layer}
              isLiveRuntime={isLiveRuntime}
              onLayerChange={setLayer}
              densityOverlayEnabled={densityOverlayEnabled}
              onToggleDensityOverlay={() => setDensityOverlayEnabled((v) => !v)}
              runtimeView={activeRuntimeView}
              timelineMode={liveRuntime.timelineMode}
              runtimeBusy={liveRuntime.busy}
              injectingPresetId={injectingPresetId}
              activeFaultOverlays={activeFaultOverlays}
              onInjectPresetFault={handleInjectPresetFault}
              onFocusPresetFault={handleFocusPresetFault}
              onRecoverPresetFault={handleRecoverPresetFault}
              onAskAgentPresetFault={handleAskAgentPresetFault}
              onReturnToLive={() => {
                if (liveRuntime.timelineMode === 'preview') {
                  liveRuntime.stopPreview();
                } else {
                  liveRuntime.returnToLive();
                }
              }}
              onOpenCustomIncidentDialog={() => setIncidentDialogOpen(true)}
              liveAgentResponses={liveAgentResponses}
              onUpdateAgentPolicy={liveRuntime.updateAgentPolicy}
              onFocusAgentResponse={handleFocusScene}
              sceneMode={sceneMode}
              shellDisabled={planning || manifest.shellUrl === undefined}
              onSceneModeChange={setSceneMode}
              roofMode={roofMode}
              onRoofModeChange={setRoofMode}
              showLabels={showLabels}
              onShowLabelsChange={setShowLabels}
              stocked={stocked}
              stockDisabled={stockDisabled}
              onStockedChange={setStocked}
              showCustomers={showCustomers}
              onShowCustomersChange={setShowCustomers}
              customersPaused={customersPaused}
              onCustomersPausedChange={setCustomersPaused}
              reducedMotion={reducedMotion}
              economy={economy}
              onEconomyChange={setEconomy}
              weather={weather}
              onWeatherChange={setWeather}
              rainPaused={rainPaused}
              onRainPausedChange={setRainPaused}
              cityPaused={cityPaused}
              onCityPausedChange={setCityPaused}
              cloudQuality={cloudQuality}
              onCloudQualityChange={setCloudQuality}
              showLayoutReview={showLayoutReview}
              onToggleLayoutReview={() => setShowLayoutReview((v) => !v)}
              componentId={componentId}
              onToggleComponentInspect={() => {
                setComponentId((v) => (v ? undefined : 'vegetable'));
                setShowLayoutReview(false);
              }}
              onExitComponentInspect={() => setComponentId(undefined)}
              showPerfStats={showPerfStats}
              onShowPerfStatsChange={setShowPerfStats}
              planning={planning}
              f032Trial={f032Trial}
              onToggleF032Trial={handleToggleF032Trial}
              onFocusF032={handleFocusF032}
              pilotTrials={pilotTrials}
              onTogglePilotTrial={handleTogglePilotTrial}
              fillRequest={fillRequest}
              onRevertFillRequest={() => setFillRequest(undefined)}
              modelFocused={modelFocused}
              onToggleModelFocused={() => setModelFocused((v) => !v)}
            />

            {!componentId && activeFaultOverlays.length > 0 && (
              <section
                className="wc-active-fault-dock"
                aria-label="已同步至 3D 孪生的故障情景"
                data-testid="active-fault-dock"
              >
                {activeFaultOverlays.map((overlay) => (
                  <div
                    key={overlay.id}
                    className="wc-active-fault-card"
                    data-severity={overlay.severity}
                    data-testid={`active-fault-card-${overlay.id}`}
                  >
                    <div className="wc-active-fault-top">
                      <span className="wc-active-fault-title">
                        <AlertTriangle size={13} aria-hidden="true" />
                        <span>{overlay.title}</span>
                      </span>
                      <span className="wc-preset-code">{overlay.code}</span>
                    </div>
                    <div className="wc-active-fault-metric">{overlay.liveMetric}</div>
                    <div className="wc-active-fault-actions">
                      <BeautifulButton
                        size="xs"
                        variant="accent"
                        onClick={() => handleFocusPresetFault(overlay.id)}
                      >
                        <Crosshair size={12} aria-hidden="true" />
                        定位现场
                      </BeautifulButton>
                      <BeautifulButton
                        size="xs"
                        variant="ghost"
                        onClick={() => handleAskAgentPresetFault(overlay.id)}
                      >
                        <MessageSquare size={12} aria-hidden="true" />
                        问 Agent 处置
                      </BeautifulButton>
                      <BeautifulButton
                        size="xs"
                        variant="ghost"
                        disabled={liveRuntime.busy}
                        onClick={() => {
                          void handleRecoverPresetFault(overlay.id);
                        }}
                      >
                        <RotateCcw size={12} aria-hidden="true" />
                        解除故障
                      </BeautifulButton>
                    </div>
                  </div>
                ))}
              </section>
            )}

            {!componentId && scenarioPreview3D && liveRuntime.preview && (
              <ScenarioPreviewHud
                model={scenarioPreview3D}
                comparison={liveRuntime.preview.comparison}
                playing={previewPlaying}
                onTogglePlaying={() => setPreviewPlaying((v) => !v)}
                onStepChange={(step) => {
                  setPreviewPlaying(false);
                  setPreviewStepIndex(step);
                }}
                onSelectBranch={(branchId) => {
                  if (liveRuntime.preview) {
                    liveRuntime.startPreview(liveRuntime.preview.comparison, branchId);
                  }
                }}
                onRefocus={() => handleFocusScene(scenarioPreview3D.focus)}
                onExit={liveRuntime.stopPreview}
              />
            )}

            {showLayoutReview && (
              <section className="layout-review" aria-label="布局几何检查">
                <h3>布局几何检查 · 合成规划</h3>
                <div className="layout-review-actions">
                  <button type="button" aria-pressed={!planning} onClick={() => changePlan(false)}>原型基线</button>
                  <button type="button" aria-pressed={planning} disabled={!planningResult} onClick={() => changePlan(true)}>按图候选</button>
                </div>
                <p>{planning ? '按用户概念分布图重建，未批准；130×100m外框，北上南下。未覆盖基线。' : '原型设施位置保留。检查值仅用于几何审视。'}</p>
                <dl>
                  <dt>实体重叠 / 越门店界</dt>
                  <dd>{layoutAudit.overlapPairs.length} / {layoutAudit.outsideStoreIds.length}</dd>
                  <dt>近邻间隙小于 1 m</dt>
                  <dd>{layoutAudit.narrowGaps.length} 对（基线 {baselineAudit.narrowGaps.length}）</dd>
                  <dt>设施超出所属语义分区</dt>
                  <dd>{layoutAudit.outsideZoneFixtureIds.length} 个（基线 {baselineAudit.outsideZoneFixtureIds.length}）</dd>
                </dl>
                {planning && planningResult && (
                  <p>
                    重排 {planningResult.report.movedFixtureCount} 个设施；{planningResult.report.dimensionChangedFixtureCount} 个尺寸按图近似。设施 ID 与数据关联保留。另有 {referenceDisplayCount} 个按图补充陈列，仅作装饰，不可选中，不参与库存或仿真。
                  </p>
                )}
                {reviewedGaps.map((gap) => (
                  <button
                    className="gap-row"
                    type="button"
                    key={gap.fixtureIds.join('-')}
                    onClick={() => select({ kind: 'fixture', id: gap.fixtureIds[0] })}
                  >
                    {gap.fixtureIds.join(' / ')}：{gap.gapM.toFixed(2)} m · 定位
                  </button>
                ))}
                <p className="layout-review-caution">
                  近邻间隙不等于通道净宽。参考图非施工图，面积表与总计不一致；采用图面方向和相对位置，未实测。未验证消防或客流，数据不是候选仿真结果。
                </p>
              </section>
            )}

            {componentId && (
              <section className="layout-review" aria-label="组件独立检视">
                <h3>组件独立检视 · 参考设计样板</h3>
                {componentId.startsWith('retail-') && (
                  <p>空组件资产 · 外包尺度参考厂商样本，护边、内部结构和终端高度为设计取值。商品与人独立，不作为永辉实测或制造图。</p>
                )}
                {componentId.startsWith('refrigeration-') && (
                  <p>空柜资产 · 外包尺寸参考制造商样本，内部为原创示意。玻璃、柜体与商品挂点分开；不表示冷量仿真或永辉实测。</p>
                )}
                {componentId.startsWith('dimensioned-') && (
                  <p>定尺资产 · 仅空架。层面高度为设计取值，挂点已预留，未自动填充商品或替换全店货架；不作为承载或施工认证。</p>
                )}
                <p>只检视单体，不写入门店布局或库存。空架/填充适用于09–11货架；其他柜台保持原样。</p>
                <div className="layout-review-actions" style={{ flexWrap: 'wrap' }}>
                  {COMPONENT_SAMPLES.map((sample) => (
                    <button
                      type="button"
                      key={sample.id}
                      aria-pressed={componentId === sample.id}
                      onClick={() => setComponentId(sample.id)}
                    >
                      {sample.name}
                    </button>
                  ))}
                </div>
                <p>{COMPONENT_SAMPLES.find((s) => s.id === componentId)?.size.map((n) => Math.round(n * 1000)).join(' × ')} mm · 参考图设计尺寸，非实测</p>
                <p>拖动旋转 · 滚轮缩放。新类型仅为独立样板，不自动放入门店。全部为未批准的合成设计。</p>
              </section>
            )}

            <SceneBoundary>
              <Scene
                runtimeView={planning ? activeRuntimeView : null}
                runtimePaused={activeRuntimeView !== null && (activeRuntimeView.executionMode !== 'RUNNING' || liveRuntime.timelineMode === 'replay')}
                fillRequest={planning ? fillRequest : undefined}
                pilotTrials={planning ? effectivePilotTrials : []}
                f032Trial={planning && f032Trial}
                stocked={stocked}
                operatingOccupancyLabel={followClock ? '模拟在场估算' : '平均在场估算'}
                active={workspaceView === 'scene'}
                operatingOccupancy={isLiveRuntime ? undefined : operatingOccupancy}
                showCustomers={showCustomers}
                customersPaused={customersPaused || reducedMotion}
                economy={economy}
                cityPaused={cityPaused || reducedMotion}
                cloudQuality={cloudQuality}
                weather={weather}
                reducedMotion={reducedMotion || rainPaused}
                componentId={componentId}
                snapshot={activeSnapshot}
                layout={layout}
                manifest={manifest}
                mode={sceneMode}
                roofMode={roofMode}
                cameraView={cameraView}
                cameraRevision={cameraRevision}
                showLabels={showLabels}
                fixedCenter={planning ? [0, 0] : undefined}
                referenceRegions={planning && planningResult ? planningResult.report.referenceRegions : undefined}
                showPerfStats={showPerfStats}
                activeFaultOverlays={planning ? activeFaultOverlays : []}
                onFocusFaultOverlay={handleFocusPresetFault}
                scenarioPreview={planning ? scenarioPreview3D : null}
                liveAgentResponses={planning ? liveAgentResponses : undefined}
                onFocusAgentResponse={handleFocusScene}
                densityOverlayEnabled={densityOverlayEnabled}
                onCloseDensityOverlay={() => setDensityOverlayEnabled(false)}
              />
            </SceneBoundary>

            <SimulationTransportBar
              isLiveRuntime={isLiveRuntime}
              runtime={liveRuntime}
              onOpenIncidentDialog={() => setIncidentDialogOpen(true)}
              onSwitchLegacy={() => setLegacyMode(true)}
              onReturnLiveRuntime={() => setLegacyMode(false)}
              staticClockLabel={staticClockLabel}
              incidentMode={incidentMode}
              onInjectLegacy={(kind) => {
                setIncidentMode(true);
                inject(kind);
              }}
            />

            {isLiveRuntime && (
              <IncidentInjectionDialog
                open={incidentDialogOpen}
                onOpenChange={setIncidentDialogOpen}
                runtime={liveRuntime}
              />
            )}
          </div>
        </ResizablePanel>

        <ResizableHandle aria-label="调整场景与 Agent 对话框宽度" className="workbench-split-handle" />

        <ResizablePanel id="yh-agent" className="agent-pane" defaultSize={32} minSize={24} maxSize={48}>
          <AgentShell
            key={
              activeRuntimeView
                ? `runtime-${activeRuntimeView.ref.runId}`
                : incidentMode
                  ? 'incident'
                  : followClock
                    ? 'operating-live'
                    : `operating-manual-${scenarioAt}`
            }
            snapshot={activeSnapshot}
            tools={tools}
            signals={activeSignals}
            layout={layout}
            at={activeAt}
            client={client}
            runtimeView={activeRuntimeView}
            runtime={liveRuntime}
            isOfflineLocal={liveRuntime.isOfflineLocal}
            queuedQuestion={queuedQuestion}
            onConsumeQueuedQuestion={handleConsumeQueuedQuestion}
            onAskQuestion={handleAskAgent}
            onFocusScene={handleFocusScene}
            onApprovalsChanged={() => setApprovalsRefresh((n) => n + 1)}
            onReturnLiveRuntime={() => setLegacyMode(false)}
          />
        </ResizablePanel>
      </Resizable>
    </div>
  );
}
