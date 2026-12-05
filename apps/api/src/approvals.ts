/**
 * 审批沙盒（教学模拟，PRD §9 / US-41/42 + v3.2 SPEC §12）：
 * Agent 建议只能进沙盒；批准/驳回必须由店长亲自触发；记录持久化到本地 JSON 文件，刷新不丢、可回滚。
 * v3.2 扩展：支持关联 runId / resultId / intervention 与有效窗口，批准后经由 RuntimeManager 以幂等命令进入运行内核。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ApprovalExecutionStatus, RuntimeIntervention } from '@yh/contracts';

export type ApprovalDecision = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface ApprovalRecord {
  planId: string;
  scenarioId: string;
  scenarioName: string;
  snapshotId: string;
  seed: number;
  summary: Record<string, unknown>;
  status: ApprovalDecision;
  proposedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  rolledBackAt: string | null;
  taskSheet: Record<string, unknown> | null;
  // v3.2 运行态关联字段（旧审批记录缺省，保持完全向后兼容）
  runId?: string;
  baselineRevision?: number;
  resultId?: string;
  branchId?: string;
  intervention?: RuntimeIntervention;
  validUntilSimMinute?: number;
  executionStatus?: ApprovalExecutionStatus;
  executionNote?: string;
}

export interface ApprovalInput {
  planId: string;
  scenarioId: string;
  scenarioName: string;
  snapshotId: string;
  seed: number;
  summary: Record<string, unknown>;
  runId?: string;
  baselineRevision?: number;
  resultId?: string;
  branchId?: string;
  intervention?: RuntimeIntervention;
  validUntilSimMinute?: number;
}

export interface ApprovalStore {
  list(): ApprovalRecord[];
  get(planId: string): ApprovalRecord | null;
  propose(input: ApprovalInput): ApprovalRecord;
  decide(
    planId: string,
    decision: 'APPROVED' | 'REJECTED',
    decidedBy: string,
    executionPatch?: { executionStatus?: ApprovalExecutionStatus; executionNote?: string },
  ): ApprovalRecord | null;
  rollback(
    planId: string,
    executionPatch?: { executionStatus?: ApprovalExecutionStatus; executionNote?: string },
  ): ApprovalRecord | null;
}

function taskSheetFor(record: ApprovalRecord): Record<string, unknown> {
  return {
    sheetId: `task-${record.planId}`,
    kind: record.runId ? '模拟执行任务单（已绑定实时运行内核，非真实门店系统）' : '模拟任务单（教学沙盒，不派发真实执行）',
    scenarioName: record.scenarioName,
    snapshotId: record.snapshotId,
    seed: record.seed,
    ...(record.runId ? { runId: record.runId, resultId: record.resultId ?? null } : {}),
    steps: [
      `按方案「${record.scenarioName}」执行模拟调度（收银开台或后仓补货）`,
      '执行后 5 / 15 / 30 模拟分钟回看实际排队/库存指标，对比预演与现实差异',
    ],
    note: '此任务单为课程演示用的模拟文书，不代表真实门店执行指令',
  };
}

export function createApprovalStore(dataDir: string): ApprovalStore {
  const file = join(dataDir, 'approvals.json');
  mkdirSync(dirname(file), { recursive: true });

  const load = (): ApprovalRecord[] => {
    if (!existsSync(file)) return [];
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      return Array.isArray(raw) ? (raw as ApprovalRecord[]) : [];
    } catch {
      return [];
    }
  };

  const save = (records: ApprovalRecord[]): void => {
    writeFileSync(file, `${JSON.stringify(records, null, 2)}\n`);
  };

  return {
    list: () => load(),
    get: (planId) => load().find((r) => r.planId === planId) ?? null,
    propose: (input) => {
      const records = load();
      const existing = records.find((r) => r.planId === input.planId);
      if (existing !== undefined) return existing;
      const record: ApprovalRecord = {
        ...input,
        status: 'PENDING',
        proposedAt: new Date().toISOString(),
        decidedAt: null,
        decidedBy: null,
        rolledBackAt: null,
        taskSheet: null,
        ...(input.runId ? { executionStatus: 'NOT_SCHEDULED' as const } : {}),
      };
      records.push(record);
      save(records);
      return record;
    },
    decide: (planId, decision, decidedBy, executionPatch) => {
      const records = load();
      const record = records.find((r) => r.planId === planId);
      if (record === undefined || record.status !== 'PENDING') return null;
      record.status = decision;
      record.decidedAt = new Date().toISOString();
      record.decidedBy = decidedBy;
      record.taskSheet = decision === 'APPROVED' ? taskSheetFor(record) : null;
      if (executionPatch?.executionStatus !== undefined) record.executionStatus = executionPatch.executionStatus;
      if (executionPatch?.executionNote !== undefined) record.executionNote = executionPatch.executionNote;
      save(records);
      return record;
    },
    rollback: (planId, executionPatch) => {
      const records = load();
      const record = records.find((r) => r.planId === planId);
      if (record === undefined || record.status !== 'APPROVED') return null;
      record.rolledBackAt = new Date().toISOString();
      if (executionPatch?.executionStatus !== undefined) record.executionStatus = executionPatch.executionStatus;
      if (executionPatch?.executionNote !== undefined) record.executionNote = executionPatch.executionNote;
      save(records);
      return record;
    },
  };
}
