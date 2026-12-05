import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentResponsePolicy,
  IncidentType,
  RuntimeCommand,
  RuntimeIntervention,
  RuntimeMode,
  RuntimeView,
  ScenarioComparison,
  StoreLayout,
} from '@yh/contracts';
import {
  SINGLE_DAY_NORMAL_PROFILE_ID,
  advanceRuntime,
  createCheckpoint,
  createRunConfig,
  createRuntimeState,
  dispatchCommand,
  getDayScenarioKind,
  isSingleDayLoopProfile,
  profileIdForDayScenario,
  projectRuntimeView,
  replayToMinute,
  simulateWhatIf,
  type DayScenarioKind,
  type RuntimeInternalState,
} from '@yh/operating-runtime';
import {
  buildInjectIncidentCommand,
  createCommandId,
  createRuntimeRun,
  fetchRuntimeHistory,
  fetchRuntimeView,
  listRuntimeRuns,
  postRuntimeSimulation,
  sendRuntimeCommand,
  type RuntimeSimulationRequest,
} from './runtimeClient';

export type RuntimeConnectionStatus = 'probing' | 'connected' | 'disconnected' | 'unavailable' | 'offline-local';
export type TimelineMode = 'live' | 'replay' | 'preview';

export interface PreviewOverlayState {
  comparison: ScenarioComparison;
  branchId: string;
}

export interface LiveRuntimeController {
  status: RuntimeConnectionStatus;
  active: boolean;
  isOfflineLocal: boolean;
  /** 当前展示的视图（live / replay） */
  view: RuntimeView | null;
  /** 最新实时视图（即使在回放中也保持接收更新） */
  liveView: RuntimeView | null;
  /** 当前单日情景：常规工作日单日循环 / 节假日高峰单日循环 */
  dayScenario: DayScenarioKind;
  timelineMode: TimelineMode;
  replaySimMinute: number | null;
  preview: PreviewOverlayState | null;
  error: string | null;
  busy: boolean;
  /** 仅在 API 不可用时手动开启浏览器本地离线持续仿真 */
  enableOfflineLocal: () => void;
  reconnect: () => Promise<void>;
  pause: () => Promise<RuntimeView | null>;
  resume: () => Promise<RuntimeView | null>;
  step: (minutes?: number) => Promise<RuntimeView | null>;
  setSpeed: (speed: number) => Promise<RuntimeView | null>;
  setAutoLoop: (autoLoop: boolean) => Promise<RuntimeView | null>;
  switchDayScenario: (scenario: DayScenarioKind) => Promise<void>;
  resetRun: (options?: { mode?: RuntimeMode; seed?: number; speed?: number; profileId?: string; warmupMinutes?: number }) => Promise<void>;
  injectIncident: (
    incidentType: IncidentType,
    targetId?: string,
    options?: { durationMin?: number; intensity?: number },
  ) => Promise<RuntimeView | null>;
  endIncident: (incidentId: string) => Promise<RuntimeView | null>;
  restoreFeed: (scopeId: string) => Promise<RuntimeView | null>;
  ackAlert: (episodeId: string) => Promise<RuntimeView | null>;
  updateAgentPolicy: (patch: Partial<AgentResponsePolicy>) => Promise<RuntimeView | null>;
  enterReplay: (simMinute: number) => Promise<void>;
  returnToLive: () => void;
  runSimulation: (req: RuntimeSimulationRequest) => Promise<ScenarioComparison>;
  startPreview: (comparison: ScenarioComparison, branchId: string) => void;
  stopPreview: () => void;
  applyOfflineAction: (planId: string, intervention: RuntimeIntervention) => Promise<RuntimeView | null>;
}

const DEFAULT_SPEED = 1;
const DEFAULT_SEED = 42;
const DEFAULT_MODE: RuntimeMode = 'AUTO_INCIDENTS';
const DEFAULT_PROFILE_ID = SINGLE_DAY_NORMAL_PROFILE_ID;
/** 预热 150 分钟（08:00 -> 10:30 盛市时段），保证首屏打开即呈现人来人往的真实商超客流与队列 */
const DEFAULT_WARMUP_MINUTES = 150;

