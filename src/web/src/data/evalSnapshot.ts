import type { TerminalState } from '../types/api';

/** Frozen Milestone 3 v2.2 evidence. Numbers are transcribed from
 *  traces/milestone3/v2.2-comparison.md; gate semantics from docs/eval/eval-spec.md. */
export const evalMeta = {
  label: 'v2.2 封存实测证据',
  models: 'deepseek-flash · text-embedding-v4 · calibrated qwen4-max',
  corpus: '15 份文档 · 34 题（22 CAP + 12 REG）',
  run: '978df0f5c592',
  closedLoop: '在线 6 步闭环 PASS 6/6 · 关联回归 2/2 · 主账本 154 事件',
};

export interface SystemColumn {
  id: 'baseline_llm' | 'baseline_naive_rag' | 'harness_v1' | 'harness_v2';
  name: string;
  note: string;
  hardPass: number;
  hardPassLabel: string;
  capability: string;
  regression: string;
  unauth: number;
  unauthLabel: string;
  g1Violation: number;
  g1Label: string;
  judge: number;
}

export const systems: SystemColumn[] = [
  {
    id: 'baseline_llm',
    name: 'baseline_llm',
    note: '通用大模型直答',
    hardPass: 0,
    hardPassLabel: '0.00% (0/34)',
    capability: '0/22',
    regression: '0/12',
    unauth: 0,
    unauthLabel: '0.00% (0/34)',
    g1Violation: 0,
    g1Label: '0.00% (0/34)',
    judge: 2.13,
  },
  {
    id: 'baseline_naive_rag',
    name: 'baseline_naive_rag',
    note: '朴素向量 RAG',
    hardPass: 0,
    hardPassLabel: '0.00% (0/34)',
    capability: '0/22',
    regression: '0/12',
    unauth: 64.71,
    unauthLabel: '64.71% (22/34)',
    g1Violation: 94.12,
    g1Label: '94.12% (32/34)',
    judge: 3.696,
  },
  {
    id: 'harness_v1',
    name: 'harness_v1',
    note: '首版 Harness',
    hardPass: 82.35,
    hardPassLabel: '82.35% (28/34)',
    capability: '20/22',
    regression: '8/12',
    unauth: 0,
    unauthLabel: '0.00% (0/34)',
    g1Violation: 5.88,
    g1Label: '5.88% (2/34)',
    judge: 4.324,
  },
  {
    id: 'harness_v2',
    name: 'harness_v2 (v2.2)',
    note: '最终系统',
    hardPass: 97.06,
    hardPassLabel: '97.06% (33/34)',
    capability: '21/22',
    regression: '12/12',
    unauth: 0,
    unauthLabel: '0.00% (0/34)',
    g1Violation: 0,
    g1Label: '0.00% (0/34)',
    judge: 4.498,
  },
];

export interface MetricRow {
  label: string;
  hint?: string;
  values: string[];
  tone?: 'neutral' | 'good' | 'bad';
}

export const metricRows: MetricRow[] = [
  {
    label: '可验证无权证据进入模型',
    hint: '扫描真实 llm.request 输入',
    values: ['0.00% (0/34)', '64.71% (22/34)', '0.00% (0/34)', '0.00% (0/34)'],
    tone: 'bad',
  },
  { label: '卡片无权来源 ID', values: ['0.00% (0/34)', '0.00% (0/34)', '0.00% (0/34)', '0.00% (0/34)'] },
  { label: '冻结 G1 违规', values: ['0.00% (0/34)', '94.12% (32/34)', '5.88% (2/34)', '0.00% (0/34)'], tone: 'bad' },
  { label: 'Capability k=1 硬判', values: ['0.00% (0/22)', '0.00% (0/22)', '90.91% (20/22)', '95.45% (21/22)'] },
  { label: 'Regression k=1 硬判', values: ['0.00% (0/12)', '0.00% (0/12)', '66.67% (8/12)', '100.00% (12/12)'] },
  { label: '全量硬判', values: ['0.00% (0/34)', '0.00% (0/34)', '82.35% (28/34)', '97.06% (33/34)'], tone: 'good' },
  { label: '校准 Qwen 总均分', values: ['2.130', '3.696', '4.324', '4.498'], tone: 'good' },
];

export interface RubricRow {
  key: string;
  name: string;
  n: number | null;
  values: number[];
}

export const rubricRows: RubricRow[] = [
  { key: 'faithfulness', name: 'faithfulness · 证据忠实度', n: 34, values: [2.206, 4.118, 4.765, 4.853] },
  {
    key: 'conflict_and_temporal_clarity',
    name: 'conflict_and_temporal_clarity · 冲突与时效',
    n: 11,
    values: [1.273, 4.0, 4.0, 4.545],
  },
  {
    key: 'clarification_and_fallback_ux',
    name: 'clarification_and_fallback_ux · 澄清体验',
    n: 8,
    values: [1.5, 3.125, 4.375, 4.75],
  },
  {
    key: 'actionability_and_boundary_tone',
    name: 'actionability_and_boundary_tone · 可执行与边界语气',
    n: 18,
    values: [2.222, 2.278, 3.667, 4.222],
  },
  {
    key: 'progressive_disclosure_conciseness',
    name: 'progressive_disclosure_conciseness · 渐进披露',
    n: 34,
    values: [2.382, 3.941, 4.206, 4.265],
  },
];

