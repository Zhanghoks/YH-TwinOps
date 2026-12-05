import { Check, FlaskConical, LocateFixed, MessageSquare, RotateCw, StopCircle } from 'lucide-react';
import type { AlertEpisode, RuntimeEvent, RuntimeIncidentPublic, RuntimeView } from '@yh/contracts';
import { useWorkbench } from '../state';
import { BeautifulButton } from './beautiful/Button';
import { ReviewNotice } from './ReviewTabs';
import { evaluateAlertWorkflowCandidate } from './alertWorkflow';
import './RuntimeControls.css';

const EPISODE_STATUS_LABELS: Record<AlertEpisode['status'], string> = {
  OPEN: '进行中',
  ACKNOWLEDGED: '已确认',
  RECOVERING: '恢复中',
  RESOLVED: '已恢复',
};

const INCIDENT_TYPE_LABELS: Record<RuntimeIncidentPublic['type'], string> = {
  CHECKOUT_SURGE: '收银高峰冲击',
  SKU_STOCKOUT: '单品货架缺货',
  ZONE_CROWDING: '分区客流拥堵',
  SENSOR_OFFLINE: '传感器离线',
};

function shortTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatEventSummary(ev: RuntimeEvent): string {
  const payload = ev.payload;
  const target =
    typeof payload['zoneId'] === 'string'
      ? payload['zoneId']
      : typeof payload['targetId'] === 'string'
        ? payload['targetId']
        : typeof payload['scopeId'] === 'string'
          ? payload['scopeId']
          : typeof payload['sku'] === 'string'
            ? payload['sku']
            : '';
  const summary = typeof payload['summary'] === 'string' ? payload['summary'] : typeof payload['reason'] === 'string' ? payload['reason'] : '';
  return [target, summary].filter(Boolean).join(' · ') || '运行态事件';
}

