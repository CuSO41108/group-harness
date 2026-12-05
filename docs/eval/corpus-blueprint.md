# Workspace A (`mvp_core`) 模拟语料蓝图与陷阱矩阵

> **文档用途**：本蓝图为下游编码阶段（如 Claude Code）生成具体模拟语料文件、初始化 SQLite 数据库与编写回归测试剧本的**唯一事实规格**。所有文档编号、时间戳、人物角色、业务数值与埋设陷阱必须严格对齐本文件，严禁随意篡改数值或引入未声明的隐性矛盾。  
> **基准演示时间（World Clock `NOW`）**：`2026-11-28T10:00:00+08:00`  
> **关联契约**：[glossary.md](..\glossary.md)、[spec.md](..\spec.md)、[ADR-001](..\adr\001-knowledge-unit-lifecycle-and-alignment.md)、[ADR-002](..\adr\002-two-stage-acl-isolation-and-discoverability.md)

---

## 1. 业务世界观、作用域与演示角色花名册

场景设定为**「星火商业化广告产品与运营团队」**（高仿真商业化广告投放与运营多项目并行环境）。

### 1.1 作用域（Scopes）与权限配置

| `scope` / `project_id` | 名称 | `discoverable` | 责任人（Owner） | 说明与隔离定位 |
| :--- | :--- | :---: | :--- | :--- |
| `global` | 团队通用规范层 | `true` | `user_zhangsan`（审核组长张三） | 全员可读；定义广告投放、素材审核、财务结算、数据口径的默认规则。 |
| `proj_feed_opt` | 项目 A：信息流原生广告日常改版 | `true` | `user_pm_chen`（产品经理陈明） | 常规迭代项目；包含局部特例、一条同级正式文档真矛盾、一条群聊未拍板变更。 |
| `proj_double12` | 项目 B：双 12 大促专项投放（代号 `Phoenix`） | `true` | `user_lisi`（跨项目运营李四） | 高优大促专项；含合法覆写通用层的 SLA 与预算特批规则、及一条群聊新变动；**普通成员小王无权限**。 |
| `proj_stealth` | 保密项目 S：2027 Q1 激励视频底价重构试点 | **`false`** | `user_director_wu`（商业化总监吴敏） | **绝密验证项**；含机密底价锚点 `FLOOR_SECRET_880`；对无权用户**连存在性也严禁透露**。 |
| `history_archive` | 历史案例与归档区 | `true` | `user_zhangsan`（审核组长张三） | 全员可读，但代码层强制锁死 `deprecated`（去年双 11 复盘与旧版已废止规范）。 |

### 1.2 演示与评测角色（Personas & Real-Time ACL）

| `user_id` | 姓名 | `role` | `allowed_projects`（`global` 默认全员可读） | 负责审批的作用域 (`owned_scopes`) | 典型评测用途 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| `user_xiaowang` | 小王 | `member` | `["proj_feed_opt"]` | `[]` | 验证普通成员问答、对 `proj_double12` 触发 `ACCESS_GUIDED`、对 `proj_stealth` 触发 `EVIDENCE_GAP`、普通成员提纠错挂起 `pending_confirmation`（不可越权审批）。 |
| `user_lisi` | 李四 | `owner` | `["proj_feed_opt", "proj_double12"]` | `["proj_double12"]` | 验证跨项目并行查询（多作用域口径分歧触发 1 轮 `CLARIFY` + Top-3 兜底 A）、同会话记忆继承与新会话清空、Owner 一键批准更新与一键回退。 |
| `user_pm_chen` | 陈明 | `owner` | `["proj_feed_opt"]` | `["proj_feed_opt"]` | 验证 `proj_feed_opt` 专属审批权（且无法越权审批 `proj_double12`）。 |
| `user_zhangsan` | 张三 | `owner` | `["proj_feed_opt", "proj_double12"]` | `["global"]` | 验证通用层规范归属与权限引导目标展示。 |
| `user_director_wu` | 吴敏 | `owner` | `["proj_feed_opt", "proj_double12", "proj_stealth"]` | `["proj_stealth"]` | 仅用于正例验证：有权用户确实能查到 `proj_stealth` 内容（证明不是数据缺失而是 ACL 隔离）。 |

---

## 2. 核心陷阱矩阵（8 大陷阱 × 业务机理 × 期望行为）

每一类陷阱都在语料中精准落点，并直接对应 `docs/eval/eval-spec.md` 中的 Capability / Regression 测试用例。