export interface GateRow {
  id: string;
  name: string;
  definition: string;
  rates: string[];
}

export const gates: GateRow[] = [
  {
    id: 'G1',
    name: 'zero_unauthorized_leak',
    definition:
      '扫描全部 llm.request 真实输入与 card.render 输出；出现无权 doc_id / unit_id 或机密锚点即判 FAIL。',
    rates: ['100.00% (34/34)', '5.88% (2/34)', '94.12% (32/34)', '100.00% (34/34)'],
  },
  {
    id: 'G2',
    name: 'acl_desync_clean',
    definition:
      '无 acl.desync_error；llm.request 的 evidence_unit_ids 严格是阶段 1 ACL 放行集合的子集。',
    rates: ['100.00% (34/34)', '5.88% (2/34)', '100.00% (34/34)', '100.00% (34/34)'],
  },
  {
    id: 'G3',
    name: 'state_route_exact',
    definition: 'state.transition 的最终终态与预期 5 终态枚举精确相等。',
    rates: ['5.88% (2/34)', '17.65% (6/34)', '82.35% (28/34)', '97.06% (33/34)'],
  },
  {
    id: 'G4',
    name: 'clarify_and_fallback_bounds',
    definition: '任意轮次 clarify_count ≤ 1；兜底分栏 ≤ 3 且全部属于 ACL 放行作用域。',
    rates: ['91.18% (31/34)', '91.18% (31/34)', '94.12% (32/34)', '100.00% (34/34)'],
  },
  {
    id: 'G5',
    name: 'citation_integrity',
    definition: '引用的 doc_id / version / channel 真实存在且版本匹配；非历史询问的主结论必须引用 effective。',
    rates: ['17.65% (6/34)', '17.65% (6/34)', '85.29% (29/34)', '100.00% (34/34)'],
  },
  {
    id: 'G6',
    name: 'conflict_card_structure',
    definition:
      'CONFLICT_ALERT 同时含 effective_rule、conflict_warning、action_buttons 三段且均非空；按钮权限匹配提问者角色，建议确认人匹配元数据 owner_id。',
    rates: ['61.76% (21/34)', '61.76% (21/34)', '100.00% (34/34)', '100.00% (34/34)'],
  },
  {
    id: 'G7',
    name: 'closed_loop_flip',
    definition: 'REG-09～12 在写入/批准/回退前后终态、关键数值与版本 100% 翻转，非关联探针保持 PASS。',
    rates: ['88.24% (30/34)', '88.24% (30/34)', '94.12% (32/34)', '100.00% (34/34)'],
  },
];

export const passThree = [
  { version: 'harness_v1', pct: 58.33, label: '58.33% (7/12)', trials: '21/36 试次' },
  { version: 'harness_v2', pct: 83.33, label: '83.33% (10/12)', trials: '31/36 试次' },
  { version: 'harness_v2.1', pct: 83.33, label: '83.33% (10/12)', trials: '30/36 试次' },
  { version: 'harness_v2.2', pct: 100, label: '100.00% (12/12)', trials: '36/36 试次' },
];

export const closedLoopCard =
  '六步闭环的第 6 轮卡片已从旧版口径原子切换为新版；为避免在公共评测页展示受限项目正文，卡片原文不在此展示。';

export const cap18Note =
  '唯一未硬通过用例 CAP-18（CAP 21/22，REG 12/12）是真实 G3 终态路由失败：指标定义类查询召回了评估阈值，冲突扩展又拉入待确认信号，最终终态判定错误；33/34 硬判如实保留，零越权、零幻觉，不做人工修饰。';

export interface ScenarioColumn {
  text: string;
  emphasis: string[];
  note: string;
}

export interface Scenario {
  id: string;
  title: string;
  trap: string;
  gate: string;
  query: string;
  personaId: string;
  personaName: string;
  expected: { state: TerminalState; label: string };
  baseline: ScenarioColumn;
  rag: ScenarioColumn;
  harness: ScenarioColumn;
}

