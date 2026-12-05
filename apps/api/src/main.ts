/**
 * YH-TwinOps 教学模拟后端：审批沙盒 + 门店助手 + v3.2 持续营业运行内核。
 * 无真实系统写路径；LLM 凭证只存在于服务端进程。
 */
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { join } from 'node:path';
import { askAgent, getAgentStatus, parseAskBody } from './agent';
import { createApprovalStore, type ApprovalRecord } from './approvals';
import { APPROVAL_VALIDITY_WINDOW_MIN, createRuntimeManager, type RuntimeManager } from './runtime/manager';
import { registerRuntimeRoutes } from './runtime/routes';

const DEFAULT_PORT = 8077;

export interface ApiOptions {
  dataDir?: string;
  port?: number;
  env?: NodeJS.ProcessEnv;
  listen?: boolean;
  enableRuntimeScheduler?: boolean;
}

export async function buildApp(
  options: ApiOptions = {},
): Promise<{ app: FastifyInstance; runtimeManager: RuntimeManager; close: () => Promise<void> }> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  const dataDir = options.dataDir ?? join(process.cwd(), 'data');
  const store = createApprovalStore(dataDir);
  const runtimeManager = createRuntimeManager(dataDir, {
    enableScheduler: options.enableRuntimeScheduler ?? process.env.NODE_ENV !== 'test',
  });
  const env = options.env ?? process.env;

  registerRuntimeRoutes(app, runtimeManager);

  app.get('/api/health', async () => ({
    ok: true,
    service: 'yh-approval-sandbox',
    agent: getAgentStatus(env).engine,
    runtimeActiveRunId: runtimeManager.getActiveRunId(),
    note: '教学模拟后端：持续营业运行内核 + 审批沙盒 + 门店助手；不触碰真实业务',
  }));

  app.get('/api/agent/status', async () => getAgentStatus(env));

  app.post<{ Body: unknown }>('/api/agent/ask', async (request, reply) => {
    const parsed = parseAskBody(request.body);
    if (!parsed.ok) return reply.status(400).send({ error: parsed.error });
    try {
      const result = await askAgent(parsed.value, env, runtimeManager);
      return result;
    } catch (error) {
      console.error('门店助手后端失败', error);
      return reply.status(502).send({
        error: '门店助手后端失败',
        note: '详情只在服务端日志。未配置 YH_AGENT_PROVIDER/MODEL 时走本地规则。',
      });
    }
  });

  app.get('/api/approvals', async (): Promise<{ approvals: ApprovalRecord[] }> => {
    const records = store.list();
    // 合并运行态中的最新执行状态与复盘备注
    const enriched = records.map((rec) => {
      if (!rec.runId) return rec;
      const view = runtimeManager.getView(rec.runId);
      const tracker = view?.actionTrackers.find((a) => a.planId === rec.planId);
      if (!tracker) return rec;
      return {
        ...rec,
        executionStatus: tracker.executionStatus,
        executionNote: tracker.note,
      };
    });
    return { approvals: enriched };
  });

  app.post<{ Body: unknown }>('/api/approvals', async (request, reply) => {
    const body = request.body as Partial<import('./approvals').ApprovalInput> | undefined;
    if (body === undefined || typeof body !== 'object') {
      return reply.status(400).send({ error: '请求体必须为 JSON 对象' });
    }

    // v3.2 运行态可信审批草案：服务端只从自己的 simulation resultId + branchId 读取受信任方案，不信任客户端自造 summary
    if (typeof body.runId === 'string' && typeof body.resultId === 'string' && typeof body.branchId === 'string') {
      const sim = runtimeManager.getSimulation(body.runId, body.resultId);
      const liveView = runtimeManager.getView(body.runId);
      if (!sim || !liveView) {
        return reply.status(404).send({ error: `未找到 run=${body.runId} 的可信推演结果 ${body.resultId}` });
      }
      const branch = sim.branches.find((b) => b.branchId === body.branchId);
      if (!branch) {
        return reply.status(400).send({ error: `推演结果中不存在分支 ${body.branchId}` });
      }
      if (!branch.ok) {
        return reply.status(400).send({ error: `该分支已被约束校验拒绝，禁止送审：${branch.rejectedReason ?? '未知原因'}` });
      }
      const currentSimMinute = Math.round((Date.parse(liveView.ref.simAt) - Date.parse(liveView.config.startAt)) / 60_000);
      const planId =
        typeof body.planId === 'string' && body.planId.length > 0
          ? body.planId
          : `plan-${body.runId.slice(-6)}-${sim.resultId.slice(-6)}-${branch.branchId}`;
      const record = store.propose({
        planId,
        scenarioId: branch.branchId,
        scenarioName: branch.label,
        snapshotId: sim.baselineRef.snapshotId,
        seed: sim.seed,
        summary: {
          targetType: sim.targetType,
          targetId: sim.targetId,
          resultId: sim.resultId,
          extraStaffHours: branch.extraStaffHours,
          extraCostCny: branch.extraCostCny,
          ...(sim.targetType === 'CHECKOUT'
            ? {
                avgWaitMean: branch.metrics?.avgWaitMin.mean ?? null,
                maxBacklogMean: branch.metrics?.maxBacklog.mean ?? null,
              }
            : {
                stockoutMinutesMean: branch.metrics?.stockoutMinutes.mean ?? null,
                unmetDemandMean: branch.metrics?.unmetDemand.mean ?? null,
                endShelfMean: branch.metrics?.endShelfAvailable.mean ?? null,
              }),
        },
        runId: body.runId,
        baselineRevision: sim.baselineRef.revision,
        resultId: sim.resultId,
        branchId: branch.branchId,
        intervention: branch.intervention,
        validUntilSimMinute: currentSimMinute + APPROVAL_VALIDITY_WINDOW_MIN,
      });
      return reply.status(201).send(record);
    }

    // Legacy 审批提交路径（保持完全兼容）
    if (
      typeof body.planId !== 'string' ||
      typeof body.scenarioId !== 'string' ||
      typeof body.scenarioName !== 'string' ||
      typeof body.snapshotId !== 'string' ||
      typeof body.seed !== 'number' ||
      body.summary === undefined ||
      typeof body.summary !== 'object'
    ) {
      return reply.status(400).send({ error: '缺少必要字段：planId/scenarioId/scenarioName/snapshotId/seed/summary' });
    }
    const record = store.propose({
      planId: body.planId,
      scenarioId: body.scenarioId,
      scenarioName: body.scenarioName,
      snapshotId: body.snapshotId,
      seed: body.seed,
      summary: body.summary as Record<string, unknown>,
    });
    return reply.status(201).send(record);
  });

  app.post<{ Params: { planId: string }; Body: { decision?: string; decidedBy?: string } }>('/api/approvals/:planId/decision', async (request, reply) => {
    const { decision, decidedBy } = request.body ?? {};
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      return reply.status(400).send({ error: "decision 必须是 'APPROVED' 或 'REJECTED'" });
    }
    const actor = typeof decidedBy === 'string' && decidedBy.length > 0 ? decidedBy : 'store-manager';
    const existing = store.get(request.params.planId);
    if (existing === null || existing.status !== 'PENDING') {
      return reply.status(409).send({ error: '记录不存在或已决策（审批必须由店长亲自触发一次）' });
    }

    if (existing.runId && existing.intervention && decision === 'APPROVED') {
      const applied = runtimeManager.applyApprovedPlan({
        runId: existing.runId,
        planId: existing.planId,
        resultId: existing.resultId,
        approvedBy: actor,
        intervention: existing.intervention,
        validUntilSimMinute: existing.validUntilSimMinute,
      });
      if (!applied.ok) {
        return reply.status(applied.statusCode).send({ error: applied.error });
      }
      const tracker = applied.view.actionTrackers.find((a) => a.planId === existing.planId);
      const record = store.decide(request.params.planId, decision, actor, {
        executionStatus: tracker?.executionStatus ?? 'SCHEDULED',
        executionNote: tracker?.note ?? '已提交运行内核执行',
      });
      return record;
    }

    const record = store.decide(
      request.params.planId,
      decision,
      actor,
      existing.runId ? { executionStatus: 'CANCELLED', executionNote: '店长已驳回' } : undefined,
    );
    if (record === null) return reply.status(409).send({ error: '记录不存在或已决策（审批必须由店长亲自触发一次）' });
    return record;
  });

  app.post<{ Params: { planId: string } }>('/api/approvals/:planId/rollback', async (request, reply) => {
    const existing = store.get(request.params.planId);
    if (existing === null || existing.status !== 'APPROVED') {
      return reply.status(409).send({ error: '记录不存在或未批准（只有已批准的记录可回滚）' });
    }
    if (existing.runId) {
      const cancelled = runtimeManager.cancelApprovedPlan(existing.runId, existing.planId, '店长回滚/取消未完成任务');
      if (!cancelled.ok) {
        return reply.status(cancelled.statusCode).send({ error: cancelled.error });
      }
      const record = store.rollback(request.params.planId, {
        executionStatus: 'CANCELLED',
        executionNote: '已向运行内核发出取消指令（不撤销已成交历史）',
      });
      return record;
    }
    const record = store.rollback(request.params.planId);
    if (record === null) return reply.status(409).send({ error: '记录不存在或未批准（只有已批准的记录可回滚）' });
    return record;
  });

  if (options.listen !== false) {
    const port = options.port ?? DEFAULT_PORT;
    await app.listen({ port, host: '127.0.0.1' });
  } else {
    await app.ready();
  }
  return {
    app,
    runtimeManager,
    close: async () => {
      runtimeManager.stop();
      await app.close();
    },
  };
}

if (process.env.NODE_ENV !== 'test' && import.meta.url === `file://${process.argv[1] ?? ''}`) {
  const status = getAgentStatus();
  await buildApp();
  console.log(`教学 API 已启动：http://127.0.0.1:${DEFAULT_PORT}（持续营业内核 + 审批沙盒 + 门店助手）`);
  console.log(`门店助手引擎：${status.engine} · ${status.model}`);
}
