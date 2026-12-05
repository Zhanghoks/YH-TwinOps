import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import {
  Activity,
  Box,
  ChevronRight,
  Cloud,
  CloudRain,
  CloudSun,
  Ruler,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Wrench,
} from 'lucide-react';
import type { SimulatedWeather } from '../../scene/weatherModel';
import type { ComponentSampleId } from '../../scene/componentCatalog';
import type { SameSkuFillRequest } from '../../scene/sameSkuFill';
import { BeautifulButton } from '../beautiful/Button';

export type PilotTrialId = 'F029' | 'F050' | 'F077' | 'F107' | 'F074' | 'F007' | 'F120';

const PILOT_TRIAL_ITEMS: ReadonlyArray<{ id: PilotTrialId; label: string }> = [
  { id: 'F029', label: '果蔬' },
  { id: 'F050', label: '岛柜' },
  { id: 'F077', label: '食品' },
  { id: 'F107', label: '日化' },
  { id: 'F074', label: '风幕柜' },
  { id: 'F007', label: '鲜肉柜' },
  { id: 'F120', label: '收银' },
];

export interface SceneSettingsPopoverProps {
  economy: boolean;
  onEconomyChange: (economy: boolean) => void;
  weather: SimulatedWeather;
  onWeatherChange: (weather: SimulatedWeather) => void;
  rainPaused: boolean;
  onRainPausedChange: (paused: boolean) => void;
  cityPaused: boolean;
  onCityPausedChange: (paused: boolean) => void;
  cloudQuality: 'off' | 'low' | 'high';
  onCloudQualityChange: (quality: 'off' | 'low' | 'high') => void;
  reducedMotion: boolean;
  // 高级检视
  showLayoutReview: boolean;
  onToggleLayoutReview: () => void;
  componentId: ComponentSampleId | undefined;
  onToggleComponentInspect: () => void;
  showPerfStats: boolean;
  onShowPerfStatsChange: (show: boolean) => void;
  // 设施试换
  planning: boolean;
  f032Trial: boolean;
  onToggleF032Trial: () => void;
  onFocusF032: () => void;
  pilotTrials: readonly string[];
  onTogglePilotTrial: (id: PilotTrialId) => void;
  fillRequest: SameSkuFillRequest | undefined;
  onRevertFillRequest: () => void;
  sceneMode: 'detail' | 'shell' | 'white';
}

