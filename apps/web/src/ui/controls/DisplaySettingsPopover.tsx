import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import { Building2, Eye, Pause, Play, Tag, Users } from 'lucide-react';
import type { RoofMode } from '../../scene/buildingEnvelope';
import type { SceneMode } from '../../scene/Scene';
import { BeautifulButton } from '../beautiful/Button';

export interface DisplaySettingsPopoverProps {
  sceneMode: SceneMode;
  shellDisabled: boolean;
  onSceneModeChange: (mode: SceneMode) => void;
  roofMode?: RoofMode;
  onRoofModeChange?: (mode: RoofMode) => void;
  showLabels: boolean;
  onShowLabelsChange: (show: boolean) => void;
  stocked: boolean;
  stockDisabled: boolean;
  onStockedChange: (stocked: boolean) => void;
  showCustomers: boolean;
  onShowCustomersChange: (show: boolean) => void;
  customersPaused: boolean;
  onCustomersPausedChange: (paused: boolean) => void;
  reducedMotion: boolean;
  isLiveRuntime: boolean;
}

export function DisplaySettingsPopover({
  sceneMode,
  shellDisabled,
  onSceneModeChange,
  roofMode = 'cutaway',
  onRoofModeChange,
  showLabels,
  onShowLabelsChange,
  stocked,
  stockDisabled,
  onStockedChange,
  showCustomers,
  onShowCustomersChange,
  customersPaused,
  onCustomersPausedChange,
  reducedMotion,
  isLiveRuntime,
}: DisplaySettingsPopoverProps): React.JSX.Element {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              className="wc-toolbar-btn"
              aria-label="显示设置"
              data-testid="display-settings-trigger"
            >
              <Eye size={14} aria-hidden="true" />
              <span>显示</span>
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
          显示设置：模型表现、分区标注、商品与顾客
        </TooltipContent>
      </Tooltip>

      <PopoverContent
        className="wc-popover-content wc-display-popover"
        data-testid="display-settings-popover"
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
      >
        <div className="wc-popover-header">
          <PopoverTitle className="wc-popover-title">显示设置</PopoverTitle>
          <PopoverDescription className="wc-popover-desc">
            仅调整 3D 视觉呈现，不影响运行内核与业务数据。
          </PopoverDescription>
        </div>

        <section className="wc-section" aria-label="模型表现设置">
          <span className="wc-section-label">模型表现</span>
          <SegmentedControl
            className="wc-segmented"
            aria-label="模型表现"
            value={sceneMode}
            onValueChange={(next) => {
              if (next === 'detail' || next === 'shell' || next === 'white') {
                onSceneModeChange(next);
              }
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem value="detail">精细模型</SegmentedControlItem>
            <SegmentedControlItem value="shell" disabled={shellDisabled}>
              原始外壳
            </SegmentedControlItem>
            <SegmentedControlItem value="white">白膜</SegmentedControlItem>
          </SegmentedControl>
        </section>

        {sceneMode === 'detail' && onRoofModeChange && (
          <section className="wc-section" aria-label="建筑屋顶设置">
            <span className="wc-section-label">
              <Building2 size={13} aria-hidden="true" />
              建筑屋顶
            </span>
            <SegmentedControl
              className="wc-segmented"
              aria-label="建筑屋顶"
              value={roofMode}
              onValueChange={(next) => {
                if (next === 'cutaway' || next === 'closed' || next === 'translucent') {
                  onRoofModeChange(next);
                }
              }}
            >
              <SegmentedControlIndicator />
              <SegmentedControlItem value="cutaway">剖面透视</SegmentedControlItem>
              <SegmentedControlItem value="closed">完整屋顶</SegmentedControlItem>
              <SegmentedControlItem value="translucent">半透屋顶</SegmentedControlItem>
            </SegmentedControl>
          </section>
        )}

        <section className="wc-section" aria-label="分区标注设置">
          <div className="wc-row-between">
            <span className="wc-section-label">
              <Tag size={13} aria-hidden="true" />
              分区标注
            </span>
            <BeautifulButton
              size="xs"
              aria-pressed={showLabels}
              onClick={() => onShowLabelsChange(!showLabels)}
            >
              {showLabels ? '隐藏分区' : '显示分区'}
            </BeautifulButton>
          </div>
        </section>

        <section className="wc-section" aria-label="商品显示设置">
          <span className="wc-section-label">商品显示</span>
          <SegmentedControl
            className="wc-segmented"
            aria-label="货架陈列"
            value={stockDisabled ? 'empty' : stocked ? 'stocked' : 'empty'}
            onValueChange={(next) => {
              if (next === 'stocked' || next === 'empty') {
                onStockedChange(next === 'stocked');
              }
            }}
          >
            <SegmentedControlIndicator />
            <SegmentedControlItem disabled={stockDisabled} value="empty">
              空货架
            </SegmentedControlItem>
            <SegmentedControlItem disabled={stockDisabled} value="stocked">
              填充商品
            </SegmentedControlItem>
          </SegmentedControl>
          <p className="wc-section-hint">
            {stockDisabled
              ? '当前检视样板为空架/冷柜原型，不自动挂载商品。'
              : '商品为陈列装饰模型，不代表真实库存数量。'}
          </p>
        </section>

        {sceneMode === 'detail' && (
          <section className="wc-section" aria-label="合成顾客演示">
            <span className="wc-section-label">
              <Users size={13} aria-hidden="true" />
              顾客显示
            </span>
            <div className="wc-chip-row">
              <BeautifulButton
                size="xs"
                aria-pressed={showCustomers}
                onClick={() => onShowCustomersChange(!showCustomers)}
              >
                {showCustomers ? '隐藏顾客' : '显示顾客'}
              </BeautifulButton>
              <BeautifulButton
                size="xs"
                disabled={!showCustomers || reducedMotion}
                aria-pressed={customersPaused || reducedMotion}
                onClick={() => onCustomersPausedChange(!customersPaused)}
              >
                {customersPaused ? (
                  <>
                    <Play size={11} aria-hidden="true" />
                    继续行走
                  </>
                ) : (
                  <>
                    <Pause size={11} aria-hidden="true" />
                    暂停行走
                  </>
                )}
              </BeautifulButton>
            </div>
            <p className="wc-section-hint">
              {reducedMotion
                ? '减少动态：静态顾客'
                : isLiveRuntime
                  ? '顾客样本来自持续营业内核投影。'
                  : '28 人动作演示 · 不等于经营人数。'}
            </p>
          </section>
        )}
      </PopoverContent>
    </Popover>
  );
}
