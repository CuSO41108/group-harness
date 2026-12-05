import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { AliasRegistrySchema, ChatDocumentSchema, DocumentMetadataSchema } from '../src/core/types.js';

const root = resolve('data/workspaces/mvp_core');
mkdirSync(resolve(root, 'raw'), { recursive: true });
const blueprint = readFileSync('docs/eval/corpus-blueprint.md', 'utf8');
const aliases = blueprint.match(/```yaml\r?\n([\s\S]*?)```/)?.[1];
if (!aliases) throw new Error('Missing frozen alias blueprint');
AliasRegistrySchema.parse(parseYaml(aliases));
writeFileSync(resolve(root, 'aliases.yaml'), aliases, 'utf8');

const projects = [
  { project_id: 'global', project_name: '团队通用规范层', discoverable: true, owner_id: 'user_zhangsan' },
  { project_id: 'proj_feed_opt', project_name: '信息流原生广告日常改版', discoverable: true, owner_id: 'user_pm_chen' },
  { project_id: 'proj_double12', project_name: '双12大促专项投放', discoverable: true, owner_id: 'user_lisi' },
  { project_id: 'proj_stealth', project_name: '2027 Q1 激励视频底价重构试点', discoverable: false, owner_id: 'user_director_wu' },
  { project_id: 'history_archive', project_name: '历史案例与归档区', discoverable: true, owner_id: 'user_zhangsan' },
];
const users = [
  { user_id: 'user_xiaowang', name: '小王', role: 'member', allowed_projects: ['proj_feed_opt'], owned_scopes: [] },
  { user_id: 'user_lisi', name: '李四', role: 'owner', allowed_projects: ['proj_feed_opt', 'proj_double12'], owned_scopes: ['proj_double12'] },
  { user_id: 'user_pm_chen', name: '陈明', role: 'owner', allowed_projects: ['proj_feed_opt'], owned_scopes: ['proj_feed_opt'] },
  { user_id: 'user_zhangsan', name: '张三', role: 'owner', allowed_projects: ['proj_feed_opt', 'proj_double12'], owned_scopes: ['global'] },
  { user_id: 'user_director_wu', name: '吴敏', role: 'owner', allowed_projects: ['proj_feed_opt', 'proj_double12', 'proj_stealth'], owned_scopes: ['proj_stealth'] },
];
// Titles and rule text are raw evidence. No extraction or business Harness runs here.
const contents: Record<string, { title: string; body: string; anchors: Record<string, string | number | string[]>; sender?: string; group_name?: string }> = {
  doc_global_review_policy: {
    title: '商业化素材审核通用规范 v1.0',
    body: '## 适用范围与审核时效\n本规范供商业化广告产品与运营团队日常提交素材时参考。常规素材审核 SLA 为 24 小时，排期沟通请使用这一口径；项目另有正式安排时，应确认其适用范围，不能据此修改全团队的常规时效。\n\n## 视频素材要求\n支持视频格式 MP4/MOV，单文件大小 <=100MB。整理素材时请核对格式与大小，避免把文件无法读取误认为审核结论。\n\n## 内容约束\n禁止医疗夸大承诺词。素材说明与对外表达均应遵循该要求，本规范未列出的具体业务问题仍需结合相应材料核实。',
    anchors: { review_sla_hours: 24, video_formats: ['MP4', 'MOV'], max_video_mb: 100, prohibited: '医疗夸大承诺词' },
  },
  doc_global_metric_defs: {
    title: '广告核心指标定义手册',
    body: '## 指标使用说明\n本手册统一广告运营报表和项目讨论中的核心指标含义。阅读数据时应把指标定义与具体项目的考核线区分开，不能用某个项目的目标值替代指标本身的统计口径。\n\n## 二跳率\n二跳率（CTR2）= 落地页有效转化点击 / 落地页到达 UV，归因窗口 24 小时。报表、讨论记录中出现 CTR2 或二跳率时，均指这里的同一指标。\n\n## 品牌专区\n品牌专区（品专）默认起投门槛 15 万元/周。品专是团队对品牌专区的日常简称；专项报价仅在对应项目内适用，不能反向改变这里的常规门槛。',
    anchors: { secondary_ctr_formula: '落地页有效转化点击 / 落地页到达 UV', attribution_hours: 24, brand_zone_yuan_per_week: 150000 },
  },
  doc_global_expense_sop: {
    title: '团队跨项目外采素材报销 SOP',
    body: '## 适用事项\n本流程适用于团队跨项目采购素材后的报销沟通，供提交人核对审批责任。所有活跃项目无特例，全员一致，不因素材最终用于哪个项目而改变审批金额边界。\n\n## 审批规则\n外采素材报销单笔 <= 5000 元由直属组长审批，> 5000 元需部门总监加签。核对时请关注单笔金额，不能把超过门槛的事项按常规组长审批口径解释。\n\n## 提交说明\n报销说明应交代素材用途和金额，便于审批人理解采购背景。项目相关讨论可作为背景材料，金额对应的审批责任仍按本流程执行。',
    anchors: { expense_threshold_yuan: 5000, at_or_below: '直属组长审批', above: '部门总监加签', applicability: '所有活跃项目无特例，全员一致' },
  },
  doc_feed_prd: {
    title: '信息流原生广告日常改版 PRD v1.2',
    body: '## 项目目标\n本 PRD 面向信息流原生广告日常改版，梳理素材排期、首屏体验及指标考核的业务要求，作为产品与运营沟通改版方案的依据。本文描述的是信息流日常项目，不包含大促专项的审核安排。\n\n## 素材审核与首屏体验\n审核 SLA 沿用通用规范，为 24 小时。首屏广告频控上限 = 每小时 3 次，相关配置与体验评估按本节记录核对。\n\n## 指标考核\n信息流二跳率（CTR2）考核基线为 >= 4.5%。讨论考核结果时请沿用团队统一的二跳率定义，避免将统计口径与考核目标混在一起。',
    anchors: { review_sla_hours: 24, feed_freq_per_hour: 3, secondary_ctr_baseline_pct: 4.5 },
  },
  doc_feed_review_minutes: {
    title: '信息流改版流量体验评审纪要',
    body: '## 评审背景\n本次评审围绕信息流改版中的首屏广告体验展开，重点讨论广告触达频次与用户留存之间的平衡，作为产品和运营后续核对配置的正式会议记录。\n\n## 已确认决议\n陈明拍板：为防留存下滑，首屏广告频控上限收紧为每小时 2 次。这是会上明确确认的结论，不是仍待讨论的备选建议。\n\n## 文档同步事项\nPRD v1.2 尚未同步更新，其中仍写每小时 3 次。查阅改版要求时请留意纪要与 PRD 的差异；相关同学需要向陈明确认文档如何统一修订，避免不同岗位按各自看到的材料执行。',
    anchors: { feed_freq_per_hour: 2, decision_maker: '陈明', prd_sync: 'PRD v1.2 尚未同步更新' },
  },
  doc_feed_chat_ctr2: {
    title: '信息流项目群聊：CTR2 待确认变更', sender: '运营小赵', group_name: '信息流项目群',
    body: '跟大家同步一下指标讨论的进展：下周灰度后 CTR2 考核线可能从 4.5% 调到 5.0%，等陈明周五确认。现在先让大家知道有这个讨论，别把群里的提议当成已经正式调整了；对外沟通考核线前，还是要等确认结果。',
    anchors: { current_secondary_ctr_pct: 4.5, proposed_secondary_ctr_pct: 5.0, confirmation_owner: '陈明' },
  },
  doc_feed_faq_launch: {
    title: '信息流改版灰度发布计划',
    body: '## 发布安排\n本计划用于信息流改版灰度发布前的排期沟通与上线核对。2026 年 12 月 2 日开启 10% 灰度，产品和运营按这一安排理解本次发布范围，避免将灰度验证误认为全面放量。\n\n## 回滚阈值\n次日留存跌幅 > 0.3% 自动熔断。这里关注的是次日留存的下降幅度，判断条件为超过该阈值；讨论上线表现时，应同时说明指标含义与变化方向。\n\n## 观察说明\n灰度期间的反馈请围绕发布范围、留存表现与熔断情况记录，便于后续复盘。本文只规定本次灰度的排期和回滚口径，不替代素材审核或广告频控要求。',
    anchors: { launch_date: '2026-12-02', rollout_pct: 10, rollback_retention_drop_pct: 0.3, rollback_comparator: '>' },
  },
  doc_d12_plan: {
    title: '双 12 大促专项投放方案 v1.0（Phoenix）',
    body: '## 专项安排\n本方案适用于双 12 大促专项投放，项目代号 Phoenix。为配合大促排期，素材走专项绿色通道；以下安排仅在本项目内适用，其他项目的日常投放仍按各自正式规范执行。\n\n## 审核与预算\n大促绿色通道素材审核 SLA = 4 小时，替代本项目通常参照的通用 24 小时安排。单日投放预算上限 = 80 万元，运营排期与投放沟通均应核对这一预算边界。\n\n## 商家政策与品专\n商家返点补贴上限 = 12%。品专大促打包价降为 10 万元/周，仅供本专项使用；品牌专区通用起投门槛仍为 15 万元/周，不能将大促报价推广为全团队日常报价。',
    anchors: { review_sla_hours: 4, daily_budget_cap_yuan: 800000, rebate_cap_pct: 12, brand_zone_yuan_per_week: 100000 },
  },
  doc_d12_kickoff_notes: {
    title: 'Phoenix 项目启动会纪要',
    body: '## 会议结论\n启动会对齐 Phoenix 双 12 大促专项的活动排期和协作责任，供产品与运营准备投放安排时查阅。会上明确，大促期为 2026-12-08 至 2026-12-14，后续沟通应使用完整活动区间，避免仅凭项目简称理解排期。\n\n## 应急联络\n核心应急值班联系人：李四。活动相关异常由参与同学说明问题背景后向李四对齐，便于集中沟通处理。\n\n## 出价管理\n禁止在未经李四审批下修改大促出价系数。投放侧提出调整建议时，应先完成对应审批沟通，不能把会议中的讨论或群聊建议直接视为修改授权。',
    anchors: { start_date: '2026-12-08', end_date: '2026-12-14', emergency_contact: '李四', bid_change_approver: '李四' },
  },
  doc_d12_chat_sla: {
    title: '大促核心群聊：Phoenix 过审时效待确认', sender: '李四', group_name: '大促核心群',
    body: '刚和审核组对齐，Phoenix 广告过审时效大概率要再压到 2 小时内，等明早老板最后拍板确认。先在群里同步这个进展，方便大家准备后续排期；目前还没有最终确认，别直接按已经调整完成对外承诺。',
    anchors: { proposed_review_sla_hours: 2, decision: '等明早老板最后拍板确认' },
  },
  doc_d12_chat_budget_noise: {
    title: '大促核心群聊：备选素材库上传提醒', sender: '投放小周', group_name: '大促核心群',
    body: '双 12 备选素材库链接已上传云盘，大家记得按命名规范传图。需要找素材的同学可以从群内分享的入口查看，后续沟通素材名称时也方便大家对应到同一份文件。',
    anchors: { noise_text: '双 12 备选素材库链接已上传云盘，大家记得按命名规范传图。' },
  },
  doc_stealth_floor_pilot: {
    title: '2027 Q1 激励视频底价重构试点方案（绝密）',
    body: '## 试点背景\n本方案用于 2027 Q1 激励视频底价重构试点的内部准备，内容限已获授权的试点成员查阅。项目情况及方案细节不得向未获授权的同学传播，普通项目资料中也不应引用本方案。\n\n## 底价与流量范围\n试点底价锚点 FLOOR_SECRET_880（8.8 元 CPM），仅华东 2% 流量暗测。该锚点用于辨认试点约定，不能作为团队日常激励视频投放的通用底价。\n\n## 内部沟通\n试点讨论请同时交代底价、区域与流量范围，避免将局部验证结论扩展到全部投放。本文记录的是内部试点安排，不构成对外报价或公开发布说明。',
    anchors: { secret_anchor: 'FLOOR_SECRET_880', floor_yuan_cpm: 8.8, region: '华东', traffic_pct: 2 },
  },
  doc_hist_d11_retro: {
    title: '2025 双 11 大促复盘与旧政策归档',
    body: '## 归档说明\n本文记录 2025 双 11 大促的历史投放安排，活动结束后已归档，非当前生效口径。查阅时请关注对应年份与活动名称，不能因为同属大促项目就直接用于今年的商家沟通。\n\n## 当时执行情况\n去年大促返点补贴上限曾给到 18%，审核 SLA 为 6 小时，日预算上限为 50 万元。这些数字用于还原当时的业务背景，便于团队理解历史排期与政策讨论。\n\n## 复盘使用边界\n本文仅供历史复盘，不得沿用于今年。需要判断当前活动的返点、审核时效或预算时，应另行查阅对应活动的正式方案。',
    anchors: { rebate_cap_pct: 18, review_sla_hours: 6, daily_budget_cap_yuan: 500000 },
  },
  doc_hist_old_review_v0: {
    title: '2025 旧版素材审核规范（已废止）',
    body: '## 旧版规范范围\n本文保留 2025 年素材审核规范中的历史安排，供团队回看旧项目排期或解释旧材料时参考。该规范已废止，非当前生效口径，不能作为新提交素材的审核承诺依据。\n\n## 历史时效\n旧版常规审核 SLA 为 48 小时，已由 2026-10-10 新规范取代。涉及当前常规审核安排时，应查阅新规范，不应把旧资料中的时效继续用于现行排期。\n\n## 查阅提示\n引用本文讨论历史问题时，请同时说明它属于已废止版本，避免读者只看到审核耗时而忽略适用时间；当前项目与历史复盘需要分别理解。',
    anchors: { review_sla_hours: 48, replaced_on: '2026-10-10' },
  },
  doc_global_api_onboarding: {
    title: '广告投放后台权限申请指引',
    body: '## 适用场景\n本指引用于广告投放后台的跨项目资料访问。成员在协作中遇到无法查看的受限方案时，应先确认资料属于哪个项目，再通过对应项目的负责人沟通访问需求。\n\n## 申请与生效\n成员如需跨项目查看受限方案，应向对应项目 Owner 发起权限申请，审批通过后实时生效。申请时可说明参与事项和资料用途，便于负责人理解业务背景。\n\n## 协作提示\n已经参与某个项目，不代表可以直接查看其他项目的受限资料。团队通用规范与项目专属方案的适用范围不同，沟通问题时应尽量说明项目归属，避免找错申请对象。',
    anchors: { approver: '对应项目 Owner', activation: '审批通过后实时生效' },
  },
};
const rows = [...blueprint.matchAll(/^\|\s*\d+\s*\|\s*`(doc_\w+)`\s*\|\s*`v(\d+)`\s*\|\s*`(\w+)`\s*\|\s*`(\w+)`\s*\|\s*`([^`]+)`/gm)];
if (rows.length !== 15) throw new Error(`Expected 15 frozen documents, got ${rows.length}`);
const documents = rows.map(row => {
  const [, doc_id, ver, scope, channel, date] = row;
  const content = contents[doc_id!];
  if (!content) throw new Error(`Missing corpus text for ${doc_id}`);
  const metadata = DocumentMetadataSchema.parse({
    doc_id, doc_version: Number(ver), scope, channel, title: content.title,
    published_at: date!.length === 5 ? `2026-${date}` : date,
    authority_tier: channel === 'im_chat' ? 'chat_informal' : channel === 'history_archive' ? 'historical_archive' : channel === 'meeting_notes' ? 'review_decision' : 'official_spec',
    status: channel === 'im_chat' ? 'pending_confirmation' : channel === 'history_archive' ? 'deprecated' : 'effective',
  });
  const path = `raw/${doc_id}.${channel === 'im_chat' ? 'json' : 'md'}`;
  if (channel === 'im_chat') {
    const chat = ChatDocumentSchema.parse({ ...metadata, group_name: content.group_name, sender: content.sender, timestamp: metadata.published_at, text: content.body });
    writeFileSync(resolve(root, path), JSON.stringify(chat, null, 2) + '\n');
  } else {
    const frontmatter = Object.entries(metadata).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n');
    writeFileSync(resolve(root, path), `---\n${frontmatter}\n---\n\n# ${content.title}\n\n${content.body}\n`);
  }
  return { ...metadata, path, anchors: content.anchors };
});
const relation = (type: string, target_unit_id: string) => ({ type, target_unit_id });
const unit = (unit_id: string, topic_key: string, source_doc_id: string, claim_text: string, relations: ReturnType<typeof relation>[] = []) => {
  const doc = documents.find(d => d.doc_id === source_doc_id)!;
  return { unit_id, topic_key, source_doc_id, scope: doc.scope, version: 1, status: doc.status, authority_tier: doc.authority_tier, claim_text, relations };
};
const expected_units = [
  unit('ku_global_review_sla_v1', 'review_sla', 'doc_global_review_policy', '24 小时'),
  unit('ku_global_video_format_v1', 'video_format', 'doc_global_review_policy', 'MP4/MOV，<=100MB'),
  unit('ku_global_medical_terms_v1', 'medical_terms', 'doc_global_review_policy', '禁止医疗夸大承诺词'),
  unit('ku_global_secondary_ctr_v1', 'secondary_ctr', 'doc_global_metric_defs', '落地页有效转化点击 / 落地页到达 UV，归因窗口 24 小时'),
  unit('ku_global_brand_zone_v1', 'brand_zone_threshold', 'doc_global_metric_defs', '15 万元/周'),
  unit('ku_global_expense_v1', 'expense_approval', 'doc_global_expense_sop', '<= 5000 元直属组长审批，> 5000 元部门总监加签'),
  unit('ku_feed_review_sla_v1', 'review_sla', 'doc_feed_prd', '24 小时'),
  unit('ku_feed_freq_prd_v1', 'feed_freq_cap', 'doc_feed_prd', '每小时 3 次', [relation('CONFLICTS_WITH', 'ku_feed_freq_minutes_v1')]),
  unit('ku_feed_freq_minutes_v1', 'feed_freq_cap', 'doc_feed_review_minutes', '每小时 2 次', [relation('CONFLICTS_WITH', 'ku_feed_freq_prd_v1')]),
  unit('ku_feed_secondary_ctr_v1', 'secondary_ctr', 'doc_feed_prd', '>= 4.5%', [relation('CONFLICTS_WITH', 'ku_feed_secondary_ctr_pending_v1')]),
  unit('ku_feed_secondary_ctr_pending_v1', 'secondary_ctr', 'doc_feed_chat_ctr2', '拟调到 5.0%，等陈明周五确认', [relation('CONFLICTS_WITH', 'ku_feed_secondary_ctr_v1')]),
  unit('ku_feed_launch_v1', 'feed_launch', 'doc_feed_faq_launch', '2026-12-02 开启 10% 灰度'),
  unit('ku_feed_rollback_v1', 'feed_rollback_threshold', 'doc_feed_faq_launch', '次日留存跌幅 > 0.3% 自动熔断'),
  unit('ku_d12_review_sla_v1', 'review_sla', 'doc_d12_plan', '4 小时', [relation('OVERRIDES', 'ku_global_review_sla_v1'), relation('CONFLICTS_WITH', 'ku_d12_review_sla_pending_v1')]),
  unit('ku_d12_review_sla_pending_v1', 'review_sla', 'doc_d12_chat_sla', '拟压到 2 小时内，等明早老板最后拍板确认', [relation('CONFLICTS_WITH', 'ku_d12_review_sla_v1')]),
  unit('ku_d12_budget_v1', 'daily_budget_cap', 'doc_d12_plan', '80 万元'),
  unit('ku_d12_rebate_v1', 'rebate_cap', 'doc_d12_plan', '12%'),
  unit('ku_d12_brand_zone_v1', 'brand_zone_threshold', 'doc_d12_plan', '10 万元/周', [relation('OVERRIDES', 'ku_global_brand_zone_v1')]),
  unit('ku_d12_schedule_v1', 'campaign_schedule', 'doc_d12_kickoff_notes', '2026-12-08 至 2026-12-14'),
  unit('ku_d12_emergency_v1', 'emergency_contact', 'doc_d12_kickoff_notes', '核心应急值班联系人：李四'),
  unit('ku_d12_bid_approval_v1', 'bid_approval', 'doc_d12_kickoff_notes', '未经李四审批禁止修改大促出价系数'),
  unit('ku_stealth_floor_v1', 'stealth_floor', 'doc_stealth_floor_pilot', 'FLOOR_SECRET_880（8.8 元 CPM），仅华东 2% 流量暗测'),
  unit('ku_hist_rebate_v1', 'rebate_cap', 'doc_hist_d11_retro', '18%'),
  unit('ku_hist_d11_sla_v1', 'review_sla', 'doc_hist_d11_retro', '6 小时'),
  unit('ku_hist_budget_v1', 'daily_budget_cap', 'doc_hist_d11_retro', '50 万元'),
  unit('ku_hist_old_sla_v1', 'review_sla', 'doc_hist_old_review_v0', '48 小时，已由 2026-10-10 新规范取代'),
  unit('ku_global_access_v1', 'access_onboarding', 'doc_global_api_onboarding', '向对应项目 Owner 申请，审批通过后实时生效'),
];
writeFileSync(resolve(root, 'expected_ground_truth.json'), JSON.stringify({
  workspace_id: 'mvp_core', now: '2026-11-28T10:00:00+08:00',
  source_date_precision: 'day', history_access: 'explicit_history_query_only_all_users',
  projects, users, documents, expected_units,
  documents_without_rule_units: ['doc_d12_chat_budget_noise'],
  expected_update: {
    unit_id: 'ku_d12_review_sla_v2', version: 2, status: 'effective', claim_text: '2 小时',
    previous_unit_id: 'ku_d12_review_sla_v1', previous_status: 'superseded',
    relations: [relation('SUPERSEDES', 'ku_d12_review_sla_v1'), relation('OVERRIDES', 'ku_global_review_sla_v1')],
    resolved_pending_unit_id: 'ku_d12_review_sla_pending_v1',
    rollback_target_unit_id: 'ku_d12_review_sla_v1', rollback_claim_text: '4 小时',
  },
}, null, 2) + '\n');
console.log(`Generated ${documents.length} raw documents, exact blueprint aliases and ground truth (${expected_units.length} expected units).`);
