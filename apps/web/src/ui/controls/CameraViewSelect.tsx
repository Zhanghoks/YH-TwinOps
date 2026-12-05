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
  Building2,
  Camera,
  Check,
  ChevronDown,
  Compass,
  DoorOpen,
  Globe,
  LayoutGrid,
  MapPin,
} from 'lucide-react';
import type { CameraView } from '../../scene/sceneCamera';

export type PrimaryCameraView = 'overview' | 'top' | 'entrance' | 'site' | 'sky' | 'urbanInterior';

export const CAMERA_VIEW_OPTIONS: ReadonlyArray<{
  value: PrimaryCameraView;
  label: string;
  hint: string;
}> = [
  { value: 'overview', label: '全店视角', hint: '斜角鸟瞰全店' },
  { value: 'top', label: '俯视布局', hint: '正交平视动线' },
  { value: 'entrance', label: '入口视角', hint: '主入口人视方向' },
  { value: 'site', label: '场景全景', hint: '建筑与周边道路' },
  { value: 'sky', label: '城市天际线', hint: '远景天际与云层' },
  { value: 'urbanInterior', label: '街区内部', hint: '临街立面视角' },
];

function isPrimaryCameraView(view: CameraView): view is PrimaryCameraView {
  return CAMERA_VIEW_OPTIONS.some((option) => option.value === view);
}

function renderCameraIcon(value: PrimaryCameraView): React.JSX.Element {
  switch (value) {
    case 'overview':
      return <Camera size={14} aria-hidden="true" />;
    case 'top':
      return <LayoutGrid size={14} aria-hidden="true" />;
    case 'entrance':
      return <DoorOpen size={14} aria-hidden="true" />;
    case 'site':
      return <Globe size={14} aria-hidden="true" />;
    case 'sky':
      return <Building2 size={14} aria-hidden="true" />;
    case 'urbanInterior':
      return <Compass size={14} aria-hidden="true" />;
  }
}

export interface CameraViewSelectProps {
  value: CameraView;
  disabled?: boolean;
  onSelect: (view: PrimaryCameraView) => void;
}

const FOCUS_VIEW_LABELS: Partial<Record<CameraView, string>> = {
  coldChain: '特写 · 冷链区',
  backroom: '特写 · 后仓补货线',
  checkout: '特写 · 收银履约区',
};

export function CameraViewSelect({
  value,
  disabled = false,
  onSelect,
}: CameraViewSelectProps): React.JSX.Element {
  const primaryValue: PrimaryCameraView | null = isPrimaryCameraView(value) ? value : null;
  const items = CAMERA_VIEW_OPTIONS.map((option) => ({ value: option.value, label: option.label }));
  const triggerLabel = primaryValue
    ? (CAMERA_VIEW_OPTIONS.find((item) => item.value === primaryValue)?.label ?? '全店视角')
    : (FOCUS_VIEW_LABELS[value] ?? `特写 · ${value.toUpperCase()}`);

  return (
    <Select
      items={items}
      value={primaryValue}
      disabled={disabled}
      placeholder={triggerLabel}
      onValueChange={(next) => {
        if (typeof next === 'string' && isPrimaryCameraView(next as CameraView)) {
          onSelect(next as PrimaryCameraView);
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <SelectTrigger
              className="wc-select-trigger"
              aria-label="相机视角"
              data-testid="camera-view-select"
            >
              <span className="wc-trigger-icon" aria-hidden="true">
                {primaryValue ? renderCameraIcon(primaryValue) : <MapPin size={14} />}
              </span>
              <span className="wc-trigger-kicker">视角</span>
              <SelectValue className="wc-trigger-value">{triggerLabel}</SelectValue>
              <ChevronDown className="wc-trigger-chevron" size={14} aria-hidden="true" />
            </SelectTrigger>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} className="wc-tooltip">
          切换 3D 场景相机视角（不重建画布）
        </TooltipContent>
      </Tooltip>

      <SelectContent className="wc-select-content" side="bottom" align="start" sideOffset={6}>
        {CAMERA_VIEW_OPTIONS.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            label={option.label}
            className="wc-select-item"
            onClick={() => {
              if (primaryValue === option.value) {
                onSelect(option.value);
              }
            }}
          >
            <SelectItemIcon className="wc-item-icon">
              {renderCameraIcon(option.value)}
            </SelectItemIcon>
            <span className="wc-item-copy">
              <span className="wc-item-label">{option.label}</span>
              <span className="wc-item-hint">{option.hint}</span>
            </span>
            <SelectItemIndicator className="wc-item-check">
              <Check size={14} aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
