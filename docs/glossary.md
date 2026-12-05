# 领域术语表与概念别名规范（Domain Glossary & Mini-Ontology）

> **文档状态**：MVP 启动前契约冻结基线  
> **适用范围**：Group Harness（多项目并行团队知识问答 Agent Harness）全部架构文档（[spec.md](spec.md)、`docs/adr/`）、数据 Schema、代码控制面、前端卡片文案与 Eval 评测脚本。  
> **使用铁律**：全系统必须严格复用本表中的规范英文标识（Canonical Key）与枚举值，禁止跨模块自行造词或混用状态名。

---

## 1. 核心架构与数据实体术语

| 中文术语 | 规范英文标识 | 精确定义与工程边界 |
| :--- | :--- | :--- |
| **问答智能体治理底座** | `Agent Harness` | 围绕基础大模型运行的确定性控制面与治理层，涵盖知识接入与归一化、双阶段权限隔离、会话工作记忆、混合检索、双状态机编排、结构化输出约束、全链路 Trace 落盘、异步反馈更新闭环与自动化 Eval 体系。核心哲学：**底线规则由代码控制面写死，语义解析与受控表达交由 LLM**。 |
| **控制面 / 语义面** | `Control Plane` / `Semantic Plane` | 本系统的核心职责切分。**控制面**（确定性代码）负责权限硬过滤、渠道默认状态锁死、澄清轮数上限（`<=1`）、兜底范围截断（Top-3）、版本不可变写入与回退；**语义面**（LLM）负责知识单元抽取、关系比对、意图解析、自然语言反馈草稿解析与基于受限证据的文案总结。 |
| **隔离工作区** | `Workspace` (`workspace_id`) | 物理隔离的知识库、索引与评测沙箱，防止不同规模实验语料互相污染。本项目定义两个标准工作区：`mvp_core`（场景 A，高密度最小闭环）与 `scale_stress`（场景 B，多项目扩缩压测）。 |
| **原始文档快照** | `Document Snapshot` (`doc_id`, `doc_version`) | 底层不可变存储单元。每份原始输入材料（PRD、项目方案、会议纪要、群聊导出、历史复盘）入库时分配全局唯一不可变标识与递增版本号，更新时**永不原地覆写**，用于原文溯源、审计与一键回退。 |
| **知识单元** | `Knowledge Unit` (`KU`, `unit_id`) | 治理层与生命周期状态机的最小管理粒度（极简 10 核心字段 + `updated_at`）。由原始文档快照拆解/归一化而来，封装单条可独立生效、覆写、冲突挂起或回退的业务规则/事实，通过 `source_refs` 指向原始快照精确位置。 |
| **规范主题键** | `Canonical Topic Key` (`topic_key`) | 同一业务主题在不同载体、不同版本及中英文表述下的规范唯一锚点（如 `review_sla`、`daily_budget_cap`）。入库时优先通过 **Mini-Ontology 别名表 + 限域 Retrieve-then-Link** 复用已有键，避免同义词分裂成孤立键导致漏检冲突。 |
| **作用域** | `Scope` (`scope`) | 知识的适用边界，分为团队通用层（`global`）与项目专属层（`project_id`，如 `proj_feed_opt`、`proj_double12`）。项目专属规则可通过 `OVERRIDES` 关系覆写通用层规则。 |
| **渠道适配器** | `Source Adapter` | 接入层统一输入抽象，负责将异构来源（产品文档、项目方案、会议纪要、结构化群聊导出文件、在线模拟消息注入、历史案例）归一化为标准接入事件，并依据来源渠道在代码层注入硬约束默认属性。 |
| **先检索再挂载** | `Retrieve-then-Link` | 知识单元入库对齐机制：新抽取的候选单元不直接凭空生成新 `topic_key`，而是先在 `当前所属项目 + global` 的限域内检索语义/词法最相近的已有单元 Top-K，由语义面判定两者关系（冲突/待确认变更、补充细化或全新主题），命中关联时强制复用既有 `topic_key` 并建立有向关系边。 |
| **变更提案** | `Change Proposal` (`proposal_id`) | 反馈更新闭环中的结构化变更单，包含目标 `unit_id` / `topic_key`、作用域、拟变更内容、冲突双源快照、发起人与目标审批 Owner。支持一键从冲突卡片自动生成，或由自然语言纠错自动解析草稿。 |
| **运行轨迹** | `Trace` (`trace_id`) | 单次问答或闭环操作的 Append-Only `Turn -> Step -> Event` 不可变事件账本（遵循“模型可见即必落盘”铁律），涵盖用户身份与权限快照、检索召回与过滤日志、状态机转移路径、大模型真实可见输入与输出摘要、最终卡片结构与耗时，同时服务于前端轨迹抽屉、人工排障与 Eval Code/Model Grader。 |

---

## 2. 枚举值契约（Strict Enums）

### 2.1 知识单元生命周期状态（4 态，严格锁定）

