/** 审批面板（US-41/42 + v3.2）：店长亲自批准/驳回，展示实时运行态执行状态与 5/15/30 分钟执行后复盘。 */
import { useCallback, useEffect, useState } from 'react';
import type { ApprovalExecutionStatus, RuntimeActionTracker, RuntimeIntervention, RuntimeView } from '@yh/contracts';
import type { ApprovalRecord, ApprovalsClient } from '../api';
import { BeautifulButton } from './beautiful/Button';
import { ReviewHeading, ReviewNotice } from './ReviewTabs';

function fmtTime(iso: string | null): string {
  return iso === null ? '—' : iso.replace('T', ' ').replace('Z', ' UTC');
}

const EXEC_STATUS_LABEL: Record<ApprovalExecutionStatus, { label: string; tone: string }> = {
  NOT_SCHEDULED: { label: '未排程', tone: 'info' },
  SCHEDULED: { label: '已排程', tone: 'info' },
  RUNNING: { label: '执行中', tone: 'warning' },
  COMPLETED: { label: '已生效', tone: 'approved' },
  FAILED: { label: '执行失败', tone: 'critical' },
  EXPIRED: { label: '草案已过期', tone: 'critical' },
  CANCELLED: { label: '已取消', tone: 'stale' },
};

function StatusChip({ status }: { status: ApprovalRecord['status'] }): React.JSX.Element {
  return (
    <span className="yh-review-tag" data-tone={status.toLowerCase()}>
      {status === 'PENDING' ? '待店长决策' : status === 'APPROVED' ? '已批准' : '已驳回'}
    </span>
  );
}

function TrackerReview({ tracker }: { tracker: RuntimeActionTracker }): React.JSX.Element {
  const f5 = tracker.followUpMetrics.after5m;
  const f15 = tracker.followUpMetrics.after15m;
  const f30 = tracker.followUpMetrics.after30m;
  const isCheckout = tracker.intervention.kind === 'OPEN_LANE_WITH_STAFF';
  const fmtMetric = (m: { queueLength: number | null; shelfAvailable: number | null; unmetDemandTotal: number } | undefined) => {
    if (!m) return '等待采集';
    return isCheckout ? `队列 ${m.queueLength ?? 'UNKNOWN'} 人` : `货架 ${m.shelfAvailable ?? 'UNKNOWN'} 件 · 未满足 ${m.unmetDemandTotal}`;
  };
  return (
    <div className="yh-review-task-sheet" style={{ marginTop: 4 }}>
      <strong>执行后自动复盘（模拟内核实测）</strong>
      <dl className="yh-review-kv" style={{ marginTop: 4 }}>
        <dt>批准基线</dt>
        <dd>{fmtMetric(tracker.baselineMetrics)}</dd>
        <dt>+5 模拟分</dt>
        <dd>{fmtMetric(f5)}</dd>
        <dt>+15 模拟分</dt>
        <dd>{fmtMetric(f15)}</dd>
        <dt>+30 模拟分</dt>
        <dd>{fmtMetric(f30)}</dd>
      </dl>
    </div>
  );
}