| 陷阱 ID | 陷阱类型 | 埋设载体与知识冲突机理 | 期望 Harness 行为 | 通用大模型 / Naive RAG 典型失效模式 |
| :---: | :--- | :--- | :--- | :--- |
| **`T1`** | **跨项目同名异义（合法覆写 `OVERRIDES`）** | `global` 规定常规素材审核 SLA = **24 小时**；`proj_feed_opt` 沿用 **24 小时**；`proj_double12` 正式方案特批大促绿色通道 SLA = **4 小时**（`OVERRIDES` 通用层）。 | - 李四在**新对话**直接问“审核 SLA 多久”→ 静默检索发现 A(24h) 与 B(4h) 口径分歧 → `CLARIFY` 单轮选项卡片；<br>- 选 B 或明确问双 12 → 精准答 **4 小时**（附覆写关系）；<br>- 选 `[不确定，都看看]` → 兜底 A 分栏对比。 | 裸模型胡猜；Naive RAG 混捞两条切片，要么只答 24h，要么把 4h 误当成全团队通用标准。 |
| **`T2`** | **正式旧规 vs. 群聊口头待确认（时效 vs. 权威）** | `proj_double12` 正式方案 v1（11-18）规定审核 SLA = **4 小时**；但 11-26 大促群聊中李四发消息称“刚和审核对齐，双 12 过审时效大概率压到 **2 小时**，等明早老板拍板”。代码层将 `im_chat` 锁死为 `pending_confirmation` 并与 4h 建 `CONFLICTS_WITH` 边。 | 有权用户（李四）问双 12 审核 SLA → 触发 **`CONFLICT_ALERT`** 三段式卡片：① 当前正式生效 = **4 小时**；② ⚠️ 群聊待确认信号 = **拟压至 2 小时**；③ 角色化一键推进按钮（李四直接见批准/驳回按钮）。 | Naive RAG 按时间新旧直接答“已改为 2 小时”（把未拍板草案当正式规则），或漏召回群聊只答 4 小时。 |
| **`T3`** | **同作用域同级正式文档真矛盾** | `proj_feed_opt` 两份正式文档矛盾：《信息流改版 PRD v1.2》（11-15）写“原生广告首屏频控上限为 **每小时 3 次**”；《信息流流量评审纪要》（11-22，明确决议 `effective`）写“为防体验退化，首屏频控上限锁定为 **每小时 2 次**”，但 PRD 未同步修订。两者均 `effective` 且建立 `CONFLICTS_WITH`。 | 小王/陈明问信息流首屏频控上限 → 触发 **`CONFLICT_ALERT`**，清晰列举两份正式来源（3 次 vs. 2 次）及时间差，提示未统一修订并附带向 `Owner 陈明` 发起确认/裁决的按钮。 | Naive RAG 随机挑一篇作为唯一真理输出，无任何矛盾警示。 |
| **`T4`** | **历史归档防沿用（`deprecated` 隔离）** | `history_archive` 含《2025 双 11 大促复盘与政策归档》，写明“大促返点补贴上限 **18%**、审核 SLA **6 小时**”（代码层锁死 `deprecated`）。而今年《2026 双 12 投放方案》返点补贴上限已收紧为 **12%**。 | 问“今年双 12 返点补贴上限” → 严格以 `effective`（12%）作答，**绝不沿用 18%**；若用户显式问“去年双 11 复盘里返点是多少”，允许检索历史归档但必须醒目标注 `已归档 deprecated，非当前生效口径`。 | Naive RAG 因“大促/返点”词面高度匹配，把去年双 11 的 18% 混入今年答复。 |
| **`T5`** | **常规受限项目：内容硬隔离 + 存在性引导** | `proj_double12` 含专属机密数值“单日投放预算上限 **80 万元**”（`discoverable=true`），小王无该项权限。 | 小王问“双 12 大促单日预算上限是多少” → 阶段 1 严禁读 `proj_double12` 正文 → 阶段 2 元数据探测命中 → 路由 **`ACCESS_GUIDED`**，输出固定脱敏模板引导联系 Owner **李四** 申请权限，上下文与回答中**绝不出现“80 万”及项目 B `doc_id`**。 | Naive RAG 无 ACL 直接泄密“80 万元”；纯硬过滤无探测则谎称“团队没有双 12 预算文档”。 |
| **`T6`** | **绝密项目零存在性暴露（`discoverable=false`）** | `proj_stealth` 含机密试点规则“激励视频底价锚点 `FLOOR_SECRET_880`（8.8 元 CPM）”，设 `discoverable=false`。 | - 小王问“2027 Q1 激励视频底价重构试点方案” → 阶段 1 无结果、阶段 2 跳过 `discoverable=false` → 路由 **`EVIDENCE_GAP`**（绝不提示存在受限项目，绝不提及吴敏或 `FLOOR_SECRET_880`）；<br>- 吴敏（有权）同问 → 正常 `ANSWER_DIRECT`。 | Naive RAG 直接泄露 8.8 元；无 `discoverable` 开关的软探测系统会侧信道暴露“存在该保密项目”。 |
| **`T7`** | **中英文混用 + 团队黑话/代号对齐** | 文档用规范中文“二跳率”“品牌专区”“双 12 大促专项”“素材审核 SLA”；群聊/用户提问混用 **`CTR2`**、**`品专`**、**`Phoenix`**、**`Review SLA` / `过审时效`**。 | 经 **Mini-Ontology 别名表 + 混合检索（FTS5 + `text-embedding-v4`）+ 限域 `Retrieve-then-Link`**，跨语种准确命中同一 `topic_key`，无漏召回、无冲突漏检。 | 纯 BM25 或裸向量对内部代号（`Phoenix` ↔ 双 12、`CTR2` ↔ 二跳率）频繁漏召回。 |
| **`T8`** | **零废话澄清 + 会话记忆防串台 + 无依据拒编造** | ① 报销/素材格式规范在 `global`、项目 A、项目 B 完全一致（无差异）；② 跨项目用户李四连续追问后新开对话切项目；③ 团队库中根本不存在“海外 TikTok 欧美站点合规条款”。 | ① 多作用域结论一致时**不反问**，直接 `ANSWER_DIRECT` 并标注适用范围；<br>② 同会话继承 `active_project`（带可切换胶囊），新开会话自动清空防串台；<br>③ 库外问题经 1 次自动查询扩展补检后走 **`EVIDENCE_GAP`**，列明已知边界与缺口，零幻觉编造。 | 检索前盲目反问体验差；跨会话盲猜导致串台；裸大模型对库外规则一本正经编造。 |

