# ADR-004：全栈 TypeScript 工程底座、三模型解耦、SQLite 混合检索与借鉴 DeepSeek Harness 的轨迹账本设计

- **状态**：已采纳（Accepted）
- **日期**：2026-11-28
- **关联文档**：[glossary.md](..\glossary.md)、[spec.md](..\spec.md)、[ADR-001](001-knowledge-unit-lifecycle-and-alignment.md)、[ADR-002](002-two-stage-acl-isolation-and-discoverability.md)、[ADR-003](003-harness-orchestration-memory-closed-loop-and-eval.md)

---

## 1. 背景与工程约束（Context）

在完成领域模型、双阶段权限安全、双状态机与 Eval 体系对齐后，需要锁定 9 天交付周期内的工程技术底座，核心约束如下：
1. **本地零运维、一键复现**：本地开发与演示环境无需安装 Docker、外部向量库或编译复杂原生扩展，单机 `pnpm` 即可启动与运行完整闭环评测。
2. **强类型契约与开发顺手度**：后端优先选用 TypeScript 而非 Python，避免前后端+评测维护两套语言与重复 Schema，保障现代协作风交互卡片、状态机终态与 Eval 断言高度一致。
3. **模型职责分离与防评估偏差**：主问答模型、向量模型与 Eval 裁判模型需独立解耦，尤其裁判模型需与主模型家族错开，避免同源自我偏好（Self-Preference Bias）。
4. **白盒可审计轨迹**：Trace 不仅要支撑前端抽屉展示和评测报告留档，更要作为 Eval Code Grader 验证“0% 越权正文泄露”和“状态机路由命中”的权威铁证。

---

## 2. 架构决策（Decision）

### 2.1 全栈 TypeScript 轻量双目录 `pnpm` 架构（`Hono + React/Vite`）
- **运行时基准**：`Node.js v22+`（本机已验证 `v22.19.0`）+ `pnpm`（`v11+`）+ `TypeScript` + `Zod`（全系统唯一运行时与编译期契约校验库）。
- **核心引擎零框架绑定**：采用**轻量双目录结构**（避免重型多包 Monorepo 的编译链维护负担）：

```text
project/src/
├── core/        # 纯 TypeScript（零 Web 框架依赖）：SQLite仓储、混合检索、双阶段ACL、双状态机、异步闭环、轨迹账本
├── eval/        # 纯 TypeScript：直接 import core/ 运行双基线对比、Code/Model Grader 与 pass^3 统计
├── server/      # 极薄 Hono REST API 层（~200 行）：暴露核心接口，生产构建单端口静态托管 web/
└── web/         # 独立 React + Vite + Tailwind 前端：角色切换、模拟群聊注入框、渐进/冲突交互卡片、Trace 抽屉
```

- **模型调用层保持极轻**：不引入 LangChain.js / LangGraph.js 等重型黑盒编排框架，仅使用轻量 OpenAI-Compatible 客户端 + `Zod` 结构化输出校验，全部控制面逻辑由 `core/` 确定性代码掌控。

### 2.2 本地轻量化存储与零依赖混合检索（Node 22 原生 `node:sqlite`）
- **物理隔离双工作区**：每个工作区对应独立 SQLite 数据库文件（如 `data/workspaces/mvp_core.db`、`data/workspaces/scale_stress.db`），互不污染、一键重置。
- **零 Windows 编译坑**：直接使用 Node.js v22 内置同步模块 **`node:sqlite` (`DatabaseSync`)**，免去 `better-sqlite3` 在 Windows 下的 C++ `node-gyp` 编译依赖。
- **混合检索（Hybrid Search）**：
  - **词法召回（BM25）**：基于 Node 原生 `Intl.Segmenter('zh-CN', { granularity: 'word' })` 中文分词 + SQLite 内置 **FTS5** 全文索引，检索前叠加 Mini-Ontology 别名查询扩展；
  - **语义召回（Dense Vector）**：将 API 返回的 Embedding 向量序列化存入 SQLite `ku_embeddings` 表，工作区规模（几十～几百条 KU）在内存按 ACL 过滤后直接计算余弦相似度（耗时 `< 1ms`），并采用 RRF（Reciprocal Rank Fusion）融合排序。

