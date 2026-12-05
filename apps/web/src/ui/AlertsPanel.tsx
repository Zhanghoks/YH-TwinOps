/** 告警中心（US-25/26 + v3.2）：红色预警只来自规则与模型指标；运行态展示异常处理工作流、告警 Episode、异常事件与运行事件流。 */
import { useCallback, useState } from 'react';
import { LocateFixed } from 'lucide-react';
import { isDecisionUsable, type RuntimeView, type ScenarioComparison, type TwinSnapshot } from '@yh/contracts';
import type { ApprovalsClient } from '../api';
import type { RuntimeSimulationRequest } from '../runtime/runtimeClient';
import { useWorkbench } from '../state';
import { BeautifulButton } from './beautiful/Button';
import { ReviewHeading, ReviewNotice } from './ReviewTabs';
import { AlertRemediationWorkflow } from './AlertRemediationWorkflow';
import { IncidentTimeline } from './IncidentTimeline';

export function AlertsPanel({
  snapshot,
  runtimeView,
  onAckAlert,
  onEndIncident,
  onRestoreFeed,
  onAskAbout,
  runSimulation,
  client,
  onProposed,
  onStartPreview,
}: {
  snapshot: TwinSnapshot;
  runtimeView?: RuntimeView | null;
  onAckAlert?: (episodeId: string) => void;
  onEndIncident?: (incidentId: string) => void;
  onRestoreFeed?: (scopeId: string) => void;
  onAskAbout?: (question: string) => void;
  runSimulation?: (req: RuntimeSimulationRequest) => Promise<ScenarioComparison>;
  client?: ApprovalsClient | null;
  onProposed?: (planId: string) => void;
  onStartPreview?: (comparison: ScenarioComparison, branchId: string) => void;
}) {
  const select = useWorkbench((s) => s.select);
  const [selectedWorkflowEpisodeId, setSelectedWorkflowEpisodeId] = useState<string | null>(null);
  const [autoTriggerToken, setAutoTriggerToken] = useState(0);

  const handleTriggerRehearsal = useCallback((episodeId: string) => {
    setSelectedWorkflowEpisodeId(episodeId);
    setAutoTriggerToken((n) => n + 1);
  }, []);

  const activeCount = runtimeView
    ? runtimeView.alertEpisodes.filter((e) => e.status !== 'RESOLVED').length
    : snapshot.alerts.length;

  return (
    <section className="yh-review" aria-label="告警中心">
      <ReviewHeading
        icon="alerts"
        title="告警中心"
        description={runtimeView ? '异常处理工作流 · 迟滞规则 Episode · 运行事件流' : '规则触发 · 证据可追溯'}
        detail={runtimeView ? `${activeCount} 条活跃` : `${snapshot.alerts.length} 条`}
      />

      {runtimeView ? (
        <>
          <AlertRemediationWorkflow
            runtimeView={runtimeView}
            runSimulation={runSimulation}
            onAckAlert={onAckAlert}
            client={client}
            onProposed={onProposed}
            onStartPreview={onStartPreview}
            onAskAbout={onAskAbout}
            selectedEpisodeId={selectedWorkflowEpisodeId}
            onSelectEpisode={setSelectedWorkflowEpisodeId}
            autoTriggerToken={autoTriggerToken}
          />
          <IncidentTimeline
            runtimeView={runtimeView}
            onAckAlert={onAckAlert}
            onEndIncident={onEndIncident}
            onRestoreFeed={onRestoreFeed}
            onAskAbout={onAskAbout}
            selectedWorkflowEpisodeId={selectedWorkflowEpisodeId}
            onTriggerRehearsal={runSimulation ? handleTriggerRehearsal : undefined}
          />
        </>
      ) : (
        <>
          {snapshot.alerts.length === 0 && <ReviewNotice>当前无告警（规则阈值内）。</ReviewNotice>}
          {snapshot.alerts.map((a) => {
            const zone = snapshot.zones[a.zoneId];
            const metric = zone?.kpis[a.metric];
            const value = isDecisionUsable(metric) ? metric.value : null;
            const severity = a.severity.toLowerCase();
            return (
              <article key={a.alertId} className="yh-review-card">
                <div className="yh-review-card-body">
                  <div className="yh-review-card-title">
                    <h4>{a.reason}</h4>
                    <span className="yh-review-tag" data-tone={severity}>
                      {a.severity}
                    </span>
                  </div>
                  <dl className="yh-review-kv">
                    <dt>规则</dt>
                    <dd>{a.rule}</dd>
                    <dt>当前值</dt>
                    <dd>{value ?? '不可用于决策'}</dd>
                    <dt>建议处理人</dt>
                    <dd>{a.suggestedRole}</dd>
                    <dt>触发</dt>
                    <dd>
                      <time dateTime={a.raisedAt}>{a.raisedAt.replace('T', ' ').replace('Z', ' UTC')}</time>
                    </dd>
                  </dl>
                  <div className="yh-review-refs">
                    证据 {a.evidenceIds.length === 0 ? '—' : a.evidenceIds.map((id) => <code key={id}>{id}</code>)}
                  </div>
                </div>
                <div className="yh-review-card-footer">
                  <BeautifulButton type="button" size="sm" variant="secondary" onClick={() => select({ kind: 'zone', id: a.zoneId })}>
                    <LocateFixed size={13} aria-hidden="true" />
                    定位分区 {a.zoneId}
                  </BeautifulButton>
                </div>
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}
