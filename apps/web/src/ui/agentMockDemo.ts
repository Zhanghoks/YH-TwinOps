/**
 * 门店运营 Agent Mock 演示剧本与纯函数状态机。
 * 约束：
 * - 所有数据均为确定性合成教学/演示数据（synthetic: true），不改写实时后端或本地运行态；
 * - 无 LLM Key / 断网环境下 100% 离线可运行；
 * - 每一步均携带 3D 孪生镜头与图层联动配置（cameraView / layer / selection），严格复用单 Canvas。
 */
import type { CameraView } from '../scene/sceneCamera';
import type { Selection, ViewLayer } from '../state';

export type MockDemoScenarioId =
  | 'checkout-surge-mock'
  | 'stockout-replenish-mock'
  | 'sensor-blindspot-mock'
  | 'density-relief-mock';

export type MockDemoStage = 1 | 2 | 3 | 4 | 5;
export type MockDemoPlaybackMode = 'auto' | 'manual';
export type MockDemoSpeed = 1 | 2;
export type MockDemoDecision = 'APPROVED' | 'REJECTED';

export interface MockSceneFocus {
  cameraView: CameraView;
  layer: ViewLayer;
  selection: Selection;
  focusLabel: string;
}

export interface MockMetricShift {
  key: string;
  label: string;
  beforeText: string;
  afterText: string;
  tone: 'neutral' | 'warn' | 'danger' | 'ok';
}

export interface MockToolCallStep {
  id: string;
  toolName: string;
  purpose: string;
  latencyMs: number;
  argsJson: string;
  resultSummary: string;
  signalTag: string;
}

export interface MockEvidenceItem {
  id: string;
  signalId: string;
  sourceLabel: string;
  metricLabel: string;
  valueText: string;
  observedAt: string;
  synthetic: true;
}

export interface MockBranchMetricRow {
  label: string;
  baselineText: string;
  optionText: string;
  deltaText: string;
  trend: 'better' | 'worse' | 'flat';
}

export interface MockWhatIfBranch {
  branchId: string;
  label: string;
  shortLabel: string;
  recommended: boolean;
  verdictLabel: string;
  extraCostText: string;
  summary: string;
  rows: readonly MockBranchMetricRow[];
  executionOutcome: {
    actionLabel: string;
    auditId: string;
    completedClock: string;
    summary: string;
    diffs: readonly MockMetricShift[];
  };
}

export interface MockGuardrailNotice {
  title: string;
  reason: string;
  blockedActionLabel: string;
}

export interface MockDemoScenario {
  id: MockDemoScenarioId;
  code: string;
  title: string;
  category: string;
  subtitle: string;
  durationLabel: string;
  syntheticDisclosure: string;
  sceneFocus: MockSceneFocus;
  stage1Incident: {
    clockRange: string;
    headline: string;
    summary: string;
    severity: 'HIGH' | 'CRITICAL' | 'GUARDRAIL';
    alertCode: string;
    alertReason: string;
    metrics: readonly MockMetricShift[];
  };
  stage2Question: {
    clock: string;
    managerRole: string;
    defaultQuestion: string;
    alternateQuestions: readonly string[];
  };
  stage3Diagnose: {
    clock: string;
    thoughtSummary: string;
    toolCalls: readonly MockToolCallStep[];
    answerParagraphs: readonly string[];
    cannotJudge: readonly string[];
    evidence: readonly MockEvidenceItem[];
  };
  stage4Plan: {
    horizonMin: number;
    replications: number;
    planFocus?: MockSceneFocus;
    guardrailBlocked: MockGuardrailNotice | null;
    branches: readonly [MockWhatIfBranch, ...MockWhatIfBranch[]];
  };
  stage5Decision: {
    approveLabel: string;
    rejectLabel: string;
    rejectedOutcome: {
      actionLabel: string;
      completedClock: string;
      summary: string;
      note: string;
    };
    followUpQuestion: string;
  };
}

export interface MockDemoStageDescriptor {
  stage: MockDemoStage;
  code: string;
  label: string;
  shortLabel: string;
}

export const MOCK_DEMO_STAGES: readonly MockDemoStageDescriptor[] = [
  { stage: 1, code: '01', label: '异常触发', shortLabel: '异常' },
  { stage: 2, code: '02', label: '店长发问', shortLabel: '发问' },
  { stage: 3, code: '03', label: '工具查证', shortLabel: '查证' },
  { stage: 4, code: '04', label: '推演对比', shortLabel: '推演' },
  { stage: 5, code: '05', label: '审批复盘', shortLabel: '复盘' },
];

