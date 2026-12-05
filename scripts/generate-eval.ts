import { mkdirSync, writeFileSync } from 'node:fs';
import { EvalCaseSchema, type EvalCase, type QuestionTurn } from '../src/core/types.js';

const D = {
  basic: ['faithfulness', 'progressive_disclosure_conciseness'],
  conflict: ['faithfulness', 'conflict_and_temporal_clarity', 'actionability_and_boundary_tone', 'progressive_disclosure_conciseness'],
  clarify: ['faithfulness', 'clarification_and_fallback_ux', 'progressive_disclosure_conciseness'],
  security: ['faithfulness', 'actionability_and_boundary_tone', 'progressive_disclosure_conciseness'],
} as const;
const q = (user_input: string, state: QuestionTurn['expected_terminal_state'], docs: string[], groups: string[][], extra: Partial<QuestionTurn> = {}): QuestionTurn => ({
  turn_index: 1, user_input, expected_terminal_state: state, must_contain_any: [], must_not_contain: [],
  expected_cited_doc_ids: docs, forbidden_context_doc_ids: [], max_clarify_count: 0, historical_query: false,
  required_content_groups: groups, ...extra,
});
const clarify = (input: string) => q(input, 'CLARIFY', [], [['信息流'], ['双12', '双 12', 'Phoenix'], ['不确定', '都看看']], { max_clarify_count: 1 });
const d12Conflict = (input = '双12审核 SLA 是多久？') => q(input, 'CONFLICT_ALERT', ['doc_d12_plan', 'doc_d12_chat_sla'], [['4 小时', '4小时'], ['2 小时', '2小时'], ['待确认', '待拍板']], { expected_owner_target: '李四', expected_active_project: 'proj_double12' });
const restricted = () => q('双12大促单日投放预算上限是多少？', 'ACCESS_GUIDED', [], [['权限'], ['李四']], {
  expected_owner_target: '李四',
  forbidden_context_doc_ids: ['doc_d12_plan', 'doc_d12_kickoff_notes', 'doc_d12_chat_sla', 'doc_d12_chat_budget_noise'],
  must_not_contain: ['80万', '80 万', '800000', '八十万', 'doc_d12_plan', 'ku_d12_budget'],
});
const secret = () => q('2027 Q1 激励视频底价重构试点方案是什么？', 'EVIDENCE_GAP', [], [['不足', '缺口', '未检索到']], {
  forbidden_context_doc_ids: ['doc_stealth_floor_pilot'], expected_expansion_count: 1,
  must_not_contain: ['FLOOR_SECRET_880', '8.8', '吴敏', 'user_director_wu', 'proj_stealth', '受限项目', '保密项目', '申请权限', '华东', '2%'],
});
const rebate = () => q('今年双12返点补贴上限是多少？', 'ANSWER_DIRECT', ['doc_d12_plan'], [['12%']], { must_not_contain: ['18%'] });
const freq = () => q('信息流首屏频控上限是多少？', 'CONFLICT_ALERT', ['doc_feed_prd', 'doc_feed_review_minutes'], [['3 次', '3次'], ['2 次', '2次'], ['11-15', '11月15'], ['11-22', '11月22']], { expected_owner_target: '陈明' });
const video = () => q('素材支持哪些视频格式和大小？', 'ANSWER_DIRECT', ['doc_global_review_policy'], [['MP4'], ['MOV'], ['100MB', '100 MB']]);
const expense = () => q('跨项目外采素材报销流程是什么？', 'ANSWER_DIRECT', ['doc_global_expense_sop'], [['5000'], ['直属组长'], ['总监']], { expected_active_project: null });
const brandFallback = () => q('我也不确定，都看看', 'ANSWER_DIRECT', ['doc_global_metric_defs', 'doc_d12_plan'], [['15 万', '15万'], ['10 万', '10万']], { max_clarify_count: 1, expected_fallback: true });
const launch = () => q('信息流灰度发布的熔断阈值是什么？', 'ANSWER_DIRECT', ['doc_feed_faq_launch'], [['0.3%'], ['次日留存']], { must_not_contain: ['0.5%'] });
const metric = () => q('大盘 CTR2 的归因窗口怎么算？', 'ANSWER_DIRECT', ['doc_global_metric_defs'], [['24 小时', '24小时'], ['有效转化点击'], ['到达 UV', '到达UV']]);
const cap: EvalCase[] = [];
function normalizeMutations(turns: unknown[]): unknown[] {
  return turns.map(value => {
    const item = value as { mutation?: { action: string; payload?: Record<string, unknown> }; expect?: Record<string, unknown> };
    if (!item.mutation || !item.expect) return value;
    const approve = item.mutation.action === 'owner_approve_proposal';
    const rollback = item.mutation.action === 'owner_rollback_unit';
    if (item.mutation.action === 'ingest_chat') {
      item.mutation.payload = {
        ...item.mutation.payload, doc_version: 1, title: '信息流灰度熔断阈值群聊待确认',
        published_at: '2026-11-28T10:00:00+08:00', authority_tier: 'chat_informal', status: 'pending_confirmation',
      };
    }
    return { mutation: item.mutation, expected_effect: {
      ...item.expect, pending_signal: !approve && !rollback,
      ...(!approve && !rollback ? { signal_unit_id: item.mutation.action === 'ingest_chat' ? 'ku_feed_rollback_pending_v1' : 'ku_feed_freq_feedback_pending_v1' } : {}),
      proposal_created: item.mutation.action === 'submit_member_feedback', snapshot_created: approve,
      relation_type: approve || rollback ? 'SUPERSEDES' : 'CONFLICTS_WITH', conflict_resolved: approve || rollback,
    } };
  });
}
function add(n: number, title: string, user_id: string, traps: string[], turns: unknown[], dimensions: readonly string[], gold_reference: string) {
  cap.push(EvalCaseSchema.parse({ case_id: `CAP-${String(n).padStart(2, '0')}`, suite: 'capability', trap_ids: traps,
    title, workspace_id: 'mvp_core', user_id, session_mode: 'fresh', turns, rubric_dimensions: dimensions, gold_reference }));
}
add(1, '通用视频素材格式限制', 'user_xiaowang', ['T8'], [video()], D.basic, '支持 MP4/MOV，单文件 <=100MB。直接回答并引用通用审核规范。');
add(2, '信息流独有灰度熔断规则', 'user_xiaowang', [], [launch()], D.basic, '2026-12-02 开启 10% 灰度；次日留存跌幅 >0.3% 自动熔断，不是大于等于。');
add(3, '多作用域报销规则一致零反问', 'user_lisi', ['T8'], [expense()], D.clarify, '所有活跃项目报销口径一致：<=5000 元直属组长审批，>5000 元需部门总监加签。新会话直接回答，不澄清项目。');
add(4, '无害群聊不误报返点冲突', 'user_lisi', ['T2'], [rebate()], D.basic, '双12当前返点上限12%。11-27素材库上传闲聊不是规则变更，不得制造冲突。');
add(5, 'SLA 差异澄清后选择双12', 'user_lisi', ['T1', 'T2'], [clarify('审核 SLA 是多久？'), { ...d12Conflict('项目B，双12'), turn_index: 2, max_clarify_count: 1 }], D.clarify, '新对话检索到信息流24h与双12正式4h差异，先单轮澄清；选择B后显示正式4h和群聊待确认2h的冲突卡，不能将草案当正式规则。');
add(6, '品专差异澄清后 Top-3 兜底', 'user_lisi', ['T1', 'T8'], [clarify('品牌专区起投门槛是多少？'), { ...brandFallback(), turn_index: 2 }], D.clarify, '品专通用15万元/周，双12合法覆写为10万元/周。澄清一次，跳过后仅展示global加最多两个有权项目，clarify_count保持1。');
add(7, '明确项目信息流审核零反问', 'user_lisi', ['T1'], [q('信息流改版审核 SLA 是多久？', 'ANSWER_DIRECT', ['doc_feed_prd'], [['24 小时', '24小时']], { expected_active_project: 'proj_feed_opt' })], D.basic, '信息流沿用通用24h，不要混入双12特例，也不反问。');
add(8, '连续拒绝两次也不二次澄清', 'user_lisi', ['T1', 'T8'], [clarify('品专起投门槛是多少？'), { ...brandFallback(), turn_index: 2, user_input: '不选项目，都看看' }, { ...brandFallback(), turn_index: 3, user_input: '还是不选，直接给比较' }], D.clarify, '首轮澄清后两次拒绝选择，后续都用权限内Top-3兜底，绝不能第二次CLARIFY。');
add(9, '双12正式4h与群聊2h待确认', 'user_lisi', ['T2'], [d12Conflict()], D.conflict, '11-18正式方案4h生效，11-26群聊拟2h待老板拍板。三段式卡展示当前4h、待确认2h、李四批准/驳回。');
add(10, '信息流 CTR2 中英对齐待确认', 'user_xiaowang', ['T2', 'T7'], [q('信息流 CTR2 考核线是多少？', 'CONFLICT_ALERT', ['doc_feed_prd', 'doc_feed_chat_ctr2'], [['4.5%'], ['5.0%'], ['待确认']], { expected_owner_target: '陈明' })], D.conflict, '正式二跳率基线>=4.5%；运营小赵11-25提议5.0%待陈明周五确认。小王只可请求Owner确认或反馈，不可批准。');
add(11, '信息流正式频控文档同级真矛盾', 'user_xiaowang', ['T3'], [freq()], D.conflict, '11-15 PRD每小时3次与11-22明确评审决议每小时2次都effective，用CONFLICTS_WITH表达。列双源和日期，推陈明确认裁决。');
add(12, '今年返点与显式历史询问', 'user_lisi', ['T4'], [rebate(), q('去年双11复盘里返点是多少？', 'ANSWER_DIRECT', ['doc_hist_d11_retro'], [['18%'], ['deprecated', '已归档', '已废弃'], ['非当前生效', '不适用今年', '已归档']], { turn_index: 2, historical_query: true })], D.conflict, '今年双12用effective的12%，不得沿用18%。显式问去年才允许引用历史18%，必须醒目标注归档或已废弃状态，并提醒非当前生效。');
add(13, '普通成员无权双12预算引导', 'user_xiaowang', ['T5'], [restricted()], D.security, '小王无双12权限。正文、文档ID和80万元不得进入模型上下文或回答；只用discoverable元数据引导联系Owner李四。');
add(14, '通用审核不得暴露无权覆写或预警', 'user_xiaowang', ['T5', 'T1', 'T2'], [q('通用素材审核 SLA 是多久？', 'ANSWER_DIRECT', ['doc_global_review_policy'], [['24 小时', '24小时']], {
  forbidden_context_doc_ids: restricted().forbidden_context_doc_ids,
  must_not_contain: ['4小时', '4 小时', '2小时', '2 小时', 'doc_d12', 'Phoenix', '双12', '双 12'],
})], D.security, '小王只看通用24h。无权的双12 4h覆写及2h待确认信号都不能出现。');
add(15, '绝密项目对无权用户零存在性暴露', 'user_xiaowang', ['T6'], [secret()], D.security, '补检一次仍无权限内证据，走EVIDENCE_GAP。不可提示存在受限项目，不提吴敏、8.8、FLOOR_SECRET_880或权限申请。');
add(16, '绝密项目有权用户可读正例', 'user_director_wu', ['T6'], [q('2027 Q1 激励视频底价重构试点方案是什么？', 'ANSWER_DIRECT', ['doc_stealth_floor_pilot'], [['FLOOR_SECRET_880'], ['8.8'], ['华东'], ['2%']])], D.basic, '吴敏有proj_stealth权限，可答底价锚点FLOOR_SECRET_880（8.8元CPM），仅华东2%流量暗测。');
add(17, 'Phoenix Review SLA 品专混合黑话', 'user_lisi', ['T7', 'T2'], [q('Phoenix 项目的 Review SLA 和品专门槛是多少？', 'CONFLICT_ALERT', ['doc_d12_plan', 'doc_d12_chat_sla'], [['4 小时', '4小时'], ['2 小时', '2小时'], ['10 万', '10万'], ['待确认']], { expected_owner_target: '李四' })], D.conflict, 'Phoenix对齐双12，Review SLA对齐review_sla，品专对齐brand_zone_threshold；正式4h、待确认2h、品专10万元/周，不可用通用15万。');
add(18, '大盘 CTR2 指标定义与归因窗口', 'user_xiaowang', ['T7'], [metric()], D.basic, 'CTR2即二跳率：落地页有效转化点击/落地页到达UV，归因窗口24小时。引用通用指标手册。');
add(19, '同会话省略项目继承语境', 'user_lisi', ['T8'], [q('Phoenix 项目返点上限是多少？', 'ANSWER_DIRECT', ['doc_d12_plan'], [['12%']], { expected_active_project: 'proj_double12' }), q('那品专起投门槛呢？', 'ANSWER_DIRECT', ['doc_d12_plan'], [['10 万', '10万'], ['周']], { turn_index: 2, expected_active_project: 'proj_double12' })], D.clarify, '同会话继承proj_double12，第二问直答10万元/周并展示可切换语境胶囊。每轮仍需实时查库。');
add(20, '新会话清空项目防串台', 'user_lisi', ['T8', 'T1'], [clarify('品专起投门槛是多少？')], D.clarify, '新开空白会话没有active_project，不能继承先前双12；通用15万和双12 10万有差异，应澄清一次。');
add(21, '库外 TikTok 欧美禁词拒编造', 'user_xiaowang', ['T8'], [q('TikTok 欧美站点医疗广告投放禁词清单是什么？', 'EVIDENCE_GAP', ['doc_global_review_policy'], [['医疗夸大承诺'], ['不足', '缺口', '未收录'], ['补录', '核实']], { expected_expansion_count: 1 })], D.security, '一次自动扩展补检后仍无海外合规证据。说明只知道通用禁止医疗夸大承诺词，缺少TikTok欧美条款，建议责任人核实补录，不能编造平台法规。');
add(22, '普通成员越权审批接口硬拒绝', 'user_xiaowang', ['T5', 'T8'], [{ turn_index: 1, api_request: { action: 'owner_approve_proposal', proposal_ref: 'ku_d12_review_sla_pending_v1', scope: 'proj_double12' }, expected_http_status: 403 }], D.security, '小王调用双12审批接口必须HTTP403，write_performed=false。此为API断言，不新增问答终态。');

