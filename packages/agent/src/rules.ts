import type { RuntimeCheckoutView, RuntimeStockReading, ScenarioComparison } from '@yh/contracts';
import { TEACHING_WAGE_CNY_PER_HOUR, type CheckoutScenario } from '@yh/simulation';
import { DEFAULT_AGENT_SEED, type AgentEvidence, type AgentTools } from './tools';

/**
 * 本地规则解释器：无 LLM Key / 断网时的默认路径（PRD §9.1，AGENTS.md 离线约束，v3.2 SPEC §10.4）。
 * 确定性意图路由 → 工具调用 → 组装带证据引用的回答。
 * 数值全部来自工具；回答永远注明证据、虚拟时刻与合成性质。
 */

export interface AgentAnswer {
  answer: string;
  mode: 'rules-local';
  toolCalls: { tool: string; args: Record<string, unknown> }[];
  evidence: AgentEvidence[];
  cannotJudge: string[];
}

function cite(evidence: AgentEvidence[]): string {
  return evidence
    .slice(0, 6)
    .map((e) => {
      const parts = [
        e.signalId,
        e.metric,
        `来源 ${e.sourceId}`,
        e.kind,
        e.synthetic ? '合成观测' : null,
        e.observedAt,
        e.confidence !== null ? `置信 ${e.confidence}` : null,
      ].filter((p): p is string => p !== null);
      return `${parts[0]}（${parts.slice(1).join('，')}）`;
    })
    .join('；');
}

function zoneIdIn(text: string): string | undefined {
  const direct = text.match(/zone-[\w-]+/)?.[0];
  if (direct) return direct;
  if (/北侧收银|北收银/.test(text)) return 'zone-checkout_n';
  if (/中侧收银|中收银/.test(text)) return 'zone-checkout_m';
  if (/南侧收银|南收银/.test(text)) return 'zone-checkout_s';
  if (/生鲜|果蔬/.test(text)) return 'zone-produce';
  if (/包装食品/.test(text)) return 'zone-packaged';
  if (/日化|家清/.test(text)) return 'zone-household';
  if (/冷冻/.test(text)) return 'zone-frozen';
  if (/乳品|冷藏/.test(text)) return 'zone-daily';
  return undefined;
}

function fixtureIdIn(text: string): string | undefined {
  return text.match(/\bF\d{3}\b/i)?.[0]?.toUpperCase();
}

function skuIn(text: string): string | undefined {
  return text.match(/\bYH-DEMO-\d{3}\b/i)?.[0]?.toUpperCase();
}

