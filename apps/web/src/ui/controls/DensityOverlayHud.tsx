/**
 * 3D 门店孪生视图「分区瞬时密度覆盖层」浮层 HUD 与色阶图例：
 * - 贴靠左下控制栏上方，不遮挡中央 3D 卖场建筑与右侧 Agent 面板
 * - 实时按瞬时密度（人/100m²）与拥堵强度降序展示各分区，使用文字等级 + 连续热力条双重编码
 * - 支持一键折叠为紧凑图例条、展开查看全部分区、点击分区直接定位高亮
 */
import { useState } from 'react';
import { ChevronDown, ChevronUp, Flame, X } from 'lucide-react';
import type { ZoneDensityOverlayModel } from '../../scene/zoneDensityOverlay';

export interface DensityOverlayHudProps {
  model: ZoneDensityOverlayModel;
  selectedZoneId?: string;
  onSelectZone: (zoneId: string) => void;
  onClose: () => void;
}

export function DensityOverlayHud({
  model,
  selectedZoneId,
  onSelectZone,
  onClose,
}: DensityOverlayHudProps): React.JSX.Element | null {
  const [collapsed, setCollapsed] = useState(false);
  const [showAll, setShowAll] = useState(false);

  if (model.zones.length === 0) return null;

  const { summary, legendStops } = model;
  const gradientCss = `linear-gradient(90deg, ${legendStops
    .map((s) => `${s.hex} ${s.pct}%`)
    .join(', ')})`;

  const visibleZones = showAll ? model.zones : model.zones.slice(0, 4);
  const hasMore = model.zones.length > 4;

  return (
    <aside
      className={`wc-density-hud${collapsed ? ' is-collapsed' : ''}`}
      aria-label="分区瞬时密度覆盖层图例与实时榜单"
      data-testid="density-overlay-hud"
      data-congested-count={summary.congestedCount}
      data-collapsed={collapsed ? 'true' : 'false'}
    >
      <div className="wc-density-hud-head">
        <div className="wc-density-hud-title-wrap">
          <Flame size={14} className="wc-density-hud-icon" aria-hidden="true" />
          <strong className="wc-density-hud-title">分区瞬时密度</strong>
          <span className="wc-density-hud-meta">
            {summary.congestedCount > 0 ? (
              <span className="wc-density-meta-alert">拥堵 {summary.congestedCount} 区</span>
            ) : summary.busyCount > 0 ? (
              <span className="wc-density-meta-busy">偏忙 {summary.busyCount} 区</span>
            ) : (
              <span>全店顺畅</span>
            )}
            {summary.avgDensityPer100Sqm !== null && (
              <>
                <span aria-hidden="true"> · </span>
                <span>均 {summary.avgDensityPer100Sqm.toFixed(1)} 人/100m²</span>
              </>
            )}
          </span>
        </div>

        <div className="wc-density-hud-controls">
          <button
            type="button"
            className="wc-density-icon-btn"
            aria-expanded={!collapsed}
            aria-label={collapsed ? '展开分区瞬时密度列表' : '收起分区瞬时密度列表'}
            data-testid="density-hud-collapse"
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="wc-density-icon-btn"
            aria-label="关闭瞬时密度覆盖层"
            data-testid="density-hud-close"
            onClick={onClose}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 连续热力色阶图例条 */}
      <div className="wc-density-legend" aria-label="瞬时密度色阶图例">
        <div
          className="wc-density-gradient-bar"
          style={{ background: gradientCss }}
          aria-hidden="true"
        />
        <div className="wc-density-legend-labels">
          {legendStops.map((stop) => (
            <span key={stop.label}>{stop.label}</span>
          ))}
        </div>
      </div>

      {!collapsed && (
        <>
          <ul className="wc-density-list" aria-label="各分区实时瞬时密度">
            {visibleZones.map((zone) => {
              const isSelected = selectedZoneId === zone.zoneId;
              const barPct =
                zone.tier === 'unknown'
                  ? 0
                  : Math.max(8, Math.min(100, Math.round((zone.heat / 1.2) * 100)));
              return (
                <li key={zone.zoneId}>
                  <button
                    type="button"
                    className={`wc-density-row${isSelected ? ' is-selected' : ''}`}
                    data-tier={zone.tier}
                    data-zone-id={zone.zoneId}
                    aria-pressed={isSelected}
                    aria-label={`${zone.zoneName}，${zone.tierLabel}，瞬时密度 ${zone.densityPer100Sqm !== null ? `${zone.densityPer100Sqm.toFixed(1)} 人每百平方米` : '离线未知'}`}
                    onClick={() => onSelectZone(zone.zoneId)}
                  >
                    <div className="wc-density-row-top">
                      <span className="wc-density-row-name">{zone.zoneName}</span>
                      <span className="wc-density-row-stats">
                        <span className="wc-density-row-tier" style={{ color: zone.textHex }}>
                          {zone.tierLabel}
                        </span>
                        <span aria-hidden="true" className="wc-density-sep">·</span>
                        <span className="wc-density-row-num">
                          {zone.densityPer100Sqm !== null
                            ? `${zone.densityPer100Sqm.toFixed(1)} 人/100m²`
                            : '离线'}
                        </span>
                      </span>
                    </div>
                    <div className="wc-density-row-bar-track" aria-hidden="true">
                      <span
                        className="wc-density-row-bar-fill"
                        style={{
                          width: `${barPct}%`,
                          backgroundColor: zone.fillHex,
                        }}
                      />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="wc-density-hud-foot">
            <span className="wc-density-foot-note">
              预警线 {summary.warnRatioPct}% · {model.isLiveSimulation ? '实时仿真' : '静态情景'}
            </span>
            {hasMore && (
              <button
                type="button"
                className="wc-density-more-btn"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? '仅看前 4 区' : `展开全部 (${model.zones.length})`}
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