### 2.3 三模型独立解耦配置与 Embedding 选型（`.env` 随时切换）
系统在 `.env` 中严格拆分三套 OpenAI-Compatible 端点配置，彼此完全解耦：

| 职责 | 环境变量前缀 | 默认推荐选型 | 设计考量 |
| :--- | :--- | :--- | :--- |
| **在线问答与抽取主模型** | `CHAT_*` | **DeepSeek v4.1 flash**（可按需切换同系列/其他端点） | 响应快、中文理解与结构化 JSON 抽取稳健、性价比高，契合“问答速度优先”原则。 |
| **Eval 裁判模型（Model Grader）** | `JUDGE_*` | **阿里云百炼 `Qwen-Max`** | 与 DeepSeek 主模型家族完全错开，消除同源自我偏好（Self-Preference Bias），确保软质量评分客观可信。 |
| **向量化模型（Embedding）** | `EMBEDDING_*` | **已锁定：阿里云百炼 `text-embedding-v4`**（`BAAI/bge-m3` 仅作协议层备选） | 优先保障稳定性、低出错率与检索性能，并与裁判 `Qwen-Max` 共用阿里云百炼平台；保留 `.env` 协议级可替换性。 |

#### Embedding 对比与取舍：`阿里云百炼 text-embedding-v4` vs. `硅基流动 BAAI/bge-m3`
- **选 `text-embedding-v4` 为默认主选的核心理由**：
  1. **账号与运维极简**：与裁判模型 `Qwen-Max` 共用同一套**阿里云百炼 API Key 与账单**，全项目只需维护 2 家平台凭证（DeepSeek + 百炼）；
  2. **检索精度与维度弹性**：基于 Qwen3 基座（8192 context），支持 MRL 动态降维（64～2048 维，默认 1024 维或 512 维平衡 SQLite 体积）且支持 `instruct` 任务指令区分 Query 与文档入库；
  3. **互补性**：通过公有云 OpenAI-Compatible `/embeddings` 调用 `BAAI/bge-m3` 时通常仅暴露 1024 维 Dense 向量，无法直接使用其本地部署才有的 Sparse/ColBERT 三合一特性；而我们已经用本地 SQLite FTS5 + 别名扩展补齐了精准词法召回。
- **保留 `硅基流动 BAAI/bge-m3` 为零代码切换备选**：若已持有硅基流动额度或希望做双语 Dense 检索对比，直接替换 `EMBEDDING_API_BASE` / `EMBEDDING_API_KEY` / `EMBEDDING_MODEL` 即可无缝切换。
- **开发期可选本地响应缓存**：SQLite 内置可选 `api_cache` 表，默认缓存 Embedding 结果（相同文本不重复扣费）；Chat 缓存仅在开发联调期可选开启，**运行 `eval` 尤其是 `pass^3` 稳定性压测时代码层强制关闭 Chat 缓存**，确保真实多次独立采样。

### 2.4 借鉴 DeepSeek Harness (`dsh`) 的轨迹账本设计（精准取舍）

参考开源 **DeepSeek Harness (`dsh`)**“事件流即唯一事实来源（Append-Only Ledger）”的核心思想，并结合本项目 9 天 MVP 边界做如下**吸收与裁剪**：

#### 核心吸收（4 项高价值机制）
1. **「模型可见即必落盘（Model-Visible Means Logged）」铁律**：
   - 任何送入 LLM 的实际证据片段、系统提示与参数，必须先写入当前 `Turn` 的事件账本，再触发模型请求。避免传统 Agent“日志与真实 Prompt 漂移”的顽疾，让 Eval Code Grader 能够同时审计 **LLM 真实可见上下文** 与 **最终回答**，把 `0%` 越权正文泄露做成白盒铁证。
2. **`Turn -> Step -> Typed Event` 追加式事件模型**：
   - 单次问答（`Turn`）由有序、不可变的类型化事件组成，覆盖完整控制面瀑布流：
     `turn.start` → `acl.snapshot` → `memory.resolve` → `retrieval.stage1` → (`retrieval.expand`) → (`probe.stage2_metadata`) → `state.transition` → `llm.request` → `llm.response` → `card.render` → `turn.end`。