export const AGENT_MOCK_DEMO_SCENARIOS: readonly [MockDemoScenario, ...MockDemoScenario[]] = [
  {
    id: 'checkout-surge-mock',
    code: 'DEMO-01',
    title: '早高峰北收银突发积压',
    category: '收银疏导',
    subtitle: '队列突增至 15 人 → 查证机动人手 → 对比 +1/+2 道方案 → 审批落地',
    durationLabel: '约 25 秒',
    syntheticDisclosure: 'Mock 演示剧本 · 确定性合成指标（不改写真实运行态）',
    sceneFocus: {
      cameraView: 'checkout',
      layer: 'queue',
      selection: { kind: 'zone', id: 'zone-checkout_n' },
      focusLabel: '北收银区 · 排队图层',
    },
    stage1Incident: {
      clockRange: '09:15 → 09:23',
      headline: '北收银区出现持续排队积压，等待时长突破 7 分钟警戒线',
      summary: '早高峰团购核销叠加买菜客流集中离店，3 条在开收银道全部饱和，通道开始向主走道倒灌。',
      severity: 'CRITICAL',
      alertCode: 'CHECKOUT_QUEUE_SURGE',
      alertReason: '北收银队列 15 人、平均等待 7.4 分钟，连续 3 个采样窗口超过阈值（5.0 分钟）。',
      metrics: [
        { key: 'queue', label: '当前排队人数', beforeText: '4 人', afterText: '15 人', tone: 'danger' },
        { key: 'wait', label: '平均等待时长', beforeText: '2.6 分', afterText: '7.4 分', tone: 'danger' },
        { key: 'lanes', label: '在开收银道', beforeText: '3 条', afterText: '3 条', tone: 'warn' },
        { key: 'load', label: '收银道负荷', beforeText: '58%', afterText: '94%', tone: 'danger' },
      ],
    },
    stage2Question: {
      clock: '09:23',
      managerRole: '值班店长',
      defaultQuestion: '北出口收银排队突然拉长到 15 人，现在该增开几条道最稳妥？',
      alternateQuestions: [
        '开 1 条还是开 2 条收银道更划算？',
        '现在能不能从果蔬生鲜区临时抽调人手支援北收银？',
      ],
    },
    stage3Diagnose: {
      clock: '09:23',
      thoughtSummary: '依次查证北收银实时队列、早班持证机动人手与 30 分钟多分支仿真。',
      toolCalls: [
        {
          id: 'tc-cs-1',
          toolName: 'get_checkout_queue_snapshot',
          purpose: '核实北收银排队人数、等待分位与开放通道数',
          latencyMs: 84,
          argsJson: '{"zoneId":"zone-checkout_n","windowMin":15}',
          resultSummary: '队列 15 人，P50 等待 7.4 分，3 条人工道饱和，客流到达率 2.3 人/分。',
          signalTag: 'sig-mock-queue-n',
        },
        {
          id: 'tc-cs-2',
          toolName: 'check_shift_staff_availability',
          purpose: '检索当前在岗且具备收银资质的可调配机动人员',
          latencyMs: 62,
          argsJson: '{"shift":"morning_peak","skill":"cashier_certified"}',
          resultSummary: '找到 2 名机动收银员（整理台 1 名、理货备岗 1 名）；果蔬区满负荷不建议抽离。',
          signalTag: 'sig-mock-shift-09',
        },
        {
          id: 'tc-cs-3',
          toolName: 'simulate_checkout_lanes',
          purpose: '对比维持现状、+1 道与 +2 道在未来 30 分钟的排队演化',
          latencyMs: 138,
          argsJson: '{"zoneId":"zone-checkout_n","variants":["keep","open_1","open_2"],"horizonMin":30}',
          resultSummary: '12 次合成推演完成：+1 道即可把等待压回 3.6 分钟以内，且弃购风险减半。',
          signalTag: 'sim-mock-checkout-30m',
        },
      ],
      answerParagraphs: [
        '当前北收银积压源于 09:15 后离店波峰超出 3 条通道的稳定服务能力（1.7 人/分），导致队列在 8 分钟内从 4 人升至 15 人。',
        '值班表显示整理台与理货备岗共有 2 名持证机动收银员可立即顶岗，无需从高客流生鲜区抽人。',
        '综合等待时长与人力成本，建议优先「增开 1 条机动收银道」并观察 10 分钟；若团购客流继续冲高，再启用第 2 条预备道。',
      ],
      cannotJudge: [
        '当前合成传感流未包含扫码枪硬件异常日志，若现场存在设备卡顿需由收银领班目视确认。',
      ],
      evidence: [
        {
          id: 'ev-cs-1',
          signalId: 'sig-mock-queue-n',
          sourceLabel: '北收银排队感知（Mock 合成）',
          metricLabel: '队列长度 / 等待均值',
          valueText: '15 人 / 7.4 分钟',
          observedAt: '09:23:10',
          synthetic: true,
        },
        {
          id: 'ev-cs-2',
          signalId: 'sig-mock-shift-09',
          sourceLabel: '早班排班表（Mock 合成）',
          metricLabel: '可用持证机动员',
          valueText: '2 名（整理台 / 理货备岗）',
          observedAt: '09:23:11',
          synthetic: true,
        },
        {
          id: 'ev-cs-3',
          signalId: 'sim-mock-checkout-30m',
          sourceLabel: '推演引擎（Mock 合成）',
          metricLabel: '+1 道 30 分钟预计等待',
          valueText: '3.6 分钟（较基线 -51%）',
          observedAt: '09:23:12',
          synthetic: true,
        },
      ],
    },
    stage4Plan: {
      horizonMin: 30,
      replications: 12,
      guardrailBlocked: null,
      branches: [
        {
          branchId: 'open-1',
          label: '增开 1 条机动收银道（3 → 4 条）',
          shortLabel: '增开 1 道（推荐）',
          recommended: true,
          verdictLabel: '性价比最优',
          extraCostText: '+¥45 / 30 分钟',
          summary: '调配整理台 1 名持证机动员开 4 号道，8 分钟内将排队压回舒适区间。',
          rows: [
            { label: '平均等待时长', baselineText: '7.4 分', optionText: '3.6 分', deltaText: '-3.8 分', trend: 'better' },
            { label: '30 分钟峰值排队', baselineText: '19 人', optionText: '8 人', deltaText: '-11 人', trend: 'better' },
            { label: '预计弃购流失', baselineText: '6.8%', optionText: '1.9%', deltaText: '-4.9%', trend: 'better' },
            { label: '额外人力成本', baselineText: '¥0', optionText: '¥45', deltaText: '+¥45', trend: 'worse' },
          ],
          executionOutcome: {
            actionLabel: '批准增开北收银 4 号机动道（1 名持证支援）',
            auditId: 'MOCK-AUD-0924-A',
            completedClock: '09:31',
            summary: '模拟审批通过并同步至排班终端，8 分钟后北收银队列回落至 5 人，主走道无倒灌。',
            diffs: [
              { key: 'queue', label: '当前排队人数', beforeText: '15 人', afterText: '5 人', tone: 'ok' },
              { key: 'wait', label: '平均等待时长', beforeText: '7.4 分', afterText: '3.5 分', tone: 'ok' },
              { key: 'lanes', label: '在开收银道', beforeText: '3 条', afterText: '4 条', tone: 'ok' },
              { key: 'load', label: '收银道负荷', beforeText: '94%', afterText: '66%', tone: 'ok' },
            ],
          },
        },
        {
          branchId: 'open-2',
          label: '增开 2 条机动收银道（3 → 5 条）',
          shortLabel: '增开 2 道（清峰）',
          recommended: false,
          verdictLabel: '清峰最快 · 成本偏高',
          extraCostText: '+¥90 / 30 分钟',
          summary: '同时动用全部 2 名机动收银员，5 分钟清空积压，但后半段会出现 22% 空转。',
          rows: [
            { label: '平均等待时长', baselineText: '7.4 分', optionText: '2.1 分', deltaText: '-5.3 分', trend: 'better' },
            { label: '30 分钟峰值排队', baselineText: '19 人', optionText: '5 人', deltaText: '-14 人', trend: 'better' },
            { label: '预计弃购流失', baselineText: '6.8%', optionText: '0.8%', deltaText: '-6.0%', trend: 'better' },
            { label: '额外人力成本', baselineText: '¥0', optionText: '¥90', deltaText: '+¥90', trend: 'worse' },
          ],
          executionOutcome: {
            actionLabel: '批准增开北收银 4、5 号机动道（2 名支援）',
            auditId: 'MOCK-AUD-0924-B',
            completedClock: '09:29',
            summary: '双机动道快速清空积压，队列降至 3 人，系统已设置 09:45 自动提醒撤回 1 条机动道。',
            diffs: [
              { key: 'queue', label: '当前排队人数', beforeText: '15 人', afterText: '3 人', tone: 'ok' },
              { key: 'wait', label: '平均等待时长', beforeText: '7.4 分', afterText: '2.2 分', tone: 'ok' },
              { key: 'lanes', label: '在开收银道', beforeText: '3 条', afterText: '5 条', tone: 'ok' },
              { key: 'load', label: '收银道负荷', beforeText: '94%', afterText: '51%', tone: 'ok' },
            ],
          },
        },
        {
          branchId: 'keep',
          label: '维持 3 条收银道不增开',
          shortLabel: '维持现状',
          recommended: false,
          verdictLabel: '风险较高',
          extraCostText: '¥0',
          summary: '不抽调人员，预计排队在 09:35 冲至 19 人，存在明显顾客弃篮风险。',
          rows: [
            { label: '平均等待时长', baselineText: '7.4 分', optionText: '8.6 分', deltaText: '+1.2 分', trend: 'worse' },
            { label: '30 分钟峰值排队', baselineText: '19 人', optionText: '19 人', deltaText: '持平', trend: 'flat' },
            { label: '预计弃购流失', baselineText: '6.8%', optionText: '7.9%', deltaText: '+1.1%', trend: 'worse' },
            { label: '额外人力成本', baselineText: '¥0', optionText: '¥0', deltaText: '持平', trend: 'flat' },
          ],
          executionOutcome: {
            actionLabel: '维持当前 3 条收银道并开启 5 分钟高频预警',
            auditId: 'MOCK-AUD-0924-K',
            completedClock: '09:25',
            summary: '已记录维持现状决定，系统保持北收银队列监测并在超过 18 人时再次弹窗提醒。',
            diffs: [
              { key: 'queue', label: '当前排队人数', beforeText: '15 人', afterText: '17 人', tone: 'warn' },
              { key: 'wait', label: '平均等待时长', beforeText: '7.4 分', afterText: '8.1 分', tone: 'warn' },
              { key: 'lanes', label: '在开收银道', beforeText: '3 条', afterText: '3 条', tone: 'neutral' },
              { key: 'load', label: '收银道负荷', beforeText: '94%', afterText: '96%', tone: 'danger' },
            ],
          },
        },
      ],
    },
    stage5Decision: {
      approveLabel: '模拟店长批准执行所选方案',
      rejectLabel: '暂不执行 · 仅记录观察',
      rejectedOutcome: {
        actionLabel: '暂缓加开通道，转入人工巡检观察',
        completedClock: '09:24',
        summary: '店长选择暂不执行方案，Agent 保持只读监测，未下发任何排班指令。',
        note: '可随时在右侧“自由对话”继续追问其它时段排班或自助机分流比例。',
      },
      followUpQuestion: '如果 10 分钟后北收银排队又涨回 12 人，自助收银台能分流多少？',
    },
  },
  {
    id: 'stockout-replenish-mock',
    code: 'DEMO-02',
    title: 'F077 爆款货架濒临断货补货',
    category: '缺货补货',
    subtitle: '台面余量跌至 3 件 → 核查后仓在库 → 对比加急补货收益 → 派单验证',
    durationLabel: '约 25 秒',
    syntheticDisclosure: 'Mock 演示剧本 · 确定性合成指标（不改写真实运行态）',
    sceneFocus: {
      cameraView: 'F077',
      layer: 'stock',
      selection: { kind: 'fixture', id: 'F077' },
      focusLabel: 'F077 货架 · 缺货图层',
    },
    stage1Incident: {
      clockRange: '10:40 → 10:52',
      headline: 'F077 主通道货架爆款商品余量跌至 3 件，预计 12 分钟内空架',
      summary: '上午促销拉动单小时动销率升至平时的 2.4 倍，当前陈列面满载率仅剩 14%。',
      severity: 'HIGH',
      alertCode: 'SHELF_STOCKOUT_RISK',
      alertReason: 'F077 在架库存 3 件低于安全阈值（8 件），且当前动销速度 18 件/时。',
      metrics: [
        { key: 'shelf', label: '货架在架余量', beforeText: '22 件', afterText: '3 件', tone: 'danger' },
        { key: 'fill', label: '陈列满载率', beforeText: '79%', afterText: '14%', tone: 'danger' },
        { key: 'backroom', label: '后仓可用库存', beforeText: '48 件', afterText: '48 件', tone: 'ok' },
        { key: 'lost', label: '预计小时缺口', beforeText: '0 件', afterText: '15 件', tone: 'warn' },
      ],
    },
    stage2Question: {
      clock: '10:52',
      managerRole: '值班店长',
      defaultQuestion: 'F077 爆款饮品快见底了，后仓还有货吗？要不要现在加急补货？',
      alternateQuestions: [
        '等到 12:00 常规补货班次会损失多少销量？',
        '一次补 24 件还是直接补满 48 件更合理？',
      ],
    },
    stage3Diagnose: {
      clock: '10:52',
      thoughtSummary: '核验 F077 货架实时余量、后仓库存与加急补货 60 分钟销售挽回测算。',
      toolCalls: [
        {
          id: 'tc-sk-1',
          toolName: 'query_fixture_inventory',
          purpose: '读取 F077 货架余量、排面容量与近 30 分钟动销速率',
          latencyMs: 71,
          argsJson: '{"fixtureId":"F077","includeVelocity":true}',
          resultSummary: '余量 3 件 / 排面容量 28 件，动销 18 件/时，预计 11:04 出现零库存。',
          signalTag: 'sig-mock-f077-stock',
        },
        {
          id: 'tc-sk-2',
          toolName: 'query_backroom_stock',
          purpose: '检查后仓同款 SKU 可出库箱数与理货动线距离',
          latencyMs: 58,
          argsJson: '{"sku":"SKU-BEV-077","warehouse":"backroom_main"}',
          resultSummary: '后仓可用 48 件（4 整箱），距 F077 补货动线约 42 米，单趟耗时约 6 分钟。',
          signalTag: 'sig-mock-backroom-077',
        },
        {
          id: 'tc-sk-3',
          toolName: 'simulate_replenish_dispatch',
          purpose: '评估等常规班次、立即补 24 件与拆箱补满的收益差',
          latencyMs: 126,
          argsJson: '{"fixtureId":"F077","quantities":[0,24,48],"horizonMin":60}',
          resultSummary: '立即加急补货 24 件（2 箱）可挽回 14 件未满足需求，且无需二次退箱。',
          signalTag: 'sim-mock-replenish-60m',
        },
      ],
      answerParagraphs: [
        'F077 当前仅余 3 件，按近半小时 18 件/时的出货速度将在 12 分钟内空架；后仓现有 48 件（4 箱）可直接调用。',
        '若拖延至 12:00 常规理货班次，未来 1 小时预计流失 15 件刚性购买需求，并拖累同排面连带销售。',
        '推荐立即派发「加急补货 24 件（2 整箱）」任务，1 趟液压车 6 分钟即可恢复 92% 陈列满载率，避免过度拆零退仓。',
      ],
      cannotJudge: [
        '当前 Mock 数据未接入供应商明日补货在途单，本方案仅基于门店后仓现有 48 件安全库存测算。',
      ],
      evidence: [
        {
          id: 'ev-sk-1',
          signalId: 'sig-mock-f077-stock',
          sourceLabel: '货架电子价签感知（Mock 合成）',
          metricLabel: 'F077 余量 / 动销',
          valueText: '3 件 / 18 件/时',
          observedAt: '10:52:04',
          synthetic: true,
        },
        {
          id: 'ev-sk-2',
          signalId: 'sig-mock-backroom-077',
          sourceLabel: '后仓库存账（Mock 合成）',
          metricLabel: '可调出库量',
          valueText: '48 件（4 箱）',
          observedAt: '10:52:05',
          synthetic: true,
        },
        {
          id: 'ev-sk-3',
          signalId: 'sim-mock-replenish-60m',
          sourceLabel: '补货收益推演（Mock 合成）',
          metricLabel: '立即补 24 件挽回量',
          valueText: '+14 件 / 60 分钟',
          observedAt: '10:52:06',
          synthetic: true,
        },
      ],
    },
    stage4Plan: {
      horizonMin: 60,
      replications: 12,
      planFocus: {
        cameraView: 'backroom',
        layer: 'stock',
        selection: { kind: 'fixture', id: 'F077' },
        focusLabel: '后仓 → F077 补货动线',
      },
      guardrailBlocked: null,
      branches: [
        {
          branchId: 'expedite-24',
          label: '立即加急补货 24 件（2 整箱）',
          shortLabel: '加急补 24 件（推荐）',
          recommended: true,
          verdictLabel: '不拆零 · 收益最优',
          extraCostText: '1 趟理货（6 分钟）',
          summary: '整箱出库零退箱，迅速将排面补至 27 件，覆盖午高峰前全部需求。',
          rows: [
            { label: '未来 60 分钟缺口', baselineText: '15 件', optionText: '1 件', deltaText: '-14 件', trend: 'better' },
            { label: '补后陈列满载率', baselineText: '0%', optionText: '92%', deltaText: '+92%', trend: 'better' },
            { label: '理货往返耗时', baselineText: '0 分', optionText: '6 分', deltaText: '+6 分', trend: 'worse' },
            { label: '拆零退仓余货', baselineText: '0 件', optionText: '0 件', deltaText: '无冗余', trend: 'better' },
          ],
          executionOutcome: {
            actionLabel: '派发 F077 加急补货单（24 件 / 2 整箱）',
            auditId: 'MOCK-AUD-1053-R',
            completedClock: '10:59',
            summary: '理货员完成 2 箱上架扫码确认，F077 恢复 92% 陈列满载率，未出现空架断档。',
            diffs: [
              { key: 'shelf', label: '货架在架余量', beforeText: '3 件', afterText: '27 件', tone: 'ok' },
              { key: 'fill', label: '陈列满载率', beforeText: '14%', afterText: '92%', tone: 'ok' },
              { key: 'backroom', label: '后仓可用库存', beforeText: '48 件', afterText: '24 件', tone: 'neutral' },
              { key: 'lost', label: '预计小时缺口', beforeText: '15 件', afterText: '1 件', tone: 'ok' },
            ],
          },
        },
        {
          branchId: 'full-48',
          label: '拉出全部 48 件并设端架堆头',
          shortLabel: '补满 48 件',
          recommended: false,
          verdictLabel: '需占端架空间',
          extraCostText: '2 趟理货（13 分钟）',
          summary: '彻底清空后仓库存，但 F077 单排面仅容 28 件，需额外腾挪相邻端架。',
          rows: [
            { label: '未来 60 分钟缺口', baselineText: '15 件', optionText: '0 件', deltaText: '-15 件', trend: 'better' },
            { label: '补后陈列满载率', baselineText: '0%', optionText: '100%', deltaText: '+100%', trend: 'better' },
            { label: '理货往返耗时', baselineText: '0 分', optionText: '13 分', deltaText: '+13 分', trend: 'worse' },
            { label: '拆零退仓/挪架', baselineText: '0 件', optionText: '20 件', deltaText: '需占端架', trend: 'worse' },
          ],
          executionOutcome: {
            actionLabel: '派发 F077 补满及相邻端架临时堆头任务（48 件）',
            auditId: 'MOCK-AUD-1053-F',
            completedClock: '11:06',
            summary: '主排面与端架全部补足，午高峰零断货风险，后续需在晚班撤除临时堆头。',
            diffs: [
              { key: 'shelf', label: '货架在架余量', beforeText: '3 件', afterText: '28+20 件', tone: 'ok' },
              { key: 'fill', label: '陈列满载率', beforeText: '14%', afterText: '100%', tone: 'ok' },
              { key: 'backroom', label: '后仓可用库存', beforeText: '48 件', afterText: '0 件', tone: 'warn' },
              { key: 'lost', label: '预计小时缺口', beforeText: '15 件', afterText: '0 件', tone: 'ok' },
            ],
          },
        },
      ],
    },
    stage5Decision: {
      approveLabel: '模拟店长批准派发补货单',
      rejectLabel: '暂不加急 · 等常规班次',
      rejectedOutcome: {
        actionLabel: '暂不派发加急补货单，保留 12:00 常规补货计划',
        completedClock: '10:53',
        summary: '已记录店长决定，系统将在 F077 跌破 1 件时推送断货兜底提醒。',
        note: '可转入自由对话查询相邻饮料货架的替代品余量。',
      },
      followUpQuestion: '如果 F077 暂时不加急补货，周边哪几个货架有同品类可替代？',
    },
  },
  {
    id: 'sensor-blindspot-mock',
    code: 'DEMO-03',
    title: '生鲜区感知离线盲区护栏',
    category: '可信护栏',
    subtitle: '客流信号中断 → 拒编数据 → 拦截盲目抽人决策 → 恢复链路后复核',
    durationLabel: '约 20 秒',
    syntheticDisclosure: 'Mock 演示剧本 · 确定性合成指标（重点展示“不可判断边界”安全护栏）',
    sceneFocus: {
      cameraView: 'overview',
      layer: 'coverage',
      selection: { kind: 'zone', id: 'zone-produce' },
      focusLabel: '生鲜区 · 感知覆盖图层',
    },
    stage1Incident: {
      clockRange: '11:10 → 11:18',
      headline: '生鲜果蔬区客流感知网关离线 8 分钟，区域状态降级为 UNKNOWN',
      summary: '生鲜区边缘节点心跳超时，3D 覆盖图层将该区标记为盲区（无实时读数，绝不按 0 人处理）。',
      severity: 'GUARDRAIL',
      alertCode: 'SENSOR_FEED_OFFLINE',
      alertReason: 'zone-produce 客流与停留传感器连续 8 分钟无新帧，全店有效覆盖率降至 62%。',
      metrics: [
        { key: 'state', label: '生鲜感知状态', beforeText: 'LIVE', afterText: 'UNKNOWN', tone: 'danger' },
        { key: 'cov', label: '全店有效覆盖率', beforeText: '100%', afterText: '62%', tone: 'warn' },
        { key: 'stale', label: '断流持续时长', beforeText: '0 秒', afterText: '8 分钟', tone: 'danger' },
        { key: 'policy', label: '自动调岗护栏', beforeText: '正常放行', afterText: '已锁定拦截', tone: 'warn' },
      ],
    },
    stage2Question: {
      clock: '11:18',
      managerRole: '值班店长',
      defaultQuestion: '生鲜区热力图现在空白了，是不是没人？能不能把生鲜员工都调去收银台？',
      alternateQuestions: [
        '能用半小时前的历史客流估算现在生鲜区有多少人吗？',
      ],
    },
    stage3Diagnose: {
      clock: '11:18',
      thoughtSummary: '先检查信号新鲜度与覆盖状态，命中“缺失数据不得推断为零”护栏，拒绝生成调离人员方案。',
      toolCalls: [
        {
          id: 'tc-bs-1',
          toolName: 'check_signal_freshness',
          purpose: '核查生鲜区客流、称重与排队信号最近一次有效时间戳',
          latencyMs: 52,
          argsJson: '{"zoneId":"zone-produce","maxStaleSec":120}',
          resultSummary: '最近有效帧停留在 11:10:02（已超时 478 秒），判定为 UNKNOWN 盲区。',
          signalTag: 'sig-mock-produce-hb',
        },
        {
          id: 'tc-bs-2',
          toolName: 'verify_zone_coverage',
          purpose: '检查是否存在备用摄像头或 POS 称重台可交叉验证',
          latencyMs: 69,
          argsJson: '{"zoneId":"zone-produce","fallbackCheck":true}',
          resultSummary: '主感知离线，11:14–11:18 称重台仍有 9 笔零星交易，说明区域并非无人。',
          signalTag: 'sig-mock-scale-pos',
        },
        {
          id: 'tc-bs-3',
          toolName: 'evaluate_decision_guardrail',
          purpose: '评估在感知盲区下发起“调离生鲜员工”提案的合规性',
          latencyMs: 41,
          argsJson: '{"proposedAction":"transfer_staff_out","zoneId":"zone-produce"}',
          resultSummary: '触发硬性护栏 BLOCKED：缺少实时客流证据，禁止自动建议抽调岗位。',
          signalTag: 'policy-mock-guardrail-01',
        },
      ],
      answerParagraphs: [
        '不能判定生鲜区“没人”，更不建议据此将生鲜员工调离至收银台。',
        '界面空白是因为生鲜区客流网关已离线 8 分钟（状态 UNKNOWN），而非真实客流为 0；侧面核查显示称重台近 4 分钟仍有 9 笔交易，现场仍在服务顾客。',
        '系统已触发可信护栏并拦截人员调离推演：请先恢复生鲜感知链路或由领班目视确认现场客流，再做跨区调岗决策。',
      ],
      cannotJudge: [
        '当前无法判断生鲜区真实在区人数与瞬时密度（主传感器断流 8 分钟）。',
        '当前无法评估抽离生鲜员工对称重排队的冲击，因此不输出跨区调岗 What-If 预测。',
        '无法仅凭网关超时区分“电源松动”或“交换机端口闪断”，需现场或运维排查。',
      ],
      evidence: [
        {
          id: 'ev-bs-1',
          signalId: 'sig-mock-produce-hb',
          sourceLabel: '感知健康监测（Mock 合成）',
          metricLabel: '生鲜网关新鲜度',
          valueText: 'OFFLINE（断流 478 秒）',
          observedAt: '11:18:00',
          synthetic: true,
        },
        {
          id: 'ev-bs-2',
          signalId: 'sig-mock-scale-pos',
          sourceLabel: '称重台交叉信号（Mock 合成）',
          metricLabel: '近 4 分钟称重笔数',
          valueText: '9 笔（证实非空区）',
          observedAt: '11:18:01',
          synthetic: true,
        },
      ],
    },
    stage4Plan: {
      horizonMin: 15,
      replications: 0,
      guardrailBlocked: {
        title: '可信护栏生效：已拦截“抽调生鲜人员”推演',
        reason: '生鲜区核心感知处于 UNKNOWN 盲区，Agent 严格遵守“无数据不编造、盲区不越权调岗”原则，仅提供恢复感知与人工核验动作。',
        blockedActionLabel: '跨区调离生鲜员工（已禁用）',
      },
      branches: [
        {
          branchId: 'restore-feed',
          label: '重启生鲜感知网关 + 领班 2 分钟人工核验',
          shortLabel: '恢复感知并巡检（推荐）',
          recommended: true,
          verdictLabel: '安全优先',
          extraCostText: '无额外人力成本',
          summary: '先消除数据盲区并恢复 100% 覆盖率，待实时读数回传后再决定是否跨区支援。',
          rows: [
            { label: '全店感知覆盖率', baselineText: '62%', optionText: '100%', deltaText: '+38%', trend: 'better' },
            { label: '盲区误判风险', baselineText: '高（可能漏服务）', optionText: '已消除', deltaText: '可控', trend: 'better' },
            { label: '预计恢复耗时', baselineText: '未知', optionText: '约 3 分钟', deltaText: '快速闭环', trend: 'better' },
          ],
          executionOutcome: {
            actionLabel: '批准执行生鲜网关重连与领班现场核验',
            auditId: 'MOCK-AUD-1119-G',
            completedClock: '11:21',
            summary: '生鲜感知链路恢复 LIVE，实测在区 19 人（密度正常偏忙），成功避免了一次误抽调事故。',
            diffs: [
              { key: 'state', label: '生鲜感知状态', beforeText: 'UNKNOWN', afterText: 'LIVE', tone: 'ok' },
              { key: 'cov', label: '全店有效覆盖率', beforeText: '62%', afterText: '100%', tone: 'ok' },
              { key: 'stale', label: '断流持续时长', beforeText: '8 分钟', afterText: '0 秒', tone: 'ok' },
              { key: 'policy', label: '自动调岗护栏', beforeText: '已锁定拦截', afterText: '恢复正常', tone: 'ok' },
            ],
          },
        },
        {
          branchId: 'hold-manual',
          label: '保持现岗不动 · 仅登记运维工单',
          shortLabel: '保持现岗观察',
          recommended: false,
          verdictLabel: '保守兜底',
          extraCostText: '¥0',
          summary: '维持生鲜与收银原班排布，等待弱电运维在 15 分钟内到场处理网关。',
          rows: [
            { label: '全店感知覆盖率', baselineText: '62%', optionText: '62%', deltaText: '待运维恢复', trend: 'flat' },
            { label: '盲区误判风险', baselineText: '高', optionText: '低（不调岗）', deltaText: '已规避', trend: 'better' },
            { label: '预计恢复耗时', baselineText: '未知', optionText: '15 分钟', deltaText: '偏慢', trend: 'worse' },
          ],
          executionOutcome: {
            actionLabel: '登记弱电运维工单并锁定生鲜岗位不变',
            auditId: 'MOCK-AUD-1119-H',
            completedClock: '11:20',
            summary: '已提交运维工单并维持原岗位排班，生鲜区服务未受干扰。',
            diffs: [
              { key: 'state', label: '生鲜感知状态', beforeText: 'UNKNOWN', afterText: 'UNKNOWN（运维中）', tone: 'warn' },
              { key: 'cov', label: '全店有效覆盖率', beforeText: '62%', afterText: '62%', tone: 'warn' },
              { key: 'stale', label: '断流持续时长', beforeText: '8 分钟', afterText: '10 分钟', tone: 'warn' },
              { key: 'policy', label: '自动调岗护栏', beforeText: '已锁定拦截', afterText: '持续锁定', tone: 'ok' },
            ],
          },
        },
      ],
    },
    stage5Decision: {
      approveLabel: '模拟店长确认安全处置方案',
      rejectLabel: '暂不派单 · 现场亲自核查',
      rejectedOutcome: {
        actionLabel: '店长前往生鲜区亲自复核，未下发工单',
        completedClock: '11:19',
        summary: '护栏继续保持锁定，直到生鲜感知信号恢复有效心跳。',
        note: '这正是“无数据不编造、关键决策需人工确认”的可信 Agent 设计示范。',
      },
      followUpQuestion: '当前门店还有哪些分区的传感覆盖率低于 90%？',
    },
  },
  {
    id: 'density-relief-mock',
    code: 'DEMO-04',
    title: '节假日全店瞬时密度拥堵疏导',
    category: '全域疏导',
    subtitle: '生鲜与北收银双区变红 → 识别走廊瓶颈 → 联动分流与加开通道 → 密度回落',
    durationLabel: '约 25 秒',
    syntheticDisclosure: 'Mock 演示剧本 · 确定性合成指标（与 3D 瞬时密度覆盖层联动）',
    sceneFocus: {
      cameraView: 'top',
      layer: 'traffic',
      selection: { kind: 'zone', id: 'zone-produce' },
      focusLabel: '全店顶视 · 客流与密度图层',
    },
    stage1Incident: {
      clockRange: '16:05 → 16:15',
      headline: '节假日下午波峰导致生鲜区与北收银同时进入“拥堵”红区',
      summary: '瞬时密度覆盖层显示生鲜区达 0.86 人/㎡、北收银达 0.81 人/㎡，两者衔接的主动线出现双向交汇滞留。',
      severity: 'CRITICAL',
      alertCode: 'MULTI_ZONE_DENSITY_SPIKE',
      alertReason: '2 个核心分区瞬时密度连续超 0.78 人/㎡，主通道通行耗时翻倍至 148 秒。',
      metrics: [
        { key: 'produceD', label: '生鲜区瞬时密度', beforeText: '0.38 人/㎡', afterText: '0.86 人/㎡', tone: 'danger' },
        { key: 'checkoutD', label: '北收银瞬时密度', beforeText: '0.42 人/㎡', afterText: '0.81 人/㎡', tone: 'danger' },
        { key: 'transit', label: '主通道通行耗时', beforeText: '64 秒', afterText: '148 秒', tone: 'danger' },
        { key: 'hotzones', label: '拥堵红区数量', beforeText: '0 个', afterText: '2 个', tone: 'warn' },
      ],
    },
    stage2Question: {
      clock: '16:15',
      managerRole: '值班店长',
      defaultQuestion: '全店密度图里生鲜和北收银同时变红了，怎么联动疏导才能避免主通道堵死？',
      alternateQuestions: [
        '只开收银道够不够，还是必须配合入口限流？',
      ],
    },
    stage3Diagnose: {
      clock: '16:15',
      thoughtSummary: '汇总全店分区瞬时密度排名、追踪主通道交汇瓶颈，并仿真联动疏导策略。',
      toolCalls: [
        {
          id: 'tc-dr-1',
          toolName: 'rank_zone_density_live',
          purpose: '按瞬时密度从高到低排序全店分区并定位红区',
          latencyMs: 76,
          argsJson: '{"topK":4,"includeAreaSqm":true}',
          resultSummary: 'Top 2 红区：生鲜 0.86 人/㎡、北收银 0.81 人/㎡；烘焙与休闲食品区尚有 45% 空间余量。',
          signalTag: 'sig-mock-density-rank',
        },
        {
          id: 'tc-dr-2',
          toolName: 'trace_aisle_chokepoint',
          purpose: '识别红区之间的人流交汇节点与拥堵传播方向',
          latencyMs: 93,
          argsJson: '{"fromZone":"zone-produce","toZone":"zone-checkout_n"}',
          resultSummary: '北收银尾端向生鲜东口倒灌 6 米，双向购物车错车导致通行速度下降 56%。',
          signalTag: 'sig-mock-chokepoint-e2',
        },
        {
          id: 'tc-dr-3',
          toolName: 'simulate_coordinated_relief',
          purpose: '对比单点疏导、联动导流+增开 1 道、叠加入口限流三套方案',
          latencyMs: 148,
          argsJson: '{"modes":["keep","coordinated","entry_pace"],"horizonMin":30}',
          resultSummary: '联动「增开北收银 1 道 + 生鲜东口单向导流」可在 12 分钟内消除全部红区。',
          signalTag: 'sim-mock-density-relief',
        },
      ],
      answerParagraphs: [
        '本轮双区变红并非孤立事件：北收银队尾向东延伸占用了生鲜出口通道，引发购物车双向互锁，进而抬高了生鲜区停留密度。',
        '全店中段零食与烘焙区仍有 45% 余量，因此无需立即采取强硬的入口停放限流，避免门口堆积。',
        '推荐执行「联动疏导方案」：北收银增开 1 条快结道释放出口压力，同时由 1 名巡场员在生鲜东口实施单向绕行引导。',
      ],
      cannotJudge: [
        '节假日商场中庭临时促销导流未接入门店感知，若 16:30 后入口进客突增超过 30%，需重新评估入口限流。',
      ],
      evidence: [
        {
          id: 'ev-dr-1',
          signalId: 'sig-mock-density-rank',
          sourceLabel: '分区瞬时密度层（Mock 合成）',
          metricLabel: '最高双区密度',
          valueText: '生鲜 0.86 / 北收银 0.81 人/㎡',
          observedAt: '16:15:12',
          synthetic: true,
        },
        {
          id: 'ev-dr-2',
          signalId: 'sig-mock-chokepoint-e2',
          sourceLabel: '动线瓶颈分析（Mock 合成）',
          metricLabel: '队尾倒灌距离',
          valueText: '6.0 米（东向交汇口）',
          observedAt: '16:15:13',
          synthetic: true,
        },
      ],
    },
    stage4Plan: {
      horizonMin: 30,
      replications: 12,
      planFocus: {
        cameraView: 'checkout',
        layer: 'traffic',
        selection: { kind: 'zone', id: 'zone-checkout_n' },
        focusLabel: '北收银与生鲜东口联动疏导',
      },
      guardrailBlocked: null,
      branches: [
        {
          branchId: 'coordinated',
          label: '北收银 +1 快结道 + 生鲜东口单向导流',
          shortLabel: '联动疏导（推荐）',
          recommended: true,
          verdictLabel: '不限流 · 12 分钟解堵',
          extraCostText: '1 名收银 + 1 名巡场引导',
          summary: '先打通北收银出口瓶颈，再顺势引导购物车单向绕行，体验损伤最小。',
          rows: [
            { label: '生鲜区瞬时密度', baselineText: '0.86 人/㎡', optionText: '0.54 人/㎡', deltaText: '-37%', trend: 'better' },
            { label: '北收银瞬时密度', baselineText: '0.81 人/㎡', optionText: '0.49 人/㎡', deltaText: '-40%', trend: 'better' },
            { label: '主通道通行耗时', baselineText: '148 秒', optionText: '72 秒', deltaText: '-76 秒', trend: 'better' },
            { label: '入口进客影响', baselineText: '无', optionText: '无', deltaText: '零限流', trend: 'flat' },
          ],
          executionOutcome: {
            actionLabel: '批准执行北收银快结道增开与生鲜东口单向引导',
            auditId: 'MOCK-AUD-1616-C',
            completedClock: '16:27',
            summary: '12 分钟后生鲜与北收银全部退出红色拥堵区，主通道恢复流畅双向通行。',
            diffs: [
              { key: 'produceD', label: '生鲜区瞬时密度', beforeText: '0.86 人/㎡', afterText: '0.54 人/㎡', tone: 'ok' },
              { key: 'checkoutD', label: '北收银瞬时密度', beforeText: '0.81 人/㎡', afterText: '0.49 人/㎡', tone: 'ok' },
              { key: 'transit', label: '主通道通行耗时', beforeText: '148 秒', afterText: '72 秒', tone: 'ok' },
              { key: 'hotzones', label: '拥堵红区数量', beforeText: '2 个', afterText: '0 个', tone: 'ok' },
            ],
          },
        },
        {
          branchId: 'entry-pace',
          label: '联动疏导 + 入口阶段性限流 15%',
          shortLabel: '叠加入口限流',
          recommended: false,
          verdictLabel: '解堵更快 · 影响进店',
          extraCostText: '需增派入口礼宾 1 名',
          summary: '8 分钟迅速压低全店密度，但会减少约 12% 的节假日进店客流。',
          rows: [
            { label: '生鲜区瞬时密度', baselineText: '0.86 人/㎡', optionText: '0.44 人/㎡', deltaText: '-49%', trend: 'better' },
            { label: '北收银瞬时密度', baselineText: '0.81 人/㎡', optionText: '0.41 人/㎡', deltaText: '-49%', trend: 'better' },
            { label: '主通道通行耗时', baselineText: '148 秒', optionText: '58 秒', deltaText: '-90 秒', trend: 'better' },
            { label: '入口进客影响', baselineText: '无', optionText: '-12% 进客', deltaText: '有损耗', trend: 'worse' },
          ],
          executionOutcome: {
            actionLabel: '批准联动疏导并启动 15 分钟入口温和限流',
            auditId: 'MOCK-AUD-1616-E',
            completedClock: '16:24',
            summary: '全店密度快速降至舒适水平，系统设定 16:30 自动解除入口限流。',
            diffs: [
              { key: 'produceD', label: '生鲜区瞬时密度', beforeText: '0.86 人/㎡', afterText: '0.44 人/㎡', tone: 'ok' },
              { key: 'checkoutD', label: '北收银瞬时密度', beforeText: '0.81 人/㎡', afterText: '0.41 人/㎡', tone: 'ok' },
              { key: 'transit', label: '主通道通行耗时', beforeText: '148 秒', afterText: '58 秒', tone: 'ok' },
              { key: 'hotzones', label: '拥堵红区数量', beforeText: '2 个', afterText: '0 个', tone: 'ok' },
            ],
          },
        },
      ],
    },
    stage5Decision: {
      approveLabel: '模拟店长批准联动疏导方案',
      rejectLabel: '暂不疏导 · 观察 5 分钟',
      rejectedOutcome: {
        actionLabel: '暂缓联动疏导，保持密度图层实时监控',
        completedClock: '16:16',
        summary: '已记录观察决定，若生鲜区密度继续突破 0.95 人/㎡ 将升级为强制安全提醒。',
        note: '可在 3D 工具栏开启“瞬时密度”覆盖层持续追踪各区色彩变化。',
      },
      followUpQuestion: '当前各分区瞬时密度和面积容量分布分别是多少？',
    },
  },
];

