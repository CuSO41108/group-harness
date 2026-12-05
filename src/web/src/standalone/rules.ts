import { normalizeTerm } from '../../../core/text.js';

export const norm = normalizeTerm;
export const historicalQuery = /archive|histor(?:y|ical)|去年|历史|归档|双11|双十一|复盘|旧版/iu;
export const outsideCorpus = /TikTok|海外|欧美|火星|不存在/iu;

const topicPatterns: [string, RegExp][] = [
  ['review_sla', /审核|过审|review\s*sla|绿色通道|审批时效/iu],
  ['daily_budget_cap', /预算/iu],
  ['rebate_cap', /返点|补贴/iu],
  ['secondary_ctr', /ctr2|二跳|secondary\s*ctr/iu],
  ['brand_zone_threshold', /品专|品牌专区|brand\s*zone/iu],
  ['feed_freq_cap', /频控|频次/iu],
  ['expense_approval', /报销/iu],
  ['feed_rollback_threshold', /熔断|留存/iu],
  ['feed_launch', /灰度|发布|上线/iu],
  ['video_format', /格式|视频素材|mp4|mov/iu],
  ['medical_terms', /禁词|医疗/iu],
  ['campaign_schedule', /大促期|活动期|排期/iu],
  ['emergency_contact', /应急|值班联系人/iu],
  ['bid_approval', /出价/iu],
  ['stealth_floor', /激励视频|底价|floor_secret_880/iu],
  ['access_onboarding', /跨项目|访问权限|申请权限/iu],
];

export function patternTopics(text: string) {
  const matches = topicPatterns.filter(([, pattern]) => pattern.test(text)).map(([key]) => key);
  return matches.includes('feed_rollback_threshold') ? matches.filter(key => key !== 'feed_launch') : matches;
}

export function extractRules(content: string) {
  return content.split(/\r?\n/u).flatMap(line => {
    const excerpt = line.trim().replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.、]\s*)/u, '');
    const claim = excerpt.replace(/[*_\x60]/gu, '').trim();
    if (!claim) return [];
    const title = claim.match(/^(.+?)(?:\s*[：:=＝]\s*|\s*(?:不得|必须|需要|收紧为|调整为|为)\s*)/u)?.[1]?.trim()
      ?? claim.replace(/[？?。！!]+$/u, '').slice(0, 48);
    const matches = patternTopics(claim);
    // A novel, more specific SLA can coexist with the seeded creative-review SLA.
    const knownTopic = /二审|复审|申诉/u.test(title) ? undefined : matches[0];
    if (!knownTopic && !/[为:=：＝]|必须|不得|禁止|至少|最多|应当|\d/u.test(claim)) return [];
    const topic = knownTopic ?? norm(title).replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/gu, '');
    if (!topic) return [];
    const claimText = claim.replace(/从\s*\d+(?:\.\d+)?%\s*(?:调到|调整为)/u, '拟调整为');
    return [{ topic, title, claim: claimText, excerpt }];
  });
}

const tentative = /待(?:最终)?确认|待拍板|(?:尚|仍|还)?未(?:最终)?确认|尚未拍板|还没拍板|等.{0,20}(?:确认|拍板)|不得(?:按[^。；，]*?)?对外承诺|仅为(?:讨论|群聊)提议|大概率|拟(?:议|将|调整)|可能|建议(?:调整|改为)|提案|草案/u;

export function formalize(text: string) {
  const proposed = text
    .replace(/[，,]\s*(?:(?:尚|仍|还|暂)?未(?:最终)?确认|待(?:最终)?确认|(?:待|尚未|还没)拍板|暂定)\s*(?=[，,；;。.!！?？]|$)/gu, '')
    .replace(/大概率(?:将|要)?|可能(?:将|要)?|预计|拟(?:将|(?=调整))?|建议(?=调整|改为)/gu, '');
  const clean = (separator: RegExp) => proposed.split(separator)
    .map(clause => clause.trim().replace(/[.!！?？]+$/u, '').trimEnd())
    .filter(clause => clause && !tentative.test(clause)).join('；');
  return clean(/[；;。]/u) || clean(/[，,；;。]/u);
}

export function valueSignature(claim: string) {
  return (claim.match(/\d+(?:\.\d+)?/gu) ?? []).map(Number).join('|') || norm(claim);
}