| 枚举值 | 中文名称 | 业务含义与状态边界 |
| :--- | :--- | :--- |
| `pending_confirmation` | 待确认 | 非正式渠道（如群聊口头变更）或普通成员纠错产生的新信号，尚未经对应 Owner 正式拍板。**不得静默覆盖 `effective` 规则**，问答命中时必须随正式规则一并触发预警。 |
| `effective` | 正式生效 | 当前在所属作用域内可执行的权威口径。回答直答或冲突卡片第一段均以此为准。 |
| `superseded` | 已被替代 | 曾正式生效、现已被更高版本知识单元取代的历史版本。**物理保留不删除**，通过 `SUPERSEDES` 关系链支撑审计溯源与一键回退；常规检索默认降权/过滤，仅在溯源或显式询问历史时展示。 |
| `deprecated` | 已归档废弃 | 历史已结束项目或作废规范（如去年双 11 历史复盘）。保留供复盘参考，**严禁作为当前生效策略输出**。 |

> **设计红线**：不引入第 5 态 `disputed`。当两条同级 `effective` 规则出现真矛盾时，双方保持原状态，通过显式关系边 `CONFLICTS_WITH` 表达争议，避免解除冲突或回退时丢失原状态。

### 2.2 知识单元关系边（Directed Relations）

| 枚举值 | 方向语义 | 典型场景 |
| :--- | :--- | :--- |
| `OVERRIDES` | `project KU -> global KU` | 作用域覆写：如项目 B《双 12 大促方案》的“审核 SLA 2 小时”合法覆写通用规范的“24 小时”，两者同时有效，并非矛盾。 |
| `CONFLICTS_WITH` | `KU A <-> KU B` | 规则冲突或待确认变更信号：涵盖“正式旧规 vs. 群聊新口头（`pending_confirmation`）”以及“同作用域同级正式规则真矛盾”。 |
| `SUPERSEDES` | `KU v(n+1) -> KU v(n)` | 版本替代链：Owner 批准更新或正式文档升版后，新版本指向被置为 `superseded` 的旧版本，用于一键回退。 |

### 2.3 来源渠道与权威等级（Channel & Authority Tier）

> 来源权威分级为**人工可选覆写项**；当未人工指定时，由 Harness 接入层代码根据 `channel` 强制赋予默认权威等级与默认生命周期态，**不交由 LLM 决定非正式来源是否生效**。

| 来源渠道 (`channel`) | 默认权威等级 (`authority_tier`) | 代码层硬约束默认状态 (`status`) | 说明 |
| :--- | :--- | :--- | :--- |
| `prd` / `policy_doc` | `official_spec`（正式规范） | `effective` | 团队通用规范、正式产品需求文档、已定稿项目方案。 |
| `meeting_notes` | `review_decision`（评审决议） | `effective`（明确决议）或 `pending_confirmation`（待定议题） | 评审会纪要；若文中标明“待确认/待老板拍板”，保守降级为 `pending_confirmation`。 |
| `im_chat` | `chat_informal`（群聊口头） | **`pending_confirmation`（代码层锁死）** | 离线结构化群聊导出或前端模拟消息注入；无论措辞多肯定，入库代码强制锁死为待确认。 |
| `history_archive` | `historical_archive`（历史归档） | **`deprecated`（代码层锁死）** | 往期大促复盘、历史旧方案；防止沿用过期结论。 |

### 2.4 问答 Harness 编排终态（5 大确定性输出态）

| 枚举值 | 中文名称 | 触发条件与核心表现 |
| :--- | :--- | :--- |
| `ANSWER_DIRECT` | 直接作答 | 权限内证据充分、作用域无口径分歧且无活跃冲突。采用**结论先行 + 状态胶囊 + 紧凑来源角标**，原文摘录与版本历史默认折叠。 |
| `CLARIFY` | 主动澄清 | 新对话或未锁定项目时，静默前置检索发现权限内多作用域存在**真实口径差异**，且当前会话 `clarify_count == 0`。一次性抛出带可点选项卡片（含 `[不确定，都看看]` 直通兜底 A）。 |
| `CONFLICT_ALERT` | 冲突/待确认预警 | 权限内命中 `CONFLICTS_WITH` 边或挂起的 `pending_confirmation` 变更信号。自动展开**三段式结构化卡片**（当前生效口径 + 冲突/待确认预警 + 按角色区分的推进按钮）。 |
| `ACCESS_GUIDED` | 权限受限引导 | 阶段 1 权限内主检索证据不足，且阶段 2 元数据层探测命中 `discoverable=true` 的无权项目。**绝不泄露任何正文**，输出固定脱敏模板引导联系对应项目 Owner 申请权限。 |
| `EVIDENCE_GAP` | 证据不足 | 经自动查询扩展补检 1 次后，权限内仍无足够证据且未命中可发现受限项目（或仅命中 `discoverable=false` 绝密项目）。输出“已知信息 + 明确缺口 + 建议补录/核实责任人”，严禁无依据编造。 |