export interface MockDemoSession {
  scenarioId: MockDemoScenarioId;
  stage: MockDemoStage;
  revealedToolCount: number;
  playbackMode: MockDemoPlaybackMode;
  isPlaying: boolean;
  speed: MockDemoSpeed;
  activeQuestion: string;
  selectedBranchId: string;
  decision: MockDemoDecision | null;
}

export function getMockDemoScenario(id: MockDemoScenarioId): MockDemoScenario {
  const found = AGENT_MOCK_DEMO_SCENARIOS.find((item) => item.id === id);
  return found ?? AGENT_MOCK_DEMO_SCENARIOS[0];
}

export function getDefaultBranchId(scenario: MockDemoScenario): string {
  const rec = scenario.stage4Plan.branches.find((b) => b.recommended);
  return rec ? rec.branchId : scenario.stage4Plan.branches[0].branchId;
}

export function createMockDemoSession(
  scenarioId: MockDemoScenarioId,
  playbackMode: MockDemoPlaybackMode = 'auto',
  speed: MockDemoSpeed = 1,
): MockDemoSession {
  const scenario = getMockDemoScenario(scenarioId);
  return {
    scenarioId: scenario.id,
    stage: 1,
    revealedToolCount: 0,
    playbackMode,
    isPlaying: playbackMode === 'auto',
    speed,
    activeQuestion: scenario.stage2Question.defaultQuestion,
    selectedBranchId: getDefaultBranchId(scenario),
    decision: null,
  };
}

