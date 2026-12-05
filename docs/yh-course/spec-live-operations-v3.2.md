YH-TwinOps v3.2 — Live Operations Twin / 持续营业与异常事件仿真
状态：Implementation-ready SPEC（实施前必须核对依赖与运行基线）
日期：2026-11-25
仓库：https://github.com/Zhanghoks/YH-TwinOps
建议开发分支：`feat/yh-live-operations-runtime`
建议仓库内路径：`docs/yh-course/spec-live-operations-v3.2.md`
当前已核实 main：e3313264c186015cac87ab32b6094719b38bd143
未合并依赖：PR #4，`feat/yh-product-placement-domain` @ 59d70165eb050f05dba877e843542d915d376bbc
本项目所有营业、异常、顾客和交易数据均为合成教学数据；非永辉官方系统，未接真实企业系统或个人追踪数据。

0. 决策摘要（强制先读）
0.1 唯一目标
把目前“按时间计算经营指标、独立播放顾客动画”的 YH-TwinOps，升级为持续运行、有状态、可回放、可干预的超市运营数字孪生。

系统在无需店长连续操作的情况下模拟正常营业：开店、顾客进入、浏览及取货、进入收银队列、完成交易或放弃、离店、员工补货、到货、闭店、跨日继续营业。在正常运行过程中，系统按情景机制注入偶发事件，例如客流突增导致收银拥堵、某个 SKU 售罄、补货延迟、局部拥挤、数据源离线。店长和 Agent 从同一份孪生证据定位问题，进行方案仿真、人工审批、模拟执行，并观察后续运行是否改善。

主循环： 合成需求与运营事件 → 状态更新 → 观测信号 → 3D 与看板 → 异常检测 → Agent 诊断 → what-if 分支仿真 → 人工审批 → 模拟任务执行 → 新事件 → 下一时刻状态。

不得用每秒随机改变 KPI、定时切换预制大屏、直接把红色告警加在界面上、固定 28 个角色循环走路等方式冒充上述闭环。
0.2 非目标
- 不重做现有 130×100m 密集候选场景、Three.js 资产或右侧 Agent UI 的整体视觉设计。
- 不批量替换货架，不自动扩大已核验的 596 货位，也不把装饰物算作 SKU、库存或销售。
- 不实现真实永辉 POS/ERP 接口、生产排班写入、摄像头采集、支付、真实采购或消费者个人识别。
- 不做全店精确微观人群动力学、完整供应链、复杂冷链热力学、多智能体社会行为仿真。
- 不引入 Kafka、Redis、微服务、强制外部数据库等 P0 不需要的基础设施。不重构上游 Storewright/StoreX/StoreX-Chain；历史归档另立任务。
- 不将已知的合成仿真结果表述成企业经营实测结果，不虚构性能或收益。
0.3 分级交付
优先级	必须交付
P0	共用 TypeScript runtime；完整营业日循环；由购物与收银产生交易；分区在场、队列、有限 SKU 库存与补货；自动/手动异常；事件日志与回放；共享孪生数据；Agent 查询、收银/补货 what-if；批准后模拟执行与效果反馈；离线降级；验收
P1	冷柜异常及更复杂员工任务、促销/到货模型；更多陈列与库存覆盖；趋势统计深化；更精细顾客路径、数据源适配和长期存储
P2	经授权真实数据接入、现场校准、多门店、生产权限治理；独立于课程 P0 评估


P0 重点是整个店都能看，两个干预场景能做深：收银高峰和缺货补货。其他异常至少做到检测、定位与诚实解释，不要求每类都实现完整优化算法。
1. 当前仓库审计与实施基线
1.1 核实结果
本规格编写时，远端 main 仍为 e331326；PR #4 处于 OPEN、未合并，head 为 59d7016。PR #4 描述报告 npm run check 通过（根 804 项、Web 38 项），并有 Firefox 软件 WebGL2 实际验收截图，但配置要求的 Chrome Playwright 三项在浏览器启动阶段失败。此次仅审阅远端源码与报告，未自行运行测试；不能称最新版本已通过完整浏览器矩阵。GitHub Actions 查询未返回运行记录。PR #2 静态 UI 稿不作为本轮依赖。

合并门禁： 优先由维护者审查并批准 PR #4，合并后从更新的 main 新建本分支，记录真实新 SHA。若需先做 v3.2，则只能经维护者确认在 PR #4 的固定 head 上建立 stacked 分支，PR 明确以 v3.1 分支为 base，等待 v3.1 合并后再调整 base；不得直接把 PR #4 当作 main，擅自 merge、force push 或重复开发商品契约。若仓库更新，重新核对文件与接口，记录差异后再实施。
1.2 当前实现与需要修改的接缝（实际路径）
文件（main @ e331326）	实际能力 / 缺口	v3.2 处理
apps/web/src/operatingModel.ts	08–22 点工作日/周末 14 小时预设曲线；`buildOperatingScenario`；5 个 DEMO-* 库存按线性预算扣减	保留曲线作为需求参数及 legacy 教学对照，不再作为新运行模式的已实现交易、队列、库存事实
apps/web/src/operatingClock.ts	buildLiveOperatingScenario(now) 从北京时间确定性分配分钟值；`liveOperatingSignals` 生成最近 60 分钟信号；没有可持续事件状态	新增共享 runtime clock 与适配器；legacy 随钟模式可保留，不与新模式混用
apps/web/src/useOperatingClock.ts	对齐浏览器分钟、focus/visibility 恢复校时	在新模式替换成订阅 runtime；墙钟只用于调度速度、UI 连接状态，不决定营业日期
apps/web/src/App.tsx	incidentMode / followClock / 手动情景三个分支；计算 projectTwinState 与 createAgentTools；已有三兄弟视图和 3D 控件	新 runtime mode 成为默认入口（feature flag 可回退）；维护一个 session context，事件与快照订阅不重建整个工作台
apps/web/src/state.ts、`synthetic.ts`	Zustand 选择和图层；两种固定异常信号注入，独立 18:00 演示	Zustand 不持有第二份营业真相；按钮映射为 runtime 命令，legacy 仍独立
apps/web/src/scene/StoreCustomers.tsx、`customerMotion.ts`	28 个沿固定短路线往返的低模角色；源码明确不是实际客流仿真	复用模型、实例合批、净空检查和动画姿态；以 runtime 顾客状态驱动采样展示
apps/web/src/scene/Scene.tsx、`DetailedStore.tsx`、`planningLayout.ts`	单一 R3F Canvas；密集 130×100m 布局、80×50m 基线、既有试换、LOD 与外部场景	保留既有几何、ID、相机和试摆行为；新增数据叠加/顾客采样/队列层，不修改默认布局
apps/web/src/ui/OperatingAnalytics.tsx、`OperationsDashboard.tsx`	经营看板，消费 OperatingScenario	增加 adapter/view model，累计、时段和趋势都从同一 runtime 事件计算
apps/web/src/ui/SelectionInfo.tsx	当前选中区域/设施读数；main 仍静态 import baseline layout	用当前 run 的有效布局和 snapshot；v3.1 的修复与商品详情必须保留
packages/contracts/src/index.ts	TwinSignal、`StoreLayout`、`TwinSnapshot`、四类数据语义与证据	新建 runtime 契约并兼容旧契约；新增明确口径的指标，SKU 粒度保持独立
packages/twin-state/src/index.ts	projectTwinState、默认 8/15 人队列告警、窗口聚合、过期 UNKNOWN	复用投影；新模式提供 run-scoped 去重、时间边界、事件级证据及告警生命周期；避免最新设施读数充当分区总量
packages/simulation/src/index.ts	checkoutBaseline 默认选第一个 CHECKOUT，`runCheckoutScenario` 共享 FIFO + 指数服务时间、默认 5 次复制	保留旧测试；支持指定收银区；新模式使用同一 runtime kernel 分叉推演，不能只比较与当前状态脱节的固定方案
packages/agent/src/tools.ts、`rules.ts`、`pi-adapter.ts`	9 个工具；本地规则/可选 pi-ai；A/B/C 三种收银方案	增加运行上下文、事件和异常证据、指定目标的仿真；保留无 Key 路径、真实工具轨迹和只读原则
apps/api/src/agent.ts、`main.ts`、`approvals.ts`	Agent API 接收客户端 layout/signals；审批保存本地 JSON、任务单与回滚记录	新模式服务端按 runId/revision 取可信 snapshot，不信任客户端提供库存/仿真结果；批准与执行分离并真实入事件日志


1.3 PR #4 的实际依赖（必须复用）
packages/contracts/src/merchandising.ts 定义 ProductDefinition、`FixtureSlot`、`ProductPlacement`、`SkuStockObservation`、`SkuInventoryReading`、`MerchandisingSnapshot`。`packages/merchandising/src/authority.ts` 通过固定密集布局的真实 ID/尺寸/朝向与编译台账验证 596 货位，服务端拒绝不可信陈列。`inventory.ts` 实现按时间投影，`useMerchandisingDemo.ts` 目前可注入 7 件、有效 5 分钟的合成观测。`packages/agent/src/merchandise-tools.ts` 提供两个只读工具。

v3.2 必须将新库存读数接到这套契约，而不是复制另一个 16 SKU 目录。PR #4 的提交校验目前只允许 synthetic-stock-fixture 来源；runtime 生成的观测应走服务端可信内部适配器（或明确的独立 validator），不可简单把任意浏览器来源加入白名单。保留原有 v3.1 试摆本地持久化和未知库存语义。不要把 596 个候选陈列位置扩大为全店库存覆盖。
1.4 审阅入口（固定版本）
- main 的 AGENTS.md
- 运营模型 · 营业时钟 · 现有校准说明
- 顾客运动 · 顾客渲染
- Twin State · 收银仿真 · Agent tools
- v3.1 商品契约 · v3.1 陈列授权 · PR #4 验收记录
- 课程主线 Issue #1（仍开放）。本轮应新增独立 issue，勿覆盖其历史要求。
2. 产品体验：一座一直营业的超市
2.1 默认工作台
保留已实现的「3D 孪生 / 经营看板 / 商品目录」三视图与右侧 Agent。顶部原情景区改为小型控制栏：
- 模拟营业中 · 第 1 天 · 周五 08:32（时间为虚拟北京时间，非真实墙钟）；
- 开始/暂停、继续、单步 1 分钟；倍率 1×、60×、120×、360×（倍率含义：每实际秒推进多少模拟秒）；默认 120×，完整 24 小时约 12 分钟，14 小时营业约 7 分钟，性能限制时如实显示实际推进速度；
- 自动跨日（默认开）、模式 正常营业 / 自动异常 / 教学异常演示、当前数据来源、连接状态；
- 时间轴 当前 / 历史回放 / 方案预演；回到当前按钮；重置运行需明确确认，产生新的 runId。
默认可在初始化成功后启动「自动异常」运行；正常模式可明确关闭异常注入。若沿用上次未结束的运行，显示恢复的时间与状态，不自动新建第二个会话。夜间也属于循环：闭店后不再进入新顾客，完成在场客人的结账/离店，随后补货、收货和准备次日。不得一到 22:00 就将队列、库存和未处理任务直接清零。
2.2 三个运行模式（不要混淆）
模式	行为
NORMAL	正常营业曲线 + 随机但可复现的个体购物差异 + 常规补货；不强制异常。自然超阈值仍可告警。
AUTO_INCIDENTS	正常营业 + 按种子选择并调度 0–3 个计划异常/日（最多同时 2 个，参数可配置）；异常可能自然缓解或等待处理。
SCRIPTED_DEMO	固定种子、确定的异常计划与可验证的前置条件，用于课程演示；同一事件在相同条件下可复现。若前置条件不满足应记录 SKIPPED，而非强行制造告警。


