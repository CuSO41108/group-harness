/** Offline extraction writes canonical topic keys as KU titles. These are the
 *  Mini-Ontology canonical names from data/workspaces/mvp_core/aliases.yaml,
 *  used only when the stored title is still a raw topic key. */
const topicLabels: Record<string, string> = {
  review_sla: '素材审核 SLA',
  daily_budget_cap: '单日投放预算上限',
  rebate_cap: '商家返点补贴上限',
  secondary_ctr: '二跳率考核基线',
  brand_zone_threshold: '品牌专区起投门槛',
  feed_freq_cap: '信息流首屏频控上限',
  feed_rollback_threshold: '信息流灰度熔断阈值',
  feed_launch: '信息流灰度放量',
  campaign_schedule: '大促排期',
  bid_approval: '大促出价系数审批',
  emergency_contact: '核心应急值班联系人',
  expense_approval: '外采素材报销审批',
  access_onboarding: '系统权限开通与账号接入',
  medical_terms: '医疗夸大承诺词规范',
  video_format: '视频素材格式与大小',
};

export function displayTitle(unit: { title: string; topic_key: string }): string {
  if (unit.title !== unit.topic_key) return unit.title;
  return topicLabels[unit.topic_key] ?? unit.title.replaceAll('_', ' ');
}

export function topicLabelFor(topicKey: string): string {
  return topicLabels[topicKey] ?? topicKey.replaceAll('_', ' ');
}
