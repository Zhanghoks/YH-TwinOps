/**
 * 门店助手 API：服务端回答引擎（默认本地规则；配置 YH_AGENT_* 后走 pi-ai）。
 * v3.2 支持两种请求：
 * - mode: 'runtime' → 服务端只读 runId 对应权威快照、受管库存与分叉仿真器，绝不信任浏览器传入的自造信号/库存
 * - legacy → 保留原有 { question, at, layout, signals } 兼容路径
 */
import { createAnswerEngine, createAgentTools, type AgentRuntimeContext, type EngineEnv, type PiAgentAnswer } from '@yh/agent';
import type { AgentAnswer } from '@yh/agent/rules';
import { parseStoreLayout, parseTwinSignal, type StoreLayout, type TwinSignal } from '@yh/contracts';
import { projectTwinState } from '@yh/twin-state';
import type { RuntimeManager } from './runtime/manager';

export type AgentAskResult = AgentAnswer | PiAgentAnswer;

export interface AgentStatus {
  ok: true;
  service: 'yh-agent';
  engine: 'rules-local' | 'pi-llm';
  model: string;
  note: string;
}

export interface AgentAskBody {
  mode?: 'runtime' | 'legacy';
  runId?: string;
  revision?: number;
  selection?: { zoneId?: string; fixtureId?: string; sku?: string };
  question: string;
  at?: string;
  layout?: unknown;
  signals?: unknown[];
}

export type ParsedAskInput =
  | {
      mode: 'runtime';
      runId: string;
      revision?: number;
      question: string;
      selection?: { zoneId?: string; fixtureId?: string; sku?: string };
    }
  | {
      mode: 'legacy';
      question: string;
      at: string;
      layout: StoreLayout;
      signals: TwinSignal[];
    };

function readEngineEnv(env: NodeJS.ProcessEnv = process.env): EngineEnv {
  return {
    YH_AGENT_PROVIDER: env.YH_AGENT_PROVIDER,
    YH_AGENT_MODEL: env.YH_AGENT_MODEL,
    YH_AGENT_API_KEY: env.YH_AGENT_API_KEY,
    YH_AGENT_MAX_TOOL_ITERATIONS: env.YH_AGENT_MAX_TOOL_ITERATIONS,
  };
}

export function getAgentStatus(env: NodeJS.ProcessEnv = process.env): AgentStatus {
  const engineEnv = readEngineEnv(env);
  const configured =
    engineEnv.YH_AGENT_PROVIDER !== undefined &&
    engineEnv.YH_AGENT_PROVIDER.length > 0 &&
    engineEnv.YH_AGENT_MODEL !== undefined &&
    engineEnv.YH_AGENT_MODEL.length > 0;
  if (!configured) {
    return {
      ok: true,
      service: 'yh-agent',
      engine: 'rules-local',
      model: 'yh-rules-local-0.1',
      note: '未配置 YH_AGENT_PROVIDER/MODEL：离线本地规则；配置后由服务端 pi-ai 驱动，凭证不进浏览器',
    };
  }
  return {
    ok: true,
    service: 'yh-agent',
    engine: 'pi-llm',
    model: `${engineEnv.YH_AGENT_PROVIDER}/${engineEnv.YH_AGENT_MODEL}`,
    note: 'pi-ai 已启用（服务端）；LLM 只组织语言与工具调用，数值来自确定性工具',
  };
}

export function parseAskBody(body: unknown): { ok: true; value: ParsedAskInput } | { ok: false; error: string } {
  if (body === null || typeof body !== 'object') return { ok: false, error: '请求体必须是 JSON 对象' };
  const raw = body as Partial<AgentAskBody>;
  if (typeof raw.question !== 'string' || raw.question.trim().length === 0) {
    return { ok: false, error: '缺少 question（非空字符串）' };
  }

  if (raw.mode === 'runtime') {
    if (typeof raw.runId !== 'string' || raw.runId.trim().length === 0) {
      return { ok: false, error: 'runtime 模式必须提供有效的 runId' };
    }
    return {
      ok: true,
      value: {
        mode: 'runtime',
        runId: raw.runId.trim(),
        revision: typeof raw.revision === 'number' ? raw.revision : undefined,
        question: raw.question.trim(),
        selection: raw.selection && typeof raw.selection === 'object' ? raw.selection : undefined,
      },
    };
  }

  if (typeof raw.at !== 'string' || raw.at.length === 0) {
    return { ok: false, error: '缺少 at（情景时刻 ISO）' };
  }
  if (!Array.isArray(raw.signals)) return { ok: false, error: '缺少 signals 数组' };
  try {
    const layout = parseStoreLayout(raw.layout);
    const signals = raw.signals.map((s, i) => {
      try {
        return parseTwinSignal(s);
      } catch (error) {
        throw new Error(`signals[${i}] 无效：${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return { ok: true, value: { mode: 'legacy', question: raw.question.trim(), at: raw.at, layout, signals } };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function askAgent(
  input: ParsedAskInput | { question: string; at: string; layout: StoreLayout; signals: TwinSignal[] },
  env: NodeJS.ProcessEnv = process.env,
  runtimeManager?: RuntimeManager,
): Promise<AgentAskResult> {
  if ('mode' in input && input.mode === 'runtime') {
    if (!runtimeManager) {
      throw new Error('RuntimeManager 未初始化');
    }
    const view = runtimeManager.getView(input.runId);
    if (!view) {
      throw new Error(`未找到运行 ${input.runId}`);
    }
    const runtimeContext: AgentRuntimeContext = {
      view,
      queryEvents: (filter) => runtimeManager.queryEvents(input.runId, filter) ?? [],
      simulate: (req) => {
        const res = runtimeManager.runSimulation(input.runId, req);
        if (!res.ok) throw new Error(res.error);
        return res.comparison;
      },
    };
    const tools = createAgentTools({
      snapshot: view.twinSnapshot,
      signals: view.signals,
      runtimeContext,
    });
    const engine = createAnswerEngine(tools, readEngineEnv(env));
    const augmentedQuestion =
      input.selection?.fixtureId && !input.question.includes(input.selection.fixtureId)
        ? `${input.question}（当前选中设施 ${input.selection.fixtureId}）`
        : input.selection?.zoneId && !input.question.includes(input.selection.zoneId)
          ? `${input.question}（当前选中区域 ${input.selection.zoneId}）`
          : input.question;
    return engine.answer(augmentedQuestion);
  }

  const snapshot = projectTwinState(input.signals, input.layout, input.at);
  const tools = createAgentTools({ snapshot, signals: input.signals });
  const engine = createAnswerEngine(tools, readEngineEnv(env));
  return engine.answer(input.question);
}
