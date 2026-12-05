import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RuntimeCommand, RuntimeEvent, ScenarioComparison, StoreLayout } from '@yh/contracts';
import type { RuntimeCheckpoint } from '@yh/operating-runtime';

/**
 * YH-TwinOps v3.2 Run-scoped 本地持久化仓库。
 * - 按校验后的 runId 隔离目录（拒绝路径穿越）
 * - Append-only JSONL 事件与命令日志（尾部损坏行隔离，不静默清空）
 * - 原子临时文件 + rename 写入 checkpoint 与 simulation 结果
 */

const SAFE_RUN_ID = /^[a-zA-Z0-9_-]{4,64}$/;

export function assertSafeRunId(runId: string): string {
  if (!SAFE_RUN_ID.test(runId)) {
    throw new Error(`非法 runId：${runId}`);
  }
  return runId;
}

export interface RecordedCommand {
  atSimMinute: number;
  command: RuntimeCommand;
}

export interface RuntimeRepository {
  listRuns(): string[];
  saveRunLayout(runId: string, layout: StoreLayout): void;
  loadRunLayout(runId: string): StoreLayout | null;
  saveCheckpoint(runId: string, checkpoint: RuntimeCheckpoint, archivePeriodic?: boolean): void;
  loadLatestCheckpoint(runId: string): RuntimeCheckpoint | null;
  loadCheckpointAtOrBefore(runId: string, targetSimMinute: number): RuntimeCheckpoint | null;
  appendEvents(runId: string, events: readonly RuntimeEvent[]): void;
  loadEvents(runId: string, options?: { fromSeq?: number; limit?: number; publicOnly?: boolean }): RuntimeEvent[];
  appendCommand(runId: string, entry: RecordedCommand): void;
  loadCommands(runId: string): RecordedCommand[];
  saveSimulation(runId: string, comparison: ScenarioComparison): void;
  loadSimulation(runId: string, resultId: string): ScenarioComparison | null;
}

function writeAtomicJson(targetPath: string, data: unknown): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data)}\n`, 'utf8');
  renameSync(tmpPath, targetPath);
}

function readJsonlSafe<T>(filePath: string): { items: T[]; quarantinedLines: number } {
  if (!existsSync(filePath)) return { items: [], quarantinedLines: 0 };
  const raw = readFileSync(filePath, 'utf8');
  const lines = raw.split('\n');
  const items: T[] = [];
  let quarantinedLines = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]?.trim() ?? '';
    if (line.length === 0) continue;
    try {
      items.push(JSON.parse(line) as T);
    } catch {
      quarantinedLines += 1;
      // 仅隔离损坏行，保留所有完整已提交记录
    }
  }
  return { items, quarantinedLines };
}

export function createRuntimeRepository(dataDir: string): RuntimeRepository {
  const rootDir = join(dataDir, 'runtime');
  mkdirSync(rootDir, { recursive: true });

  const runDir = (runId: string): string => join(rootDir, assertSafeRunId(runId));

  return {
    listRuns: () => {
      if (!existsSync(rootDir)) return [];
      return readdirSync(rootDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && SAFE_RUN_ID.test(d.name))
        .map((d) => d.name)
        .sort();
    },

    saveRunLayout: (runId, layout) => {
      writeAtomicJson(join(runDir(runId), 'layout.json'), layout);
    },

    loadRunLayout: (runId) => {
      const p = join(runDir(runId), 'layout.json');
      if (!existsSync(p)) return null;
      return JSON.parse(readFileSync(p, 'utf8')) as StoreLayout;
    },

    saveCheckpoint: (runId, checkpoint, archivePeriodic = false) => {
      const dir = runDir(runId);
      writeAtomicJson(join(dir, 'checkpoint.json'), checkpoint);
      if (archivePeriodic) {
        const cpDir = join(dir, 'checkpoints');
        const cpName = `cp-${String(checkpoint.savedAtSimMinute).padStart(7, '0')}.json`;
        writeAtomicJson(join(cpDir, cpName), checkpoint);
      }
    },

    loadLatestCheckpoint: (runId) => {
      const p = join(runDir(runId), 'checkpoint.json');
      if (!existsSync(p)) return null;
      return JSON.parse(readFileSync(p, 'utf8')) as RuntimeCheckpoint;
    },

    loadCheckpointAtOrBefore: (runId, targetSimMinute) => {
      const cpDir = join(runDir(runId), 'checkpoints');
      if (!existsSync(cpDir)) {
        const latest = join(runDir(runId), 'checkpoint.json');
        if (!existsSync(latest)) return null;
        const cp = JSON.parse(readFileSync(latest, 'utf8')) as RuntimeCheckpoint;
        return cp.savedAtSimMinute <= targetSimMinute ? cp : null;
      }
      const files = readdirSync(cpDir)
        .filter((f) => f.startsWith('cp-') && f.endsWith('.json'))
        .sort();
      let bestFile: string | null = null;
      for (const f of files) {
        const minStr = f.slice(3, -5);
        const minVal = Number.parseInt(minStr, 10);
        if (!Number.isNaN(minVal) && minVal <= targetSimMinute) {
          bestFile = f;
        }
      }
      if (!bestFile) return null;
      return JSON.parse(readFileSync(join(cpDir, bestFile), 'utf8')) as RuntimeCheckpoint;
    },

    appendEvents: (runId, events) => {
      if (events.length === 0) return;
      const p = join(runDir(runId), 'events.jsonl');
      mkdirSync(dirname(p), { recursive: true });
      const chunk = `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;
      appendFileSync(p, chunk, 'utf8');
    },

    loadEvents: (runId, options = {}) => {
      const p = join(runDir(runId), 'events.jsonl');
      const { items } = readJsonlSafe<RuntimeEvent>(p);
      const fromSeq = options.fromSeq ?? 0;
      const publicOnly = options.publicOnly ?? true;
      const filtered = items.filter((e) => e.seq > fromSeq && (!publicOnly || e.publicVisible));
      const limit = options.limit ?? 100;
      return filtered.slice(-Math.max(1, Math.min(500, limit)));
    },

    appendCommand: (runId, entry) => {
      const p = join(runDir(runId), 'commands.jsonl');
      mkdirSync(dirname(p), { recursive: true });
      appendFileSync(p, `${JSON.stringify(entry)}\n`, 'utf8');
    },

    loadCommands: (runId) => {
      const p = join(runDir(runId), 'commands.jsonl');
      return readJsonlSafe<RecordedCommand>(p).items;
    },

    saveSimulation: (runId, comparison) => {
      const p = join(runDir(runId), 'simulations.json');
      let map: Record<string, ScenarioComparison> = {};
      if (existsSync(p)) {
        try {
          map = JSON.parse(readFileSync(p, 'utf8')) as Record<string, ScenarioComparison>;
        } catch {
          map = {};
        }
      }
      map[comparison.resultId] = comparison;
      // 保留最近 40 次可信推演结果
      const keys = Object.keys(map);
      if (keys.length > 40) {
        for (const oldKey of keys.slice(0, keys.length - 40)) {
          delete map[oldKey];
        }
      }
      writeAtomicJson(p, map);
    },

    loadSimulation: (runId, resultId) => {
      const p = join(runDir(runId), 'simulations.json');
      if (!existsSync(p)) return null;
      try {
        const map = JSON.parse(readFileSync(p, 'utf8')) as Record<string, ScenarioComparison>;
        return map[resultId] ?? null;
      } catch {
        return null;
      }
    },
  };
}