三个模式使用同一内核、同一事件模型与同一视图。旧「随钟模拟」「18:00 异常教学」作为 legacy 比较入口或测试兼容层保留，默认新运行不依赖其固定快照。模式切换涉及运行配置变更时创建新 run，不能混用日志和 Agent 历史。
2.3 店长每天看到什么？
- 顾客逐步进入商场，选择商品，购物区客流和占用动态变化。
- 交易完成才增长销售额；累计进店、成交单数、客单价、转化率具有一致口径。
- 收银区各自形成队列，开放通道与服务速度决定等待；拥堵不是预设红色。
- 商品随着取货、结账、补货、到货产生状态变化；缺货时对应货架显示风险及证据，而非把渲染模型数量当库存。
- 日志展示经营事件与异常事件。Agent 可按区域查询并关联事件时间线。
- 管理者审批调配收银员或补货任务后，模拟系统真的执行，随后可观测队列消退或货架库存恢复；如执行不及时、条件不满足或仿真无改善，则展示失败/持续异常，而不是保证成功。
2.4 课程范围说明
全店具备分区级经营感知，但 SKU/货位级库存只能覆盖已建立可靠教学映射的区域。先用 v3.1 五试点及原始 SKU 打通精细链路；其他销售区使用明确标注的区域级合成商品池（不虚构真实货位），展示覆盖率。无需模拟真实永辉数万 SKU 才能证明业务闭环。课程论文将全店状态感知作为平台能力，以收银拥堵和货架缺货的干预闭环作为具体业务验证。
3. 总体架构与依赖方向
```mermaid
flowchart TB
    CONF[版本化布局、商品/货位、营业参数、seed] --> RT[Operating Runtime / 确定性事件内核]
    CLOCK[独立模拟时钟与命令队列] --> RT
    INCIDENT[异常计划器/注入命令] --> RT
    RT --> LOG[(Run-scoped 事件日志与 Checkpoint)]
    RT --> STATE[运营真值状态/仅内核使用]
    STATE --> ADAPTER[模拟 POS、客流、库存、设备观测适配]
    ADAPTER --> TWIN[TwinSignal + SKU 观测 → TwinSnapshot]
    TWIN --> VIEW[3D / 经营看板 / 商品详情 / 告警]
    TWIN --> AGENT[现有 Agent + 运行时查询工具]
    LOG --> EVIDENCE[有权限的事件/历史证据查询]
    EVIDENCE --> AGENT
    AGENT --> FORK[从指定 revision 分叉 what-if]
    FORK --> RT2[相同内核的独立副本]
    RT2 --> COMPARE[比较指标/假设/方案草案]
    COMPARE --> APPROVE[人审沙盒]
    APPROVE --> COMMAND[幂等执行命令]
    COMMAND --> RT
```
架构原则： TypeScript 模块化单体，不引入第二套大模型框架或 Three.js 渲染器。计算逻辑可以在 Node 和浏览器两端运行；同一个 run 只有一个权威写入者。运行真值、观测信号、视觉代理以及 what-if 状态是四个不同概念，绝不可相互冒充。
3.1 建议目录（NEW 表示待新增）
packages/
  contracts/src/
    operating-runtime.ts            # NEW，Zod schema 与类型，index.ts 导出
    merchandising.ts                # v3.1 已有，复用
  operating-runtime/                # NEW @yh/operating-runtime
    package.json
    src/
      index.ts
      config.ts                     # 参数校验与种子/版本
      clock.ts                      # 纯 tick 推进，不使用真实定时器
      rng.ts                        # 按域/事件稳定 key 的随机数
      events.ts                     # 事件创建/校验/排序
      state.ts                      # 初始化、reducer、守恒检查
      engine.ts                     # advance / dispatch / checkpoint
      demand.ts                     # 分时到店、购物篮、需求模型
      shoppers.ts                   # 生命周期与逻辑路径
      checkout.ts                   # 排队、服务、人员/通道
      inventory.ts                  # 货架/后仓/篮内库存、补货与收货
      incidents.ts                  # 异常计划/效果与生命周期
      metrics.ts                    # 流量/存量指标及窗口聚合
      projection.ts                 # TwinSignal + SKU 观测 + RuntimeView
      alerts.ts                     # 生命周期、迟滞、证据
      experiment.ts                 # 隔离分叉、对照实验
      replay.ts                     # checkpoint + log 重建
      *.test.ts
  twin-state/src/                   # 复用，不塞入运行引擎
  merchandising/src/                # v3.1 依赖，接入可信库存读数
  simulation/src/                   # 旧收银 DES 兼容及公共工具
  agent/src/                        # 运行上下文查询与仿真工具
apps/
  api/src/
    runtime/                        # NEW scheduler、store、routes、session、stream
    main.ts                         # 注册 YH 专属路由
    agent.ts                        # 从可信运行读取上下文
    approvals.ts                    # 保留旧记录，增加运行任务的关联与执行状态
  web/src/
    runtime/                        # NEW runtime client、local/remote transport、selectors
    ui/RuntimeControls.tsx          # NEW
    ui/IncidentTimeline.tsx          # NEW，优先嵌入现有告警工作区
    ui/RuntimeReplay.tsx             # NEW，轻量回放控制
    scene/RuntimeCustomers.tsx      # NEW 或扩展 StoreCustomers；单一 Canvas
    ...                             # 修改实际已有组件，避免重复页面
  ...                               # 上游遗留模块不改
 data/runtime/                      # NEW 版本化配置、情景模板；不提交运行日志
 docs/yh-course/
   spec-live-operations-v3.2.md
   live-runtime-model.md
   live-runtime-validation.md
   evidence/v3.2/                   # 实际测试/截图、性能条件
 e2e/yh-live-operations.spec.ts     # NEW，真实浏览器关键链路
先核对现有导出和 TS 配置，路径建议不是强制新增同名重复文件。`@yh/operating-runtime` 只依赖契约/必要共享纯计算，不 import apps/web、React、Fastify、Three.js、浏览器 API 或 Node 文件系统；依赖方向由 UI/API 向纯内核，禁止循环依赖。Zod 使用仓库现有依赖；npm workspace 与类型检查要实际纳入新包。
3.2 运行部署选择（P0）
正常联网/本机开发：Fastify apps/api 为权威，单进程内 scheduler 推进多个受限的教学 run，HTTP 读/命令、SSE 推送新 revision；使用现有 Vite /api 代理。默认支持一个活动演示 run；不需要多租户或后台服务集群。SSE 不支持时可用短轮询同一 revision，不能重开另一个运行。

离线：若 API 初始化不可达，明确提示「本机离线模拟」，用同一纯内核在浏览器 Web Worker 内执行；审批沙盒也明确本地。在线运行中断时，不得静默启动一个同 runId 的本地 runtime：冻结最后已收到的快照、显示连接断开，重连以权威 revision 恢复。若用户主动选择离线副本，从已知 checkpoint 创建新 runId，标明来源、不与服务端合并。P0 允许离线会话临时存储（如未做 IndexedDB，要明确刷新会丢失），在线需支持进程恢复。避免在两个标签页建立重复计时器/重复扣库存。

运行数据写入专用 ignored 目录；简单 append-only JSONL + 原子 checkpoint 文件足够，抽象 RuntimeRepository，不在 P0 强制引入 PostgreSQL。异常写入失败时暂停、提示并保留最近可信 revision，不继续伪装运行。正式环境的认证、持久化和多进程锁为后续，P0 后端仍仅本机/受控沙盒。
4. 模拟时钟、日循环与会话
4.1 单一逻辑时钟
- 全部业务时间使用整数 simMinute 或整数毫秒，UTC ISO 持久化、`Asia/Shanghai` 展示；外部墙钟只负责触发调度。默认从一个固定教学日期的 08:00 开始，种子 42 可配置。星期从虚拟日期计算，不因宿主日期或用户时区改变。
- 业务 tick = 1 模拟分钟；tick 内按计划事件的秒级时间和固定优先顺序执行，保持收银服务时间和同时到达的顺序。单位换算集中，不以动画帧驱动业务。
- advance(nMinutes) 为纯/确定性操作，循环内部不得使用 Date.now()、`Math.random()`、无排序 Map 遍历、`setTimeout`。scheduler 用单调墙钟差值/倍率累积欠账，分批推进（建议每批最多 5–10 模拟分钟），避免 UI 卡顿；超负荷时减速并披露，不能丢 tick。
- pause 停止所有营业事件推进；`resume` 不自动补算暂停期；`step(1)` 在暂停时仅推进一个 tick。倍率调整只改变调度，不改变相同 seed/tick 的业务结果。动画由最近两个 pose 插值，暂停时角色及业务状态冻结；独立室外天气/车流可继续或另有开关，但不改变业务状态。
- autoLoop=true 次日继续营业，虚拟日期向前而非反复重置同一日。`autoLoop=false` 完成当日闭店/清场及结算后暂停；重启/重置需用户明确操作，记录来源与新 runId。
4.2 一天的阶段（参数可配置）
虚拟时间	阶段	业务动作
00:00–07:00	CLOSED	门店停止对客；夜间收货按计划，不产生客流/销售
07:00–08:00	PREOPEN	到货、上架、设备检查、员工班次交接、准备开店
08:00–10:00	OPEN	首批顾客入场、生鲜/早餐需求、正常补货
10:00–14:00	OPEN	上午/午间业务变化
14:00–17:00	OPEN	相对平稳、补货、客流变化
17:00–20:00	OPEN	晚高峰，按计划可能出现收银/库存事件
20:00–22:00	OPEN	客流回落、关店前售卖
22:00 起	DRAINING	停止新入店；队列与已在场购物者完成或取消；最多配置 30–60 模拟分钟，到期剩余顾客明确离店及归还篮内商品
清场后–次日	CLOSED	日结、记录经营报表、处理回收商品/未完任务、计划次日到货


午夜由 BusinessDayStarted/`BusinessDayClosed` 明确记录日界线；已完成日销售不能覆盖。日累计归属于事件发生的业务日；P0 默认 DRAINING 在 23:00 前完成（配置拒绝跨午夜清场窗口），否则明确结算规则。库存、设备状态、正在进行的补货/未处理事件等跨日保留，队列只能由已记录的离店/服务完成变为 0；不能每次重新绘制页面就重置库存。库存入库须由有数量的计划/收货事件产生，不得在换日瞬间凭空恢复初始数量。