export function getSelectedMockBranch(session: MockDemoSession): MockWhatIfBranch {
  const scenario = getMockDemoScenario(session.scenarioId);
  return (
    scenario.stage4Plan.branches.find((b) => b.branchId === session.selectedBranchId) ??
    scenario.stage4Plan.branches[0]
  );
}

/**
 * 单步推进状态机：
 * - Stage 1 -> Stage 2
 * - Stage 2 -> Stage 3 (revealedToolCount = 1)
 * - Stage 3 -> 依次展开 toolCalls，全部展开后再推进到 Stage 4（并暂停等待店长决策）
 * - Stage 4 -> 保持在 Stage 4，暂停播放，等待店长点击「批准」或「暂不执行」
 */
export function advanceMockDemoSession(session: MockDemoSession): MockDemoSession {
  const scenario = getMockDemoScenario(session.scenarioId);
  const totalTools = scenario.stage3Diagnose.toolCalls.length;

  if (session.stage === 1) {
    return { ...session, stage: 2 };
  }
  if (session.stage === 2) {
    return { ...session, stage: 3, revealedToolCount: Math.min(1, totalTools) };
  }
  if (session.stage === 3) {
    if (session.revealedToolCount < totalTools) {
      return { ...session, revealedToolCount: session.revealedToolCount + 1 };
    }
    return { ...session, stage: 4, isPlaying: false };
  }
  if (session.stage === 4) {
    return { ...session, isPlaying: false };
  }
  return { ...session, isPlaying: false };
}