### 2.5 用户角色与权限属性（Personas & ACL）

| 标识 | 含义 | 读权限边界 | 写 / 审批权限边界 |
| :--- | :--- | :--- | :--- |
| `member` | 普通项目成员（如：小王） | 仅可读 `global` + `user.allowed_projects` 内的文档与知识单元。 | 仅可对**自己有读权限的项目**提交纠错/确认提案；提交后在目标 KU 挂载 `pending_confirmation` 预警信号，不可直接改写 `effective`。 |
| `owner` | 项目 / 通用规范责任人（如：李四、审核组长张三） | 可读 `global` + 其名下及授权项目。 | 可对**自己名下负责作用域**的提案执行一键批准（即时生效 + 旧版转 `superseded` + 异步触发回归）、驳回或一键回退；**不可越权审批他人名下项目**。 |
| `discoverable` | 项目可发现性布尔开关（Project 元数据） | `true`（默认）：允许阶段 2 元数据探测触发 `ACCESS_GUIDED`。<br>`false`（绝密/未公开项目）：彻底关闭元数据探测，无权用户提问一律退回 `EVIDENCE_GAP`，零存在性暴露。 | 仅项目创建/管理员配置。 |

---

## 3. Mini-Ontology 轻量领域别名表规范（Alias Registry）

为解决多项目团队中常见的**中英文混用、指标缩写、项目代号与口语黑话**导致的检索漏召回与 `topic_key` 分裂问题，系统内置可配置的轻量别名表，在**入库 Retrieve-then-Link** 与 **问答混合检索（Hybrid Search）查询扩展** 两个环节自动生效。

### 3.1 别名表结构契约

```yaml
# 示例结构：project/data/aliases.yaml（MVP 阶段随语料同步扩充）
concepts:
  - topic_key: review_sla
    canonical_name: 素材审核 SLA
    aliases: ["素材审核SLA", "过审时效", "审核耗时", "审核时效", "Review SLA", "ad review sla"]
  - topic_key: daily_budget_cap
    canonical_name: 单日投放预算上限
    aliases: ["日预算上限", "单日消耗封顶", "Daily Budget Cap", "预算阈值"]
  - topic_key: secondary_ctr
    canonical_name: 二跳率
    aliases: ["CTR2", "二跳点击率", "落地页二跳率", "Secondary CTR"]
  - topic_key: brand_zone
    canonical_name: 品牌专区
    aliases: ["品专", "Brand Zone", "BZ资源位"]

project_aliases:
  - project_id: proj_feed_opt
    canonical_name: 信息流原生广告日常改版
    aliases: ["项目A", "信息流改版", "原生日常", "Feed日常"]
  - project_id: proj_double12
    canonical_name: 双12大促专项投放
    aliases: ["项目B", "双12", "双十二大促", "Phoenix", "大促专项"]
```

### 3.2 别名治理与去重规则
1. **双路扩展**：查询与入库对齐前，控制面扫描输入中的已知别名并附加规范词与同义词，再并行触发 **向量语义检索 + BM25 词法检索**。
2. **新键准入与合并**：当 `Retrieve-then-Link` 未匹配到任何已有单元时，才生成新 `topic_key` 并登记至候选词表；若后续人工/反馈发现两个 `topic_key` 实指同一概念，通过异步别名合并任务将别名归并至主 `topic_key`。

---

## 4. 评测（Eval）核心术语（对齐 Anthropic Eval 范式）

| 术语 | 定义 |
| :--- | :--- |
| **双基线三方对照** | 同一测试集在三个被测对象上运行：① `Baseline-LLM`（通用大模型直接问答，体现产品对业务痛点的端到端增益）；② `Baseline-NaiveRAG`（同批文档朴素向量检索，无权限隔离/状态机/冲突编排，证明 Harness 治理层净增量）；③ `Agent Harness`（本系统）。 |
| **Capability 集（能力集）** | 覆盖高难度业务边界的评测集（跨项目混淆、新旧/多源冲突、权限红线、中英黑话、证据不足），用于暴露短板、驱动定向优化与复测提分。 |
| **Regression 集（回归集）** | 覆盖核心基础问答与“更新前 → 更新后 → 一键回退”闭环验证的稳定性测试集，通过 `k=3` 次独立采样统计 **`pass^3`**（连续 3 次全部通过率）。 |
| **Code Grader（代码判定器）** | 确定性 TypeScript 断言脚本，0 误差、100% 可复现，直接复用核心 Zod 契约与 Trace 账本，专查**硬约束**（越权正文泄露率 = 0%、状态机终态命中、引用 ID/版本真实性、更新/回退断言翻转）。 |
| **Model Grader（模型判定器）** | 基于结构化 Rubric 的 LLM-as-a-Judge，专评**软质量**（证据忠实度、冲突对比清晰度、澄清问题有效性），并配合关键失败 **Trace 人工抽检** 校准裁判偏差。 |
