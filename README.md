# Group Harness · 多项目并行团队知识问答 Agent Harness

面向同时维护团队通用规范与多项目专项口径的协作团队，按提问者权限与会话语境查找有效条款、展示可核对来源，并将口径冲突推进至负责人审批与异步回归验证。

## 核心设计

- **双层不可变存储**：底层只追加原始文档快照，上层维护 10 字段知识单元（KU），支持「正式生效 / 待确认 / 已替代 / 已废弃」四态生命周期，显式表达合法覆写（`OVERRIDES`）、冲突预警（`CONFLICTS_WITH`）与版本替代（`SUPERSEDES`）关系。
- **双阶段权限隔离（Two-Stage ACL）**：检索前按用户实时权限硬过滤，绝密项目关闭可发现性（零存在性暴露）；发送大模型前由 `ACL Desync Guard` 强校验待发证据必须是本轮放行清单子集，并将完整上下文落盘到只追加事件账本。
- **五终态交互编排**：支持结论直答、单轮差异驱动澄清（硬限 1 轮 + Top-3 分栏兜底）、三段式冲突预警、受限访问引导与证据缺口提示。
- **变更与回归闭环**：支持群聊/文档实时接入、成员纠错提单、Owner 批准正式化、异步关联回归验证与一键回退。

## 架构与核心流程

### 五终态交互编排与双阶段权限隔离

```mermaid
flowchart TD
    IN["用户提问 + 实时 User ACL + 会话记忆"] --> R["阶段 1：权限内混合检索（仅 global + 已授权项目）"]
    R --> G["ACL Desync Guard 发送前硬校验 + 只追加 Trace 落盘"]
    G --> E{"证据是否充分?"}
    E -->|否| X["查询扩展补检（最多 1 次）"]
    X --> E2{"补检后充分?"}
    E2 -->|否| P["阶段 2：元数据探测（仅 discoverable=true，绝密项目静默）"]
    P -->|命中受限项目| AG(["ACCESS_GUIDED · 受限引导（零正文 + 联系 Owner）"])
    P -->|未命中 / 仅绝密项目| EG(["EVIDENCE_GAP · 证据缺口（说明已知边界）"])
    E2 -->|是| D
    E -->|是| D{"未锁定项目且多作用域口径确有差异?"}
    D -->|是且 clarify_count=0| CL(["CLARIFY · 单轮澄清（硬限 1 轮）"])
    D -->|是且已达澄清上限| FB["兜底分栏：Top-3 有权作用域简答"]
    D -->|否| K{"命中冲突边或待确认信号?"}
    K -->|是| CA(["CONFLICT_ALERT · 三段式冲突预警卡片"])
    K -->|否| AD(["ANSWER_DIRECT · 结论先行 + 来源溯源"])

    style IN fill:#EEF2FF,stroke:#4F46E5,color:#1E1B4B,stroke-width:1.5px
    style R fill:#F0F9FF,stroke:#0284C7,color:#0C4A6E,stroke-width:1.5px
    style G fill:#FEF2F2,stroke:#DC2626,color:#7F1D1D,stroke-width:1.5px
    style X fill:#F0F9FF,stroke:#0284C7,color:#0C4A6E,stroke-width:1.5px
    style P fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95,stroke-width:1.5px
    style E fill:#F8FAFC,stroke:#64748B,color:#0F172A,stroke-width:1.5px
    style E2 fill:#F8FAFC,stroke:#64748B,color:#0F172A,stroke-width:1.5px
    style D fill:#F8FAFC,stroke:#64748B,color:#0F172A,stroke-width:1.5px
    style K fill:#F8FAFC,stroke:#64748B,color:#0F172A,stroke-width:1.5px
    style AG fill:#FEF2F2,stroke:#DC2626,color:#7F1D1D,stroke-width:2px
    style EG fill:#F3F4F6,stroke:#6B7280,color:#374151,stroke-width:1.5px
    style CL fill:#EFF6FF,stroke:#2563EB,color:#1E3A8A,stroke-width:2px
    style FB fill:#F5F3FF,stroke:#7C3AED,color:#4C1D95,stroke-width:1.5px
    style CA fill:#FFFBEB,stroke:#D97706,color:#78350F,stroke-width:2px
    style AD fill:#ECFDF5,stroke:#059669,color:#064E3B,stroke-width:2px
```

### 知识单元 4 态生命周期与渠道入库锁死

```mermaid
flowchart LR
    START(("多渠道入站")) -->|群聊 / 成员纠错 · 代码锁死| PC(["pending_confirmation · 待确认"])
    START -->|正式规范 / 评审决议| EF(["effective · 正式生效"])
    START -->|历史归档 · 代码锁死| DP(["deprecated · 已废弃"])

    PC -->|Owner 批准正式化 · 旧版转 superseded| EF
    PC -->|Owner 驳回草案| DP

    EF -->|同作用域新版生效 · SUPERSEDES| SP(["superseded · 已替代"])
    SP -->|Owner 一键回退| EF
    EF -->|项目结项 / 策略下线| DP

    style START fill:#F8FAFC,stroke:#475569,color:#0F172A,stroke-width:1.5px
    style PC fill:#FFFBEB,stroke:#D97706,color:#78350F,stroke-width:2px
    style EF fill:#ECFDF5,stroke:#059669,color:#064E3B,stroke-width:2px
    style SP fill:#EFF6FF,stroke:#2563EB,color:#1E3A8A,stroke-width:1.5px
    style DP fill:#F3F4F6,stroke:#6B7280,color:#374151,stroke-width:1.5px
```