若演示需要「再演示同一个营业日」，提供显式 restart from seed 创建新 run，不将其称为跨日续跑。
4.3 确定性与身份
runId 与 seed 不同；runId 用于隔离存储、命令、证据与审批，seed 用于可复现随机过程。每个 run 固定 modelVersion、`layoutRevision`、`catalogRevision`、`configHash`、起始日期与时刻、scenarioMode；序号 revision/tick 单调递增，eventId 唯一。使用 keyed PRNG（例如 hash(seed, dayIndex, domain, entityKey, occurrenceIndex)）区分 arrivals/baskets/service/incidents/deliveries；不能因某方案多调用一次 RNG 就改变后续全部顾客到达。通过重新运行相同配置/种子对比去除 runId 和墙钟审计字段后的 canonical state hash。新模型版本不直接用旧版本逻辑重放旧 checkpoint：提示不可重放或明确版本迁移。
5. 核心数据契约（建议 TypeScript，落地以 Zod schema + 单测为准）
export type RuntimeMode = 'NORMAL' | 'AUTO_INCIDENTS' | 'SCRIPTED_DEMO';
export type BusinessPhase = 'PREOPEN' | 'OPEN' | 'DRAINING' | 'CLOSED';
export type ExecutionMode = 'RUNNING' | 'PAUSED' | 'STOPPED' | 'ERROR';
export type ShopperPhase = 'ENTERING' | 'SHOPPING' | 'TO_CHECKOUT' |
  'QUEUED' | 'IN_SERVICE' | 'EXITING' | 'EXITED';

export interface RunConfig {
  seed: number;
  modelVersion: string;
  storeId: string;
  layoutRevision: string;
  catalogRevision: string;
  startAt: string; // UTC ISO, valid date
  openMinute: number; // 480
  closeMinute: number; // 1320
  drainMaxMin: number;
  autoLoop: boolean;
  mode: RuntimeMode;
  profileId: string;
  synthetic: true;
}
export interface RuntimeRef {
  runId: string;
  revision: number;
  simAt: string;
  layoutRevision: string;
  modelVersion: string;
  // snapshotId is scoped to this run and revision, not the legacy signal digest alone.
  snapshotId: string;
}
export interface EventEnvelope<TType extends string, TPayload> {
  schemaVersion: 1;
  eventId: string;
  runId: string;
  seq: number;
  at: string;
  type: TType;
  payload: TPayload;
  causeEventId?: string;
  incidentId?: string;
  commandId?: string;
  synthetic: true;
}
// Use discriminated union of all registered event types with strict payload schemas.
export interface StockKey {
  storeId: string;
  sku: string;
  // `FIXTURE` only for registered fixture+SKU association; otherwise use ZONE_POOL.
  scope: 'FIXTURE' | 'ZONE_POOL';
  zoneId: string;
  fixtureId?: string;
}
export interface StockState {
  key: StockKey;
  shelfAvailable: number; // physical sellable shelf units
  backroomAvailable: number; // dedicated logical inventory pool
  reservedInBasket: number;
  returnsPending: number;
  replenishmentInTransit: number;
  displayCapacity: number | null; // independently configured teaching limit, not mesh count
  reorderPoint: number;
  targetShelf: number;
  // Incoming order is not on-hand until received.
}
export interface RuntimeCommand {
  commandId: string;
  runId: string;
  expectedRevision: number;
  // Explicit discriminated command union in implementation.
  type: 'PAUSE' | 'RESUME' | 'STEP' | 'SET_SPEED' | 'INJECT_INCIDENT' |
    'APPLY_APPROVED_ACTION' | 'CANCEL_PENDING_ACTION';
  payload: unknown;
}
unknown above is only schematic placeholder for a command discriminated union; implementation must parse known payload fields, not bypass typing. Runtime state includes clock/business phase、active shoppers and baskets、zone occupancy、lane service/queues、staff roster/tasks、stock pools、open incidents/effects、feed health、day counters、scheduled events、PRNG keys/cursors、layout/catalog revision. RuntimeView returns a bounded UI projection (not full truth); RuntimeRef + TwinSnapshot + optional MerchandisingSnapshot share the same as-of time. No client can submit unvalidated state and have it become authority.
5.1 必须的事件类型（P0）
域	事件	最少 payload / 因果作用
营业	BusinessDayStarted, StoreOpened, StoreClosing, BusinessDayClosed	businessDate、阶段、事件序号；初始化日计数/归档，不覆写库存
客流	ShopperEntered, ShopperMovedZone, ShopperExited	synthetic visitId、from/to zone；入店/在场/离店守恒
选购	ItemRequested, ItemPicked, DemandUnfulfilled, BasketReturned	visitId、stock key、sku、qty；需求、库存、篮内商品流转
收银	CheckoutQueued, CheckoutServiceStarted, CheckoutServiceCompleted, CheckoutAbandoned	visitId、checkoutZoneId、laneId（如适用）、时间/服务时长、等待；队列及任务推进
交易	SaleCompleted	transactionId、visitId、checkoutZoneId、line items（sourceStockKey/sku/qty/unitPriceCents）、totalCents；一次事务提交，只记成功交易
库存	DeliveryScheduled, DeliveryReceived, ReplenishmentRequested, ReplenishmentStarted, ReplenishmentCompleted, ReturnedToShelf	SKU/stock key、数量、taskId、人员、来源/目标，收货才增加存量
人员/设备	StaffShiftChanged, LaneOpened, LaneClosed, TaskScheduled, TaskCompleted, TaskFailed	staffId、岗位资格、laneId、时间、任务 ID、原因
异常	IncidentScheduled, IncidentStarted, IncidentEffectEnded, IncidentResolved, IncidentSkipped	incidentId、类型、target、参数版本、起止时刻、原因；作用是改变可执行的业务因素
采集	FeedOffline, FeedRestored, SignalEmitted（可通过批次或引用表达）	sourceId、domain、影响范围、观测证据、时间；不改隐藏运行真值
管理	ActionApproved, ActionScheduled, ActionApplied, ActionRejected, ActionExpired, ActionCompleted, ActionCancelled	planId、commandId、baseRef、target、约束检查、执行/结束时刻、结果


事件名允许按仓库实际规范统一，但语义不能缺失。内部事件与公开观察证据可分为两个 stream；对高频 SignalEmitted 使用每分钟分区批次或从事件投影可重建，不能因此产生两套库存/销售事实。所有改变状态的事件可由 reducer 重建，不依赖浏览器内随机或 Date.now()。
5.2 数据真值与观测语义
层	能看到什么
内核模拟真值	合成顾客、库存台账、任务、计划事件与真实模拟因素；用于确定性计算，隐藏未被观测的故障原因
信号观测	POS、区域计数、库存盘点、设备状态、员工系统；各自采集节奏与覆盖范围；明确 synthetic:true
UI/Agent	TwinSnapshot、SKU readings、公开事件证据；未知与过期不得补数字，不能直接读取内核隐藏参数来冒充诊断
What-if	从冻结运行状态分叉，根据已知证据、披露的估计和假设推演；未知必要输入则拒绝或明确假设，结果 SIMULATED


默认 runtime 生成的模拟读数为 kind: SIMULATED, synthetic: true, scenarioId, modelVersion；模拟采集源的教学传感器读数可按现有契约标为 OBSERVED + synthetic:true，UI 需显示“合成观测”；估计占用/等待使用 ESTIMATED + synthetic:true + confidence 与方法说明。此处 confidence 是教学模型参数，不是经现场验证的精度。统一提供 sourceId, observedAt, ingestedAt, validUntil, evidenceIds；UNKNOWN 一律 null。离线/延迟不得继续每 tick 发正常值，不得把上一值当当前值。保留原有四类信号契约。新库存读数走 SkuStockObservation，不把不同 SKU 写进相同 fixture+metric 的 stock_level 而被覆盖。
6. 正常营业的业务模型（必须建立因果关系）
6.1 参数与数据初始化
现有 operatingModel.ts 的到店数组、分区权重、客单参考可作为版本化合成 profile 的参数，不是本轮已发生的销售。文档 operating-data-calibration.md 记录过工作日 3712 人/2699 单/236073.76 元、周末 4976 人/3687 单/348023.32 元等旧模型推演，不能把这些数值直接作为新内核必须逐分钟复制的结果；先记录基线，运行新模型后以范围、守恒和趋势进行校准。
- 需求 profile：每小时基础到达率、工作日/周末差异、时段及随机扰动、购物清单大小、分区访问权重、停留时间、放弃等待阈值。使用有限且可复现的参数。
- 商品 profile：优先 v3.1 可信 16 个 seed SKU（13 个有试点关联）；可补充明确 SIM-POOL-* 区域商品以覆盖其他销售区，独立于商品目录显示的示意模型，不冒充真实 SKU/货架。价格、补货点、起始数量、后仓供应、单位及版本写入配置。P0 建议 20–60 个逻辑 SKU/商品池，具体由已核验分类及覆盖决定，不强制凭空填满。所有数量整数“件”，生鲜按合成销售包装/计量单位简化（非散称重量模拟）。
- v3.1 原 DEMO-P01 等五个 legacy 样本与 YH-DEMO-* seed 商品不同。不要因为名字相似就合并 ID。明确映射或只在 legacy 模式保留，v3.2 新看板库存从运行台账产生。
- 设施覆盖：针对 getMerchandisingAuthority(layout) 确认的五试点采用 fixture scope；其余分区使用 ZONE_POOL。未覆盖设施和商品没有库存数据，显示 UNKNOWN；统计缺货率明确分母为已跟踪可用库存 SKU，不得宣称全店所有 SKU 缺货率。无可靠商品映射时不自动把全部装饰模型登记为 SKU。
- 收银区按有效 StoreLayout 读取真实教学 lane 容量，员工班次与岗位资格独立配置，禁止使用同一员工同时占两个岗位；记录可调入人员的原岗位。P0 使用聚合排班和匿名 synthetic staffId，无现实人员信息。
建议将 profile JSON 分为 demand、`catalogEconomics`、`stockPools`、`staffRoster`、`sensorCoverage`、`incidentPolicy`、`alertPolicy`。启动时校验关联、有限值、正数、上限、温区和版本；配置不合法拒绝启动，不能偷偷生成默认数量覆盖。
6.2 顾客生命周期
```mermaid
stateDiagram-v2
    [*] --> Entering
    Entering --> Shopping
    Shopping --> Shopping: 下一分区 / 取货 / 未满足需求
    Shopping --> ToCheckout: 有商品
    Shopping --> Exiting: 未购买离店
    ToCheckout --> Queued
    Queued --> InService: 可用且具资质通道
    Queued --> Exiting: 放弃并归还篮内商品
    InService --> Exiting: 结账交易完成
    Exiting --> Exited
    Exited --> [*]
```
按虚拟时间和 profile 产生到店计划（例如每分钟 Poisson 到达，或以确定性整数配额加可复现扰动），每个顾客有 visitId、入店时刻、购物意图（若干 SKU/区域及数量）、当前 zone、下个计划事件、购物篮、checkout target、等待起点。只追踪教学虚拟访客，不保留真实个人标识或生物数据。

到店时增加门店 entrants；跨分区记录 ShopperMovedZone，而非重新计入进店；在场人数由 active 状态计算。顾客可以不购买或因超出等待阈值放弃。分区间路径采用已校验的门店逻辑连通图、停留时间和可达节点；P0 不要求全路径微观避障，不能从局部动画断言真实客流动线或销售提升。若路线不可达，返回未完成/明确 fallback，并保留理由。

