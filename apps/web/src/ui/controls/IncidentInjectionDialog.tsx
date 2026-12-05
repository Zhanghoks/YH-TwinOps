import { useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/react/dialog';
import type { IncidentType, RuntimeView } from '@yh/contracts';
import {
  AlertTriangle,
  Clock,
  PackageX,
  RadioTower,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import type { LiveRuntimeController } from '../../runtime/useLiveRuntime';
import { BeautifulButton } from '../beautiful/Button';

interface IncidentTypeOption {
  type: IncidentType;
  label: string;
  desc: string;
  defaultDurationMin: number;
  defaultIntensity: number;
  supportsIntensity: boolean;
}

const INCIDENT_TYPE_OPTIONS: ReadonlyArray<IncidentTypeOption> = [
  {
    type: 'CHECKOUT_SURGE',
    label: '收银高峰冲击',
    desc: '在指定收银区抬升到达速率，驱动排队与等待时间上升。',
    defaultDurationMin: 25,
    defaultIntensity: 2.5,
    supportsIntensity: true,
  },
  {
    type: 'SKU_STOCKOUT',
    label: '爆款货架缺货',
    desc: '抬升受跟踪 SKU 消耗速率并延迟常规补货，观察缺货链路。',
    defaultDurationMin: 40,
    defaultIntensity: 3.2,
    supportsIntensity: true,
  },
  {
    type: 'ZONE_CROWDING',
    label: '分区客流拥堵',
    desc: '增加目标分区的访问密度与停留时长，触发在场率告警。',
    defaultDurationMin: 25,
    defaultIntensity: 2.5,
    supportsIntensity: true,
  },
  {
    type: 'SENSOR_OFFLINE',
    label: '传感器离线（盲区）',
    desc: '将指定采集源置为 OFFLINE，相关指标转为 UNKNOWN 盲区。',
    defaultDurationMin: 25,
    defaultIntensity: 1.0,
    supportsIntensity: false,
  },
];

const SEVERITY_OPTIONS = [
  { value: 1.8, label: '轻度', hint: '1.8× 扰动' },
  { value: 2.5, label: '中度', hint: '2.5× 扰动' },
  { value: 3.4, label: '重度', hint: '3.4× 扰动' },
] as const;

const DURATION_OPTIONS = [15, 25, 40, 60] as const;

interface TargetOption {
  id: string;
  label: string;
  meta?: string;
}

function buildTargetOptions(incidentType: IncidentType, view: RuntimeView): TargetOption[] {
  if (incidentType === 'CHECKOUT_SURGE') {
    return view.checkoutStates.map((c) => ({
      id: c.zoneId,
      label: c.name,
      meta: c.feedOnline && c.queueLength !== null
        ? `当前队列 ${c.queueLength} 人 · 开 ${c.openLanes}/${c.totalLanes} 台`
        : '采集源离线',
    }));
  }

  if (incidentType === 'SKU_STOCKOUT') {
    return view.stockReadings.map((s) => ({
      id: s.stockId,
      label: `${s.key.fixtureId ?? s.key.zoneId} · ${s.skuName}`,
      meta: s.shelfAvailable !== null ? `货架 ${s.shelfAvailable} / 后仓 ${s.backroomAvailable ?? 0}` : '库存 UNKNOWN',
    }));
  }

  if (incidentType === 'ZONE_CROWDING') {
    const crowdingZones = view.zoneStates.filter((z) => z.capacityLimit !== null);
    const list = crowdingZones.length > 0 ? crowdingZones : view.zoneStates;
    return list.map((z) => ({
      id: z.zoneId,
      label: z.name,
      meta: z.feedOnline && z.occupancy !== null
        ? `在场 ${z.occupancy}${z.capacityLimit !== null ? `/${z.capacityLimit}` : ''} 人`
        : '采集源离线',
    }));
  }

  const zoneNameById = new Map(view.zoneStates.map((z) => [z.zoneId, z.name]));
  return view.feedHealth.map((f) => ({
    id: f.scopeId,
    label: zoneNameById.get(f.scopeId) ? `${zoneNameById.get(f.scopeId)}（${f.scopeId}）` : f.scopeId,
    meta: `${f.domain} · ${f.online ? '在线' : '已离线'}`,
  }));
}

function renderIncidentIcon(type: IncidentType): React.JSX.Element {
  switch (type) {
    case 'CHECKOUT_SURGE':
      return <Clock size={15} aria-hidden="true" />;
    case 'SKU_STOCKOUT':
      return <PackageX size={15} aria-hidden="true" />;
    case 'ZONE_CROWDING':
      return <Users size={15} aria-hidden="true" />;
    case 'SENSOR_OFFLINE':
      return <RadioTower size={15} aria-hidden="true" />;
  }
}

export interface IncidentInjectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runtime: LiveRuntimeController;
}

export function IncidentInjectionDialog({
  open,
  onOpenChange,
  runtime,
}: IncidentInjectionDialogProps): React.JSX.Element | null {
  const liveView = runtime.liveView;
  const [incidentType, setIncidentType] = useState<IncidentType>('CHECKOUT_SURGE');
  const [targetId, setTargetId] = useState<string>('');
  const [intensity, setIntensity] = useState<number>(2.5);
  const [durationMin, setDurationMin] = useState<number>(25);
  const [submitting, setSubmitting] = useState(false);

  const selectedMeta =
    INCIDENT_TYPE_OPTIONS.find((item) => item.type === incidentType) ?? INCIDENT_TYPE_OPTIONS[0];
  const supportsIntensity = selectedMeta?.supportsIntensity ?? true;

  const targetOptions = useMemo(
    () => (liveView ? buildTargetOptions(incidentType, liveView) : []),
    [incidentType, liveView],
  );

  useEffect(() => {
    const firstOption = targetOptions[0];
    if (!firstOption) {
      setTargetId('');
      return;
    }
    if (!targetOptions.some((option) => option.id === targetId)) {
      setTargetId(firstOption.id);
    }
  }, [targetId, targetOptions]);

  const handleSelectType = (nextType: IncidentType): void => {
    setIncidentType(nextType);
    const meta = INCIDENT_TYPE_OPTIONS.find((item) => item.type === nextType);
    if (meta) {
      setDurationMin(meta.defaultDurationMin);
      setIntensity(meta.defaultIntensity);
    }
  };

  if (!liveView) return null;

  const offlineFeeds = liveView.feedHealth.filter((f) => !f.online);
  const duplicateActive = liveView.incidents.some(
    (inc) =>
      inc.type === incidentType &&
      inc.targetId === targetId &&
      (inc.status === 'ACTIVE' || inc.status === 'SCHEDULED'),
  );

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!targetId || submitting || runtime.status === 'disconnected') return;
    setSubmitting(true);
    try {
      await runtime.injectIncident(incidentType, targetId, {
        durationMin,
        ...(supportsIntensity ? { intensity } : {}),
      });
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className="wc-dialog-backdrop" />
      <DialogContent
        className="wc-dialog-content"
        data-testid="incident-injection-dialog"
      >
        <div className="wc-dialog-header">
          <div className="wc-dialog-title-row">
            <span className="wc-dialog-badge" aria-hidden="true">
              <AlertTriangle size={16} />
            </span>
            <div>
              <DialogTitle className="wc-dialog-title">异常注入</DialogTitle>
              <DialogDescription className="wc-dialog-desc">
                向持续营业仿真内核下发扰动事件（INJECT_INCIDENT），由引擎自然演化排队、库存与告警。
              </DialogDescription>
            </div>
          </div>
          <DialogClose className="wc-icon-close" aria-label="关闭异常注入窗口">
            <X size={16} aria-hidden="true" />
          </DialogClose>
        </div>

        <form className="wc-dialog-form" onSubmit={(e) => void handleSubmit(e)}>
          <fieldset className="wc-field-group">
            <legend className="wc-field-label">异常类型</legend>
            <div className="wc-incident-grid" role="radiogroup" aria-label="异常类型">
              {INCIDENT_TYPE_OPTIONS.map((option) => {
                const checked = incidentType === option.type;
                return (
                  <button
                    key={option.type}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    className="wc-incident-card"
                    data-checked={checked ? 'true' : undefined}
                    onClick={() => handleSelectType(option.type)}
                  >
                    <span className="wc-incident-card-head">
                      {renderIncidentIcon(option.type)}
                      <strong>{option.label}</strong>
                    </span>
                    <span className="wc-incident-card-desc">{option.desc}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="wc-field-group">
            <label className="wc-field-label" htmlFor="incident-target-select">
              影响区域 / 目标对象
            </label>
            <select
              id="incident-target-select"
              className="wc-form-select"
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
            >
              {targetOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                  {option.meta ? `（${option.meta}）` : ''}
                </option>
              ))}
            </select>
            {duplicateActive && (
              <p className="wc-field-warning" role="status">
                当前目标已有进行中或待生效的同类异常，内核将拒绝重复叠加；可更换目标区域。
              </p>
            )}
          </div>

          <div className="wc-form-two-col">
            {supportsIntensity && (
              <div className="wc-field-group">
                <span className="wc-field-label">严重程度（扰动倍率）</span>
                <div className="wc-chip-row" role="radiogroup" aria-label="严重程度">
                  {SEVERITY_OPTIONS.map((option) => {
                    const checked = Math.abs(intensity - option.value) < 0.25;
                    return (
                      <BeautifulButton
                        key={option.label}
                        size="xs"
                        role="radio"
                        aria-checked={checked}
                        aria-pressed={checked}
                        onClick={() => setIntensity(option.value)}
                      >
                        {option.label} · {option.hint}
                      </BeautifulButton>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="wc-field-group">
              <span className="wc-field-label">持续时间</span>
              <div className="wc-chip-row" role="radiogroup" aria-label="持续时间">
                {DURATION_OPTIONS.map((minutes) => {
                  const checked = durationMin === minutes;
                  return (
                    <BeautifulButton
                      key={minutes}
                      size="xs"
                      role="radio"
                      aria-checked={checked}
                      aria-pressed={checked}
                      onClick={() => setDurationMin(minutes)}
                    >
                      {minutes} 分钟
                    </BeautifulButton>
                  );
                })}
              </div>
            </div>
          </div>

          {offlineFeeds.length > 0 && (
            <div className="wc-offline-box">
              <span className="wc-field-label">当前离线数据源（可一键恢复）</span>
              <div className="wc-chip-row">
                {offlineFeeds.map((feed) => (
                  <BeautifulButton
                    key={feed.scopeId}
                    size="xs"
                    disabled={runtime.busy}
                    onClick={() => void runtime.restoreFeed(feed.scopeId)}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    恢复 {feed.scopeId}
                  </BeautifulButton>
                ))}
              </div>
            </div>
          )}

          <p className="wc-kernel-note">
            注：异常将在下一仿真分钟（第 {liveView.dayIndex} 天）排程进入内核，不直接篡改 KPI 或伪造告警。
          </p>

          <div className="wc-dialog-footer">
            <DialogClose className="bu-button" data-size="sm" data-variant="ghost">
              取消
            </DialogClose>
            <BeautifulButton
              type="submit"
              size="sm"
              variant="accent"
              disabled={!targetId || submitting || runtime.busy || runtime.status === 'disconnected' || duplicateActive}
              data-testid="submit-incident-injection"
            >
              {submitting ? '正在提交…' : '确认注入异常'}
            </BeautifulButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
