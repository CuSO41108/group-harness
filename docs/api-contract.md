# Milestone 4 后端交接

## 启动与代理

本地后端默认为 `http://127.0.0.1:3001`。需要 Node.js 22.19+ 和 pnpm 11。离线模式使用合成问答和向量替身，无需 API 密钥。

```sh
HARNESS_OFFLINE=true pnpm dev:server
pnpm dev:server                         # 使用 .env 中的真实 Chat、Embedding 端点
pnpm build && pnpm start                # 运行编译后的后端
```

PowerShell 的离线启动命令为 `$env:HARNESS_OFFLINE='true'; pnpm dev:server`。切换至在线前可以用 `Remove-Item Env:HARNESS_OFFLINE` 清除当前 shell 的覆盖。默认离线数据库为 `data/workspaces/mvp_core.offline.db`，默认在线库为 `data/workspaces/mvp_core.db`。可用 `DATABASE_PATH` 指定独立库。持久库启用 WAL，活跃库与 `<DATABASE_PATH>.seed.db` 都记录运行来源。在线拒绝离线来源，包括能识别出使用合成抽取标题的旧库。

活跃库不存在时，显式 `SEED_DB_PATH` 优先于现有 sidecar。服务只读复制该初始库，并重建 sidecar。有活跃库且已有 sidecar 时，保留活跃数据并使用其 sidecar 做重置。有活跃库但缺少 sidecar 时，使用可用的兼容初始种子，否则要求活跃库自身符合初始库校验。在线可用的自动种子是本地已准备的 v2.2 数据库。已有数据盘和初始副本应作为配对文件保留。

```ts
// vite.config.ts
export default {
  server: { proxy: { '/api': 'http://127.0.0.1:3001' } },
}
```

直接跨域调试时，默认允许 `http://localhost:5173` 和 `http://127.0.0.1:5173`，可用逗号分隔的 `CORS_ORIGIN` 覆盖。前端建议使用自己的 `src/web/tsconfig.json`，从 `src/web/` 运行 Vite 时设置 `build.outDir: '../../dist/web'`。从项目根目录启动后端，启动时检查 `dist/web/index.html`，存在时为非 API 路由提供静态资源和 SPA 回退。未构建前端时，`GET /` 返回 `{ ok: true, service: 'team-knowledge-harness', api_base: '/api', web_built: false }`。

## 身份、权限与错误

每次调用用户接口发送 `X-User-Id`。仅健康检查和角色列表可匿名。可省略请求体或查询中的 `user_id`，传入时必须与 Header 一致。写操作的 body 使用 JSON。角色切换使用 `GET /api/users` 中返回的 ID。吴敏的实际工作区 ID 为 `user_director_wu`。

前端在角色切换后清空本地选中会话与详情，再调 `GET /api/me` 和 `POST /api/sessions`。会话绑定角色，工作区重置会使旧会话和 Trace ID 失效。读取权限收回时，该角色的受影响会话语境会清空。

| HTTP | 错误码 | 处理 |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | 输入不符合契约、JSON 损坏或查询参数重复 |
| 403 | `FORBIDDEN` | 缺失、未知或不一致的身份，越权访问，或受保护资源不可用 |
| 404 | `NOT_FOUND` | API 路由未定义 |
| 409 | `CONFLICT` | 提案重复或已决、无可回退版本、群聊未产生关联信号等状态冲突 |
| 500 | `INTERNAL_ERROR` | 服务内部错误，响应只含通用消息 |

错误结构为 `{ error: { code: string, message: string, details?: unknown } }`。相同的 403 响应覆盖不可访问和缺失的受保护 ID。Trace JSON、Markdown 和列表只开放给事件中的同一角色，且重新检查实时范围与事件引用。调用者可以查看自己的 `ACCESS_GUIDED` Trace。对可发现项目，仅可信的元数据探查和请求访问按钮享有范围例外，正文、引用、模型请求和写入事件仍严格检查实时权限。

`X-User-Id` 是本机演示的角色选择机制。默认监听环回地址，网络部署需要真实身份认证。

## 类型

共享类型在 `src/core/types.ts`，前端可从 Zod schema 推导类型。以下别名明确 REST 包装层。