## 快速启动

### 方式一：免环境双击体验（独立单文件 HTML）

运行 `pnpm build:standalone` 可生成约 428 KB 单文件 `dist/standalone/demo.html`，无需启动后端，浏览器双击即可体验 5 角色权限隔离、5 种问答终态、Trace 审计抽屉、分屏群聊、审批回退与四列评测对照。

### 方式二：完整本地前后端运行

需要 Node.js 22.19+（22.x）和 pnpm 11+：

```bash
pnpm install --frozen-lockfile
pnpm eval:validate
pnpm check
```

`pnpm check` 包含前后端严格类型检查、129 项自动化测试、后端编译与 Vite 生产构建（产物位于 `dist/web/`）。

**离线单端口体验**（零 API 费用，真实 Hono 后端 + SQLite，使用确定性模型替身）：

```powershell
# Windows PowerShell
$env:HARNESS_OFFLINE='true'; pnpm start
```

```bash
# macOS / Linux
HARNESS_OFFLINE=true pnpm start
```

**在线单端口体验**：在根目录参考 [.env.example](.env.example) 创建 `.env` 配置 DeepSeek Chat 与向量模型凭证（凭证仅存于本地，已加入 `.gitignore`）。首次启动会自动从 `data/workspaces/mvp_core/` 的 15 份样例语料初始化本地 SQLite 数据库：

```powershell
# Windows PowerShell
Remove-Item Env:HARNESS_OFFLINE -ErrorAction SilentlyContinue; pnpm start
```

```bash
# macOS / Linux
unset HARNESS_OFFLINE && pnpm start
```

启动后访问 <http://127.0.0.1:3001/>。开发模式可分别运行 `pnpm dev:server`（3001）与 `pnpm dev:web`（5173）。

## 实测评测结果（四列同口径在线对照）

| 指标 | 实测结果 |
| --- | --- |
| 可验证无权证据进入模型 | Harness 终版 **0/34（0.00%）** vs. 朴素 RAG **22/34（64.71%）** |
| 全量硬约束通过（G1–G7） | **33/34（97.06%）**（能力集 21/22 + 回归集 12/12） |
| 回归稳定性 `pass³`（同题连跑 3 次全过） | **12/12（100.00%）**，独立试次 **36/36** |
| 跨家族盲评均分（Qwen-Max 五维度） | Harness 终版 **4.498** vs. 裸大模型 **2.130** / 朴素 RAG **3.696** |
| 六步在线闭环 | **6/6 PASS**，异步关联回归 **2/2 passed** |

## 实机运行截图

### 1. 冲突问答三段式卡片与分屏联动群聊
![冲突问答与分屏群聊](docs/assets/screenshots/01-ask-conflict-split-chat.png)

### 2. 按需滑出的审计抽屉与 ACL Desync Guard
![审计依据与 ACL Desync Guard](docs/assets/screenshots/02-trace-drawer.png)

### 3. Owner 审批生效与异步关联回归
![审批生效与异步回归](docs/assets/screenshots/03-approvals-regression.png)

### 4. 实时文档接入与知识单元抽取
![实时文档接入与知识单元抽取](docs/assets/screenshots/04-assets-ingest-live.png)

### 5. 受限项目零越权访问引导（ACCESS_GUIDED）
![受限项目零越权访问引导](docs/assets/screenshots/05-acl-xiaowang-guided.png)

### 6. 知识资产权限锁定与绝密项目隐身
![知识资产权限隔离视图](docs/assets/screenshots/06-assets-acl-lock.png)

### 7. 评测对照记分卡（G1–G7 四列对照与 pass³ 演进）
![评测对照记分卡（G1–G7 四列对照）](docs/assets/screenshots/07-eval-scorecard.png)

## 仓库导航

| 路径 | 内容 |
| --- | --- |
| [src/core/](src/core/) | 检索、双阶段 ACL、KU 生命周期、五态编排与事件账本 |
| [src/eval/](src/eval/) | 双基线、评测运行器、Code Grader（G1–G7）、跨家族盲评与报告导出 |
| [src/server/](src/server/) | Hono REST 服务、WAL SQLite、文档/群聊实时接入 |
| [src/web/](src/web/) | React 19、Vite 7、Tailwind 4 四导航工作台与独立 Demo 引擎 |
| [scripts/](scripts/) | 数据校验与[独立单文件 Demo 构建脚本](scripts/build-standalone-demo.ts) |
| [docs/](docs/) | [系统规格](docs/spec.md)、[术语契约](docs/glossary.md)、[API 契约](docs/api-contract.md)、[评测设计](docs/eval/) |
| [data/](data/) | 样例工作区语料、角色权限矩阵与 34 题评测集 |
| [tests/](tests/) | 129 项单元测试与集成测试 |

架构决策记录（ADR）：[001 知识单元生命周期](docs/adr/001-knowledge-unit-lifecycle-and-alignment.md) · [002 双阶段 ACL](docs/adr/002-two-stage-acl-isolation-and-discoverability.md) · [003 编排与评测](docs/adr/003-harness-orchestration-memory-closed-loop-and-eval.md) · [004 技术栈、存储与界面](docs/adr/004-tech-stack-storage-trace-and-ui.md)