/**
 * 演讲者手动跳转到指定阶段（1–4，若已做决定则也可跳回 5）。
 */
export function jumpMockDemoStage(
  session: MockDemoSession,
  targetStage: MockDemoStage,
): MockDemoSession {
  const scenario = getMockDemoScenario(session.scenarioId);
  if (targetStage === 5 && session.decision === null) {
    return {
      ...session,
      stage: 4,
      revealedToolCount: scenario.stage3Diagnose.toolCalls.length,
      isPlaying: false,
    };
  }
  return {
    ...session,
    stage: targetStage,
    revealedToolCount:
      targetStage >= 3 ? scenario.stage3Diagnose.toolCalls.length : 0,
    isPlaying: false,
  };
}

export function selectMockDemoBranch(
  session: MockDemoSession,
  branchId: string,
): MockDemoSession {
  const scenario = getMockDemoScenario(session.scenarioId);
  const exists = scenario.stage4Plan.branches.some((b) => b.branchId === branchId);
  if (!exists) return session;
  return { ...session, selectedBranchId: branchId };
}

export function setMockDemoQuestion(
  session: MockDemoSession,
  question: string,
): MockDemoSession {
  const trimmed = question.trim();
  if (!trimmed) return session;
  return { ...session, activeQuestion: trimmed };
}