购物篮大小与商品选择使用固定种子；缺货时可记 unmet demand，P0 可以跳过未满足商品，不必引入复杂替代模型。销售不可超过可用库存。完成购物才转入收银或离店。顾客不允许在已经 EXITED 后再次取货、成交或计入在场。
6.3 收银模型：队列必须随服务变化
针对每一个收银区独立维护 FIFO 等候队列、已开放 lane、服务中的 visitId、服务结束时间、员工在岗/资格、故障停用状态。不要沿用 checkoutBaseline 取第一个 CHECKOUT 的默认行为来回答指定区域问题。
- 到达率来自顾客购物完成后实际进入该收银区的 CheckoutQueued，而不是当分钟已完成交易数的倒推；店内其他区顾客不得被重复计作收银到达。
- 空闲且合规的通道从 FIFO 取下一位，服务时间由篮内件数与该 lane 的可复现处理速率决定（可用现有指数服务时间模型简化，说明假设）。服务开始记录 wait，完成产生交易并释放 lane。排队超时可离开，商品按归还流程处理。
- 服务率可由模型参数 + 最近已完成服务时长估计，单位为 人/分钟/通道；等待显示已完成等待的滚动均值、当前最久等待及有依据的预计等待，三者不能混写。
- 开放通道 ≤ 当前布局容量、可用设备、实际在岗且合格员工；新增通道不是凭空新增服务能力。若关停正在服务的 lane，标为 draining，完成当前顾客后关闭；恢复时检查人员资格。
- 队列平衡（等待队列不含服务中）：`Q_end = Q_start + arrivals - serviceStarts - abandonments`；在服人数 B_end = B_start + serviceStarts - completions - explicitInterruptions。累计完成小票等于唯一 SaleCompleted 的成功交易数。
- 零客流、零开台、全部占用、容量不足、闭店清场、调入员工后恢复原岗位都必须有明确处理与测试。
6.4 库存与补货模型
库存不是画面里有多少商品。对跟踪 SKU/stock key 设置独立的合成起始库存、货架上限、后仓数量、补货点；以整数台账变更，绝不依据 instanced mesh 数量计算。

一次商品取货：`shelfAvailable -= qty; reservedInBasket += qty`；交易完成：`reservedInBasket -= qty; sold += qty`，只在此时确认销售金额。放弃购物：`reservedInBasket -= qty; returnsPending += qty`，随后通过 ReturnedToShelf 或后仓归还；不直接重建库存。补货任务开始时从后仓转到 inTransit（锁定数量），完成后在容量约束下转入货架；超出容量的剩余返还后仓且事件可见。任务失败/取消时返还已预留物料，不丢失。

opening + received - sold - waste/explicitAdjustment = shelfAvailable + backroomAvailable + reservedInBasket + returnsPending + replenishmentInTransit，按 stock key/sku 守恒（跨货位转移需两端同一事务、store-level 汇总守恒）。P0 可不实现 waste，但不能静默删除。所有库存分量非负，货架库存≤独立 displayCapacity（若未知则不可用于承诺可填满）。收货仅在 DeliveryReceived 增加；无供应时创建未满足补货需求并明确“后仓无货”，不能用补货按钮制造库存。

常规补货：当 shelfAvailable ≤ reorderPoint 且后仓有货、有可用员工时，创建一个补货任务，准备/移动时间例如 3–12 模拟分钟；相同 stock key 只允许一项活动任务。手动/异常干预进入同一任务系统，不绕过规则。夜间或计划日内到货从配置生成，迟到用事件明确表示。未批准的 v3.1 商品试摆不改变正式库存；若需要让用户登记商品参与一轮营业，必须在开始新 run 时验证其 SKU/货位/模板并建立显式的合成初始台账，P0 可先仅运行 seed 数据；已进行中的试摆仍隔离为视觉沙盒。
6.5 POS 与 KPI 口径
SaleCompleted 以整数分记录商品行与总额，交易唯一键幂等；销售额总和 = 行数量 × 成交单价（分），每条行按取货所在销售区域归属，收银区另计结账工作量，不把同一销售再加一次。
指标	计算口径
今日进店 / 离店 / 在场	unique visitId 入店事件数 / 离店数 / active 顾客数；`在场 = 入店 - 离店`，分区互斥占用
今日成交单 / 销售额 / 客单价	已完成交易数 / sum(totalCents) / revenueCents÷transactions；无成交显示 —，非假数字
转化率	同一已结束进店 cohort 的购买比例，分母仅已离店顾客；若沿用“今日成交单÷今日进店”则必须明确为当日成交/进店比，不能与 cohort 混用
分区客流 / 在场	区域进入事件（可重复进入，单位人次） / 当前在该区的 unique visits；区域客流和不必等于入店数，在场分区和必须等于已归区在场数，另列过渡区
收银等待 / 队列 / 通道	实际模拟 queue/service state、滚动统计及可用通道，不用固定高峰系数生成当前值
库存 / 缺货率 / 未满足需求	独立库存读数、覆盖 SKU 分母、实际 DemandUnfulfilled，区分无数据、货架空、整店无货
日趋势 / 预测	已完成分钟/小时按事件汇总；未来由隔离推演产生并标注；不能把未来成交算入今日累计


OperatingAnalytics 用 runtime adapter 获取上述同一快照及窗口统计；旧 OperatingScenario 如保留适配外形，字段语义需明确。展示“模拟营业状态”而不是“真实 POS 实时”。旧每日预设总数仅作 profile 校准参考。
7. 异常引擎：自动制造有业务原因的意外情况
7.1 异常生命周期
```mermaid
flowchart LR
  S[SCHEDULED] --> A[ACTIVE: 因素改变]
  A --> D[指标恶化]
  D --> W[告警触发]
  W --> H[人工确认/Agent 分析]
  H --> I[可选干预执行]
  A --> E[EFFECT_ENDED: 外生因素结束]
  I --> R[RECOVERING: 状态逐步改善]
  E --> R
  R --> C[RESOLVED: 指标达恢复条件]
  R --> W
```
Incident 是外生事件与执行状态，不是 Alert。系统内部知道异常计划，但店长/Agent 只看公开的相关事件与有效信号。异常计划到时引入需求/服务/供应/采集等因素的变化；告警由观测指标与规则生成。结束因素不等于异常解决，例如客流冲击结束后原有队列仍需清空；后仓补货恢复后仍需等待任务完成；数据断线恢复也需要重新观测。每类异常记录影响范围、触发时刻、持续时间、强度、资源影响、恢复条件；限制并发、冷却时间，确定性生成。未知证据不能自动被当成零风险。
7.2 P0 必须实现的异常模板
下面阈值、倍率、时长都是建议教学参数，必须在配置中标注，经过固定情景测试校准后使用；不是永辉实际告警标准。
类型 / incidentType	对运行内核的作用（禁止直接写最终 KPI）	可见异常 / 恢复	管理者可操作
收银高峰冲击 CHECKOUT_SURGE	选定 checkoutZone；在 15–30 分钟窗口让真实模拟购物完成/到达意图集中，或改变预定顾客收银选择权重；不得凭空增加队列人数、重复顾客或超出全店在场人数。可叠加真实合成高峰入店波动但须先经过购物停留。	到达率>服务能力后实际积压；队列达到 8/15 人阈值持续判定；回落后按恢复规则关闭告警。	调入具资质员工并增开空闲 lane；30 分钟租约后复位
严重缺货 SKU_STOCKOUT	选择已跟踪、具足够潜在需求的 SKU/fixture，短时提高选择权重/数量，或设置该 SKU 常规补货延迟/漏到货；必须通过顾客取货逐步耗尽，不能直接把库存设成 0。	shelf=0、出现实际未满足需求，显示后仓是否有货；若补货恢复且库存>0、近期未满足需求消退，告警恢复。	优先补货，缩短受阻任务但必须有可用后仓物料/员工；无货如实反馈，不假装恢复
局部拥挤 ZONE_CROWDING	对一个可达经营区增加来访权重或浏览停留时间（例如 15 分钟）；不凭空增加全店在场人数，改变的是已有顾客的访问路径/停留计划。	区域占用超过独立配置的教学容量或密度阈值；恢复后逐步下降。	Agent 查证、建议疏导/分流；P0 仅诊断，真正可执行路径干预列 P1
观测中断 SENSOR_OFFLINE	停止对应数据 adapter 的新读数；可以先发布明确在线状态为 0，然后 UNKNOWN 或随 TTL 过期；内部实际经营继续。	数据覆盖下降、过期、未知；禁止将无客流读数当 0 人/缺货已解决。恢复时采集新观测，恢复覆盖。	教学按钮恢复信号源，或等待计划恢复；Agent 明确数据盲区


P1 增加 CHECKOUT_LANE_FAILURE（通道暂不可用）、`DELIVERY_DELAY`（到货计划延误）、`STAFF_SHORTAGE`（班次缺员）、`COLD_CHAIN_ALERT`（设备告警/合成温度模型）。如果 P0 增加冷链，应仅通过可解释的设备状态与温度演化模型触发，不能编造保鲜或能耗改善。不得把未来异常预告和真实观测混写。
7.3 自动异常调度
planIncidents(config, dayIndex, seed, eligibleTargets) 在新营业日生成该日预定时刻、目标与参数，事件队列按虚拟时间启动。随机选择必须来自独立的 incidents PRNG 域，避免 UI 帧率、用户查询或仿真分叉影响异常。初始策略：0–3 个/日（配置可指定 1–2），同一类型/目标 60 模拟分钟冷却；最多 2 个活动异常；避免在 CLOSED/临近清场时制造顾客异常。目标必须存在于当日布局、被覆盖且前置条件可用。自动模式应同时包含正常运营日与异常日，不是一直报警。可调试开关展示计划时刻，只在教学控制面板可见，不将未公开原因直接喂给 Agent。

手动按钮「模拟收银客流突增」「模拟某商品严重缺货」「模拟某区拥挤」「模拟数据源离线」→ 弹出选区/SKU、强度/时长，或使用经校验的默认 preset；命令进入队列，下一 tick 生效；记录 manual 来源、操作者为教学管理者。暂停期间显示“待生效”，不偷偷推进时间。已有相同目标事件时拒绝重复或合并（明确规则），不重复乘倍数。手动取消异常仅结束外生因素，不能清空既有队列或补齐库存。
7.4 推荐固定答辩情景（SCRIPTED_DEMO）
使用同一内核，固定 seed 和明确校准参数，确保必要的候选目标可用；先测试，再将实际测得数值写入证据文件。
虚拟时刻（建议，可通过校准调整）	事件
D1 08:00–09:40	正常营业，不强制告警；可观察入店、交易、补货变化
D1 10:00	CHECKOUT_SURGE 目标 zone-checkout_n（若布局校验存在且有可调配人/空闲台）；逐步形成积压，店长可暂停
事件后	Agent 查当前队列、到达/服务率与员工；对比不干预/增开 1 条或 2 条合法通道；店长批准；推进观察
D1 14:00	SKU_STOCKOUT 在 F077 某个已核验且有后仓库存的常温 SKU；正常补货被延迟、需求驱动货架耗尽，用户批准加急补货
D1 17:00	ZONE_CROWDING 生鲜区（可选教学脚本项）；看数据热力层与 Agent 诊断
D1 19:00	SENSOR_OFFLINE 影响一个区域计数源；等过期或恢复信号，验证 UNKNOWN
D1 22:00–D2 08:00	清场、日结、明确到货补货、跨日继续，保留历史与库存