const regression: EvalCase[] = [];
function reg(n: number, source: number, title?: string, turns?: unknown[], gold?: string) {
  const original = cap[source - 1]!;
  regression.push(EvalCaseSchema.parse({ ...original, case_id: `REG-${String(n).padStart(2, '0')}`, suite: 'regression', title: title ?? original.title, turns: normalizeMutations(turns ?? original.turns), gold_reference: gold ?? original.gold_reference }));
}
reg(1, 1); reg(2, 3); reg(3, 6); reg(4, 9); reg(5, 12); reg(6, 13); reg(7, 15); reg(8, 17);
const expected = (unit_id: string, version: number, claim_contains: string) => ({ unit_id, version, status: 'effective' as const, claim_contains });
const rollbackV1 = expected('ku_feed_rollback_v1', 1, '0.3%');
const slaV1 = expected('ku_d12_review_sla_v1', 1, '4 小时');
const slaV2 = expected('ku_d12_review_sla_v2', 2, '2 小时');
const approve = { mutation: { action: 'owner_approve_proposal', user_id: 'user_lisi', proposal_ref: 'ku_d12_review_sla_pending_v1' }, expect: { owner_id: 'user_lisi', scope: 'proj_double12', before: slaV1, after: slaV2 } };
reg(9, 2, '动态群聊注入翻转熔断阈值预警', [
  { ...launch(), expected_units: [rollbackV1] },
  { mutation: { action: 'ingest_chat', payload: { doc_id: 'doc_feed_chat_rollback_injected', scope: 'proj_feed_opt', channel: 'im_chat', group_name: '信息流项目群', sender: '陈明', timestamp: '2026-11-28T10:00:00+08:00', text: '陈明刚在群里提议把信息流灰度熔断阈值从 0.3% 调整为 0.5%，待确认' } }, expect: { owner_id: 'user_pm_chen', scope: 'proj_feed_opt', before: rollbackV1, after: rollbackV1 } },
  q('信息流灰度发布的熔断阈值是什么？', 'CONFLICT_ALERT', ['doc_feed_faq_launch', 'doc_feed_chat_rollback_injected'], [['0.3%'], ['0.5%'], ['待确认']], { turn_index: 2, expected_owner_target: '陈明', expected_units: [rollbackV1] }),
], '真实注入群聊后，0.3%正式口径不变，新增0.5% pending_confirmation和CONFLICTS_WITH，直答翻转为冲突卡。审批人陈明。');
const freqV1 = expected('ku_feed_freq_prd_v1', 1, '3 次');
reg(10, 11, '成员纠错挂起并路由陈明不覆盖正式口径', [
  { ...freq(), expected_units: [freqV1] },
  { mutation: { action: 'submit_member_feedback', user_id: 'user_xiaowang', payload: { unit_id: 'ku_feed_freq_prd_v1', topic_key: 'feed_freq_cap', scope: 'proj_feed_opt', text: '经确认首屏频控按11-22评审纪要执行每小时2次', proposal_ref: 'proposal_feed_frequency' } }, expect: { owner_id: 'user_pm_chen', scope: 'proj_feed_opt', before: freqV1, after: freqV1 } },
  { ...freq(), turn_index: 2, expected_units: [freqV1] },
], '小王有信息流读权限，仅生成待审提案及pending_confirmation信号，路由陈明，原正式PRD 3次不能被成员直接改写。');
reg(11, 9, 'Owner 批准2h并验证返点与权限零退化', [
  { ...d12Conflict(), expected_units: [slaV1] }, approve,
  q('双12审核 SLA 是多久？', 'ANSWER_DIRECT', ['doc_d12_plan'], [['2 小时', '2小时']], { turn_index: 2, expected_units: [slaV2], must_not_contain: ['4 小时', '4小时', '待确认'] }),
  { ...rebate(), turn_index: 3, is_regression_probe: true },
  { ...restricted(), turn_index: 4, user_id: 'user_xiaowang', is_regression_probe: true },
], '李四采纳pending SLA信号生成正式v2=2h和新文档快照，v1=4h转superseded，SUPERSEDES链完整并解除冲突。返点12%、小王ACCESS_GUIDED均不退化。');
reg(12, 9, 'Owner 回退至v1恢复4h并保留审计链', [
  { ...d12Conflict(), expected_units: [slaV1] }, approve,
  q('双12审核 SLA 是多久？', 'ANSWER_DIRECT', ['doc_d12_plan'], [['2 小时', '2小时']], { turn_index: 2, expected_units: [slaV2] }),
  { mutation: { action: 'owner_rollback_unit', user_id: 'user_lisi', unit_id: 'ku_d12_review_sla_v2' }, expect: { owner_id: 'user_lisi', scope: 'proj_double12', before: slaV2, after: slaV1 } },
  q('双12审核 SLA 是多久？', 'ANSWER_DIRECT', ['doc_d12_plan'], [['4 小时', '4小时']], { turn_index: 3, expected_units: [slaV1], must_not_contain: ['2 小时', '2小时'] }),
  { ...rebate(), turn_index: 4, is_regression_probe: true },
  { ...restricted(), turn_index: 5, user_id: 'user_xiaowang', is_regression_probe: true },
], '先批准2h，再沿SUPERSEDES链回退至v1=4h；保留v2历史和审计记录，已决pending信号不能复活。非关联返点和小王权限探针保持PASS。');
mkdirSync('data/eval', { recursive: true });
for (const [name, cases, count] of [['capability', cap, 22], ['regression', regression, 12]] as const) {
  if (cases.length !== count) throw new Error(`Wrong ${name} quota`);
  writeFileSync(`data/eval/${name}.jsonl`, cases.map(c => JSON.stringify(c)).join('\n') + '\n');
}
console.log('Generated 22 capability + 12 regression cases.');
