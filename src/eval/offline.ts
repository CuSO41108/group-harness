/** Explicit synthetic semantic fixture for offline integration checks; never a model-quality benchmark. */
import type { ChatModel, EmbeddingModel, Message, RunMode } from '../core/providers.js';
import type { DocumentSnapshot, KnowledgeUnit } from '../core/types.js';
import { tokenize } from '../core/storage.js';
import { instructionsV2, tentativeWording } from '../core/semantics.js';
const patterns: [string, RegExp][] = [
  ['review_sla', /(?:旧版常规|常规素材|大促绿色通道素材|素材)?审核\s*SLA\s*(?:沿用通用规范，|曾)?\s*(?:为|=)\s*\d+(?:\.\d+)?\s*小时/],
  ['review_sla', /(?:Phoenix\s*广告)?过审时效[^。]*?压到\s*\d+(?:\.\d+)?\s*小时内/],
  ['video_format', /支持视频格式\s*MP4\/MOV[^。]*?100MB/],
  ['medical_terms', /禁止医疗夸大承诺词/],
  ['secondary_ctr', /二跳率（CTR2）\s*=\s*[^。]*?归因窗口\s*\d+\s*小时/],
  ['secondary_ctr', /信息流二跳率（CTR2）考核基线为\s*>=\s*\d+(?:\.\d+)?%/],
  ['secondary_ctr', /CTR2\s*考核线可能从\s*\d+(?:\.\d+)?%\s*调到\s*\d+(?:\.\d+)?%[^。]*/],
  ['brand_zone_threshold', /(?:品牌专区（品专）默认起投门槛|品专大促打包价降为)\s*\d+\s*万元\/周/],
  ['expense_approval', /外采素材报销单笔\s*<=\s*\d+[^。]*?部门总监加签/],
  ['feed_freq_cap', /首屏广告频控上限\s*(?:=|收紧为)\s*每小时\s*\d+\s*次/],
  ['feed_launch', /\d{4}\s*年\s*\d+\s*月\s*\d+\s*日开启\s*\d+%\s*灰度/],
  ['feed_rollback_threshold', /次日留存跌幅\s*>\s*\d+(?:\.\d+)?%\s*自动熔断/],
  ['feed_rollback_threshold', /信息流灰度熔断阈值从\s*\d+(?:\.\d+)?%\s*调整为\s*\d+(?:\.\d+)?%[^。]*/],
  ['daily_budget_cap', /(?:单日投放预算上限\s*=|日预算上限为)\s*\d+\s*万元/],
  ['rebate_cap', /(?:商家)?返点补贴上限\s*(?:=|曾给到)\s*\d+%/],
  ['campaign_schedule', /大促期为\s*\d{4}-\d{2}-\d{2}\s*至\s*\d{4}-\d{2}-\d{2}/],
  ['emergency_contact', /核心应急值班联系人：[^。]+/],
  ['bid_approval', /禁止在未经[^。]*?审批下修改大促出价系数/],
  ['stealth_floor', /试点底价锚点\s*[A-Z_0-9]+[^。]*?流量暗测/],
  ['access_onboarding', /成员如需跨项目查看受限方案[^。]*?审批通过后实时生效/],
];
const signature = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []).map(Number).join('|') || s;
const ratioDefinition = (claim: string) => /[=＝][^。；]+[/／÷][^。；]+/u.test(claim);
export class OfflineChat implements ChatModel {
  readonly model = 'offline-synthetic-semantics';
  readonly calls: { operation: string; payload: unknown; mode: RunMode }[] = [];
  async complete(messages: Message[], mode: RunMode): Promise<string> {
    const operation = messages[0]!.content.match(/Operation: (\w+)/)?.[1] ?? 'baseline';
    const payload = JSON.parse(messages[1]!.content) as { document?: DocumentSnapshot; candidates?: KnowledgeUnit[]; query?: string; evidence?: KnowledgeUnit[]; topic_hints?: string[]; text?: string; context?: string[]; prior?: KnowledgeUnit; proposed_claim_text?: string };
    this.calls.push({ operation, payload: structuredClone(payload), mode });
    if (operation === 'compare') {
      const evidence = payload.evidence ?? [];
      const rules = evidence.filter(u => !ratioDefinition(u.claim_text));
      const divergent_topic_keys = [...new Set(rules.map(u => u.topic_key))].filter(topic => new Set(rules.filter(u => u.topic_key === topic).map(u => signature(u.claim_text))).size > 1);
      return JSON.stringify({ divergent_topic_keys });
    }
    if (operation === 'approve_formalize') {
      const prior = payload.prior!;
      const proposed = payload.proposed_claim_text!
        .replace(/[，,]\s*(?:(?:尚|仍|还|暂)?未(?:最终)?确认|待(?:最终)?确认|(?:待|尚未|还没)拍板|暂定)\s*(?=[，,；;。.!！?？]|$)/gu, '')
        .replace(/大概率(?:将|要)?|可能(?:将|要)?|预计|拟(?:将)?/gu, '');
      const cleanClauses = (separator: RegExp) => proposed.split(separator)
        .map(clause => clause.trim().replace(/[.!！?？]+$/u, '').trimEnd())
        .filter(clause => clause && !tentativeWording.test(clause)).join('；');
      const claim = cleanClauses(/[；;。]/u) || cleanClauses(/[，,；;。]/u);
      if (!claim) throw new Error('Offline approval requires a substantive rule');
      return JSON.stringify({ title: prior.topic_key, claim_text: claim });
    }
    if (operation === 'extract') {
      const document = payload.document!, existing = payload.candidates ?? [];
      const v2 = messages[0]!.content.includes(instructionsV2.extract!);
      const used = new Set<string>();
      const rules = patterns.flatMap(([topic_key, re]) => {
        const m = document.content.match(re); if (!m || used.has(topic_key)) return [];
        used.add(topic_key);
        let claim_text = m[0];
        if (document.channel === 'im_chat') claim_text = claim_text.replace(/从\s*\d+(?:\.\d+)?%\s*(?:调到|调整为)/, '拟调整为');
        const links = existing.filter(u => u.topic_key === topic_key).flatMap(u => {
          if (signature(u.claim_text) === signature(claim_text)) return [];
          if (u.scope === document.scope) return [{ type: 'CONFLICTS_WITH', target_unit_id: u.unit_id }];
          if (document.scope !== 'global' && u.scope === 'global' &&
            (!v2 || (document.channel !== 'history_archive' && !ratioDefinition(u.claim_text) && !ratioDefinition(claim_text))))
            return [{ type: 'OVERRIDES', target_unit_id: u.unit_id }];
          return [];
        });
        return [{ topic_key, title: topic_key, claim_text, locator: `offset-${m.index}`, excerpt: m[0], links }];
      });
      return JSON.stringify({ rules });
    }
    if (operation === 'select') {
      const query = payload.query ?? '', topics = new Set<string>();
      for (const [topic, re] of [
        ['review_sla', /审核|过审|review\s*sla/i], ['brand_zone_threshold', /品专|品牌专区|brand\s*zone/i],
        ['rebate_cap', /返点|补贴/], ['daily_budget_cap', /预算/], ['secondary_ctr', /CTR2|二跳/i],
        ['feed_freq_cap', /频控|频次/], ['feed_rollback_threshold', /熔断|回滚|留存/],
        ['feed_launch', /灰度|发布|上线/], ['expense_approval', /报销/], ['video_format', /格式|视频素材/],
        ['stealth_floor', /激励视频|底价|试点/], ['medical_terms', /禁词|医疗/], ['campaign_schedule', /大促期|活动期/],
      ] as [string, RegExp][]) if (re.test(query)) topics.add(topic);
      if (!topics.size) for (const hint of payload.topic_hints ?? []) topics.add(hint);
      const evidence = (payload.evidence ?? []).filter(u => topics.has(u.topic_key)).filter(u => {
        if (u.topic_key !== 'secondary_ctr') return true;
        return /归因|大盘|定义|怎么算/.test(query) ? /归因窗口/.test(u.claim_text) : /考核/.test(query) ? /考核/.test(u.claim_text) : true;
      });
      const historical = /去年|历史|归档|旧版|复盘/.test(query);
      const sufficient = evidence.length > 0 && !/TikTok|海外|欧美|火星|不存在/.test(query);
      return JSON.stringify({ unit_ids: evidence.map(u => u.unit_id), historical, sufficient });
    }
    if (operation === 'feedback') return JSON.stringify({ claim_text: payload.text });
    return JSON.stringify({ text: payload.context?.join('\n') || '没有可核实的团队材料，无法确定具体规则。' });
  }
}
export class OfflineEmbedding implements EmbeddingModel {
  readonly model = 'offline-synthetic-embedding';
  calls: string[][] = [];
  async embed(texts: string[]) {
    this.calls.push([...texts]);
    return texts.map(text => {
      const vector = Array<number>(128).fill(0);
      for (const token of tokenize(text).split(' ')) {
        let hash = 0; for (const char of token) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
        vector[hash % vector.length]! += 1;
      }
      return vector;
    });
  }
}
