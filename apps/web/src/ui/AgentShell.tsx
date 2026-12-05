/**
 * 右侧门店运营 Agent 工作区壳：支持「Mock 演示」「自由对话」「Agent 演练」三模式切换 + 底部场景上下文状态栏。
 * 告警中心、方案对比与审批沙盒统一收纳至左侧「经营看板」。
 */
import { useEffect, useState } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { FlaskConical, MessageSquare, Presentation } from 'lucide-react';
import type { AgentTools } from '@yh/agent/tools';
import type { RuntimeView, StoreLayout, TwinSignal, TwinSnapshot } from '@yh/contracts';
import type { ApprovalsClient } from '../api';
import type { LiveRuntimeController } from '../runtime/useLiveRuntime';
import { SelectionInfo } from './SelectionInfo';
import { AgentPanel } from './AgentPanel';
import { AgentSimulationPanel, type SceneFocusRequest } from './AgentSimulationPanel';
import { AgentMockDemoPanel } from './AgentMockDemoPanel';

export type AgentView = 'agent' | 'alerts' | 'compare' | 'approvals';
export type AgentWorkspaceMode = 'mock-demo' | 'chat' | 'simulation';

export interface AgentShellProps {
  snapshot: TwinSnapshot;
  tools: AgentTools;
  signals: TwinSignal[];
  layout: StoreLayout;
  at: string;
  client: ApprovalsClient | null;
  runtimeView?: RuntimeView | null;
  runtime?: LiveRuntimeController;
  isOfflineLocal?: boolean;
  queuedQuestion?: { id: number; text: string } | null;
  onConsumeQueuedQuestion?: () => void;
  onAskQuestion?: (question: string) => void;
  onFocusScene?: (focus: SceneFocusRequest) => void;
  onApprovalsChanged?: () => void;
  onReturnLiveRuntime?: () => void;
}

export function AgentShell({
  snapshot,
  tools,
  signals,
  layout,
  at,
  client,
  runtimeView,
  runtime,
  isOfflineLocal,
  queuedQuestion,
  onConsumeQueuedQuestion,
  onAskQuestion,
  onFocusScene,
  onApprovalsChanged,
  onReturnLiveRuntime,
}: AgentShellProps): React.JSX.Element {
  const [mode, setMode] = useState<AgentWorkspaceMode>('mock-demo');

  useEffect(() => {
    if (queuedQuestion) {
      setMode('chat');
    }
  }, [queuedQuestion]);

  const modeCaption =
    mode === 'mock-demo'
      ? '离线合成剧本'
      : mode === 'simulation'
        ? '实况闭环演练'
        : '实时证据问答';

  return (
    <aside className="agent-shell" aria-label="门店运营 Agent 对话框">
      <div className="agent-shell-modebar">
        <SegmentedControl
          className="agent-shell-mode-toggle"
          aria-label="门店助手模式"
          value={mode}
          onValueChange={(value) => {
            if (value === 'mock-demo' || value === 'chat' || value === 'simulation') {
              setMode(value);
            }
          }}
        >
          <SegmentedControlItem value="mock-demo">
            <Presentation size={13} aria-hidden="true" />
            Mock 演示
          </SegmentedControlItem>
          <SegmentedControlItem value="chat">
            <MessageSquare size={13} aria-hidden="true" />
            自由对话
          </SegmentedControlItem>
          <SegmentedControlItem value="simulation">
            <FlaskConical size={13} aria-hidden="true" />
            Agent 演练
          </SegmentedControlItem>
        </SegmentedControl>
        <span className="agent-shell-mode-caption">{modeCaption}</span>
      </div>

      <div className="agent-shell-body">
        <div className="agent-shell-pane" hidden={mode !== 'mock-demo'}>
          <AgentMockDemoPanel
            onFocusScene={onFocusScene}
            onContinueInChat={(question) => {
              setMode('chat');
              onAskQuestion?.(question);
            }}
          />
        </div>

        <div className="agent-shell-pane" hidden={mode !== 'chat'}>
          <AgentPanel
            tools={tools}
            signals={signals}
            layout={layout}
            at={at}
            runtimeView={runtimeView}
            isOfflineLocal={isOfflineLocal}
            queuedQuestion={queuedQuestion}
            onConsumeQueuedQuestion={onConsumeQueuedQuestion}
          />
        </div>

        <div className="agent-shell-pane" hidden={mode !== 'simulation'}>
          <AgentSimulationPanel
            runtimeView={runtimeView ?? null}
            runtime={runtime}
            client={client}
            onFocusScene={onFocusScene}
            onApprovalsChanged={onApprovalsChanged}
            onReturnLiveRuntime={onReturnLiveRuntime}
            onContinueInChat={(question) => {
              setMode('chat');
              onAskQuestion?.(question);
            }}
          />
        </div>
      </div>

      <footer className="statusbar">
        <details className="ba-scene-details">
          <summary>场景与数据 · {snapshot.coverage.totalSignals} 条信号</summary>
          <div className="ba-scene-popover">
            <SelectionInfo snapshot={snapshot} layout={layout} runtimeView={runtimeView} />
            <p>
              合成信号 {snapshot.coverage.syntheticSignals} 条 · {at}
            </p>
            <p>建议与推演，不直接执行门店操作</p>
          </div>
        </details>
        <span title={`快照 ${snapshot.snapshotId}`}>
          审批沙盒：{client === null ? '连接中' : client.mode === 'api' ? 'API 已连接' : '本地降级'}
        </span>
      </footer>
    </aside>
  );
}