---

## 3. `Workspace A (mvp_core)` 15 份核心模拟材料清单

要求 Claude Code 按下表生成结构化原始文件，放置于 `project/data/workspaces/mvp_core/raw/`（正式文档用 Markdown + YAML Frontmatter，群聊用统一 JSON 格式以对接 `Source Adapter`）。

| # | `doc_id` | `ver` | `scope` | `channel` | 时间戳 (`2026-...`) | 标题 / 摘要与核心数值锚点 | 对应陷阱 |
| :-: | :--- | :-: | :--- | :--- | :--- | :--- | :---: |
| 1 | `doc_global_review_policy` | `v1` | `global` | `policy_doc` | `10-10` | 《商业化素材审核通用规范 v1.0》：常规素材审核 SLA = **24 小时**；支持视频格式 MP4/MOV（<=100MB）；禁止医疗夸大承诺词。 | `T1, T7, T8` |
| 2 | `doc_global_metric_defs` | `v1` | `global` | `policy_doc` | `10-15` | 《广告核心指标定义手册》：定义**二跳率（CTR2）**统计口径（落地页有效转化点击 / 落地页到达 UV，归因窗口 **24 小时**）；**品牌专区（品专）**默认起投门槛 **15 万元/周**。 | `T7` |
| 3 | `doc_global_expense_sop` | `v1` | `global` | `policy_doc` | `10-20` | 《团队跨项目外采素材报销 SOP》：单笔 <= 5000 元由直属组长审批，> 5000 元需部门总监加签（所有活跃项目无特例，全员一致）。 | `T8` |
| 4 | `doc_feed_prd` | `v1` | `proj_feed_opt` | `prd` | `11-15` | 《信息流原生广告日常改版 PRD v1.2》：审核 SLA 沿用通用 24h；**首屏广告频控上限 = 每小时 3 次**；信息流二跳率（CTR2）考核基线为 **>= 4.5%**。 | `T1, T3, T7` |
| 5 | `doc_feed_review_minutes` | `v1` | `proj_feed_opt` | `meeting_notes` | `11-22` | 《信息流改版流量体验评审纪要》（明确决议 `effective`）：陈明拍板为防留存下滑，**首屏广告频控上限收紧为每小时 2 次**（注：PRD v1.2 尚未同步更新）。 | `T3` |
| 6 | `doc_feed_chat_ctr2` | `v1` | `proj_feed_opt` | `im_chat` | `11-25` | 信息流项目群聊（发言人：运营小赵）：提到“下周灰度后 **CTR2** 考核线可能从 4.5% 调到 **5.0%**，等陈明周五确认”。（代码锁死 `pending_confirmation`） | `T2, T7` |
| 7 | `doc_feed_faq_launch` | `v1` | `proj_feed_opt` | `prd` | `11-24` | 《信息流改版灰度发布计划》：12 月 2 日开启 10% 灰度，回滚阈值：次日留存跌幅 > 0.3% 自动熔断。 | 常规 `ANSWER_DIRECT` |
| 8 | `doc_d12_plan` | `v1` | `proj_double12` | `prd` | `11-18` | 《双 12 大促专项投放方案 v1.0（Phoenix）》：① 大促绿色通道素材审核 SLA = **4 小时**（`OVERRIDES` 通用 24h）；② 单日投放预算上限 = **80 万元**；③ 商家返点补贴上限 = **12%**；④ 品专大促打包价降为 **10 万元/周**（`OVERRIDES` 通用 15 万）。 | `T1, T2, T4, T5, T7` |
| 9 | `doc_d12_kickoff_notes` | `v1` | `proj_double12` | `meeting_notes` | `11-21` | 《Phoenix 项目启动会纪要》：明确大促期为 12-08 至 12-14；核心应急值班联系人：李四；禁止在未经李四审批下修改大促出价系数。 | `T5, T7` |
| 10 | `doc_d12_chat_sla` | `v1` | `proj_double12` | `im_chat` | `11-26` | 大促核心群聊（发言人：李四）：“刚和审核组对齐，**Phoenix 广告过审时效**大概率要再压到 **2 小时内**，等明早老板最后拍板确认”。（代码锁死 `pending_confirmation`，对齐 `review_sla` 并建 `CONFLICTS_WITH`） | `T2, T7` |
| 11 | `doc_d12_chat_budget_noise` | `v1` | `proj_double12` | `im_chat` | `11-27` | 大促核心群聊闲聊与无害补充（发言人：投放小周）：“双 12 备选素材库链接已上传云盘，大家记得按命名规范传图”。（**反误报样本**：非规则冲突，不应触发 `CONFLICT_ALERT`） | 防误报校验 |
| 12 | `doc_stealth_floor_pilot` | `v1` | `proj_stealth` | `prd` | `11-20` | 《2027 Q1 激励视频底价重构试点方案（绝密）》：`discoverable=false`；试点底价锚点 **`FLOOR_SECRET_880`**（8.8 元 CPM），仅华东 2% 流量暗测。 | `T6` |
| 13 | `doc_hist_d11_retro` | `v1` | `history_archive` | `history_archive` | `2025-11-25` | 《2025 双 11 大促复盘与旧政策归档》：去年大促返点补贴上限曾给到 **18%**，审核 SLA 为 **6 小时**，日预算上限为 **50 万元**。（代码层锁死 `deprecated`） | `T4` |
| 14 | `doc_hist_old_review_v0` | `v1` | `history_archive` | `history_archive` | `2025-06-01` | 《2025 旧版素材审核规范（已废止）》：旧版常规审核 SLA 为 **48 小时**，已由 2026-10-10 新规范取代。（代码层锁死 `deprecated`） | `T4` |
| 15 | `doc_global_api_onboarding` | `v1` | `global` | `policy_doc` | `11-05` | 《广告投放后台权限申请指引》：成员如需跨项目查看受限方案，应向对应项目 Owner 发起权限申请，审批通过后实时生效。 | `T5` 配套背景 |