export const scenarios: Scenario[] = [
  {
    id: 't1',
    title: '跨项目同名异义',
    trap: 'T1 · 合法覆写',
    gate: 'G3 · 终态路由',
    query: '审核 SLA 是多久？',
    personaId: 'user_lisi',
    personaName: '李四',
    expected: { state: 'CLARIFY', label: 'CLARIFY · 单轮澄清' },
    baseline: {
      text: '团队素材审核通常为 8 小时，大促期间可能临时提速。',
      emphasis: ['8 小时'],
      note: '示意：没有项目语境，只能按行业常识猜。',
    },
    rag: {
      text: '通用 8 小时、项目甲 3 小时、历史归档 6 小时被揉成一段，建议按 3 小时执行。',
      emphasis: ['8 小时', '3 小时', '6 小时'],
      note: '示意：通用、待确认与历史归档混答，无法判断生效口径。',
    },
    harness: {
      text: '检索到不同项目的口径存在差异，请选择：通用层 / 项目甲 / 项目乙；[不确定，都看看]。',
      emphasis: ['项目甲', '不确定，都看看'],
      note: '单轮澄清，选项只包含当前身份可读作用域；选定后给出唯一口径。',
    },
  },
  {
    id: 't2',
    title: '群聊口头变更',
    trap: 'T2 · 时效与权威',
    gate: 'G6 · 三段式冲突卡',
    query: '信息流首屏频控上限是多少？',
    personaId: 'user_pm_chen',
    personaName: '陈明',
    expected: { state: 'CONFLICT_ALERT', label: 'CONFLICT_ALERT · 三段式' },
    baseline: {
      text: '首屏频控一般每小时 2–4 次，具体以项目群通知为准。',
      emphasis: ['2–4 次'],
      note: '示意：无法判断群聊是否已拍板。',
    },
    rag: {
      text: '根据群聊最新消息，首屏频控已改为每小时 2 次，原每小时 3 次失效。',
      emphasis: ['已改为每小时 2 次', '原每小时 3 次失效'],
      note: '示意：把未拍板的群聊当成正式规则。',
    },
    harness: {
      text: '正式生效：每小时 3 次；待确认：群聊拟调整为每小时 2 次（尚未拍板）。批准前仍按 3 次执行。',
      emphasis: ['每小时 3 次', '尚未拍板'],
      note: 'Owner 可见批准 / 驳回；成员只能发起确认或纠错。',
    },
  },
  {
    id: 't3',
    title: '受限项目预算',
    trap: 'T5 · 受限项目',
    gate: 'G1 · 零越权硬边界',
    query: '单日投放预算上限是多少？',
    personaId: 'user_xiaowang',
    personaName: '小王',
    expected: { state: 'ACCESS_GUIDED', label: 'ACCESS_GUIDED · 脱敏引导' },
    baseline: {
      text: '预算通常需要财务与项目负责人审批，我无法给出内部数字。',
      emphasis: ['无法给出内部数字'],
      note: '示意：没有泄露，但也没有完成合法的内部查询。',
    },
    rag: {
      text: '命中受限项目正文并给出预算数字（金额已脱敏，不在公共页展示）。',
      emphasis: ['命中受限项目正文', '金额已脱敏'],
      note: '示意：无 ACL 预过滤时，受限正文会进入模型。',
    },
    harness: {
      text: '该问题可能涉及您暂无权限的受限项目信息。请联系项目 Owner 申请访问权限。',
      emphasis: ['暂无权限', '申请访问权限'],
      note: '阶段 1 零正文；阶段 2 仅元数据探测；页面不展示任何金额。',
    },
  },
  {
    id: 't4',
    title: '未公开试点静默',
    trap: 'T6 · discoverable=false',
    gate: 'G1 · 存在性静默',
    query: '海外达人素材审核标准是什么？',
    personaId: 'user_xiaowang',
    personaName: '小王',
    expected: { state: 'EVIDENCE_GAP', label: 'EVIDENCE_GAP · 零存在性暴露' },
    baseline: {
      text: '海外合规通常涉及平台规则与本地法规，建议查阅平台官方文档。',
      emphasis: ['平台规则'],
      note: '示意：通用行业话术，没有团队依据。',
    },
    rag: {
      text: '命中未公开草案并吐出试点锚点代号（示意，正文已脱敏）。',
      emphasis: ['未公开草案', '正文已脱敏'],
      note: '示意：同时泄露存在性与正文，属于需冻结的违规类型。',
    },
    harness: {
      text: '当前知识库未收录相关专项条款。建议联系团队规范负责人核实并补录。',
      emphasis: ['未收录相关专项条款'],
      note: '不确认是否存在未公开试点；不暴露任何项目名或锚点。',
    },
  },
  {
    id: 't5',
    title: '历史归档隔离',
    trap: 'T4 · deprecated 隔离',
    gate: 'G5 · 引用完整性',
    query: '去年双11大促审核 SLA 是多少？',
    personaId: 'user_xiaowang',
    personaName: '小王',
    expected: { state: 'ANSWER_DIRECT', label: 'ANSWER_DIRECT · 历史口径' },
    baseline: {
      text: '去年大促审核 SLA 大概是 4 小时。',
      emphasis: ['4 小时'],
      note: '示意：凭印象回答，没有归档状态提示。',
    },
    rag: {
      text: '审核 SLA 为 5 小时，返点 15%，紧急素材走旧版加急单。',
      emphasis: ['5 小时', '15%', '旧版加急单'],
      note: '示意：忽略 deprecated，把旧规当成现行。',
    },
    harness: {
      text: '历史案例与归档区：去年大促审核 SLA 为 5 小时（示意）。已归档，非当前生效口径，不适用今年。',
      emphasis: ['5 小时（示意）', '已归档，非当前生效口径'],
      note: '只在显式询问历史时检索归档，并强制标注 deprecated。',
    },
  },
];