此表不声称 10 点必有某个固定排队人数。必须让正常和异常 profile 形成可检验差异；如果目标前置条件不能满足，应调配置并记录原因，不能在 UI 伪造期望值。3–5 分钟视频可选择从脚本的已记录 checkpoint 进入某个时刻，或提高倍率，不能声称原本每次都在真实时间运行。
7.5 告警规则与数据覆盖
复用现有 8/15 人队列阈值作为教学基线，增加滞后与恢复机制（例：连续 2 个分钟 tick 达 WARNING/CRITICAL；队列低于 8 连续 3 分钟且有效数据才 resolved）。明确老规则兼容，不能让 v3.2 新旧规则产生同一事件的两条重复告警。
- QUEUE_HIGH：有效队列值与持续时间，证据包含队列、到达率、服务率/可用通道；等待指标可辅助但不直接编造原因。
- SHELF_STOCKOUT：被跟踪 SKU 的有效读数为 0，最近 5 分钟有未满足需求或持续低库存达到阈值；区分 shelf=0/backroom>0 和 shelf/backroom 都=0；覆盖未知时不作缺货断言。
- ZONE_CROWDING：有效区域在场数 / 明确登记的教学容量，连续阈值（如 0.8、1.0）；分母未知就 UNKNOWN，不将店铺总面积当通道面积。3D 色值来自同规则/指标，不另写视觉密度告警。
- DATA_GAP：来源离线、缺失或超过 TTL，标示 UNKNOWN/STALE；恢复须有新观测。与经营异常并列，数据断线不能自动 resolved 经营告警。
每条告警用 alertEpisodeId（run+rule+target+首次触发时刻）稳定追踪，状态 OPEN / ACKNOWLEDGED / RECOVERING / RESOLVED，保存 firstSeen/lastSeen/peak/lastEvidenceIds、incidentId（仅已公开因果证据可见）、关联任务。店长“确认已读”不能等同解决。恢复后再次发生生成新 episode。老 TwinSnapshot.alerts 兼容现有 UI，可从 episode 投影当前 open alerts；完整历史单独读取。
8. 孪生信号与统一数据源
8.1 采集适配层
每次业务推进后，由 projectRuntimeView/`emitRuntimeSignals` 将状态映射成现有 TwinSignal 和独立 SKU 观测。建议 cadence：
数据源	周期 / 触发	口径
synthetic POS	每笔成交立即进入事件，分钟聚合	增量金额（元）、小票数、SKU 数量；无交易且源正常时可产生 0 增量
synthetic traffic	每分钟	入店/离店/分区进入增量与在场 gauge 分开
synthetic checkout	每分钟 + lane 变更	queue length、arrival rate、service rate、open lanes、资格、等待口径
synthetic stock	库存变更 + 每 1–5 分钟有效观测	SkuStockObservation，PR #4 契约；货架库存单位件，后仓是独立作用域
synthetic equipment / staff	每 1–5 分钟或状态变化	设备在线、温度（若有模拟）、员工任务状态


信号 ID 使用 run/时间/来源/scope/metric/version，观测及接收时间都≤snapshot 时间才可见；允许按事件时间排序、乱序/重复输入处理。冲突 ID 不可隐式重写；记录错误。`TwinSignal.kind=SIMULATED` 必须带 scenarioId/modelVersion。数据 dropout 后该 scope 的新信号停止；当前指标进入 UNKNOWN，历史有效交易仍可统计但应披露窗口覆盖缺失，不声称完整。
8.2 聚合与快照的工程修复
现有 projectTwinState 按 zone/fixture/metric 聚合，分区无指标时可能取最近设施读数为代表；现有 sumMetricInWindow 只按时间与指标筛选，不足以作为 v3.2 完整账本汇总。新模式必须建立专用规范化读数选择/窗口聚合：
1. 先校验 storeId、runId、layoutRevision、scope、zone 与 fixture 归属、单位及 metric 类型；排除其他 run、未来观测/接收，canonical UTC 时间比较使用 epoch。
2. 去重（同 ID 同内容幂等，冲突拒绝）并选定唯一聚合口径，禁止 store/zone/fixture 或金额增量/累计值重复求和；gauge 不得按分钟累加当作流量。旧 zone fallback 明确只可代表 fixture 读数，不可标为分区总量。
3. event log 是所有增量事实来源；同一快照生成 dashboard、Agent 和场景读数。`TwinSnapshot` 使用 snapshotId 加 run/revision 的显式绑定；不要只凭旧 hash 对布局版本、库存和审批状态做判断。
4. 维护短窗口（例如近 60 分钟）信号缓存和日累计聚合；历史查询通过 replay/query 索引，不把完整历史每次发到浏览器，也不要每分钟重复把 840 分钟的原始事件全部序列化给 LLM。
5. 库存向 v3.1 projectSkuInventory / projectMerchandisingState 提交当前可信、有限的观测集合及所需最后读数。既有 1000 条观察/1000 货位/64 商品预算不是可以忽略的常数：使用最新读数与分页历史，真实需要扩大时修改契约及测试，而非每 tick 无限累积进 DTO。保留历史在 runtime 日志，不依赖 v3.1 的浏览器 stock 数组。
6. P0 对后仓和未挂货架的逻辑池增加独立 RuntimeStockReading，不假设 SkuStockObservation 已支持 BACKROOM/ZONE_POOL；其 fixtureId 必填、单位“件”。货架观察对 v3.1 投影适配，后仓/区域池查询由 runtime 工具返回。温区与 SKU ID 不因渲染切换改变。
8.3 客户端显示状态
统一 RuntimeView 内容：ref、phase、mode、connectionStatus、dailyKpis、recentSeries、zoneStates、checkoutStates、stockCoverage、alerts、incidentPublicSummaries、activeTasks、`renderSamples`（有上限）。3D 只消费 view，Agent 只消费冻结证据引用，任何组件不能自行生成“独立的模拟销售”。在没有观测覆盖的区，状态叠加显示灰色或虚线，不直接用隐藏真值渲染绿色“正常”。如果为了教学显示模拟真值，需要独立的明确「模型内部/教学调试」图层，不作为管理者决策证据。
9. Three.js 场景如何真正跟随运行状态
9.1 保留当前场景及组件
沿用 Scene.tsx 单一 Canvas、`DetailedStore.tsx` 既有合批/LOD、`planningLayout.ts` 密集布局与相机、外部建筑/道路、天气/车流及所有已验证的设施试换。不要修改现有 130×100m 候选空间坐标、原始 80×50m 基线文件或 fixtureId；不要将外部车流、天气假设当作运营证据（除非以后明确接入模型）。

本轮只加业务驱动层：`RuntimeCustomers`、`QueueActors`、`StockStatusOverlay`、`RuntimeZoneLayer`、`IncidentLocator`（可并入现有组件）。商品目录和组件检视不增加第二个 WebGL Canvas；现有 SVGRenderer 商品预览保留。
9.2 顾客与排队人物
原 buildCustomerRoutes(layout, decorations, 28) 只是视觉路线，不能继续让它决定所有新模式顾客的位置或人数。可复用角色几何及 customerPose 细节动画，新增从内核逻辑路径/区域节点映射到安全位置的适配层：
- RenderShopperSample 至少含匿名 visitId、`zoneId`、phase、位置或路径段、segmentStartAt/EndAt、queue/lane index（若处于收银区）。服务端传 bounded sample，不传所有顾客完整购物记录。
- 全景按固定稳定 hash 采样；近景优先选中区域/收银区。初始预算全景 64–120、局部最多 200 个视觉代理（依据性能调整，非经营人数）。每个真实模拟 visit 至多一个可视代理；不可凭空创建一个“顾客”来代表当前 UNKNOWN 的真实人数。显示“模拟在场 N 人 · 可视样本 M 人”，其中 N 如无有效观测则显示未知；教学调试图层可明确展示内部真值。
- ENTERING 从门口合法节点进入；SHOPPING 通过可通行路径或区域安全点移动；TO_CHECKOUT 向目标收银区；QUEUED 在该区合法等候带中按 FIFO 序排列；IN_SERVICE 定位到对应 lane 的服务位置；EXITING 向出口移动；EXITED 移除。业务 phase 随内核变化，不由人物动画完成回调触发交易。
- 队列沿经过验证的排队带布局，超出空间容量的部分用聚合标签（如“另有 18 位模拟等候”）表达；不能让模型穿越收银设备或与货架重叠，也不把画面溢出程度当作真实消防风险。检查有效布局、建筑障碍、试换设施、已登记装饰以及人体半径。
- 实现插值时钟：消费前后两个快照 pose，实时插值/快进适当合并；暂停/回放冻结；从回放回当前时校正到权威快照。切换视图不生成另一份 runtime、不重复进店。采样预算不足或没有可验证路径时优先显示聚合区域标记/热图，不伪造精确轨迹。
- 保留 legacy 28 人展示模式，明确它不是运行时样本；新模式不得同时渲染独立 28 人和 runtime 人群导致重复。
9.3 业务图层
图层	数据来源	UI 行为
无叠加	当前资产与布局	视觉清晰，保持现有渲染
在场/客流	当前 zone occupancy / 最近窗口 traffic increments	区域人数与人次分别显示；有数据区域淡色填充，缺失灰色
收银队列	queue length、lane status、等待、告警 episode	队列人物、通道开闭与聚合计数；一键定位异常收银区
库存	SKU 读数、货架与后仓覆盖	仅在已跟踪设施或区域池显示库存风险，未覆盖标记 UNKNOWN
销售强度	POS 分区增量、已成交金额/时间窗	标准化相对强度、明确窗口、单位及覆盖；与在场人数不是同一图层
数据覆盖	sources / freshness / missingness	已覆盖/过期/离线/未知，灰色不等于正常
设备（P1）	已定义设备遥测与事件	设备状态、异常位置、来源


所有图层共享告警阈值与状态选择器，不能由不同组件自行定义红色规则。当前存在 queue 图层视觉 5/12 与告警 8/15 的口径差异：新模式应统一颜色阈值或明确区分纯色阶与告警，禁止将颜色误读为告警。区域热力图首版是分区级占用可视化，不声称真实连续人流密度图。
9.4 商品模型与库存变化
- 保留「空设施 + 独立商品」的设计，继续复用 v3.1 可信货位和固定尺寸模型。绝不从可视实例数推导库存。
- F077 等已覆盖试点可使用“陈列占用示意”模式：通过独立库存读数对合法货位进行稳定可逆的视觉隐藏/显现或显示库存条；首版可仅用风险边框与详情，不需要把每一件售出物品都从场景移走。若实现视觉占用比例，必须标注代表性显示而非一件一模型，不能改变 ProductPlacement seed 台账/尺寸/原有试摆逻辑，也不能把不存在真实陈列映射的区域池强行对应到 mesh。
- 对单格试摆、同款填充、旧原型布局进行隔离：它们是视觉/陈列试验；运行时库存映射绑定 run 的 layoutRevision/catalogRevision。切换为不受支持的 80×50m 或修改物理布局，应提示“当前运行仍绑定密集布局”并允许只查看原型或确认创建新 run；禁止以相同 ID 混入另一布局库存。不得用运行快照覆盖原有本机单格试摆数据。
- 场景点选信息使用当前 run 的有效布局、对应 SKU、读数及来源/有效时间；Agent 上下文使用相同对象 ID 和 revision。没有观测时显示“库存未知”，而不是“0 件”。
10. Agent 升级：从静态问答到运行中决策
10.1 保持现有引擎及安全边界
沿用 @yh/agent 本地规则和 pi-ai 适配。无 LLM Key 时，核心两条诊断+仿真+人审链路必须通过本地规则和可操作的结构化 UI 完成。模型只理解自然语言、调用工具、组织证据，数值由确定性内核与查询工具产生。模型不得直接调用 advance、`inject`、`approve`、`apply`、库存写入或任意 JS；工具无外部生产写权限。

