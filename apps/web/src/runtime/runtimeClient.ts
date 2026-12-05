import type {
  IncidentType,
  RuntimeCommand,
  RuntimeEvent,
  RuntimeIntervention,
  RuntimeMode,
  RuntimeView,
  ScenarioComparison,
  StoreLayout,
} from '@yh/contracts';

export interface RuntimeRunSummary {
  runId: string;
  mode: RuntimeMode;
  executionMode: string;
  dayIndex: number;
  businessDate: string;
  simMinute: number;
  simAt: string;
  revision: number;
  speed: number;
  active: boolean;
}

export interface RuntimeRunsListResponse {
  activeRunId: string | null;
  runs: RuntimeRunSummary[];
}

export interface RuntimeCommandResponse {
  status: 'APPLIED' | 'IDEMPOTENT' | 'REJECTED';
  reason?: string;
  view?: RuntimeView;
}

export interface RuntimeSimulationRequest {
  targetType: 'CHECKOUT' | 'STOCK';
  targetId: string;
  horizonMin?: number;
  seed?: number;
  replications?: number;
  actions: RuntimeIntervention[];
}

export function createCommandId(prefix = 'cmd'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function parseJsonOrThrow<T>(res: Response, context: string): Promise<T> {
  if (!res.ok) {
    let detail = '';
    try {
      const data = (await res.json()) as { error?: string };
      detail = data.error ?? '';
    } catch {
      detail = await res.text().catch(() => '');
    }
    throw new Error(`${context} (${res.status})${detail ? `：${detail}` : ''}`);
  }
  return (await res.json()) as T;
}

export async function listRuntimeRuns(): Promise<RuntimeRunsListResponse | null> {
  try {
    const res = await fetch('/api/runtime/runs', { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<RuntimeRunsListResponse>;
    if (!Array.isArray(data.runs)) return null;
    return {
      activeRunId: typeof data.activeRunId === 'string' ? data.activeRunId : null,
      runs: data.runs,
    };
  } catch {
    return null;
  }
}

export async function createRuntimeRun(input: {
  layout: StoreLayout;
  mode?: RuntimeMode;
  seed?: number;
  speed?: number;
  autoLoop?: boolean;
  startPaused?: boolean;
  startAt?: string;
  profileId?: string;
  warmupMinutes?: number;
}): Promise<RuntimeView> {
  const res = await fetch('/api/runtime/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow<RuntimeView>(res, '创建持续营业仿真失败');
}

export async function fetchRuntimeView(runId: string, focusZone?: string): Promise<RuntimeView> {
  const query = focusZone ? `?focusZone=${encodeURIComponent(focusZone)}` : '';
  const res = await fetch(`/api/runtime/runs/${encodeURIComponent(runId)}${query}`);
  return parseJsonOrThrow<RuntimeView>(res, '获取运行态视图失败');
}

export async function sendRuntimeCommand(runId: string, command: RuntimeCommand): Promise<RuntimeCommandResponse> {
  const res = await fetch(`/api/runtime/runs/${encodeURIComponent(runId)}/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(command),
  });
  return parseJsonOrThrow<RuntimeCommandResponse>(res, '提交运行命令失败');
}

export async function fetchRuntimeEvents(
  runId: string,
  params?: { fromSeq?: number; limit?: number; type?: string; targetId?: string },
): Promise<RuntimeEvent[]> {
  const sp = new URLSearchParams();
  if (params?.fromSeq !== undefined) sp.set('fromSeq', String(params.fromSeq));
  if (params?.limit !== undefined) sp.set('limit', String(params.limit));
  if (params?.type) sp.set('type', params.type);
  if (params?.targetId) sp.set('targetId', params.targetId);
  const qs = sp.toString();
  const res = await fetch(`/api/runtime/runs/${encodeURIComponent(runId)}/events${qs ? `?${qs}` : ''}`);
  const data = await parseJsonOrThrow<{ events: RuntimeEvent[] }>(res, '查询运行事件失败');
  return data.events;
}

export async function fetchRuntimeHistory(runId: string, simMinute: number): Promise<RuntimeView> {
  const res = await fetch(`/api/runtime/runs/${encodeURIComponent(runId)}/history?simMinute=${encodeURIComponent(String(simMinute))}`);
  const data = await parseJsonOrThrow<{ readonly: true; view: RuntimeView }>(res, '历史回放失败');
  return data.view;
}

export async function postRuntimeSimulation(
  runId: string,
  req: RuntimeSimulationRequest,
): Promise<ScenarioComparison> {
  const res = await fetch(`/api/runtime/runs/${encodeURIComponent(runId)}/simulations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(req),
  });
  return parseJsonOrThrow<ScenarioComparison>(res, '分叉推演失败');
}

export function buildInjectIncidentCommand(
  runId: string,
  incidentType: IncidentType,
  options?: { targetId?: string; durationMin?: number; intensity?: number },
): RuntimeCommand {
  return {
    commandId: createCommandId('inc'),
    runId,
    type: 'INJECT_INCIDENT',
    payload: {
      incidentType,
      ...(options?.targetId ? { targetId: options.targetId } : {}),
      ...(options?.durationMin !== undefined ? { durationMin: options.durationMin } : {}),
      ...(options?.intensity !== undefined ? { intensity: options.intensity } : {}),
    },
  };
}