export function IncidentTimeline({
  runtimeView,
  onAckAlert,
  onEndIncident,
  onRestoreFeed,
  onAskAbout,
  selectedWorkflowEpisodeId,
  onTriggerRehearsal,
}: {
  runtimeView: RuntimeView;
  onAckAlert?: (episodeId: string) => void;
  onEndIncident?: (incidentId: string) => void;
  onRestoreFeed?: (scopeId: string) => void;
  onAskAbout?: (question: string) => void;
  selectedWorkflowEpisodeId?: string | null;
  onTriggerRehearsal?: (episodeId: string) => void;
}): React.JSX.Element {
  const select = useWorkbench((s) => s.select);
  const activeEpisodes = runtimeView.alertEpisodes.filter((e) => e.status !== 'RESOLVED');
  const resolvedEpisodes = runtimeView.alertEpisodes.filter((e) => e.status === 'RESOLVED').slice(-4).reverse();
  const visibleIncidents = runtimeView.incidents.slice(-8).reverse();
  const offlineFeeds = runtimeView.feedHealth.filter((f) => !f.online);
  const recentEvents = runtimeView.recentEvents.slice(-18).reverse();

  return (
    <div className="timeline-section">
      {offlineFeeds.length > 0 && (
        <ReviewNotice tone="warning">
          当前有 {offlineFeeds.length} 个数据采集源离线（{offlineFeeds.map((f) => f.scopeId).join('、')}），受影响指标标为 UNKNOWN（绝不显示 0）。
          {onRestoreFeed && (
            <div style={{ marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {offlineFeeds.map((f) => (
                <BeautifulButton key={f.scopeId} type="button" size="xs" variant="secondary" onClick={() => onRestoreFeed(f.scopeId)}>
                  <RotateCw size={12} aria-hidden="true" />
                  恢复 {f.scopeId}
                </BeautifulButton>
              ))}
            </div>
          )}
        </ReviewNotice>
      )}

      <h4 className="timeline-subtitle">活跃告警生命周期（{activeEpisodes.length}）</h4>
      {activeEpisodes.length === 0 && <ReviewNotice>当前无活跃告警 Episode（规则阈值内）。</ReviewNotice>}
      {activeEpisodes.map((ep) => {
        const candidate = evaluateAlertWorkflowCandidate(ep, runtimeView);
        const isSelectedForWorkflow = selectedWorkflowEpisodeId === ep.episodeId;
        return (
          <article
            key={ep.episodeId}
            className={`yh-review-card${isSelectedForWorkflow ? ' yh-workflow-card-highlight' : ''}`}
          >
            <div className="yh-review-card-body">
              <div className="yh-review-card-title">
                <h4>{ep.reason}</h4>
                <span className="yh-review-tag" data-tone={ep.severity.toLowerCase()}>
                  {ep.severity} · {EPISODE_STATUS_LABELS[ep.status]}
                </span>
              </div>
              <dl className="yh-review-kv">
                <dt>规则 / 目标</dt>
                <dd>
                  {ep.rule} · {ep.targetId}
                </dd>
                <dt>当前 / 峰值</dt>
                <dd>
                  {ep.currentValue ?? 'UNKNOWN'} / {ep.peakValue ?? '—'}
                </dd>
                <dt>持续时段</dt>
                <dd>
                  {shortTime(ep.firstSeenAt)} – {shortTime(ep.lastSeenAt)}
                </dd>
                <dt>建议处理</dt>
                <dd>{ep.suggestedRole}</dd>
              </dl>
            </div>
            <div className="yh-review-card-footer">
              <BeautifulButton type="button" size="sm" variant="secondary" onClick={() => select({ kind: 'zone', id: ep.zoneId })}>
                <LocateFixed size={13} aria-hidden="true" />
                定位
              </BeautifulButton>
              {ep.status === 'OPEN' && onAckAlert && (
                <BeautifulButton type="button" size="sm" variant="secondary" onClick={() => onAckAlert(ep.episodeId)}>
                  <Check size={13} aria-hidden="true" />
                  确认已读
                </BeautifulButton>
              )}
              {candidate.canRehearse && onTriggerRehearsal && (
                <BeautifulButton
                  type="button"
                  size="sm"
                  variant="accent"
                  onClick={() => onTriggerRehearsal(ep.episodeId)}
                >
                  <FlaskConical size={13} aria-hidden="true" />
                  临时仿真预演
                </BeautifulButton>
              )}
              {onAskAbout && (
                <BeautifulButton
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={() => onAskAbout(`请诊断 ${ep.targetId} 当前的「${ep.reason}」告警，给出证据并比较可选处置方案。`)}
                >
                  <MessageSquare size={13} aria-hidden="true" />
                  问 Agent
                </BeautifulButton>
              )}
            </div>
          </article>
        );
      })}

      {resolvedEpisodes.length > 0 && (
        <>
          <h4 className="timeline-subtitle">近期已恢复告警（{resolvedEpisodes.length}）</h4>
          {resolvedEpisodes.map((ep) => (
            <div key={ep.episodeId} className="timeline-event-item">
              <div className="timeline-event-head">
                <strong>{ep.reason}</strong>
                <span>
                  {shortTime(ep.firstSeenAt)} → {shortTime(ep.resolvedAt)} 已恢复
                </span>
              </div>
              <span className="yh-review-text-muted">
                目标 {ep.targetId} · 峰值 {ep.peakValue ?? '—'}
              </span>
            </div>
          ))}
        </>
      )}

      <h4 className="timeline-subtitle">异常事件（{visibleIncidents.length}）</h4>
      {visibleIncidents.length === 0 ? (
        <ReviewNotice>当前运行尚未发生异常事件，可通过顶部「注入异常」或等待自动异常触发。</ReviewNotice>
      ) : (
        visibleIncidents.map((inc) => (
          <article key={inc.incidentId} className="yh-review-card">
            <div className="yh-review-card-body">
              <div className="yh-review-card-title">
                <h4>
                  {INCIDENT_TYPE_LABELS[inc.type]} · {inc.targetId}
                </h4>
                <span className="yh-review-tag" data-tone={inc.status === 'ACTIVE' ? 'critical' : inc.status === 'RESOLVED' ? 'approved' : 'info'}>
                  {inc.status}
                </span>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--review-muted)' }}>{inc.summary}</p>
              <dl className="yh-review-kv">
                <dt>来源</dt>
                <dd>{inc.source}</dd>
                <dt>开始 / 结束</dt>
                <dd>
                  {shortTime(inc.startedAt)} / {shortTime(inc.effectEndedAt)}
                </dd>
              </dl>
            </div>
            {inc.status === 'ACTIVE' && (
              <div className="yh-review-card-footer">
                {inc.type === 'SENSOR_OFFLINE' && onRestoreFeed ? (
                  <BeautifulButton type="button" size="sm" variant="primary" onClick={() => onRestoreFeed(inc.targetId)}>
                    <RotateCw size={13} aria-hidden="true" />
                    恢复数据源
                  </BeautifulButton>
                ) : (
                  onEndIncident && (
                    <BeautifulButton type="button" size="sm" variant="secondary" onClick={() => onEndIncident(inc.incidentId)}>
                      <StopCircle size={13} aria-hidden="true" />
                      结束冲击
                    </BeautifulButton>
                  )
                )}
              </div>
            )}
          </article>
        ))
      )}

      <h4 className="timeline-subtitle">最近运行事件流（公开可见）</h4>
      <ul className="timeline-event-list" aria-label="运行事件时间线">
        {recentEvents.map((ev) => (
          <li key={ev.eventId} className="timeline-event-item">
            <div className="timeline-event-head">
              <strong>{ev.type}</strong>
              <span>
                #{ev.seq} · {shortTime(ev.at)}
              </span>
            </div>
            <span className="yh-review-text-muted">{formatEventSummary(ev)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