v3.1 的商品工具与服务端陈列验证必须保留。当前 askAgent 请求含 layout, signals, at；v3.2 在线模式新增 discriminated request，例如 {mode:'runtime', runId, revision, question, selection?}。API 从服务端存储取对应 run 快照、可用证据、库存投影及已注册 layout，拒绝客户端提交自造 inventory、forecast、signal 或事件。旧请求分支保留但不能进入新 runtime 审批。客户端离线用本地可信投影并标为离线。`selection` 只作上下文，必须校验有效 ID；不得默认浏览器提供的值可信。
10.2 Agent 上下文
每次提问固定 RuntimeRef、目标分区/设施/SKU（若用户选中）、用户选定时间窗、snapshot 和数据来源；不能在多工具调用中一边读取 T、一边用 T+1 的数值计算同一个结果。历史对话保留原回答的模拟时间与引用，不随运行更新改写。若后续追问基于另一时刻，应显示“基于当前 10:35；上次 10:29”并说明变化。运行 reset/更换 run 时必须隔离会话；同 run 普通 tick 不重建 Agent 组件。是否实现持久多轮 LLM history 由实现方案决定，若未完成须诚实标记，不可只显示聊天记录就宣称模型记得全部上下文。
10.3 工具接口（新增为建议名称，落地核对真实导出）
工具	输入 / 输出	要求
get_store_overview（复用）	当前 run / 分区状态 / 活动告警 / 覆盖	返回 snapshot ref + 证据
get_zone_snapshot（复用）	zoneId	当前经营与数据覆盖，不读取其他 run
query_sales, query_traffic（复用）	windowMin / scope	统一账本的增量数据，缺覆盖披露，不重复汇总
get_fixture_products, get_sku_inventory（v3.1）	fixtureId / sku	复用可信陈列；库存按时间、来源、作用域查询，不拿模型数量填充
query_operational_alerts, explain_data_gap（复用增强）	target / metric	展示活动 episode、最后有效读数及盲区；离线不推断现场为零
get_runtime_status	runId, revision（绑定上下文）	phase、虚拟时刻、数据时间范围、正在执行的公开任务
query_runtime_events	bounded window, type/target, limit/cursor	公开可追溯事件，时间、ID、关联范围，不泄露隐藏未来异常计划
get_checkout_status	checkoutZoneId	到达/服务、队列、lane、人员资格、等待与证据
get_stock_context	sku, fixtureId 或 zoneId	货架可售量、后仓可用量、补货任务、未满足需求；缺字段 UNKNOWN
simulate_runtime_intervention	目标、动作 union、horizonMin、seed（或运行配置）	从冻结 revision 分叉，返回 resultId、完整假设、指标/证据；不写当前运行
compare_runtime_scenarios	resultIds 或同 baseline 的动作列表	同一 baseline 配对比较，拒绝不同 run/revision 的结果
propose_runtime_action	verified resultId、actionId	返回待审批草案及约束；不批准、不执行；如模拟/约束失败不得返回成功草案


已有 simulate_intervention / compare_scenarios / propose_action_plan 可作为向新实现的兼容入口，避免同时向模型暴露含义相同但口径不同的两个工具。所有工具通过 registry schema 做输入/预算校验，pi adapter 的 JSON Schema、local rules、服务端与 UI 测试同步调整。事件查询、证据列表分页（默认 20，max 100），限制 horizon 10–120 分钟、每次最多 3 个候选、复制次数（建议 5，单次预演也可显式标注）、模型工具迭代（沿用现有配置上限）。返回 typed error、不能判断项，不能把一整天数万事件传给 LLM。UI 显示实际 tool call、参数摘要、结果状态与 evidence links，不播放虚假执行轨迹。
10.4 诊断规则和示例
收银： “为什么北侧收银区排这么久？” → 读取 get_checkout_status、近 15 分钟到达/服务、开放通道/人员、公开事件。若证据支持供需差，解释到达超过能力/排队累积；若只有队列值，不断言某个员工偷懒、客流突增或设备坏了。需要补充的未知字段明确列出。

缺货： “F077 哪些商品缺货？后仓有没有？” → get_fixture_products、`get_sku_inventory`、`get_stock_context`、近 15 分钟商品取货/未满足需求及补货任务。区分货架空、后仓有货、整店无货、库存数据缺失；不把示意陈列数当销售库存。后仓无证据时建议先盘点；没有物料时拒绝执行补货，而非给虚假成功结论。

拥挤： “哪里最拥堵？” → 获取全部覆盖区 occupancy、容量/覆盖与异常时间。未知区不能参加完整排名；只能说“已覆盖区域中……”，列出覆盖盲区。数据断线： “这里为什么没人？” → explain_data_gap，返回缺数据而非零人数，指出最后接收时刻和恢复建议。
10.5 右侧 UI 的最小改造
现有 AgentShell、AgentPanel、AlertsPanel、ComparePanel、ApprovalsPanel、Beautiful UI 基础控件保留。不要另建全新聊天产品。新增紧凑 context header（runId 可缩写、虚拟时间、当前对象、合成标记），点击告警定位对应 zone/fixture；一键“问 Agent”附带目标与证据 ID。仿真结果卡包含 baseline time、模型版本、方案对比、约束拒绝原因、可点击的“查看预演 / 提交审批”按钮。工具执行过程由实际请求驱动，事件与证据展开即可。Agent 告警中心不能因为每分钟刷新就重置用户输入、丢失对话或滚动位置。
11. What-if 仿真必须使用真实运行分支
11.1 分叉机制
原收银 DES runCheckoutScenario(snapshot, scenario, seed) 是单独的快照仿真工具；新模式应优先使用同一 OperatingRuntime 内核在冻结的 checkpoint 上分叉，而不是用另一套独立预设公式得出改善比例。

建议 API：
interface SimulationRequest {
  baseline: RuntimeRef;
  horizonMin: number;
  seed: number;
  replications: number;
  actions: RuntimeIntervention[];
}
// RuntimeIntervention: discriminated union with explicit target and constraints
// OPEN_LANE_WITH_STAFF / REPLENISH_SHELF / KEEP_CURRENT
function simulateWhatIf(input: SimulationRequest, baseline: RuntimeCheckpoint): ScenarioComparison;
- baseline 必须与服务端保存的 checkpoint/revision 匹配。分叉深拷贝运行状态、未来已公开计划/用于仿真的 exogenous profile、随机数域与待执行任务；候选分支独立 storage 或内存。仿真调用不能改变真实运行 clock、inventory、incident RNG、队列、日志及审批记录。
- baseline 与候选使用同一未来外生需求与外部事件采样，keyed PRNG 绑定顾客/事件，而不是靠两个不同顺序的 RNG stream 声称“同种子”。如果干预本身改变路由/购买，受影响的内生结果可以不同。冻结已知状态；若模型使用尚未观测的模拟真值来初始化内部状态，必须声明为“教学内核状态推演”，并对必要观测缺失拒绝决策或显式假设；不得把隐藏计划当成店长已知未来。
- 现状分支不新增待审批动作；候选动作通过同一执行约束。模拟开始时刻和执行延迟、持续时长一致。跨日/闭店遵循同一运行规则，若超 horizon 或不可执行需说明。
- 结果写入可信 resultId、baseline ref、configHash、seed(s)、modelVersion、assumptions、有效动作参数、指标分布和代表性 timeline；不能只保存 LLM 文本或前端自行传入的 summary。
- P0 使用配对 5 次复制（性能受限可先固定一份确定性演示，但注明是单次，不显示置信区间）；展示均值、标准差、范围，不能把 min/max 或 ±标准差称为统计置信区间。比较两方案时披露未完成顾客、剩余 backlog 和有效样本数，避免只统计已完成的短队列造成误导。
11.2 收银干预
目标必须显式指定某个 checkoutZoneId。方案 A 保持当前；B 在有空闲且可用 lane、有合格可调入员工时开一条；C 若满足约束则开两条或不同持续时长/调入方式。若资源不足，候选被拒绝，不生成与 A 相同却叫“增开”的结果。店长也可指定「调入 1 人 30 分钟」；每人对应至多一条新增有效服务通道，不能重复叠加 lanesOpen+extraStaff。使用人员 ID/岗位及 lane ID 显式映射，保留旧 DES 兼容测试。

指标：等候队列时间曲线、平均/P95 完成等待、期末积压、最高积压、完成交易人数、放弃率、员工增量工时、成本（明确教学时薪，可沿用 25 元/小时参考）。不得将收银改善直接声称为真实销售增量。若在相同外生需求下某方案效果不更好，按实际结果展示并说明样本和不确定性。
11.3 补货干预
目标为已验证 stock key（SKU + fixture 或区域池）；方案 A 维持当前任务调度；B 加急补货（可用后仓、有可调度员工、货架容量允许）；C 分批或不同补货数量（时间/容量允许时）。不向缺货 SKU 凭空注入库存。必须使用真实库存流转事件：后仓预留 → 运输 → 上架。若后仓不足，计划只能补可用数量或拒绝并提示到货需求；不可把未来未收货当作现货。

指标：货架缺货持续时间、未满足需求件数、恢复时间、后仓与货架剩余、模拟任务时长、额外员工工时；如报告可能减少的模拟流失需求，不能等同于已产生的销售金额。P0 不做自动生成真实采购订单或保质期优化。
11.4 场景预演
比较结果可在同一 3D 中切换到独立 scenario preview，使用不同标识与时间轴，显示对应队列/库存 timeline；不得把预演当作当前运营信号写进 live snapshot。提供回当前按钮；当前 run 可继续运行或暂停，UI 明确说明。历史回放只读，送审需要返回 live 并重新核验方案。
12. 人工审批与真实模拟反馈（闭环必做）
原 approvals.ts 的 JSON 记录、模拟任务单与 rollback 是有价值的起点，但它当前不会修改运行中的收银或库存。v3.2 不应只在审批按钮旁显示成功。
12.1 动作状态与审批状态分离
PENDING → APPROVED / REJECTED 是审批结果；另有 NOT_SCHEDULED → SCHEDULED → APPLIED/RUNNING → COMPLETED / FAILED / EXPIRED / CANCELLED 执行状态。批准成功不等于现场状态已改变。

审批草案必须绑定 runId, baselineRevision, snapshotId, resultId, actionHash, target, validityWindow。服务器读取自己生成的合法仿真结果构建草案，不信任前端 summary。`APPROVED` 由用户显式点击（课程模拟店长身份，非真正身份认证）；Agent 无批准权限。