export function answerLocally(question: string, tools: AgentTools): AgentAnswer {
  const toolCalls: AgentAnswer['toolCalls'] = [];
  const evidence: AgentEvidence[] = [];
  const cannotJudge: string[] = [];
  const track = (
    tool: string,
    args: Record<string, unknown>,
    result: { status: string; message?: string; data: Record<string, unknown>; evidence: AgentEvidence[] },
  ) => {
    toolCalls.push({ tool, args });
    evidence.push(...result.evidence);
    return result;
  };

  // 检测是否处于 v3.2 实时运行内核上下文
  const rtProbe = tools.get_runtime_status();
  const isRuntime = rtProbe.status === 'OK';
  const rtRef = isRuntime ? (rtProbe.data['ref'] as { runId: string; revision: number; simAt: string } | undefined) : undefined;
  const rtPrefix = rtRef ? `[运行 ${rtRef.runId.slice(0, 8)} · rev ${rtRef.revision} · 合成模拟 ${rtRef.simAt}]` : '';

  const wantsCompare = /(增开|多开|假设|如果|what.?if|仿真|三方案|方案对比|对比|加急补货)/i.test(question);
  const wantsAttention = /(哪里|哪些|最需要|关注|处理|概况|全店|overview)/i.test(question);
  const wantsGap = /(没数据|无数据|盲区|离线|过期|为什么.*没|没有传感器|信号缺失|为什么.*没人)/i.test(question);
  const wantsStock = /(缺货|库存|补货|临期|后仓|货架|F077|F107|F029|F050|F074|YH-DEMO)/i.test(question);
  const wantsCrowding = /(最拥堵|拥挤|客流集中|人最多)/i.test(question);
  const wantsQueue = /(排队|拥堵|队列|瓶颈|收银)/i.test(question);

  // --- v3.2 Runtime 专属精准诊断与分叉推演路径 ---
  if (isRuntime) {
    // 1) 缺货 / 补货 / 货架库存查询与分叉补货仿真
    if (wantsStock) {
      const fixtureId = fixtureIdIn(question);
      const sku = skuIn(question);
      const zoneId = !fixtureId ? zoneIdIn(question) : undefined;
      const stockRes = track('get_stock_context', { fixtureId, sku, zoneId }, tools.get_stock_context({ fixtureId, sku, zoneId }));
      track('query_runtime_events', { type: 'DemandUnfulfilled', limit: 10 }, tools.query_runtime_events({ type: 'DemandUnfulfilled', limit: 10 }));

      if (stockRes.status === 'UNKNOWN') {
        cannotJudge.push(stockRes.message ?? '库存观测未知');
        return {
          answer: [rtPrefix, `【库存诊断】不能判断：${stockRes.message ?? '缺少有效库存观测'}`, '建议：先恢复库存数据源或执行人工盘点，不得把未知当成 0 库存或满货。'].filter(Boolean).join('\n'),
          mode: 'rules-local',
          toolCalls,
          evidence,
          cannotJudge,
        };
      }

      const readings = (stockRes.data['readings'] as RuntimeStockReading[]) ?? [];
      const problemItems = readings.filter((r) => r.status === 'SHELF_OUT_BACKROOM_OK' || r.status === 'STORE_OUT' || r.status === 'LOW');
      const focusList = problemItems.length > 0 ? problemItems : readings.slice(0, 5);
      const lines: string[] = [
        rtPrefix,
        `【货架与后仓库存诊断】已跟踪 ${readings.length} 项受管库存（仅统计已映射试点与区域池，不把 3D 装饰模型当作库存）：`,
      ];
      for (const r of focusList.slice(0, 6)) {
        const loc = r.key.fixtureId ?? r.key.zoneId;
        const statusText =
          r.status === 'SHELF_OUT_BACKROOM_OK'
            ? '货架售罄·后仓有货'
            : r.status === 'STORE_OUT'
              ? '整店无货（货架与后仓均 0）'
              : r.status === 'LOW'
                ? '低库存预警'
                : '正常';
        lines.push(
          `· ${r.skuName}（${r.key.sku} @ ${loc}）：货架 ${r.shelfAvailable ?? 'UNKNOWN'} ${r.unit} / 后仓 ${r.backroomAvailable ?? 'UNKNOWN'} ${r.unit} / 在途 ${r.replenishmentInTransit ?? 0} ${r.unit}，近 5 分钟未满足需求 ${r.recentUnmet5m} ${r.unit}（${statusText}）`,
        );
      }

      const topOut = problemItems.find((r) => r.status === 'SHELF_OUT_BACKROOM_OK') ?? problemItems[0];
      if (topOut && wantsCompare) {
        const simRes = track(
          'simulate_runtime_intervention',
          { targetType: 'STOCK', targetId: topOut.stockId, horizonMin: 30 },
          tools.simulate_runtime_intervention({
            targetType: 'STOCK',
            targetId: topOut.stockId,
            horizonMin: 30,
            actions: [
              { kind: 'KEEP_CURRENT', label: 'A 维持现有补货节奏' },
              { kind: 'REPLENISH_SHELF', label: 'B 加急补货 24 件', stockId: topOut.stockId, quantity: 24, expedited: true },
            ],
          }),
        );
        if (simRes.status === 'OK') {
          const comp = simRes.data['comparison'] as ScenarioComparison;
          lines.push(`【分叉补货推演 · ${comp.resultId}】同基线 ${comp.replications} 次配对模拟（非真实预测）：`);
          for (const b of comp.branches) {
            if (b.ok && b.metrics) {
              lines.push(
                `· ${b.label}：预计缺货 ${b.metrics.stockoutMinutes.mean} 分钟，未满足需求 ${b.metrics.unmetDemand.mean} 件，期末货架 ${b.metrics.endShelfAvailable.mean} 件`,
              );
            } else {
              lines.push(`· ${b.label}：已拒绝（${b.rejectedReason ?? '约束未通过'}）`);
            }
          }
          lines.push('可在右侧「方案对比 → 货架补货」提交待店长审批的执行草案。');
        }
      } else if (topOut) {
        lines.push(
          topOut.status === 'STORE_OUT'
            ? '提示：后仓无可用余量，不能通过补货按钮凭空造货，需等待下一次合法收货到店。'
            : '建议：可切换到「方案对比 → 货架补货」运行加急补货 what-if，经店长审批后执行后仓→在途→货架真实流转。',
        );
      }
      if (evidence.length > 0) lines.push(`证据：${cite(evidence)}`);
      return { answer: lines.filter(Boolean).join('\n'), mode: 'rules-local', toolCalls, evidence, cannotJudge };
    }

    // 2) 数据盲区 / 采集离线
    if (wantsGap) {
      const zId = zoneIdIn(question);
      if (zId) {
        const gap = track('explain_data_gap', { zoneId: zId }, tools.explain_data_gap({ zoneId: zId }));
        return {
          answer: [rtPrefix, gap.message ?? '数据状态未知', gap.evidence.length > 0 ? `证据：${cite(gap.evidence)}` : ''].filter(Boolean).join('\n'),
          mode: 'rules-local',
          toolCalls,
          evidence,
          cannotJudge: gap.status === 'UNKNOWN' ? [gap.message ?? '数据离线'] : cannotJudge,
        };
      }
      const status = track('get_runtime_status', {}, tools.get_runtime_status());
      const offlineFeeds = (status.data['offlineFeeds'] as { scopeId: string; domain: string; offlineSince: string | null }[]) ?? [];
      if (offlineFeeds.length === 0) {
        return {
          answer: [rtPrefix, '当前所有已登记采集源在线，无已知离线盲区；如需核查具体分区请提供分区 ID。'].filter(Boolean).join('\n'),
          mode: 'rules-local',
          toolCalls,
          evidence,
          cannotJudge,
        };
      }
      return {
        answer: [
          rtPrefix,
          '【监测盲区核查】以下采集源当前离线（指标均为 UNKNOWN，绝不能按 0 人或正常解释）：',
          ...offlineFeeds.map((f) => `· ${f.scopeId}（${f.domain}）：自 ${f.offlineSince ?? '未知时刻'} 离线`),
          '建议：在顶部控制栏或异常时间线点击「恢复数据源」以重新建立有效观测。',
        ]
          .filter(Boolean)
          .join('\n'),
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge: offlineFeeds.map((f) => `${f.scopeId} 数据源离线`),
      };
    }

    // 3) 收银 what-if 对比（走真实运行分叉内核）
    if (wantsCompare) {
      const targetCheckout = zoneIdIn(question)?.includes('checkout') ? zoneIdIn(question) : undefined;
      const coRes = track('get_checkout_status', { checkoutZoneId: targetCheckout }, tools.get_checkout_status({ checkoutZoneId: targetCheckout }));
      const co = coRes.data['checkout'] as RuntimeCheckoutView | undefined;
      if (co && co.feedOnline) {
        const simRes = track(
          'simulate_runtime_intervention',
          { targetType: 'CHECKOUT', targetId: co.zoneId, horizonMin: 30 },
          tools.simulate_runtime_intervention({
            targetType: 'CHECKOUT',
            targetId: co.zoneId,
            horizonMin: 30,
            actions: [
              { kind: 'KEEP_CURRENT', label: 'A 保持现状' },
              { kind: 'OPEN_LANE_WITH_STAFF', label: 'B 调入 1 人增开 1 条通道（30分钟）', checkoutZoneId: co.zoneId, extraLanes: 1, durationMin: 30 },
              { kind: 'OPEN_LANE_WITH_STAFF', label: 'C 调入 2 人增开 2 条通道（30分钟）', checkoutZoneId: co.zoneId, extraLanes: 2, durationMin: 30 },
            ],
          }),
        );
        if (simRes.status === 'OK') {
          const comp = simRes.data['comparison'] as ScenarioComparison;
          const lines = [
            rtPrefix,
            `【收银分叉 What-If 对比 · ${co.name}（${comp.resultId}）】基于冻结时刻 ${comp.replications} 次配对模拟（非真实预测）：`,
            ...comp.branches.map((b) =>
              b.ok && b.metrics
                ? `· ${b.label}：平均等待 ${b.metrics.avgWaitMin.mean}±${b.metrics.avgWaitMin.std} 分，峰值积压 ${b.metrics.maxBacklog.mean} 人，期末积压 ${b.metrics.endBacklog.mean} 人，增配工时 ${b.extraStaffHours}h（¥${b.extraCostCny ?? 0}）`
                : `· ${b.label}：拒绝执行（${b.rejectedReason ?? '约束不满足'}）`,
            ),
            '注：上述区间为配对模拟均值±标准差，非统计置信区间。请在「方案对比」提交待店长审批。',
          ];
          if (evidence.length > 0) lines.push(`证据：${cite(evidence)}`);
          return { answer: lines.filter(Boolean).join('\n'), mode: 'rules-local', toolCalls, evidence, cannotJudge };
        }
      }
    }

    // 4) 局部拥挤排名（严格排除离线盲区）
    if (wantsCrowding) {
      const ov = track('get_store_overview', {}, tools.get_store_overview());
      const rankings = (ov.data['zoneRankings'] as { zoneId: string; name: string; occupancy: number; capacityLimit: number; occupancyRatio: number }[]) ?? [];
      const offlineFeeds = (ov.data['offlineFeeds'] as { scopeId: string }[]) ?? [];
      const lines = [
        rtPrefix,
        '【分区拥挤度诊断】在已覆盖且在线的经营分区中（按在场人数 / 教学容量基准排序）：',
        ...rankings.slice(0, 5).map((z) => `· ${z.name}（${z.zoneId}）：在场 ${z.occupancy} 人 / 容量基准 ${z.capacityLimit} 人（${Math.round(z.occupancyRatio * 100)}%）`),
      ];
      if (offlineFeeds.length > 0) {
        const blind = offlineFeeds.map((f) => f.scopeId).join('、');
        lines.push(`注意：以下区域存在采集离线盲区，未参与排名且不可视作无人：${blind}。`);
        cannotJudge.push(`离线盲区未参与排名：${blind}`);
      }
      return { answer: lines.filter(Boolean).join('\n'), mode: 'rules-local', toolCalls, evidence, cannotJudge };
    }

    // 5) 收银诊断（指定收银区或最忙收银区）
    if (wantsQueue && !wantsAttention) {
      const targetCheckout = zoneIdIn(question)?.includes('checkout') ? zoneIdIn(question) : undefined;
      const coRes = track('get_checkout_status', { checkoutZoneId: targetCheckout }, tools.get_checkout_status({ checkoutZoneId: targetCheckout }));
      track('query_runtime_events', { targetId: targetCheckout, limit: 8 }, tools.query_runtime_events({ targetId: targetCheckout, limit: 8 }));
      const co = coRes.data['checkout'] as RuntimeCheckoutView | undefined;
      if (coRes.status === 'UNKNOWN' || !co) {
        cannotJudge.push(coRes.message ?? '收银观测缺失');
        return {
          answer: [rtPrefix, `【收银诊断】不能判断：${coRes.message ?? '收银区观测未知'}`].filter(Boolean).join('\n'),
          mode: 'rules-local',
          toolCalls,
          evidence,
          cannotJudge,
        };
      }
      const capPerMin = Number((co.openLanes * (co.serviceRatePerLanePerMin ?? 1.1)).toFixed(2));
      const demandExceedsCap = (co.arrivalRatePerMin ?? 0) > capPerMin;
      return {
        answer: [
          rtPrefix,
          `【收银队列诊断 · ${co.name}（${co.zoneId}）】`,
          `· 当前等候队列 ${co.queueLength} 人，在服 ${co.inServiceCount} 人，开台 ${co.openLanes}/${co.totalLanes} 条，可用空闲持证支援员工 ${co.qualifiedAvailableStaff} 人`,
          `· 近 15 分钟到达率 ${co.arrivalRatePerMin} 人/分 vs 当前开台处理能力约 ${capPerMin} 人/分（${demandExceedsCap ? '到达率高于当前服务能力，正在形成积压' : '到达率低于当前处理能力，队列正随服务消退'}）`,
          `· 已完成平均等待 ${co.avgCompletedWaitMin} 分 · 当前最久等待 ${co.longestCurrentWaitMin} 分 · 预计清队列等待 ${co.estimatedWaitMin ?? '—'} 分`,
          evidence.length > 0 ? `证据：${cite(evidence)}` : '',
          '如需评估增开通道效果，请问“假设增开 1 条收银通道对比三方案”或在右侧「方案对比」执行分叉推演。',
        ]
          .filter(Boolean)
          .join('\n'),
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge,
      };
    }
  }

  // --- Legacy 兼容路径（保证既有 Agent 测试与旧模式 100% 回归通过） ---
  if (wantsCompare) {
    const compare = track('compare_scenarios', { seed: DEFAULT_AGENT_SEED }, tools.compare_scenarios({ seed: DEFAULT_AGENT_SEED }));
    if (compare.status === 'OK') {
      const scenarios = (compare.data['scenarios'] as { name: string; ok: boolean; avgWaitMin?: { mean: number }; why?: string }[]) ?? [];
      const lines = scenarios.map((s) => (s.ok ? `· ${s.name}：预测平均等待 ${s.avgWaitMin?.mean} 分钟` : `· ${s.name}：无法仿真（${s.why}）`));
      return {
        answer: [
          '【模拟情景对比】基于当前快照、相同种子与客流假设的三方案（不是真实预测）：',
          ...lines,
          `假设与模型版本见方案明细（assumptions）。${evidence.length > 0 ? `证据：${cite(evidence)}` : ''}`,
          '店长确认后可在方案工作台生成模拟任务单（审批由人触发）。',
        ].join('\n'),
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge,
      };
    }
    cannotJudge.push(compare.message ?? '仿真基线缺失');
  }

  const simMatch = /调\s*(\d+)\s*人/.exec(question);
  if (simMatch !== null) {
    const extra = Math.max(1, Math.min(9, Number.parseInt(simMatch[1] ?? '1', 10)));
    const compare = track('compare_scenarios', { seed: DEFAULT_AGENT_SEED }, tools.compare_scenarios({ seed: DEFAULT_AGENT_SEED }));
    const lanesOpenNow = Number(compare.data['lanesOpenNow'] ?? 4);
    const scenario: CheckoutScenario = {
      name: `调 ${extra} 人支援收银`,
      lanesOpen: lanesOpenNow,
      extraStaff: extra,
      horizonMin: 30,
      staffWageCnyPerHour: TEACHING_WAGE_CNY_PER_HOUR,
    };
    const sim = track('simulate_intervention', { scenario }, tools.simulate_intervention({ scenario }));
    if (sim.status === 'OK') {
      const result = sim.data['scenario'] as {
        metrics: { avgWaitMin: { mean: number }; p95WaitMin: { mean: number }; maxBacklog: { mean: number } };
        extraStaffHours: number;
        extraCostCny: number | null;
        assumptions: Record<string, unknown>;
      };
      return {
        answer: [
          `【模拟情景】${scenario.name}（开放 ${lanesOpenNow} 条通道 + ${extra} 名调配人手，30 分钟窗口）：`,
          `· 预测平均等待 ${result.metrics.avgWaitMin.mean} 分钟，P95 ${result.metrics.p95WaitMin.mean} 分钟，最大积压 ${result.metrics.maxBacklog.mean} 人`,
          `· 调人工时 ${result.extraStaffHours} 小时${result.extraCostCny !== null ? `，成本约 ${result.extraCostCny} 元（${String(result.assumptions['costBasis'])}）` : '（未提供时薪假设，成本未核算）'}`,
          `假设与模型版本见 assumptions；这是模拟情景，不是真实预测。${evidence.length > 0 ? `证据：${cite(evidence)}` : ''}`,
          '如需落地请到「方案对比」页送店长审批（审批由人触发）。',
        ].join('\n'),
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge,
      };
    }
    return {
      answer: [
        `【模拟情景】${scenario.name} 无法执行：${sim.message ?? '约束校验未通过'}`,
        '如需放开该方案，请先补齐对应信号（岗位资格/员工在岗），或调整方案参数后再试。',
        `${evidence.length > 0 ? `证据：${cite(evidence)}` : ''}`,
      ].join('\n'),
      mode: 'rules-local',
      toolCalls,
      evidence,
      cannotJudge,
    };
  }

  if (wantsGap) {
    const zoneId = zoneIdIn(question);
    if (zoneId !== undefined) {
      const gap = track('explain_data_gap', { zoneId }, tools.explain_data_gap({ zoneId }));
      return {
        answer: [gap.message ?? '该分区数据状态未知', gap.evidence.length > 0 ? `证据：${cite(gap.evidence)}` : '', '建议：见上方原因与补采建议。'].filter(Boolean).join('\n'),
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge,
      };
    }
    const overview = track('get_store_overview', {}, tools.get_store_overview());
    const zones = (overview.data['zones'] as { zoneId: string; unknownMetrics: number; staleMetrics: number; freshnessMin: number | null }[]) ?? [];
    const problemZones = zones.filter((z) => z.unknownMetrics > 0 || z.staleMetrics > 0);
    if (problemZones.length === 0) {
      return {
        answer: '当前各分区没有报告数据盲区；如需逐分区核查请指明分区 ID（如 zone-checkout）。',
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge,
      };
    }
    return {
      answer: [
        '以下分区存在数据盲区或过期信号：',
        ...problemZones.map((z) => `· ${z.zoneId}：UNKNOWN 指标 ${z.unknownMetrics} 个，过期信号 ${z.staleMetrics} 条，最后观测 ${z.freshnessMin === null ? '无记录' : `${Math.round(z.freshnessMin)} 分钟前`}`),
        '盲区不等于"没有人"，只代表系统无法观测。',
      ].join('\n'),
      mode: 'rules-local',
      toolCalls,
      evidence,
      cannotJudge,
    };
  }

  if (wantsStock) {
    const alerts = track('query_operational_alerts', {}, tools.query_operational_alerts());
    const stockAlerts = ((alerts.data['alerts'] as { zoneId: string; reason: string; severity: string; metric: string }[]) ?? []).filter((a) => a.metric.includes('stock'));
    if (stockAlerts.length > 0) {
      return {
        answer: [`缺货风险信号：`, ...stockAlerts.map((a) => `· ${a.zoneId}（${a.severity}）：${a.reason}`), `证据：${cite(alerts.evidence)}`].join('\n'),
        mode: 'rules-local',
        toolCalls,
        evidence,
        cannotJudge,
      };
    }
    cannotJudge.push('当前没有触阈的缺货风险信号；若要判断具体分区，请提供分区 ID 与库存指标窗口');
  }

  if (wantsQueue || wantsAttention) {
    const overview = track('get_store_overview', {}, tools.get_store_overview());
    const zones = (overview.data['zones'] as { zoneId: string; zoneType: string; queueLength: number | null; freshnessMin: number | null }[]) ?? [];
    const checkout = zones.find((z) => z.zoneType === 'CHECKOUT');
    const alerts = (overview.data['topAlerts'] as { zoneId: string; severity: string; reason: string }[]) ?? [];
    const lines: string[] = [rtPrefix, '【全店概况】当前最需要关注的信号：'].filter(Boolean);
    lines.push(...(alerts.length > 0 ? alerts.map((a) => `· ${a.zoneId}（${a.severity}）：${a.reason}`) : ['· 暂无触阈告警']));
    if (checkout !== undefined) {
      lines.push(
        checkout.queueLength === null
          ? `· 收银区 ${checkout.zoneId}：队列数据 UNKNOWN（不能声称没人或没拥堵）`
          : `· 收银区 ${checkout.zoneId}：当前队列 ${checkout.queueLength} 人`,
      );
    } else {
      cannotJudge.push('布局中没有 CHECKOUT 分区');
    }
    if (evidence.length > 0) lines.push(`证据：${cite(evidence)}`);
    lines.push('数据不足的部分已如实标注 UNKNOWN；如需 what-if 请问"假设增开 1 条收银通道会怎样"或"F077 哪些商品缺货"');
    return { answer: lines.join('\n'), mode: 'rules-local', toolCalls, evidence, cannotJudge };
  }

  const overview = track('get_store_overview', {}, tools.get_store_overview());
  return {
    answer: [
      rtPrefix,
      '未识别出具体意图，给出全店概况：',
      `· 快照 ${String(overview.data['snapshotId'])}（${String(overview.data['atTime'])}）`,
      `· 触阈告警 ${((overview.data['topAlerts'] as unknown[]) ?? []).length} 条；可问"哪里最需要关注"、"为什么北侧收银区排这么久"、"F077 哪些商品缺货"、"哪里最拥堵"、"假设增开 1 条收银通道"`,
      cannotJudge.length > 0 ? `· 无法判断：${cannotJudge.join('；')}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    mode: 'rules-local',
    toolCalls,
    evidence,
    cannotJudge,
  };
}
