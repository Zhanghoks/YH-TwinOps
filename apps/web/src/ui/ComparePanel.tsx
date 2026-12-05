/** 三方案对比工作台（US-39/40 + v3.2 分叉 What-If）：同种子分叉推演 A/B/C，支持收银增开与货架补货，送店长审批绑定可信 resultId。 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  isDecisionUsable,
  METRICS,
  type RuntimeIntervention,
  type RuntimeView,
  type ScenarioBranchResult,
  type ScenarioComparison,
  type StatDistribution,
  type TwinSnapshot,
} from '@yh/contracts';
import { checkoutBaseline, TEACHING_WAGE_CNY_PER_HOUR, type CheckoutScenario, type ScenarioStat } from '@yh/simulation';
import type { AgentTools } from '@yh/agent/tools';
import type { ApprovalsClient } from '../api';
import type { RuntimeSimulationRequest } from '../runtime/runtimeClient';
import { BeautifulButton } from './beautiful/Button';
import { ReviewHeading, ReviewNotice } from './ReviewTabs';

interface ScenarioRow {
  name: string;
  ok: boolean;
  why?: string;
  avgWaitMin?: ScenarioStat;
  p95WaitMin?: ScenarioStat;
  maxBacklog?: ScenarioStat;
  extraStaffHours?: number;
  extraCostCny?: number | null;
  laneChangeCount?: number;
}

interface CompareData {
  snapshotId: string;
  seed: number;
  scenarios: ScenarioRow[];
  note: string;
}

function compareScenariosLegacy(tools: AgentTools, seed: number): CompareData | null {
  const result = tools.compare_scenarios({ seed });
  if (result.status === 'ERROR') return null;
  const data = result.data as {
    snapshotId?: string;
    seed?: number;
    scenarios?: ScenarioRow[];
    note?: string;
  };
  if (data.scenarios === undefined) return null;
  return {
    snapshotId: data.snapshotId ?? '',
    seed: data.seed ?? seed,
    scenarios: data.scenarios,
    note: data.note ?? '',
  };
}

function StatLine({ label, stat, unit }: { label: string; stat?: ScenarioStat | StatDistribution; unit: string }): React.JSX.Element {
  return (
    <div className="yh-review-stat">
      <span>{label}</span>
      <strong>
        {stat === undefined ? (
          '—'
        ) : (
          <>
            {stat.mean} <small>{unit}</small>
          </>
        )}
      </strong>
      {stat !== undefined && (
        <small>
          ±{stat.std} · {stat.min}–{stat.max}
        </small>
      )}
    </div>
  );
}

function defaultActionsForTarget(targetType: 'CHECKOUT' | 'STOCK', targetId: string): RuntimeIntervention[] {
  if (targetType === 'CHECKOUT') {
    return [
      { kind: 'KEEP_CURRENT', label: 'A 保持现状' },
      {
        kind: 'OPEN_LANE_WITH_STAFF',
        label: 'B 调 1 人增开 1 条收银通道（30分钟）',
        checkoutZoneId: targetId,
        extraLanes: 1,
        durationMin: 30,
        staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
      },
      {
        kind: 'OPEN_LANE_WITH_STAFF',
        label: 'C 调 2 人增开 2 条收银通道（30分钟）',
        checkoutZoneId: targetId,
        extraLanes: 2,
        durationMin: 30,
        staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
      },
    ];
  }
  return [
    { kind: 'KEEP_CURRENT', label: 'A 保持现状（等待常规补货）' },
    { kind: 'REPLENISH_SHELF', label: 'B 紧急补货 12 件', stockId: targetId, quantity: 12, expedited: true },
    { kind: 'REPLENISH_SHELF', label: 'C 紧急补货 24 件', stockId: targetId, quantity: 24, expedited: true },
  ];
}

function RuntimeComparePanel({
  runtimeView,
  runSimulation,
  seed,
  client,
  onProposed,
  onStartPreview,
}: {
  runtimeView: RuntimeView;
  runSimulation: (req: RuntimeSimulationRequest) => Promise<ScenarioComparison>;
  seed: number;
  client: ApprovalsClient | null;
  onProposed: (planId: string) => void;
  onStartPreview?: (comparison: ScenarioComparison, branchId: string) => void;
}) {
  const [targetType, setTargetType] = useState<'CHECKOUT' | 'STOCK'>('CHECKOUT');
  const checkoutOptions = runtimeView.checkoutStates;
  const stockOptions = useMemo(() => {
    const rank = { SHELF_OUT_BACKROOM_OK: 0, STORE_OUT: 1, LOW: 2, NORMAL: 3, UNKNOWN: 4 };
    return [...runtimeView.stockReadings].sort((a, b) => rank[a.status] - rank[b.status] || (a.key.fixtureId === 'F077' ? -1 : 1));
  }, [runtimeView.stockReadings]);

  const defaultCheckoutId = useMemo(() => {
    const sorted = [...checkoutOptions].sort((a, b) => (b.queueLength ?? 0) - (a.queueLength ?? 0));
    return sorted[0]?.zoneId ?? 'zone-checkout_n';
  }, [checkoutOptions]);

  const defaultStockId = useMemo(() => {
    const f077Out = stockOptions.find((s) => s.key.fixtureId === 'F077' && (s.status === 'SHELF_OUT_BACKROOM_OK' || s.status === 'LOW'));
    return f077Out?.stockId ?? stockOptions[0]?.stockId ?? '';
  }, [stockOptions]);

  const [selectedCheckoutId, setSelectedCheckoutId] = useState<string | null>(null);
  const [selectedStockId, setSelectedStockId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<ScenarioComparison | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const effectiveCheckoutId = selectedCheckoutId ?? defaultCheckoutId;
  const effectiveStockId = selectedStockId ?? defaultStockId;
  const activeTargetId = targetType === 'CHECKOUT' ? effectiveCheckoutId : effectiveStockId;

  const executeCompare = useCallback(async () => {
    if (!activeTargetId) return;
    setLoading(true);
    setMessage(null);
    try {
      const res = await runSimulation({
        targetType,
        targetId: activeTargetId,
        horizonMin: 30,
        seed,
        replications: 5,
        actions: defaultActionsForTarget(targetType, activeTargetId),
      });
      setComparison(res);
    } catch (err) {
      setMessage({ kind: 'error', text: `分叉推演失败：${err instanceof Error ? err.message : String(err)}` });
    } finally {
      setLoading(false);
    }
  }, [activeTargetId, runSimulation, seed, targetType]);

  useEffect(() => {
    void executeCompare();
  }, [targetType, activeTargetId]);

  const proposeBranch = (branch: ScenarioBranchResult): void => {
    if (!comparison || !branch.ok) return;
    if (client === null) {
      setMessage({ kind: 'error', text: '审批沙盒尚未就绪，请稍候再试。' });
      return;
    }
    const planId = `plan-${comparison.resultId.slice(-8)}-${branch.branchId}`;
    client
      .propose({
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
          avgWaitMean: branch.metrics?.avgWaitMin.mean ?? null,
          p95WaitMean: branch.metrics?.p95WaitMin.mean ?? null,
          maxBacklogMean: branch.metrics?.maxBacklog.mean ?? null,
          unmetDemandMean: branch.metrics?.unmetDemand.mean ?? null,
          endShelfMean: branch.metrics?.endShelfAvailable.mean ?? null,
          extraStaffHours: branch.extraStaffHours,
          extraCostCny: branch.extraCostCny,
          note: '基于当前运行态的分叉仿真摘要（合成）',
        },
      })
      .then(() => {
        setMessage({ kind: 'ok', text: `方案已进入审批沙盒（${planId}），请到「审批」页亲自批准后生效。` });
        onProposed(planId);
      })
      .catch((err: unknown) => {
        setMessage({ kind: 'error', text: `送审失败：${err instanceof Error ? err.message : String(err)}` });
      });
  };

  return (
    <section className="yh-review" aria-label="方案对比">
      <ReviewHeading
        icon="compare"
        title="分叉 What-If 推演"
        description="基于当前运行态分叉对比，不修改实时门店"
        detail={comparison ? `种子 ${comparison.seed}` : '就绪'}
      />

      <div className="compare-controls-row">
        <div style={{ display: 'flex', gap: 6 }}>
          <BeautifulButton
            type="button"
            size="sm"
            variant={targetType === 'CHECKOUT' ? 'primary' : 'secondary'}
            onClick={() => setTargetType('CHECKOUT')}
          >
            收银增开方案
          </BeautifulButton>
          <BeautifulButton
            type="button"
            size="sm"
            variant={targetType === 'STOCK' ? 'primary' : 'secondary'}
            onClick={() => setTargetType('STOCK')}
          >
            货架补货方案
          </BeautifulButton>
          <BeautifulButton type="button" size="sm" variant="quiet" disabled={loading} onClick={() => void executeCompare()}>
            {loading ? '推演中…' : '按当前状态重算'}
          </BeautifulButton>
        </div>

        {targetType === 'CHECKOUT' ? (
          <label>
            目标收银区
            <select aria-label="选择收银区" value={effectiveCheckoutId} onChange={(e) => setSelectedCheckoutId(e.target.value)}>
              {checkoutOptions.map((c) => (
                <option key={c.zoneId} value={c.zoneId}>
                  {c.name.split(' / ')[0]}（排队 {c.queueLength ?? 'UNKNOWN'} 人 · 开台 {c.openLanes}/{c.totalLanes}）
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            目标受管商品（优先展示缺货/低库存）
            <select aria-label="选择补货商品" value={effectiveStockId} onChange={(e) => setSelectedStockId(e.target.value)}>
              {stockOptions.map((s) => (
                <option key={s.stockId} value={s.stockId}>
                  {s.key.fixtureId ? `[${s.key.fixtureId}] ` : `[${s.key.zoneId}] `}
                  {s.skuName}（货架 {s.shelfAvailable ?? 'UNKNOWN'} · 后仓 {s.backroomAvailable ?? 'UNKNOWN'} · {s.status}）
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {comparison && (
        <>
          <ReviewNotice>
            基线 rev #{comparison.baselineRef.revision} · {comparison.horizonMin} 分钟窗口 · {comparison.replications} 次配对重复。{comparison.note}
          </ReviewNotice>
          {comparison.branches.map((branch) => (
            <article key={branch.branchId} className="yh-review-card">
              <div className="yh-review-card-body">
                <div className="yh-review-card-title">
                  <h4>{branch.label}</h4>
                  <span className="yh-review-tag" data-tone={branch.ok ? 'approved' : 'critical'}>
                    {branch.ok ? '模拟可行' : '约束拒绝'}
                  </span>
                </div>
                {branch.ok && branch.metrics ? (
                  <>
                    {targetType === 'CHECKOUT' ? (
                      <div className="yh-review-stats">
                        <StatLine label="平均排队" stat={branch.metrics.avgWaitMin} unit="分" />
                        <StatLine label="最大积压" stat={branch.metrics.maxBacklog} unit="人" />
                        <StatLine label="期末队列" stat={branch.metrics.endBacklog} unit="人" />
                      </div>
                    ) : (
                      <div className="yh-review-stats">
                        <StatLine label="缺货时长" stat={branch.metrics.stockoutMinutes} unit="分" />
                        <StatLine label="未满足需求" stat={branch.metrics.unmetDemand} unit="件" />
                        <StatLine label="期末货架" stat={branch.metrics.endShelfAvailable} unit="件" />
                      </div>
                    )}
                    <dl className="yh-review-kv">
                      <dt>工时 / 成本</dt>
                      <dd>
                        {branch.extraStaffHours} 小时 / {branch.extraCostCny == null ? '未核算' : `${branch.extraCostCny} 元（合成教学时薪）`}
                      </dd>
                      {targetType === 'STOCK' && (
                        <>
                          <dt>期末后仓</dt>
                          <dd>{branch.metrics.endBackroomAvailable.mean} 件</dd>
                        </>
                      )}
                      {branch.metrics.recoveryMin !== null && (
                        <>
                          <dt>预计恢复</dt>
                          <dd>约 {branch.metrics.recoveryMin} 分钟</dd>
                        </>
                      )}
                    </dl>
                  </>
                ) : (
                  <ReviewNotice tone="warning">被约束拒绝：{branch.rejectedReason ?? '不满足门店人员/通道/后仓约束'}</ReviewNotice>
                )}
              </div>
              {branch.ok && branch.intervention.kind !== 'KEEP_CURRENT' && (
                <footer className="yh-review-card-footer">
                  <span>送审后需店长批准才执行</span>
                  {onStartPreview && (
                    <BeautifulButton type="button" variant="secondary" size="sm" onClick={() => onStartPreview(comparison, branch.branchId)}>
                      查看预演
                    </BeautifulButton>
                  )}
                  <BeautifulButton type="button" variant="primary" size="sm" onClick={() => proposeBranch(branch)}>
                    送店长审批
                  </BeautifulButton>
                </footer>
              )}
            </article>
          ))}
        </>
      )}

      {message !== null && <ReviewNotice tone={message.kind === 'ok' ? 'success' : 'danger'}>{message.text}</ReviewNotice>}
    </section>
  );
}

export function ComparePanel({
  tools,
  snapshot,
  seed,
  client,
  onProposed,
  runtimeView,
  runSimulation,
  onStartPreview,
}: {
  tools: AgentTools;
  snapshot: TwinSnapshot;
  seed: number;
  client: ApprovalsClient | null;
  onProposed: (planId: string) => void;
  runtimeView?: RuntimeView | null;
  runSimulation?: (req: RuntimeSimulationRequest) => Promise<ScenarioComparison>;
  onStartPreview?: (comparison: ScenarioComparison, branchId: string) => void;
}) {
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const data = useMemo(() => (runtimeView ? null : compareScenariosLegacy(tools, seed)), [runtimeView, tools, seed]);

  const lanesOpenNow = useMemo(() => {
    const checkoutZone = Object.values(snapshot.zones).find((z) => z.zoneType === 'CHECKOUT');
    const lanes = checkoutZone?.kpis[METRICS.checkoutLanesOpen];
    if (isDecisionUsable(lanes)) return lanes.value;
    const baseline = checkoutBaseline(snapshot);
    return baseline.ok ? baseline.baseline.totalLanes : 4;
  }, [snapshot]);

  if (runtimeView && runSimulation) {
    return (
      <RuntimeComparePanel
        runtimeView={runtimeView}
        runSimulation={runSimulation}
        seed={seed}
        client={client}
        onProposed={onProposed}
        onStartPreview={onStartPreview}
      />
    );
  }

  if (data === null) {
    return (
      <section className="yh-review" aria-label="方案对比">
        <ReviewHeading icon="compare" title="方案对比" description="同一模拟条件下比较收银方案" />
        <ReviewNotice tone="warning">无法构建对比：快照缺少收银仿真基线（到达率/服务率/通道数）。请先补采对应信号。</ReviewNotice>
      </section>
    );
  }

  const proposeC = (): void => {
    const scenario: CheckoutScenario = {
      name: 'C 调 1 人支援收银',
      lanesOpen: lanesOpenNow,
      extraStaff: 1,
      horizonMin: 30,
      staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
    };
    const plan = tools.propose_action_plan({ scenarioId: 'sc-C', scenario, seed: data.seed });
    const planData = plan.data as { planId?: string; planStatus?: string };
    if (planData.planId === undefined) {
      setMessage({ kind: 'error', text: '生成审批草案失败：仿真未通过约束校验。' });
      return;
    }
    if (client === null) {
      setMessage({ kind: 'error', text: '审批沙盒尚未就绪，请稍候再试。' });
      return;
    }
    const row = data.scenarios.find((s) => s.name.startsWith('C'));
    client
      .propose({
        planId: planData.planId,
        scenarioId: 'sc-C',
        scenarioName: scenario.name,
        snapshotId: snapshot.snapshotId,
        seed: data.seed,
        summary: {
          avgWaitMean: row?.avgWaitMin?.mean ?? null,
          p95WaitMean: row?.p95WaitMin?.mean ?? null,
          maxBacklogMean: row?.maxBacklog?.mean ?? null,
          extraStaffHours: row?.extraStaffHours ?? 0,
          extraCostCny: row?.extraCostCny ?? null,
          laneChangeCount: row?.laneChangeCount ?? 0,
          note: '模拟情景摘要，非真实预测',
        },
      })
      .then(() => {
        setMessage({ kind: 'ok', text: `审批草案已进入沙盒（${planData.planId}），请到「审批」页亲自批准或驳回。` });
        onProposed(planData.planId ?? '');
      })
      .catch((err: unknown) => {
        setMessage({ kind: 'error', text: `送审失败：${err instanceof Error ? err.message : String(err)}` });
      });
  };

  return (
    <section className="yh-review" aria-label="方案对比">
      <ReviewHeading icon="compare" title="方案对比" description="同一模拟条件下比较收银方案" detail={`种子 ${data.seed}`} />
      <ReviewNotice>{data.note}</ReviewNotice>
      {data.scenarios.map((s) => (
        <article key={s.name} className="yh-review-card">
          <div className="yh-review-card-body">
            <div className="yh-review-card-title">
              <h4>{s.name}</h4>
              <span className="yh-review-tag" data-tone={s.ok ? 'approved' : 'critical'}>
                {s.ok ? '模拟结果' : '约束拒绝'}
              </span>
            </div>
            {s.ok ? (
              <>
                <div className="yh-review-stats">
                  <StatLine label="平均排队" stat={s.avgWaitMin} unit="分钟" />
                  <StatLine label="P95 排队" stat={s.p95WaitMin} unit="分钟" />
                  <StatLine label="最大积压" stat={s.maxBacklog} unit="人" />
                </div>
                <dl className="yh-review-kv">
                  <dt>调人工时</dt>
                  <dd>{s.extraStaffHours ?? 0} 小时</dd>
                  <dt>成本</dt>
                  <dd>{s.extraCostCny == null ? '未核算（未提供时薪假设）' : `${s.extraCostCny} 元（合成教学时薪）`}</dd>
                  <dt>改动次数</dt>
                  <dd>{s.laneChangeCount ?? 0}</dd>
                </dl>
              </>
            ) : (
              <ReviewNotice tone="warning">被约束拒绝：{s.why}</ReviewNotice>
            )}
          </div>
          {s.ok && s.name.startsWith('C') && (
            <footer className="yh-review-card-footer">
              <span>创建草案，不会自动批准</span>
              <BeautifulButton type="button" variant="primary" size="sm" onClick={proposeC}>
                送店长审批
              </BeautifulButton>
            </footer>
          )}
        </article>
      ))}
      <ReviewNotice>
        假设披露：共享 FIFO 队列 + 指数服务时间（M/M/c 近似）；30 分钟窗口、5 次复制取均值；结果全部为<strong>模拟情景</strong>，不是真实门店预测。
      </ReviewNotice>
      {message !== null && <ReviewNotice tone={message.kind === 'ok' ? 'success' : 'danger'}>{message.text}</ReviewNotice>}
    </section>
  );
}