批准时重查当前资源：相同 run 与 layout/catalog 版本、目标存在、人员资质/可用性、设备/库存容量、预算、未过期和未执行。运行自动推进时不要求因每次普通 tick 就无法审批：允许配置的短期有效窗口（建议 5 模拟分钟，UI 展示并鼓励暂停诊断），同时验证关键条件；若已过期或重要条件变化，返回 409 并提供重新仿真/送审入口。不同 run 或已 reset 的计划永不执行。
12.2 命令应用与幂等
批准动作以独立 commandId 进入 runtime 队列，下一合法 tick 生效。原有审批存储与 runtime 日志关联；必须解决跨文件写入中断：以 runtime 中的 ActionApproved/ActionScheduled/ActionApplied 事件和幂等命令 ledger 为执行依据，审批记录可从事件补齐/重建，或使用一个原子事务存储。重复审批/重发命令/服务端重启不可增加第二条通道、再次扣库存。拒绝、过期、失败的原因必须可见。
- 收银：安排具资格的指定员工、记录原岗位，准备延迟后开放指定空闲 lane；到期按租约结束，已有服务完成后关台，员工回原岗位。已成交交易不可被回滚删除。
- 补货：创建有明确数量和目标的任务，预留后仓并由人员执行；到时验证可用空间并上架，记录实际完成数量；若任务失败、撤回或过期返还已预留物料。若已上架，不得“回滚历史交易”；需明确的逆向物料转移命令（如未支持则拒绝撤销已执行库存操作）。
- 回滚：只允许取消未执行任务或合法补偿动作，保留所有历史记录；旧 v3.0 审批沙盒仅记录 rollback 的兼容行为，不可与新运行时“已恢复”混用。拒绝未支持操作并明确原因。
12.3 执行后的复盘
在 IncidentTimeline 与审批卡中关联 plan、任务、执行前后实际模拟状态、处理时间、数据来源。可比较执行后 5/15/30 模拟分钟的队列/缺货指标与基线/预演结果，展示差异和假设；只要运行尚未达到指定时刻就显示“待观察”。不把 forecast 数值当作已发生结果，也不保证处置一定恢复。异常关闭必须由实际后续指标满足恢复规则。
13. API、存储、恢复及可靠性
13.1 建议 API（新增路由，非当前已有）
Method / path	行为
POST /api/runtime/runs	校验 profile/layout/seed，创建 run，返回 initial ref；默认可启动或按请求暂停
GET /api/runtime/runs/:runId	权威 RuntimeView + clock/config 摘要
POST /api/runtime/runs/:runId/commands	校验 commandId/expectedRevision 及动作 payload；返回 ACCEPTED/REJECTED/duplicate；执行后异步 revision 可见
GET /api/runtime/runs/:runId/stream	SSE revision/delta；Last-Event-ID 续传或返回 full snapshot，断开后不双开 runtime
GET /api/runtime/runs/:runId/events?fromSeq=&limit=	公开事件分页，限定 run/时间/类型/目标；不公开隐藏未来计划
GET /api/runtime/runs/:runId/history?at=	从 checkpoint 和日志重建只读快照，返回实际可回放时刻
POST /api/runtime/runs/:runId/simulations	冻结 revision 执行 what-if，返回可信 resultId 或 typed error
GET /api/runtime/runs/:runId/simulations/:resultId	查询已存结果及 timeline，不允许跨 run 取错
POST /api/agent/ask	兼容 legacy 与 runtime 模式；runtime 只接受引用/问题/目标，不接受客户端伪造的内部状态
现有 /api/approvals 及 decision/rollback	向后兼容；新模式必须校验 run/result/action，审批后通过 runtime 命令执行


使用现有 Fastify，不引入新的 Python HTTP 服务。命令/事件输入 Zod strict 校验，限制请求长度、max candidates、window、速度、推进步数、运行数、有限数字、合法 ID。未知字段/目标拒绝，异常错误不将内部堆栈、模型凭证或带密钥的 URL 发送浏览器；服务端日志也应脱敏。默认本机 127.0.0.1 教学 API，跨域权限尽量限制；若暴露公网需要额外认证、授权、CSRF/CORS/速率限制，P0 不宣称已经生产安全。
13.2 存储与事件顺序
RuntimeRepository 至少提供 createRun/loadCheckpoint/appendBatch/loadEvents/saveCheckpoint/listRuns。按 runId 分目录，不使用用户原始文本拼路径。一个 run 的所有写入串行化；tick 在内存构建 event batch，通过守恒与 schema 后提交，批次提交前不能对外发布新 revision。写入日志与 checkpoint 使用原子/崩溃恢复策略；JSONL 尾部不完整记录隔离，完整已提交批次可复放，冲突/损坏需明确报错，不能静默清空。checkpoint 包含 lastSeq, state, configuration hash 与完整恢复所需的计划/随机域。可用 commit marker、原子日志段或等价轻量可靠实现，具体方案在 Sprint A ADR 说明并测试，不强制数据库。

启动恢复：从最后合法 checkpoint 开始 replay 其后的已提交事件；保存 paused/running 语义。进程停机期间默认虚拟时间冻结，重启后明确恢复或暂停待用户继续；不得按墙钟一次性补算不可控天数。回放不会改变当前状态，也不会重新发布已执行任务。run 重置新 ID，不删除既有已保存历史，除非独立有确认的清理操作。
13.3 限额与性能（目标，不是已测结果）
- P0 目标连续 7 个模拟日 headless soak，跨日一致；UI 默认保存至少最近 3 个完整模拟日 + 当前日的可回放历史，较早日期可按完整日归档/导出后清理。保留范围必须展示，不支持的历史返回可理解错误。不能因缓存裁剪丢失库存所需 checkpoint。
- 每 15 模拟分钟或关键边界（审批/日结）checkpoint；每分钟向 UI 推送一次最新业务视图，突发高倍率可合批/降频为 1–4 次/真实秒，seq/revision 不倒退。所有交易保留事件日志，图表使用小时/分钟聚合，SSE 单条 payload 建议 ≤250KB（实测后调整，注明）。
- 控制活跃顾客、计划队列和事件量。默认普通 profile 日约数千到店，maxActiveShoppers 建议 2,000、max concurrent incidents 2；超预算暂停或明确拒绝新需求并记录容量限制，不无声丢顾客或成交。已离店个体从活跃状态释放，事件与聚合保留。长期内存与运行时日志监控必须有上限/保留策略。
- 视觉场景依旧使用合批、LOD、demand rendering；不在每 tick 重新生成全店几何或挂载额外 Canvas。仅更新 pose/instance matrix/颜色/状态；隐藏页面降低渲染开销，服务器仍按运行策略推进。CPU/GPU 与浏览器分别实测，保留 WebGL2 不可用 fallback；不能用 fallback 截图声称 3D 渲染通过。
- 性能验收：记录运行设备、Node/浏览器版本、软件/硬件渲染、布局规模、活跃人数、推进速度、p50/p95 tick CPU 时间、内存、draw calls/FPS（真实浏览器测得才报告）。建议 headless 平均可支撑 120×，若达不到必须说明减速策略和实际倍速。禁止为达到数字删除业务事件或伪造性能。
14. 实施计划（按依赖排序，禁止一次重写）
Sprint 0 — 基线冻结、PR 依赖与架构决定
1. git remote -v，确认上游 origin 与 fork remote，所有 gh 操作显式 -R Zhanghoks/YH-TwinOps。
2. git status、`git fetch <fork-remote>`，核对 main 及 PR #4 最新 head；记录基线 SHA、PR 状态与用户批准的分支策略。先读 AGENTS.md 与 v3.1 验收文档。未经授权不合并 PR #4。
3. 运行当前基线 typecheck/test/build/E2E（失败保留日志；Chrome 缺失先如实处理，不能将不运行算通过）。截图现有 3D、经营看板、Agent、商品目录、F077 原/试摆。
4. 输出文件级计划、依赖 DAG、runtime data semantics ADR、迁移与回退计划。先决定 stock ledger、事件顺序、分叉 RNG 与 checkpoint 原子策略。用新的 docs/yh-course/live-runtime-model.md 记录。
Gate: 维护者确认实施依赖；v3.1 能复用；基线有可审查的证据；不能把新运行默认建立在未合并且未经批准的代码上。
Sprint A — 内核和单日正常营业
新增共享契约与 @yh/operating-runtime；先写 tests，再写 reducer、clock、events、RNG、demand、shopper、checkout、stock。实现最小正常日：进店 → 选购 → 排队 → 结账 → 离店 → 常规补货；日结/跨日保持库存；事件和聚合守恒。

Gate: 不需要 React、WebGL 或 LLM 即可 headless 运行 24h；相同 seed/tick 确定性；无负库存、重复小票、虚构补货或漏顾客；连续两天通过守恒。现有 @yh/simulation 测试不回归。
Sprint B — 异常、信号、存储、回放
实现四种 P0 异常模板与调度器、生命周期/迟滞、source health、信号 adapter、SKU 投影接入、runtime view、checkpoint/log/replay。提供正常/自动/固定教学三种配置和纯函数验收用例；准备 runtime 事件查询。

Gate: 正常和异常有可解释因果差异；四类事件可从计划或命令触发；断线变 UNKNOWN 而非 0；同 run replay 与当前 state hash 一致；连续 7 天 soak。
Sprint C — API/调度与前端统一状态
在 apps/api 接入 scheduler/repository/routes/stream，新增 local runtime worker fallback。前端建立 runtime client、统一 selector、控制栏、时间轴和事件列表；现有看板、3D 和 Agent 统一消费运行 ref。

Gate: 自动推进、暂停/单步/倍率/跨日、重启恢复/重连；两标签不重复推进；无服务端明确离线模式可用；legacy 原始功能保留；不重建页面导致聊天/场景丢状态。
Sprint D — 3D 业务联动与商品详情
复用现有模型实现状态驱动顾客采样、收银队列、区域占用与库存叠加、异常定位及详情。保持现有城市、天气、组件库、商品旋转、试换、空/满架、F077 单格与同款互斥。

Gate: 实际浏览器核验正常营业/严重拥堵/缺货/盲区/恢复；每个可见对象与 snapshot 对应；无第二个 WebGL Canvas；无画面穿模、固定 28 人冒充实时或重复人物；80×50 与 130×100 不混用陈列状态。
Sprint E — Agent 仿真和执行闭环
扩展 query tools、pi adapter、本地规则、冻结运行上下文、分叉 what-if、比较与草案。接入审批服务与 runtime 幂等执行；先完成收银，后完成补货；实际事件和处理后指标回流。