3. **轻量化「防越权/防漂移校验（ACL Desync Guard）」**：
   - 借鉴 `dsh` 的 `Log-Reconstruction Desync Check`：控制面在真正发出 `llm.request` 前，代码强校验“即将送入 LLM 的 `unit_id` 集合 ⊆ 已落盘 `retrieval.stage1` 中经 ACL 放行的 `unit_id` 集合”，一旦发现任何越界或未登记上下文，立即抛错阻断请求。
4. **双轨落盘 + 交互式轨迹抽屉 + 一键证据报告**：
   - **轨道 1（SQLite `traces` + `trace_events` 表）**：支撑前端右侧借鉴 `ui-trajectory` 的交互抽屉，按 `Turn -> Step` 分层展开耗时、Token、ACL 放行/过滤清单、状态路由原因与原始 JSON 切换；
   - **轨道 2（文件落盘 `traces/<workspace>/<trace_id>.json`）**：单次运行自动落盘不可变 JSON 文件，供 Eval Code Grader 离线批量断言与版本归档；
   - **一键导出报告**：提供 CLI 命令将指定闭环或评测批次自动汇总为结构化 `Markdown` 运行证据报告，便于归档与复盘。

#### 针对本项目的克制裁剪（避免过度工程化）
- **不做全会话 `deriveMessages()` 动态上下文重建**：`dsh` 面向超长程编码 Agent，需要从历史事件流动态推导多轮消息数组；本项目已通过 [ADR-003](003-harness-orchestration-memory-closed-loop-and-eval.md) 锁定“Session-Scoped 仅记意图锚点、绝不复用旧答案”，因此只做 **Turn 级 Append-Only 事件账本** 即可，架构最轻且零副作用。
- **不引入插件总线与重型虚拟滚动**：跳过 `dsh` 的 Cordis 插件运行时与流式分页尾随架构，保持纯 TypeScript 函数式管线与极简前端抽屉。

---

## 3. 备选方案与否决理由（Rejected Alternatives）

| 被否决方案 | 否决原因 |
| :--- | :--- |
| **Python FastAPI + React 双语言栈** | 本项目不跑本地 PyTorch 模型，API 模式下 TS 与 Python 在检索和 Eval 脚本上的代码量基本打平；双语言反而带来 venv + Node 两套环境、Pydantic/TS 两套 Schema 同步负担，且不符合团队后端习惯。 |
| **`Next.js` 全栈框架** | 本项目为本地 SQLite 演示，不需要 SSR/SEO；Next.js 的 Server/Client 组件边界与缓存黑魔法对不熟该框架的开发者容易增加无谓排障成本。 |
| **重型多包 Monorepo（`packages/*` + `apps/*`）** | TypeScript 多包项目引用与构建顺序配置偏繁琐，9 天冲刺期不如单工程双目录结构迭代敏捷。 |
| **同模型自评（DeepSeek 评 DeepSeek）** | 存在显著同源自我偏好（Self-Preference Bias），说服力弱于跨家族使用 `Qwen-Max` 担任裁判。 |
| **仅在请求结束后手写摘要日志** | 容易出现“日志漏记真实发给 LLM 的上下文”的漂移问题，无法给 `0%` 越权正文泄露提供强审计保障。 |

---

## 4. 影响与落地约定（Consequences & Guardrails）

- **单机一键体验**：根目录提供统一脚本——`pnpm dev`（同时起 Hono 与 Vite）、`pnpm eval`（离线跑双基线与 Grader）、`pnpm trace:report`（导出 Markdown 运行证据）、`pnpm build && pnpm start`（单端口托管完整 Demo）。
- **核心门禁**：
  1. `ACL Desync Guard` 在 `core/` 中始终开启，任何未经过 `acl.snapshot` 放行的文本绝不允许触达 `llm.request`；
  2. `traces/<workspace>/<trace_id>.json` 采用严格 `Zod` Schema 校验，确保前后端抽屉与 Eval Code Grader 读同一份事实数据。