export function SceneSettingsPopover({
  economy,
  onEconomyChange,
  weather,
  onWeatherChange,
  rainPaused,
  onRainPausedChange,
  cityPaused,
  onCityPausedChange,
  cloudQuality,
  onCloudQualityChange,
  reducedMotion,
  showLayoutReview,
  onToggleLayoutReview,
  componentId,
  onToggleComponentInspect,
  showPerfStats,
  onShowPerfStatsChange,
  planning,
  f032Trial,
  onToggleF032Trial,
  onFocusF032,
  pilotTrials,
  onTogglePilotTrial,
  fillRequest,
  onRevertFillRequest,
  sceneMode,
}: SceneSettingsPopoverProps): React.JSX.Element {
  const activeInspectionCount =
    (showLayoutReview ? 1 : 0) +
    (componentId ? 1 : 0) +
    (showPerfStats ? 1 : 0) +
    (f032Trial ? 1 : 0) +
    pilotTrials.length +
    (fillRequest ? 1 : 0);

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              className="wc-toolbar-btn"
              aria-label="场景设置"
              data-testid="scene-settings-trigger"
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>场景设置</span>
              {activeInspectionCount > 0 && (
                <span className="wc-count-dot" aria-label={`${activeInspectionCount} 项高级设置已启用`}>
                  {activeInspectionCount}
                </span>
              )}
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
          画质、天气、车流、云层及高级检视设置
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        className="wc-popover-content wc-scene-popover"
        data-testid="scene-settings-popover"
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
      >
        <div className="wc-popover-header">
          <PopoverTitle className="wc-popover-title">场景设置</PopoverTitle>
          <PopoverDescription className="wc-popover-desc">
            调整渲染画质、环境效果，或展开高级检视与设施试换。
          </PopoverDescription>
        </div>

        <div className="wc-popover-scroll">
          <section className="wc-section" aria-label="画质与渲染">
            <div className="wc-row-between">
              <span className="wc-section-label">
                <Sparkles size={13} aria-hidden="true" />
                画质模式
              </span>
              <BeautifulButton
                size="xs"
                aria-pressed={!economy}
                onClick={() => onEconomyChange(!economy)}
              >
                {economy ? '画质：节能' : '画质：精细'}
              </BeautifulButton>
            </div>
          </section>

          <section className="wc-section" aria-label="模拟天气">
            <span className="wc-section-label">天气模拟 · 非实时</span>
            <div className="wc-chip-row">
              <BeautifulButton
                size="xs"
                aria-pressed={weather === 'sunny'}
                onClick={() => onWeatherChange('sunny')}
              >
                <Sun size={12} aria-hidden="true" />晴
              </BeautifulButton>
              <BeautifulButton
                size="xs"
                aria-pressed={weather === 'overcast'}
                onClick={() => onWeatherChange('overcast')}
              >
                <CloudSun size={12} aria-hidden="true" />阴
              </BeautifulButton>
              <BeautifulButton
                size="xs"
                aria-pressed={weather === 'rain'}
                onClick={() => onWeatherChange('rain')}
              >
                <CloudRain size={12} aria-hidden="true" />雨
              </BeautifulButton>
              {weather === 'rain' && (
                <BeautifulButton
                  size="xs"
                  aria-pressed={rainPaused}
                  onClick={() => onRainPausedChange(!rainPaused)}
                >
                  {rainPaused ? '恢复雨效' : '暂停雨效'}
                </BeautifulButton>
              )}
            </div>
            {weather === 'rain' && (
              <p className="wc-section-hint">
                {reducedMotion
                  ? '减少动态：静态雨效'
                  : rainPaused
                    ? '雨效已暂停'
                    : '室外雨效 · 约 30fps 刷新'}
              </p>
            )}
          </section>

          <section className="wc-section" aria-label="车流与云层">
            <span className="wc-section-label">
              <Cloud size={13} aria-hidden="true" />
              环境与云层
            </span>
            <div className="wc-row-between">
              <BeautifulButton
                size="xs"
                aria-pressed={cityPaused}
                onClick={() => onCityPausedChange(!cityPaused)}
              >
                {cityPaused ? '启动车流' : '暂停车流'}
              </BeautifulButton>
              <label className="wc-inline-select">
                <span>云层</span>
                <select
                  aria-label="体积云质量"
                  value={cloudQuality}
                  onChange={(e) => onCloudQualityChange(e.target.value as 'off' | 'low' | 'high')}
                >
                  <option value="off">关闭</option>
                  <option value="low">节能体积</option>
                  <option value="high">精细体积</option>
                </select>
              </label>
            </div>
          </section>

          <details
            className="wc-advanced-group"
            open={activeInspectionCount > 0 || undefined}
          >
            <summary className="wc-advanced-summary" data-testid="advanced-inspection-toggle">
              <Wrench size={13} aria-hidden="true" />
              <span>高级检视与设施试换</span>
              <ChevronRight className="wc-advanced-chevron" size={14} aria-hidden="true" />
            </summary>

            <div className="wc-advanced-body">
              <section className="wc-section" aria-label="空间检视工具">
                <span className="wc-section-label">检视与性能</span>
                <div className="wc-chip-row">
                  <BeautifulButton
                    size="xs"
                    aria-expanded={showLayoutReview}
                    aria-pressed={showLayoutReview}
                    onClick={onToggleLayoutReview}
                  >
                    <Ruler size={12} aria-hidden="true" />
                    布局检查
                  </BeautifulButton>
                  <BeautifulButton
                    size="xs"
                    aria-pressed={Boolean(componentId)}
                    onClick={onToggleComponentInspect}
                  >
                    <Box size={12} aria-hidden="true" />
                    {componentId ? '返回门店' : '组件检视'}
                  </BeautifulButton>
                  <BeautifulButton
                    size="xs"
                    aria-pressed={showPerfStats}
                    onClick={() => onShowPerfStatsChange(!showPerfStats)}
                  >
                    <Activity size={12} aria-hidden="true" />
                    性能统计
                  </BeautifulButton>
                </div>
              </section>

              {planning && (
                <section className="wc-section" aria-label="F032局部试换">
                  <span className="wc-section-label">F032 精选区 · 仅此设备组</span>
                  <div className="wc-chip-row">
                    <BeautifulButton
                      size="xs"
                      aria-pressed={f032Trial}
                      onClick={onToggleF032Trial}
                    >
                      {f032Trial ? '回退 F032 原版' : '试换 F032 新架'}
                    </BeautifulButton>
                    <BeautifulButton size="xs" onClick={onFocusF032}>
                      定位 F032
                    </BeautifulButton>
                  </div>
                  <p className="wc-section-hint">
                    {f032Trial && sceneMode === 'detail'
                      ? '试换中：3组定尺双面架 · 高度例外1.60m · 商品独立重挂'
                      : f032Trial
                        ? '试换已开启 · 精细模型可见'
                        : '保持原版 · 可逆试换，不改运营数据'}
                  </p>
                </section>
              )}

              {planning && (
                <section className="wc-section" aria-label="分类局部试换">
                  <span className="wc-section-label">分类试换 · 每点独立回退</span>
                  <div className="wc-chip-row">
                    {PILOT_TRIAL_ITEMS.map(({ id, label }) => {
                      const active = pilotTrials.includes(id);
                      return (
                        <BeautifulButton
                          key={id}
                          size="xs"
                          disabled={id === 'F077' && Boolean(fillRequest)}
                          aria-pressed={active}
                          onClick={() => onTogglePilotTrial(id)}
                        >
                          {active ? '回退' : '试换'} {id} {label}
                        </BeautifulButton>
                      );
                    })}
                  </div>
                  {fillRequest && (
                    <BeautifulButton size="xs" onClick={onRevertFillRequest}>
                      撤回 F077 填充（还原此前试换开关）
                    </BeautifulButton>
                  )}
                  <p className="wc-section-hint">
                    {fillRequest
                      ? 'F077 同款填充临时启用 · 不改变其他点位与库存'
                      : pilotTrials.length > 0
                        ? `${pilotTrials.join(' / ')} 已开启（精细模型可见）· F107为2300mm参数变体；商品为合成模型`
                        : '默认旧版 · 不影响其他点位与经营数据'}
                  </p>
                </section>
              )}
            </div>
          </details>
        </div>
      </PopoverContent>
    </Popover>
  );
}