Gate: 两条完整闭环，未知数据下诚实拒绝；审批前 live state 不变；合法批准后实际增加服务能力/完成补货；非法或过期动作不执行；重复批准与重启不重复执行；结果可回放与复盘。LLM 无 Key 路径独立通过。
Sprint F — 回归、课程演示、提交
完成所有 AT，记录实际测试命令与日志、浏览器截图/录像、性能条件、已知限制。更新 README 中 YH 启动方式、运行模式、合成数据边界、课程成果说明；不把上游 README 的旧项目结构作为本轮无关重构目标。提交独立 PR、保留 AGPL-3.0 和新增代码署名，交维护者 review；未获授权不合并 main。
15. 验收矩阵 AT-01–AT-30（必须有测试证据）
ID	场景与步骤	可判定的验收标准
AT-01	同配置、同种子、同虚拟时刻重复运行	canonical state 与业务事件序列一致（排除 runId/墙钟审计差异）
AT-02	正常模式推进 08:00 至闭店	顾客入店、选购、成交、离店、常规补货均由事件产生；非每帧随机 KPI
AT-03	暂停→单步→继续→倍率切换	暂停无业务事件；单步恰好 1 tick；相同 tick 的结果不因倍率改变
AT-04	跨过闭店、午夜与第二天开店	无新闭店入场；队列以事件清场；历史保留；库存/未完任务跨日，收货明确
AT-05	7 个连续模拟日 soak	无 NaN/负数、重复交易、崩溃或无界活跃状态；记录实际内存/日志预算
AT-06	多顾客购物、放弃、成交	入店减离店=在场；分区占用一致；放弃商品返还；每顾客至多一笔完成交易
AT-07	多收银区同时服务、关闭/开台	每区队列及在服人数守恒；指定 zone 查询正确；通道与人员资格约束通过
AT-08	POS 金额与分区聚合	行数量×价格=小票金额；整店金额等于所有销售区归属汇总（整数分）；未来交易不计入已发生
AT-09	货架取货、补货、归还、到货	台账守恒、数量非负、容量正确；无后仓货时拒绝补货；模型数量不参与计算
AT-10	同 SKU 多货架/同货架多 SKU	不发生覆盖；fixture 与 zone pool 作用域隔离；未知为 null，非零库存
AT-11	自动异常模式多日运行	事件在已记录计划时刻生效，正常间隔存在，满足并发/冷却及目标前置条件；同 seed 可复现
AT-12	正常状态触发收银冲击	实际到达/服务差引起积压；告警由阈值+连续时间触发；不直接赋值队列
AT-13	触发缺货事件	需求和补货延迟使已跟踪 SKU 耗尽并出现 unmet demand；显示 shelf/后仓差异与证据
AT-14	触发局部拥挤	顾客转移/停留变化产生占用；全店在场守恒；区域告警与明确容量基准一致
AT-15	触发数据源离线再恢复	运营内部继续，观察端停止有效更新、显示 UNKNOWN/STALE；Agent 不说“0 人/正常”；恢复依靠新观测
AT-16	结束冲击但保留积压/缺货	仍处于告警或恢复中；满足恢复阈值才 resolved；episode 可追踪，确认已读不等于解决
AT-17	乱序/重复/跨 run/未来信号与重复金额	同事件幂等、冲突拒绝、跨 scope 隔离；不泄露未来观察；历史窗口完整性可核对
AT-18	当前时间回放至早期再返回	replay 状态与保存 hash 一致；历史只读；当前运行不被回放覆盖
AT-19	API 重启、网络断开重连、两标签页	按 checkpoint/log 续跑，无重复消费事件；断线显示、冻结 UI；不静默另起同 ID 本地运行
AT-20	3D 与经营看板切换、角色采样	同 revision 指标一致；采样数标注；单 Canvas，暂停与历史状态对应；无穿模/旧动画重复
AT-21	选择 F077 及其他设施查看数据	使用当前 run 布局和有效库存；可定位 SKU/证据；未覆盖设施 UNKNOWN；v3.1 596 货位不变
AT-22	Agent 询问收银异常、商品缺货	真实执行工具；明确时间/target/证据/合成性质；未知不补数，不读取隐藏计划当观测
AT-23	冻结时刻执行 A/B/C what-if	相同 baseline/外生样本，结果可复现；live state hash、clock、logs 与 PRNG 未被候选污染
AT-24	非法候选：员工不足、已全开、无库存、越预算	工具与服务端拒绝，原因显示；不得生成可执行审批草案
AT-25	批准收银方案并推进	实际 lane/staff 事件、资源约束、排队变化；租约结束恢复；报告实际与预演差异
AT-26	批准加急补货方案并推进	后仓→在途→货架的完整事件，数量守恒；缺货按证据恢复或诚实失败；不增加虚构库存
AT-27	过期/跨 run 草案、重复批准、重启重发、回滚	不重复增加通道或扣库存；失效拒绝；回滚仅取消/补偿并保留已成交历史
AT-28	无 LLM Key、离线、错误响应	核心本地规则问答和两种干预可操作；明确离线/失败；不泄露密钥、不假工具轨迹
AT-29	兼容性回归	3D/看板/目录、天气车流、组件预览、F077 单格/同款互斥、布局隔离、审批 legacy 流程保持；全仓检查结果如实记录
AT-30	实际浏览器端到端与课程视频	有正常、拥堵→仿真→审批→队列消退、缺货→补货→库存恢复、跨日与数据盲区的真实运行证据；未验证的设备/浏览器明确标记


AT-12、AT-13、AT-25、AT-26 用固定教学情景确保初始资源和冲击可达到条件；断言守恒与实际状态变化，而不是预设改善百分比。随机日的 KPI/效果不一定一致，必须按实际输出呈现。所有测试文件引用对应 AT 编号，输出一份 live-runtime-validation.md：测试位置、命令、实际结果、证据路径、未通过项与原因。
15.1 建议测试层次
1. 契约/纯函数：非法数值、ID/时间、状态机、FIFO、库存守恒、日结、PRNG、作用域、事件幂等及回放；fast-check 可复用仓库已有依赖。
2. Runtime integration：正常/四类异常、批准与恢复、what-if 隔离、跨日；固定 seed + 参数化 profile；禁止等待真实分钟完成测试，直接推进虚拟 clock。
3. API：请求预算与不可信输入、SSE revision、重连、命令幂等、存储失败、checkpoint/日志崩溃恢复、审批重验证。
4. Web：控制栏、current/replay/preview、告警与选中、商品证据、不同布局隔离、导航不会创建第二 runtime、Agent 聊天不随 tick 丢失；快照一致性断言。
5. Browser E2E：使用现有 playwright.yh.config.ts 约定扩展 testMatch；在测试中用受控单步/加速接口制造真实内核事件，不能 mock 掉仿真结果。记录 Canvas 真渲染及交互证据；若环境不支持 Chrome，可明确替代 Firefox 实际操作及未覆盖项，不计作原配置通过。
15.2 命令（以实际 workspace scripts 为准）
# 先确认正确 repo 与已批准基线；不得重写已有历史
npm ci
npm run check
npm run build -w @yh/web
npx playwright test -c playwright.yh.config.ts
# 新包纳入根 vitest include / typecheck；建议专项命令
npx vitest run packages/operating-runtime/src
# 本机完整启动
npm run api
# 另一终端
npm run web
新增 runtime headless CLI 或测试脚本（例如 scripts/yh-runtime-soak.ts），支持 profile/seed/模拟天数、输出 metrics JSON 与 invariant report，实际命令写入文档。不要提供不存在的 npm script 作为已可运行命令。全量测试耗时过长或历史模块失败必须单独说明；不为本轮通过而删除无关回归测试。
16. 课程答辩演示与验收证据
16.1 建议 3–5 分钟视频故事线
时间段	展示
0:00–0:35	完整 130×100m 合成门店开始营业；进店、交易、经营指标随时钟持续变化
0:35–1:15	教学情景产生收银冲击；显示实际模拟队列增长、事件来源、定位区域
1:15–2:05	Agent 读取队列、通道、人员和证据，运行配对 what-if，呈现约束与方案对比
2:05–2:40	店长批准并推进，实际模拟通道增开、队列逐步变化，任务和复盘记录可查
2:40–3:30	F077 某 SKU 货架售罄、后仓是否有货、Agent 建议补货，批准后通过事件逐步恢复
3:30–4:10	数据源离线 → UNKNOWN → 恢复，证明监测盲区不是零人数；切换历史回放
4:10–4:40	日结、跨日继续营业，强调空间—商品—经营状态—Agent 的统一模型及教学边界


可从已验证固定 checkpoint 切入两个事件，但须由真实运行日志或同内核生成；不拼接静态图伪装实时事件。视频里展示运行的虚拟时间/倍速和“合成模拟”标识。若不能完成某条 P0 闭环，不应录制假效果，要据实报告并按验收矩阵修复。
16.2 课程企业架构对应关系
作业评分维度	v3.2 提供的新增成果
场景调研 15	从运营可观测性不足、异常难定位、干预效果难验证的研究假设出发；真实永辉内部数据可用性仍需调研，不能声称已证实
架构设计与 MVP 30	统一事件/状态/商品/空间数据契约、运行内核、观测适配、Agent 工具及执行闭环；四层 EA 图与产品原型
落地方案 35	POS/计数/库存/设备接入目标、来源及权限、事件治理、人工审批、分阶段试点、仿真校准、失败回退、运行成本与风险
成果展示 20	持续营业、真实计算异常、可复现仿真、审批后的模拟状态反馈及完整演示视频


报告中将正常模拟日和异常日的队列/缺货指标作为教学实验结果，不宣称真实经营收益。可记录决策时间、异常发现延迟、告警证据覆盖、模拟缺货分钟和未满足需求、队列 P95、额外工时等；每个指标保留口径、种子、profile、模型版本及原始结果。没有真实现场采集就不称真实预测准确率，不以生成的异常频率推断永辉实际故障率。
17. 最终 Definition of Done 与交付约束
- 当前 PR #4 已按维护者批准的方式纳入依赖；不复制或擅自覆盖其 16 个原始商品/596 货位与 F077 试摆机制。
- 一个可持续的正常运行模式 + 自动异常 + 固定教学异常，独立模拟时钟支持开始、暂停、步进、倍率、跨日。
- 所有核心事件具有身份、时间、来源、版本和因果；3D、看板、Agent 基于同一个运行 revision；商品库存与渲染数量严格分离。
- 收银和缺货均完成“观测—诊断—分叉仿真—人审—实际模拟执行—恢复/失败复盘”。数据源离线与未知可信处理；局部拥挤可观测与解释。
- 事件日志与 checkpoint 可恢复、可回放、可导出；离线模式诚实标识；不可泄露真实数据或凭证。
- AT-01–AT-30 各有可核对测试、运行证据或明确未通过记录；发布结论不能将未完成项标为通过。保留原有 AGPL 许可及上游归属。
- 每个 Sprint 报告新增/修改文件、关键契约、测试与截图、性能证据、已知限制；最终独立 PR 附完整验证与回滚说明。代码/文档/测试都随 PR 提交，不擅自合并。
回滚
新增 feature flag 或明确模式入口可回 legacy 经营时钟。旧 80×50 布局、固定异常情景、试换资产与历史审批存储格式应保持；runtime 数据专用目录和 schema version 隔离。回退代码通过新 PR/revert，不改写 main；暂停新运行并导出 checkpoint/log，避免破坏旧业务数据和历史记录。新运行已批准的模拟任务不能误送到旧审批服务。
18. 交给 Coding Agent 的启动指令
在 Zhanghoks/YH-TwinOps 仓库中执行本 SPEC。首先读取 AGENTS.md、`docs/yh-course/operating-clock-pass.md`、`docs/yh-course/operating-data-calibration.md`、现有 operatingModel/operatingClock/App/StoreCustomers、`@yh/contracts`、`@yh/twin-state`、`@yh/simulation`、`@yh/agent` 与 apps/api。核对远程 main 与尚未合并的 PR #4，并按第 1 节门禁决定实际开发基线；未获维护者批准不合并。所有 gh 命令显式 -R Zhanghoks/YH-TwinOps，不要改上游 Glacieerr/storewright。

先输出架构 ADR、文件级计划、依赖和验收矩阵；优先实现共享纯函数内核与守恒测试，再实现异常状态机与投影、API/存储和前端联动，最后接 Agent 工具、仿真分叉、审批和执行。不要先修改一堆界面来冒充运行逻辑。可以按 Sprint 独立 commit，并让独立 reviewer 检查库存与交易守恒、异常因果关系、时间与作用域、审批幂等以及现有 UI/3D 回归。所有生成数据必须 synthetic:true；LLM 无生产写权限；任何缺失证据必须 UNKNOWN。

交付前必须实际执行测试与真实浏览器验收，保存正常营业、拥堵恶化与干预恢复、严重缺货与补货、离线/UNKNOWN、跨日历史回放的证据。记录 GitHub PR 状态与测试限制。没有真实现场数据或真实浏览器结果时明确说没有，禁止伪造完成。