export function useLiveRuntime(layout: StoreLayout | null): LiveRuntimeController {
  const [status, setStatus] = useState<RuntimeConnectionStatus>('probing');
  const [liveView, setLiveView] = useState<RuntimeView | null>(null);
  const [replayView, setReplayView] = useState<RuntimeView | null>(null);
  const [replaySimMinute, setReplaySimMinute] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewOverlayState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localStateRef = useRef<RuntimeInternalState | null>(null);
  const localInitialCheckpointRef = useRef<ReturnType<typeof createCheckpoint> | null>(null);
  const localCommandLogRef = useRef<Array<{ atSimMinute: number; command: RuntimeCommand }>>([]);
  const localTickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const localAccMinRef = useRef(0);
  const layoutRef = useRef<StoreLayout | null>(layout);
  layoutRef.current = layout;
  const liveViewRef = useRef<RuntimeView | null>(liveView);
  liveViewRef.current = liveView;

  const closeStream = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const stopLocalLoop = useCallback(() => {
    if (localTickTimerRef.current) {
      clearInterval(localTickTimerRef.current);
      localTickTimerRef.current = null;
    }
  }, []);

  const connectStream = useCallback(
    (runId: string) => {
      closeStream();
      if (typeof EventSource === 'undefined') {
        setStatus('connected');
        return;
      }
      const es = new EventSource(`/api/runtime/runs/${encodeURIComponent(runId)}/stream`);
      eventSourceRef.current = es;

      es.addEventListener('runtime', (event) => {
        try {
          const parsed = JSON.parse((event as MessageEvent<string>).data) as RuntimeView;
          setLiveView(parsed);
          setStatus('connected');
          setError(null);
        } catch {
          // ignore malformed SSE chunk
        }
      });

      es.onopen = () => {
        setStatus('connected');
        setError(null);
      };

      es.onerror = () => {
        // 断线时冻结在最后权威快照，不私自另起本地仿真
        setStatus('disconnected');
        setError('实时事件流已断开，当前冻结在最后同步快照。');
      };
    },
    [closeStream],
  );

  const attachOrBootApi = useCallback(
    async (autoResumeOnBoot = false) => {
      const activeLayout = layoutRef.current;
      if (!activeLayout) return;
      setError(null);
      const list = await listRuntimeRuns();
      if (list === null) {
        setStatus('unavailable');
        return;
      }

      try {
        if (list.activeRunId) {
          let existing = await fetchRuntimeView(list.activeRunId);
          const isStaleOrClosed =
            autoResumeOnBoot &&
            (!isSingleDayLoopProfile(existing.config.profileId) || existing.phase === 'CLOSED');
          if (!isStaleOrClosed) {
            // 默认进入即处于“1× 正常时间模拟营业中”：若服务端从 checkpoint 恢复后停留在 PAUSED，重置为 1× 并自动继续运行
            if (autoResumeOnBoot && existing.executionMode === 'PAUSED') {
              try {
                if (existing.speed !== DEFAULT_SPEED) {
                  const sped = await sendRuntimeCommand(existing.ref.runId, {
                    commandId: createCommandId('boot-speed'),
                    runId: existing.ref.runId,
                    type: 'SET_SPEED',
                    payload: { speed: DEFAULT_SPEED },
                  });
                  if (sped.view) {
                    existing = sped.view;
                  }
                }
                const resumed = await sendRuntimeCommand(existing.ref.runId, {
                  commandId: createCommandId('boot-resume'),
                  runId: existing.ref.runId,
                  type: 'RESUME',
                  payload: {},
                });
                if (resumed.view) {
                  existing = resumed.view;
                }
              } catch {
                // 恢复失败时保留已拉取的权威快照，允许用户手动点击继续
              }
            }
            setLiveView(existing);
            setStatus('connected');
            connectStream(existing.ref.runId);
            return;
          }
        }
        const created = await createRuntimeRun({
          layout: activeLayout,
          mode: DEFAULT_MODE,
          seed: DEFAULT_SEED,
          speed: DEFAULT_SPEED,
          autoLoop: true,
          startPaused: false,
          profileId: DEFAULT_PROFILE_ID,
          warmupMinutes: DEFAULT_WARMUP_MINUTES,
        });
        setLiveView(created);
        setStatus('connected');
        connectStream(created.ref.runId);
      } catch (err) {
        setStatus('disconnected');
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [connectStream],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (cancelled) return;
      await attachOrBootApi(true);
    })();
    return () => {
      cancelled = true;
      closeStream();
      stopLocalLoop();
    };
  }, [attachOrBootApi, closeStream, stopLocalLoop]);

  const startLocalLoop = useCallback(() => {
    stopLocalLoop();
    localTickTimerRef.current = setInterval(() => {
      const state = localStateRef.current;
      const activeLayout = layoutRef.current;
      if (!state || !activeLayout || state.executionMode !== 'RUNNING') return;
      localAccMinRef.current += (state.speed * 0.25) / 60;
      const steps = Math.min(5, Math.floor(localAccMinRef.current));
      if (steps <= 0) return;
      localAccMinRef.current -= steps;
      const next = advanceRuntime(state, activeLayout, steps).state;
      localStateRef.current = next;
      setLiveView(projectRuntimeView(next, activeLayout));
    }, 250);
  }, [stopLocalLoop]);

  const enableOfflineLocal = useCallback(() => {
    const activeLayout = layoutRef.current;
    if (!activeLayout) return;
    closeStream();
    const cfg = createRunConfig(activeLayout, {
      mode: DEFAULT_MODE,
      seed: DEFAULT_SEED,
      autoLoop: true,
      profileId: DEFAULT_PROFILE_ID,
    });
    const created = createRuntimeState(activeLayout, cfg, `offline-${Date.now().toString(36)}`).state;
    const baseCheckpoint = createCheckpoint(created);
    const warmed = advanceRuntime(created, activeLayout, DEFAULT_WARMUP_MINUTES).state;
    const state: RuntimeInternalState = { ...warmed, speed: DEFAULT_SPEED, executionMode: 'RUNNING' };
    localStateRef.current = state;
    localInitialCheckpointRef.current = baseCheckpoint;
    localCommandLogRef.current = [];
    localAccMinRef.current = 0;
    setLiveView(projectRuntimeView(state, activeLayout));
    setReplayView(null);
    setReplaySimMinute(null);
    setPreview(null);
    setStatus('offline-local');
    setError(null);
    startLocalLoop();
  }, [closeStream, startLocalLoop]);

  const sendCommand = useCallback(
    async (command: RuntimeCommand): Promise<RuntimeView | null> => {
      setError(null);
      if (status === 'offline-local') {
        const state = localStateRef.current;
        const activeLayout = layoutRef.current;
        if (!state || !activeLayout) return null;
        const res = dispatchCommand(state, activeLayout, command);
        if (res.status === 'REJECTED') {
          setError(res.reason ?? '命令被拒绝');
          return null;
        }
        localStateRef.current = res.state;
        localCommandLogRef.current.push({ atSimMinute: res.state.simMinute, command });
        const nextView = projectRuntimeView(res.state, activeLayout);
        liveViewRef.current = nextView;
        setLiveView(nextView);
        return nextView;
      }

      const activeView = liveViewRef.current;
      if (!activeView) return null;
      setBusy(true);
      try {
        const res = await sendRuntimeCommand(activeView.ref.runId, command);
        if (res.view) {
          liveViewRef.current = res.view;
          setLiveView(res.view);
          return res.view;
        }
        return liveViewRef.current;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [status],
  );

  const pause = useCallback(async () => {
    const activeView = liveViewRef.current;
    if (!activeView) return null;
    return sendCommand({
      commandId: createCommandId('pause'),
      runId: activeView.ref.runId,
      type: 'PAUSE',
      payload: {},
    });
  }, [sendCommand]);

  const resume = useCallback(async () => {
    const activeView = liveViewRef.current;
    if (!activeView) return null;
    return sendCommand({
      commandId: createCommandId('resume'),
      runId: activeView.ref.runId,
      type: 'RESUME',
      payload: {},
    });
  }, [sendCommand]);

  const step = useCallback(
    async (minutes = 1) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('step'),
        runId: activeView.ref.runId,
        type: 'STEP',
        payload: { minutes: Math.max(1, Math.min(120, Math.round(minutes))) },
      });
    },
    [sendCommand],
  );

  const setSpeed = useCallback(
    async (speed: number) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('speed'),
        runId: activeView.ref.runId,
        type: 'SET_SPEED',
        payload: { speed },
      });
    },
    [sendCommand],
  );

  const setAutoLoop = useCallback(
    async (autoLoop: boolean) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('loop'),
        runId: activeView.ref.runId,
        type: 'SET_AUTO_LOOP',
        payload: { autoLoop },
      });
    },
    [sendCommand],
  );

  const resetRun = useCallback(
    async (options?: { mode?: RuntimeMode; seed?: number; speed?: number; profileId?: string; warmupMinutes?: number }) => {
      const activeLayout = layoutRef.current;
      if (!activeLayout) return;
      setError(null);
      setReplayView(null);
      setReplaySimMinute(null);
      setPreview(null);

      const mode = options?.mode ?? liveView?.config.mode ?? DEFAULT_MODE;
      const seed = options?.seed ?? liveView?.config.seed ?? DEFAULT_SEED;
      const speed = options?.speed ?? liveView?.speed ?? DEFAULT_SPEED;
      const profileId = options?.profileId ?? liveView?.config.profileId ?? DEFAULT_PROFILE_ID;
      const warmupMinutes = options?.warmupMinutes ?? DEFAULT_WARMUP_MINUTES;

      if (status === 'offline-local') {
        const cfg = createRunConfig(activeLayout, {
          mode,
          seed,
          autoLoop: liveView?.config.autoLoop ?? true,
          profileId,
        });
        const created = createRuntimeState(activeLayout, cfg, `offline-${Date.now().toString(36)}`).state;
        const baseCheckpoint = createCheckpoint(created);
        const warmed = warmupMinutes > 0 ? advanceRuntime(created, activeLayout, warmupMinutes).state : created;
        const state: RuntimeInternalState = { ...warmed, speed, executionMode: 'RUNNING' };
        localStateRef.current = state;
        localInitialCheckpointRef.current = baseCheckpoint;
        localCommandLogRef.current = [];
        localAccMinRef.current = 0;
        setLiveView(projectRuntimeView(state, activeLayout));
        startLocalLoop();
        return;
      }

      setBusy(true);
      try {
        const created = await createRuntimeRun({
          layout: activeLayout,
          mode,
          seed,
          speed,
          autoLoop: liveView?.config.autoLoop ?? true,
          startPaused: false,
          profileId,
          warmupMinutes,
        });
        setLiveView(created);
        setStatus('connected');
        connectStream(created.ref.runId);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [connectStream, liveView, startLocalLoop, status],
  );

  const switchDayScenario = useCallback(
    async (scenario: DayScenarioKind) => {
      const targetProfileId = profileIdForDayScenario(scenario);
      await resetRun({
        profileId: targetProfileId,
        mode: scenario === 'holiday' ? 'AUTO_INCIDENTS' : (liveView?.config.mode ?? DEFAULT_MODE),
        warmupMinutes: scenario === 'holiday' ? 170 : DEFAULT_WARMUP_MINUTES,
      });
    },
    [liveView?.config.mode, resetRun],
  );

  const injectIncident = useCallback(
    async (
      incidentType: IncidentType,
      targetId?: string,
      options?: { durationMin?: number; intensity?: number },
    ) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand(
        buildInjectIncidentCommand(activeView.ref.runId, incidentType, {
          targetId,
          durationMin: options?.durationMin,
          intensity: options?.intensity,
        }),
      );
    },
    [sendCommand],
  );

  const endIncident = useCallback(
    async (incidentId: string) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('endinc'),
        runId: activeView.ref.runId,
        type: 'END_INCIDENT',
        payload: { incidentId },
      });
    },
    [sendCommand],
  );

  const restoreFeed = useCallback(
    async (scopeId: string) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('restore'),
        runId: activeView.ref.runId,
        type: 'RESTORE_FEED',
        payload: { scopeId },
      });
    },
    [sendCommand],
  );

  const ackAlert = useCallback(
    async (episodeId: string) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('ack'),
        runId: activeView.ref.runId,
        type: 'ACK_ALERT',
        payload: { episodeId },
      });
    },
    [sendCommand],
  );

  const updateAgentPolicy = useCallback(
    async (patch: Partial<AgentResponsePolicy>) => {
      const activeView = liveViewRef.current;
      if (!activeView) return null;
      return sendCommand({
        commandId: createCommandId('policy'),
        runId: activeView.ref.runId,
        type: 'UPDATE_AGENT_POLICY',
        payload: patch,
      });
    },
    [sendCommand],
  );

  const enterReplay = useCallback(
    async (simMinute: number) => {
      setError(null);
      setPreview(null);
      const target = Math.max(0, Math.round(simMinute));

      if (status === 'offline-local') {
        const cp = localInitialCheckpointRef.current;
        const activeLayout = layoutRef.current;
        if (!cp || !activeLayout) return;
        const replayed = replayToMinute(cp, activeLayout, localCommandLogRef.current, target);
        setReplayView(projectRuntimeView(replayed, activeLayout));
        setReplaySimMinute(target);
        return;
      }

      if (!liveView) return;
      setBusy(true);
      try {
        const view = await fetchRuntimeHistory(liveView.ref.runId, target);
        setReplayView(view);
        setReplaySimMinute(target);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [liveView, status],
  );

  const returnToLive = useCallback(() => {
    setReplayView(null);
    setReplaySimMinute(null);
    setPreview(null);
  }, []);

  const runSimulation = useCallback(
    async (req: RuntimeSimulationRequest): Promise<ScenarioComparison> => {
      if (status === 'offline-local') {
        const state = localStateRef.current;
        const activeLayout = layoutRef.current;
        if (!state || !activeLayout) throw new Error('离线仿真尚未初始化');
        return simulateWhatIf(createCheckpoint(state), activeLayout, req);
      }
      const activeView = liveViewRef.current;
      if (!activeView) throw new Error('实时仿真尚未连接');
      return postRuntimeSimulation(activeView.ref.runId, req);
    },
    [status],
  );

  const startPreview = useCallback((comparison: ScenarioComparison, branchId: string) => {
    setReplayView(null);
    setReplaySimMinute(null);
    setPreview({ comparison, branchId });
  }, []);

  const stopPreview = useCallback(() => {
    setPreview(null);
  }, []);

  const applyOfflineAction = useCallback(
    async (planId: string, intervention: RuntimeIntervention) => {
      const activeView = liveViewRef.current;
      if (status !== 'offline-local' || !activeView) return null;
      return sendCommand({
        commandId: createCommandId('apply'),
        runId: activeView.ref.runId,
        type: 'APPLY_APPROVED_ACTION',
        payload: {
          planId,
          approvedBy: '店长（本地离线）',
          intervention,
        },
      });
    },
    [sendCommand, status],
  );

  const timelineMode: TimelineMode = replayView !== null ? 'replay' : preview !== null ? 'preview' : 'live';
  const displayedView = replayView ?? liveView;
  const active = displayedView !== null && (status === 'connected' || status === 'disconnected' || status === 'offline-local');
  const dayScenario: DayScenarioKind = liveView ? getDayScenarioKind(liveView.config.profileId) : 'normal';

  return useMemo(
    () => ({
      status,
      active,
      isOfflineLocal: status === 'offline-local',
      view: displayedView,
      liveView,
      dayScenario,
      timelineMode,
      replaySimMinute,
      preview,
      error,
      busy,
      enableOfflineLocal,
      reconnect: () => attachOrBootApi(false),
      pause,
      resume,
      step,
      setSpeed,
      setAutoLoop,
      switchDayScenario,
      resetRun,
      injectIncident,
      endIncident,
      restoreFeed,
      ackAlert,
      updateAgentPolicy,
      enterReplay,
      returnToLive,
      runSimulation,
      startPreview,
      stopPreview,
      applyOfflineAction,
    }),
    [
      ackAlert,
      active,
      applyOfflineAction,
      attachOrBootApi,
      busy,
      dayScenario,
      displayedView,
      enableOfflineLocal,
      endIncident,
      enterReplay,
      error,
      injectIncident,
      liveView,
      pause,
      preview,
      replaySimMinute,
      resetRun,
      restoreFeed,
      resume,
      returnToLive,
      runSimulation,
      setAutoLoop,
      setSpeed,
      startPreview,
      status,
      step,
      stopPreview,
      switchDayScenario,
      timelineMode,
      updateAgentPolicy,
    ],
  );
}
