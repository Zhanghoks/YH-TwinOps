import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIcon,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import {
  BarChart3,
  Check,
  ChevronDown,
  CircleOff,
  Layers,
  Package,
  Radio,
  Users,
  Clock,
} from 'lucide-react';
import type { ViewLayer } from '../../state';

export const DATA_LAYER_OPTIONS: ReadonlyArray<{
  value: ViewLayer;
  label: string;
  hint: string;
  liveOnly?: boolean;
}> = [
  { value: 'none', label: '无叠加', hint: '仅展示建筑与陈列' },
  { value: 'queue', label: '排队', hint: '收银通道队列与开台' },
  { value: 'traffic', label: '客流', hint: '分区在场人数与密度' },
  { value: 'stock', label: '库存', hint: '货架与后仓缺货状态', liveOnly: true },
  { value: 'sales', label: '销售强度', hint: '近 15 分销售热度', liveOnly: true },
  { value: 'coverage', label: '数据覆盖', hint: '传感器盲区与过期源' },
];

function renderLayerIcon(value: ViewLayer): React.JSX.Element {
  switch (value) {
    case 'none':
      return <CircleOff size={14} aria-hidden="true" />;
    case 'queue':
      return <Clock size={14} aria-hidden="true" />;
    case 'traffic':
      return <Users size={14} aria-hidden="true" />;
    case 'stock':
      return <Package size={14} aria-hidden="true" />;
    case 'sales':
      return <BarChart3 size={14} aria-hidden="true" />;
    case 'coverage':
      return <Radio size={14} aria-hidden="true" />;
  }
}

export interface DataLayerSelectProps {
  value: ViewLayer;
  isLiveRuntime: boolean;
  disabled?: boolean;
  onChange: (layer: ViewLayer) => void;
}

export function DataLayerSelect({
  value,
  isLiveRuntime,
  disabled = false,
  onChange,
}: DataLayerSelectProps): React.JSX.Element {
  const items = DATA_LAYER_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
    disabled: Boolean(option.liveOnly && !isLiveRuntime),
  }));
  const current = DATA_LAYER_OPTIONS.find((item) => item.value === value) ?? DATA_LAYER_OPTIONS[0];
  const currentLabel = current?.label ?? '无叠加';

  return (
    <Select
      items={items}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === 'string') {
          onChange(next as ViewLayer);
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <SelectTrigger
              className="wc-select-trigger"
              aria-label="数据图层"
              data-testid="data-layer-select"
              data-active-layer={value !== 'none' ? 'true' : undefined}
            >
              <span className="wc-trigger-icon" aria-hidden="true">
                <Layers size={14} />
              </span>
              <span className="wc-trigger-kicker">图层</span>
              <SelectValue className="wc-trigger-value">{currentLabel}</SelectValue>
              <ChevronDown className="wc-trigger-chevron" size={14} aria-hidden="true" />
            </SelectTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
          切换 3D 地面数据叠加层（排队 / 客流 / 库存 / 销售 / 覆盖）
        </TooltipContent>
      </Tooltip>

      <SelectContent className="wc-select-content" side="bottom" align="start" sideOffset={6}>
        {DATA_LAYER_OPTIONS.map((option) => {
          const itemDisabled = Boolean(option.liveOnly && !isLiveRuntime);
          return (
            <SelectItem
              key={option.value}
              value={option.value}
              label={option.label}
              disabled={itemDisabled}
              className="wc-select-item"
            >
              <SelectItemIcon className="wc-item-icon">
                {renderLayerIcon(option.value)}
              </SelectItemIcon>
              <span className="wc-item-copy">
                <span className="wc-item-label">{option.label}</span>
                <span className="wc-item-hint">
                  {itemDisabled ? '需在持续营业仿真中启用' : option.hint}
                </span>
              </span>
              <SelectItemIndicator className="wc-item-check">
                <Check size={14} aria-hidden="true" />
              </SelectItemIndicator>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
