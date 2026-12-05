import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RUNTIME_MODES, runtimeInterventionSchema } from '@yh/contracts';
import type { RuntimeManager } from './manager';

const createRunBodySchema = z.object({
  layout: z.unknown(),
  mode: z.enum(RUNTIME_MODES).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  speed: z.number().finite().min(1).max(360).optional(),
  autoLoop: z.boolean().optional(),
  startPaused: z.boolean().optional(),
  startAt: z.string().optional(),
  profileId: z.string().min(1).max(64).optional(),
  warmupMinutes: z.number().int().min(0).max(360).optional(),
});

const simulationBodySchema = z.object({
  targetType: z.enum(['CHECKOUT', 'STOCK']),
  targetId: z.string().min(1),
  horizonMin: z.number().int().min(10).max(120).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  replications: z.number().int().min(1).max(10).optional(),
  actions: z.array(runtimeInterventionSchema).min(1).max(3),
});

export function registerRuntimeRoutes(app: FastifyInstance, manager: RuntimeManager): void {
  app.get('/api/runtime/runs', async () => ({
    activeRunId: manager.getActiveRunId(),
    runs: manager.listRuns(),
  }));

  app.post<{ Body: unknown }>('/api/runtime/runs', async (request, reply) => {
    const parsed = createRunBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    try {
      const view = manager.createRun(parsed.data as Parameters<RuntimeManager['createRun']>[0]);
      return reply.status(201).send(view);
    } catch (err) {
      return reply.status(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{ Params: { runId: string }; Querystring: { focusZone?: string } }>('/api/runtime/runs/:runId', async (request, reply) => {
    const view = manager.getView(request.params.runId, request.query.focusZone ?? null);
    if (!view) return reply.status(404).send({ error: `未找到运行 ${request.params.runId}` });
    return view;
  });

  app.post<{ Params: { runId: string }; Body: unknown }>('/api/runtime/runs/:runId/commands', async (request, reply) => {
    const res = manager.dispatch(request.params.runId, request.body);
    if (res.status === 'REJECTED') {
      return reply.status(400).send({ status: 'REJECTED', error: res.reason ?? '命令校验失败' });
    }
    return { status: res.status, reason: res.reason, view: res.view };
  });

  app.get<{ Params: { runId: string } }>('/api/runtime/runs/:runId/stream', async (request, reply) => {
    const initialView = manager.getView(request.params.runId);
    if (!initialView) {
      return reply.status(404).send({ error: `未找到运行 ${request.params.runId}` });
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const writeView = (view: typeof initialView): void => {
      if (raw.writableEnded) return;
      raw.write(`id: ${view.ref.revision}\nevent: runtime\ndata: ${JSON.stringify(view)}\n\n`);
    };

    writeView(initialView);

    const unsubscribe = manager.subscribe(request.params.runId, (view) => {
      writeView(view);
    });
    const keepalive = setInterval(() => {
      if (!raw.writableEnded) {
        raw.write(': keepalive\n\n');
      }
    }, 15_000);

    request.raw.on('close', () => {
      clearInterval(keepalive);
      unsubscribe?.();
    });
  });

  app.get<{ Params: { runId: string }; Querystring: { fromSeq?: string; limit?: string; type?: string; targetId?: string } }>(
    '/api/runtime/runs/:runId/events',
    async (request, reply) => {
      const fromSeq = request.query.fromSeq ? Number.parseInt(request.query.fromSeq, 10) : 0;
      const limit = request.query.limit ? Number.parseInt(request.query.limit, 10) : 50;
      const events = manager.queryEvents(request.params.runId, {
        fromSeq: Number.isNaN(fromSeq) ? 0 : fromSeq,
        limit: Number.isNaN(limit) ? 50 : limit,
        type: request.query.type,
        targetId: request.query.targetId,
      });
      if (!events) return reply.status(404).send({ error: `未找到运行 ${request.params.runId}` });
      return { runId: request.params.runId, events };
    },
  );

  app.get<{ Params: { runId: string }; Querystring: { at?: string; simMinute?: string } }>(
    '/api/runtime/runs/:runId/history',
    async (request, reply) => {
      const simMinute = request.query.simMinute !== undefined ? Number.parseInt(request.query.simMinute, 10) : undefined;
      const res = manager.replayAt(request.params.runId, {
        simMinute: simMinute !== undefined && !Number.isNaN(simMinute) ? simMinute : undefined,
        atIso: request.query.at,
      });
      if (!res.ok) return reply.status(400).send({ error: res.error });
      return { readonly: true, view: res.view };
    },
  );

  app.post<{ Params: { runId: string }; Body: unknown }>('/api/runtime/runs/:runId/simulations', async (request, reply) => {
    const parsed = simulationBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    }
    const res = manager.runSimulation(request.params.runId, parsed.data);
    if (!res.ok) return reply.status(400).send({ error: res.error });
    return reply.status(201).send(res.comparison);
  });

  app.get<{ Params: { runId: string; resultId: string } }>(
    '/api/runtime/runs/:runId/simulations/:resultId',
    async (request, reply) => {
      const sim = manager.getSimulation(request.params.runId, request.params.resultId);
      if (!sim) return reply.status(404).send({ error: `未找到推演结果 ${request.params.resultId}` });
      return sim;
    },
  );
}