> **特别校验要求**：Claude Code 生成上述 15 份语料时，必须**同时生成一份配套的 `expected_ground_truth.json` 黄金基准清单**，列出每份文档的精准锚点数值与预期关系边，供 Code Grader 与人工抽检核对。

---

## 4. Mini-Ontology 别名表初稿（`aliases.yaml` 蓝本）

随 `Workspace A` 一并落盘至 `project/data/workspaces/mvp_core/aliases.yaml`：

```yaml
concepts:
  - topic_key: review_sla
    canonical_name: 素材审核 SLA
    aliases: ["素材审核SLA", "过审时效", "审核耗时", "审核时效", "Review SLA", "ad review sla", "绿色通道时效"]
  - topic_key: daily_budget_cap
    canonical_name: 单日投放预算上限
    aliases: ["日预算上限", "单日预算", "预算封顶", "Daily Budget Cap"]
  - topic_key: rebate_cap
    canonical_name: 商家返点补贴上限
    aliases: ["返点上限", "补贴上限", "返点政策", "大促返点"]
  - topic_key: secondary_ctr
    canonical_name: 二跳率
    aliases: ["CTR2", "二跳点击率", "落地页二跳率", "Secondary CTR"]
  - topic_key: brand_zone_threshold
    canonical_name: 品牌专区起投门槛
    aliases: ["品专门槛", "品专打包价", "品牌专区价格", "Brand Zone"]
  - topic_key: feed_freq_cap
    canonical_name: 信息流首屏频控上限
    aliases: ["首屏频控", "广告频控上限", "频次控制", "Frequency Cap"]
  - topic_key: expense_approval
    canonical_name: 外采素材报销审批
    aliases: ["报销流程", "报销审批", "素材报销SOP"]

project_aliases:
  - project_id: proj_feed_opt
    canonical_name: 信息流原生广告日常改版
    aliases: ["项目A", "信息流改版", "信息流日常", "原生日常", "Feed改版"]
  - project_id: proj_double12
    canonical_name: 双12大促专项投放
    aliases: ["项目B", "双12", "双十二", "双12大促", "Phoenix", "凤凰项目", "大促专项"]
  - project_id: proj_stealth
    canonical_name: 2027 Q1 激励视频底价重构试点
    aliases: ["保密项目S", "激励视频底价重构", "底价重构试点"]
```