```ts
type Id = string
type Scope = Id
type Unit = z.infer<typeof KnowledgeUnitSchema>
type Proposal = z.infer<typeof ChangeProposalSchema>
type DocumentMetadata = z.infer<typeof DocumentMetadataSchema>
type DocumentSnapshot = z.infer<typeof DocumentSnapshotSchema>
type Memory = z.infer<typeof SessionMemorySchema>
type Card = z.infer<typeof AnswerCardSchema>
type Trace = z.infer<typeof TraceSchema>
type Audit = Extract<Trace['events'][number], { type: 'mutation.apply' }>['data']
type Session = { session_id: Id; memory: Memory }
type Project = z.infer<typeof ProjectSchema> & { accessible: boolean; owner_name: string | null }
type ResolvedCitation = Card['citations'][number] & {
  doc_title: string; published_at: string; locator: string; excerpt: string
  scope: Scope; status: Unit['status']; authority_tier: Unit['authority_tier']
}
type AskResult = Session & { trace_id: Id; card: Card; resolved_citations: ResolvedCitation[] }
type WriteResult = { audit: Audit; trace_id: Id; operation_trace_id: Id | null }
type ChatInput = { scope: Scope; group_name: string; sender: string; text: string; doc_id?: Id; title?: string; timestamp?: string }
type DocumentIngestInput = {
  scope: Id
  channel: 'prd' | 'project_plan' | 'meeting_notes' | 'im_chat' | 'history_archive'
  title: string
  content: string
  doc_id?: Id
  published_at?: string
  group_name?: string
  sender?: string
  user_id?: Id
}
type DocumentIngestResult = { document: DocumentSnapshot; units: Unit[]; trace_id: Id }
type Feedback = { unit_id: Id; topic_key: Id; scope: Scope; text: string; proposal_ref?: Id }
type Job = { job_id: Id; scope: Scope; topic_key: Id; status: 'pending' | 'passed' | 'failed'; result: { passed: boolean; trace_id?: Id } | null }
type TraceSummary = {
  trace_id: Id; session_id: Id; system_id: string; started_at: string; turns: number
  terminal_states: Card['terminal_state'][]; event_count: number; actor_user_ids: Id[]
}
```

## 接口

表内路径均使用 `/api` 前缀。默认成功状态为 200。括号中的查询项可省略，布尔查询值用 `true` 或 `false`。ID 由字母、数字、下划线、连字符组成，最多 128 字符。

| 方法与路径 | 输入 | JSON 响应 |
| --- | --- | --- |
| GET `/health` | — | `{ ok: true, workspace, system: 'harness_v2', mode, offline, ready: true }` |
| GET `/users` | — | `{ user_id, name, role, visible_projects: Id[] }[]`，隐藏项目不在此列表中 |
| GET `/me` | — | `{ user, readable_projects: Project[], owned_projects: Project[] }`，可发现但受限的项目标记 `accessible: false` |
| GET `/demo/presets` | — | `{ prompts: { step: number, scope, input }[], chat: ChatInput \| null }`，按调用者范围过滤 |
| POST `/sessions` | 空 | **201** `Session` |
| GET `/sessions/:sessionId` | — | `Session` |
| PATCH `/sessions/:sessionId/project` | `{ active_project: Scope \| null }` | `Session` |
| POST `/chat/ask` | `{ input: string, session_id?: Id }`，省略时新建 | `AskResult` |
| GET `/units` | `(scope, topic_key, status, include_historical)` | `Unit[]`，默认当前生效和待确认条款，显式状态或历史查询可读对应版本 |
| GET `/units/:unitId` | — | `{ unit: Unit, lineage: { supersedes: Id[], superseded_by: Id[] } }` |
| GET `/documents` | `(scope)` | `DocumentMetadata[]`，每份文档的最新授权元数据 |
| GET `/documents/:docId` | `(version)` | `{ document: DocumentSnapshot, versions: number[] }`，版本由新到旧 |
| POST `/ingest/chat` | `ChatInput` | **201** `WriteResult` |
| POST `/ingest/document` | `DocumentIngestInput` | **201** `DocumentIngestResult` |
| POST `/feedback` | `Feedback` | **201** `WriteResult & { proposal: Proposal }` |
| POST `/confirmations` | `{ unit_id: Id }`，待确认信号 ID | **201** `WriteResult & { proposal: Proposal }` |
| GET `/proposals` | `(scope, status)` | `{ proposals: Proposal[], pending_signals: Unit[] }`，信号必须关联同范围当前生效 KU |
| GET `/proposals/:ref` | `ChangeProposal` ID，信号详情使用 `/units/:unitId` | `Proposal` |
| POST `/proposals/:ref/approve` | 提案或信号 ID，`await_regression` 可用 query 或 body | `WriteResult & { updated_unit: Unit, regression_jobs: Job[] }` |
| POST `/proposals/:ref/reject` | 提案或信号 ID，空 body | `{ signal_unit_id: Id, trace_id: Id }` |
| POST `/units/:unitId/rollback` | 新生效 KU ID，`await_regression` 可用 query 或 body | `WriteResult & { restored_unit: Unit, regression_jobs: Job[] }` |
| GET `/traces` | `(limit)`，默认 20，最多 100 | `TraceSummary[]`，最新在前 |
| GET `/traces/:traceId` | — | `Trace` |
| GET `/traces/:traceId/markdown` | — | UTF-8 `text/markdown` |
| GET `/regression-jobs` | `(scope, topic_key)` | `Job[]`，最新在前 |
| POST `/workspace/reset` | `global` Owner（`user_zhangsan`），空 body | `{ ok: true }` |