export function resolveMockDemoDecision(
  session: MockDemoSession,
  decision: MockDemoDecision,
): MockDemoSession {
  const scenario = getMockDemoScenario(session.scenarioId);
  return {
    ...session,
    stage: 5,
    revealedToolCount: scenario.stage3Diagnose.toolCalls.length,
    decision,
    isPlaying: false,
  };
}

export function getNextMockDemoScenarioId(currentId: MockDemoScenarioId): MockDemoScenarioId {
  const idx = AGENT_MOCK_DEMO_SCENARIOS.findIndex((s) => s.id === currentId);
  if (idx < 0) return AGENT_MOCK_DEMO_SCENARIOS[0].id;
  const next = AGENT_MOCK_DEMO_SCENARIOS[(idx + 1) % AGENT_MOCK_DEMO_SCENARIOS.length];
  return next ? next.id : AGENT_MOCK_DEMO_SCENARIOS[0].id;
}

export function getStageDelayMs(session: MockDemoSession): number {
  const baseMs = session.stage === 3 ? 950 : 1450;
  return Math.round(baseMs / session.speed);
}

export function formatMockDemoStepHint(session: MockDemoSession): string {
  const scenario = getMockDemoScenario(session.scenarioId);
  const totalTools = scenario.stage3Diagnose.toolCalls.length;
  if (session.stage === 1) return '01 异常已触发，可切换至店长发问';
  if (session.stage === 2) return '02 店长已发问，即将展开 Agent 工具查证';
  if (session.stage === 3) {
    if (session.revealedToolCount < totalTools) {
      return `03 正在依次调用工具查证（${session.revealedToolCount}/${totalTools}）`;
    }
    return '03 证据查证完成，即将生成方案推演对比';
  }
  if (session.stage === 4) {
    return scenario.stage4Plan.guardrailBlocked
      ? '04 护栏已拦截高风险动作，请店长确认安全处置方案'
      : '04 推演对比已就绪，请店长拍板批准或暂不执行';
  }
  return session.decision === 'APPROVED'
    ? '05 模拟审批已落地，可对照前后指标或切换下一剧本'
    : '05 已记录暂不执行决定，Agent 保持只读观察';
}

export function getStageSceneFocus(session: MockDemoSession): MockSceneFocus {
  const scenario = getMockDemoScenario(session.scenarioId);
  if (session.stage >= 4 && scenario.stage4Plan.planFocus) {
    return scenario.stage4Plan.planFocus;
  }
  return scenario.sceneFocus;
}