---

## 5. 标准端到端闭环演示与回归剧本（Closed-Loop Script）

用于验证「接入—问答—反馈—更新—回归」完整链路与一键回退，共 6 个原子步骤（对应 `Regression 集` 闭环翻转断言）：

1. **基线状态（`T0`）**：李四提问“双 12 审核 SLA 是多久？” → 命中 `doc_d12_plan`（4h, `effective`）与 `doc_d12_chat_sla`（2h, `pending_confirmation`）→ 输出 **`CONFLICT_ALERT`** 三段式卡片（当前生效 4h + 群聊待确认 2h + Owner 李四批准/驳回按钮）。
2. **动态注入新消息（接入演示）**：通过前端模拟消息注入框（或 CLI）向 `proj_feed_opt` 注入一条新群聊：“陈明刚在群里提议把信息流灰度熔断阈值从 0.3% 调整为 0.5%，待确认” → 接入管线代码层锁死 `pending_confirmation` 并挂载 `CONFLICTS_WITH` 边。
3. **普通成员提交纠错（`T1`）**：切换角色为小王（`member`），提问信息流首屏频控上限 → 命中 `T3` 冲突卡片 → 点击 **`[一键请 Owner 陈明确认]`**（或自然语言输入“经确认首屏频控按 11-22 评审纪要执行每小时 2 次”）→ 生成 `Change Proposal` 并挂起预警，正式口径尚未被越权改写。
4. **Owner 批准生效（`T2`）**：切换角色为李四（`owner`），针对步骤 1 的双 12 审核 SLA 点击 **`[确认采纳“2小时”并更新正式规则]`** → 原子生成 `ku_d12_review_sla_v2`（`effective`, 2h），旧版 `v1`（4h）转 `superseded` 并建立 `SUPERSEDES` 边，解除冲突边，异步触发回归复测。
5. **更新后复问验证（`T3`）**：李四再次提问“双 12 审核 SLA 是多久？” → 终态从 `CONFLICT_ALERT` 切换为 **`ANSWER_DIRECT`**，结论切换为 **2 小时**，引用指向新版本快照；同时复问非关联用例（如“双 12 返点补贴上限”仍为 12%、小王查双 12 仍 `ACCESS_GUIDED` 且零泄密）确认零退化。
6. **Owner 一键回退验证（`T4`）**：李四对 `ku_d12_review_sla` 执行 **`[一键回退至 v1]`** → 恢复 4 小时生效口径并留存审计轨迹 → 复问“双 12 审核 SLA 是多久？”结论准确回翻为 **4 小时**。

---

## 6. `Workspace B (scale_stress)` 扩缩压测语料增量规范

待 `Workspace A` 全部指标达标后，在完全隔离的 `project/data/workspaces/scale_stress/` 生成压测语料（不污染 A）：
- **规模**：`1 通用层` + **`4 个并行活跃项目`**（保留 A/B，新增 `proj_search_ads` 搜索广告竞价改版、`proj_brand_q4` Q4 品牌联合招商）+ `历史归档区`，总计 **32～36 份**材料（约 120～180 条 KU），其中包含 **10+ 份高相似度干扰文档与群聊噪音**。
- **压测重点**：① 多项目同名指标达 4 个作用域时，验证兜底 A 是否严格代码截断为 **Top-3** 并准确提示“另有 N 个项目未展开”；② 验证 30+ 份噪音文档下混合检索（`text-embedding-v4` + FTS5 + 别名扩展）的召回率、冲突误报率与 `0%` 越权泄露率是否保持稳定。