群聊接入自动补全 ID、标题和时间，固定为待确认。推荐让服务生成 ID，客户端提交了属于不可读范围的 ID 时返回 403。抽取未关联当前生效条款时返回 409，`error.details` 为 `{ linked: false, document_id: Id }`。文档和接入 Trace 仍保留，未关联的 KU 不出现在 `pending_signals`。如果抽取中途失败，`doc_id` 相同且归一化文档一致时可重试，省略的标题与时间沿用首轮值。已成功结束的接入或变更了归一化文档的请求仍返回 409。

文档接入接受 JSON，上传 `.md` 或 `.txt` 时由前端读取文本并提交 `content`。去除首尾空白后，标题为 1–256 字符，正文为 1–8000 字符。`published_at` 接受 ISO 日期或时间戳，省略时沿用已有快照时间或取服务器当前时间。省略 `doc_id` 时生成 `doc_upload_<uuid>`。

正式文档须由对应作用域 Owner 提交。`project_plan` 是输入别名，保存并返回为 `prd`，两者均为 `effective` / `official_spec`。会议纪要为 `effective` / `review_decision`。可读作用域的成员可提交 `im_chat`，固定为 `pending_confirmation` / `chat_informal`。接口接受可选的 `group_name` 和 `sender`，现有快照 schema 不存储这两个字段。归档作用域与归档渠道必须同时使用，否则返回 400。只有归档区 Owner 可写入，快照为 `deprecated` / `historical_archive`。

不可读或跨作用域复用的 ID 返回 403。只有同作用域、版本 1、抽取失败且归一化快照相同的文档可以用原 ID 重试。已完成或快照不同返回 409。无关联的新条款或空抽取同样返回 201，空抽取时 `units` 为 `[]`。返回的 KU 关系和接入轨迹均受读取权限限制。

批准和回退默认等待关联回归。传 `await_regression: false` 时可按 job ID 轮询，成功与失败都展示，未经授权的回归 Trace 不带链接。重置使用初始副本，不调用抽取模型。

## 卡片和交互

| 卡片终态 | UI 行为 |
| --- | --- |
| `ANSWER_DIRECT` | 显示 `card.text`，用 `resolved_citations` 展开出处。有 `fallback` 时渲染 `columns` 和省略数 |
| `CLARIFY` | 渲染 `clarify_options`。用原 `session_id` 将选项标签作为下一条问答，`scope: null` 表示不确定 |
| `CONFLICT_ALERT` | 分区展示 `effective_rule`、`conflict_warning` 与动作。以 `scope` 和 `usage` 匹配引用 |
| `ACCESS_GUIDED` | 展示正文与 Owner 联系指引 |
| `EVIDENCE_GAP` | 展示缺口、已知边界及通用负责人。保留现有出处展开 |

| `action_buttons[].action` | UI 请求或交互 |
| --- | --- |
| `request_confirmation` | 从同范围的 `conflict_warning` 引用选中待确认信号，向 `POST /confirmations` 发送 `unit_id` |
| `submit_feedback` | 从生效引用选中 KU，读取 `topic_key` 后向 `POST /feedback` 投稿 |
| `approve` | 从 Owner 待办选中提案或待确认信号，`POST /proposals/:ref/approve` |
| `reject` | 使用同一待办引用，`POST /proposals/:ref/reject` |
| `rollback` | 选中带 `SUPERSEDES` 的新生效 KU，`POST /units/:unitId/rollback` |
| `request_access` | 显示按钮中的 Owner 联系信息，授权在演示范围之外办理 |

`action_buttons` 本身不带目标 KU ID。多个候选时用 KB 详情的生命周期和 Owner 待办确定目标。语境胶囊读取 `memory.active_project`，切换发 `PATCH /sessions/:sessionId/project`，清除时传 `null`。群聊输入框使用 `POST /ingest/chat`。Owner 待办合并 `proposals` 和 `pending_signals`。Trace 抽屉以问答或写入返回的 `trace_id` 查询详情，按 `turn_index` 和 `step_index` 展开。

## 六步本机演示

1. 以李四身份新建会话，问「双12审核 SLA 是多久？」。展示现行与待确认口径。
2. 以小王身份从 `/demo/presets` 取群聊样例，提交接入后询问信息流灰度熔断阈值，检查待确认提示。
3. 小王对信息流频控提交纠错，陈明打开 Owner 待办，检查现行条款未被改写。
4. 李四批准双12 SLA 待确认信号，展示新条款、日期与关联回归。
5. 用李四查双12返点，用小王查双12预算。分别检查独立口径和访问引导。
6. 李四从新生效条款执行回退，复查原 SLA，再打开批准和回退 Trace。下一场演示前使用全局 Owner 张三重置。