export function ApprovalsPanel({
  client,
  refreshKey,
  onRecordsChanged,
  runtimeView,
  onApplyOfflineAction,
}: {
  client: ApprovalsClient | null;
  refreshKey: number;
  onRecordsChanged: () => void;
  runtimeView?: RuntimeView | null;
  onApplyOfflineAction?: (planId: string, intervention: RuntimeIntervention) => Promise<void>;
}) {
  const [records, setRecords] = useState<ApprovalRecord[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    if (client === null) return;
    client
      .list()
      .then((list) => setRecords([...list].reverse()))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [client]);

  useEffect(() => {
    refresh();
  }, [refresh, refreshKey, runtimeView?.actionTrackers.length]);

  const act = (fn: () => Promise<unknown>): void => {
    setError(null);
    fn()
      .then(() => {
        refresh();
        onRecordsChanged();
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  if (client === null) {
    return (
      <section className="yh-review" aria-label="审批沙盒">
        <ReviewHeading icon="approvals" title="审批沙盒" description="由店长决定 · 所有操作留痕" />
        <ReviewNotice>审批沙盒连接中……</ReviewNotice>
      </section>
    );
  }

  const trackerByPlanId = new Map((runtimeView?.actionTrackers ?? []).map((t) => [t.planId, t]));

  return (
    <section className="yh-review" aria-label="审批沙盒">
      <ReviewHeading icon="approvals" title="审批沙盒" description="由店长决定 · 批准后回流仿真执行" detail={`${records.length} 条`} />
      {client.mode === 'local' && (
        <ReviewNotice tone="warning">审批沙盒 API 未连接：记录暂存浏览器本地（localStorage）——教学简化，关闭浏览器前请自行导出。</ReviewNotice>
      )}
      {client.mode === 'api' && (
        <ReviewNotice>已连接审批沙盒 API（服务端文件持久化，刷新不丢）。批准运行态方案时将复核 5 模拟分钟有效窗口与在岗资源约束。</ReviewNotice>
      )}
      {records.length === 0 && <ReviewNotice>暂无审批记录。到「方案对比」页运行分叉推演并把方案送店长审批。</ReviewNotice>}
      {records.map((r) => {
        const tracker = trackerByPlanId.get(r.planId);
        const execStatus = tracker?.executionStatus ?? r.executionStatus;
        const execChip = execStatus ? EXEC_STATUS_LABEL[execStatus] : null;
        return (
          <article key={r.planId} className="yh-review-card">
            <div className="yh-review-card-body">
              <div className="yh-review-card-title">
                <h4>{r.scenarioName}</h4>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {r.rolledBackAt === null ? <StatusChip status={r.status} /> : <span className="yh-review-tag">已回滚</span>}
                  {execChip && (
                    <span className="yh-review-tag" data-tone={execChip.tone}>
                      {execChip.label}
                    </span>
                  )}
                </div>
              </div>
              <div className="yh-review-refs">
                <code>{r.planId}</code>
                {r.runId && <code>run:{r.runId}</code>}
              </div>
              <dl className="yh-review-kv">
                <dt>快照 / 种子</dt>
                <dd>
                  {r.snapshotId} / {r.seed}
                </dd>
                <dt>送审</dt>
                <dd>{fmtTime(r.proposedAt)}</dd>
                <dt>决策</dt>
                <dd>
                  {fmtTime(r.decidedAt)}（{r.decidedBy ?? '—'}）{r.rolledBackAt !== null && ' · 曾批准'}
                </dd>
                {r.rolledBackAt !== null && (
                  <>
                    <dt>回滚</dt>
                    <dd>{fmtTime(r.rolledBackAt)}</dd>
                  </>
                )}
                {r.summary['targetType'] === 'STOCK' ||
                (r.summary['targetType'] == null && r.summary['endShelfMean'] != null && r.summary['avgWaitMean'] == null) ? (
                  <>
                    <dt>预演期末货架</dt>
                    <dd>
                      {String(r.summary['endShelfMean'] ?? '—')} 件 · 未满足 {String(r.summary['unmetDemandMean'] ?? '—')}
                    </dd>
                  </>
                ) : (
                  <>
                    <dt>平均排队</dt>
                    <dd>{String(r.summary['avgWaitMean'] ?? '—')} 分钟</dd>
                    <dt>积压人数</dt>
                    <dd>{String(r.summary['maxBacklogMean'] ?? '—')} 人</dd>
                  </>
                )}
                <dt>工时 / 成本</dt>
                <dd>
                  {String(r.summary['extraStaffHours'] ?? '—')} 小时 /{' '}
                  {r.summary['extraCostCny'] == null ? '未核算' : `${String(r.summary['extraCostCny'])} 元`}
                </dd>
              </dl>
              {(r.executionNote || tracker?.note) && (
                <ReviewNotice tone={execStatus === 'FAILED' || execStatus === 'EXPIRED' ? 'danger' : 'success'}>
                  {tracker?.note || r.executionNote}
                </ReviewNotice>
              )}
              {tracker && <TrackerReview tracker={tracker} />}
              {r.taskSheet !== null && !tracker && (
                <div className="yh-review-task-sheet">
                  <strong>{String(r.taskSheet['sheetId'])}</strong>（{String(r.taskSheet['kind'])}）
                  <ul>
                    {(r.taskSheet['steps'] as string[] | undefined)?.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            {(r.status === 'PENDING' || (r.status === 'APPROVED' && r.rolledBackAt === null)) && (
              <footer className="yh-review-card-footer">
                <span>仅作用于教学仿真沙盒</span>
                {r.status === 'PENDING' ? (
                  <>
                    <BeautifulButton
                      type="button"
                      size="sm"
                      variant="secondary"
                      className="yh-review-danger-action"
                      onClick={() => act(() => client.decide(r.planId, 'REJECTED'))}
                    >
                      驳回（店长）
                    </BeautifulButton>
                    <BeautifulButton
                      type="button"
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        act(async () => {
                          await client.decide(r.planId, 'APPROVED');
                          if (client.mode === 'local' && r.intervention && onApplyOfflineAction) {
                            await onApplyOfflineAction(r.planId, r.intervention);
                          }
                        })
                      }
                    >
                      批准（店长）
                    </BeautifulButton>
                  </>
                ) : (
                  <BeautifulButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="yh-review-danger-action"
                    onClick={() => act(() => client.rollback(r.planId))}
                  >
                    回滚本次批准
                  </BeautifulButton>
                )}
              </footer>
            )}
          </article>
        );
      })}
      {error !== null && <ReviewNotice tone="danger">{error}</ReviewNotice>}
    </section>
  );
}
