import { randomUUID } from 'node:crypto';
import { Storage, normalizeSource, type WorkspaceConfig } from './storage.js';
import { TraceLedger } from './trace.js';
import { Retrieval } from './retrieval.js';
import { authorizeOwner, authorizeRead, ForbiddenError, userFor } from './acl.js';
import { ExtractionSchema } from './semantics.js';
import type { ChatModel, RunMode } from './providers.js';
import type { DocumentSnapshot, KnowledgeUnit } from './types.js';
import { sourceExcerpt } from './text.js';
export class SourceAdapter {
  constructor(readonly store: Storage, readonly retrieval: Retrieval, readonly chat: ChatModel, readonly config: WorkspaceConfig, readonly traceRoot = 'traces', readonly mode: RunMode = 'eval', readonly system: 'harness_v1' | 'harness_v2' = 'harness_v1') {}
  async ingest(source: DocumentSnapshot, actorId?: string, existingLedger?: TraceLedger) {
    const doc = normalizeSource(source, source.content);
    const actor = userFor(this.store, actorId ?? this.store.getProject(doc.scope)!.owner_id);
    authorizeRead(actor, doc.scope, doc.channel === 'history_archive');
    if (doc.channel === 'history_archive') {
      if (actor.role !== 'owner' || this.store.getProject(doc.scope)?.owner_id !== actor.user_id) throw new ForbiddenError();
    } else if (doc.channel !== 'im_chat') authorizeOwner(this.store, actor.user_id, doc.scope);
    if (this.store.ingested(doc.doc_id, doc.doc_version)) throw new Error('document version is already ingested');
    this.store.putDocument(doc);
    this.store.db.prepare('INSERT OR REPLACE INTO ingestions VALUES(?,?,?)').run(doc.doc_id, doc.doc_version, 'running');
    const ledger = existingLedger ?? new TraceLedger(this.store, `ingest_${randomUUID().replace(/-/g,'')}`, this.system, this.traceRoot);
    if (!existingLedger) { ledger.start(`接入：${doc.title}`); ledger.add('acl.snapshot', { user: actor }); }
    try {
    const candidates = await this.retrieval.search(`${doc.title} ${doc.content}`, actor, { project: doc.scope, historical: doc.channel === 'history_archive', expand: true, limit: 24, ledger });
    ledger.add('retrieval.stage1', { query: doc.title, allowed_unit_ids: candidates.map(u => u.unit_id), evidence: candidates.map(u => ({ unit_id: u.unit_id, doc_id: u.source_refs[0]!.doc_id, scope: u.scope, text: u.claim_text })), filtered_count: 0 });
    const linkedTopic = (rule: { topic_key: string; links: { target_unit_id: string }[] }) => candidates.find(u => u.unit_id === rule.links[0]?.target_unit_id)?.topic_key ?? rule.topic_key;
    const invalidLink = (type: KnowledgeUnit['relations'][number]['type'], target: KnowledgeUnit | undefined) => {
      if (target && type === 'OVERRIDES' && this.system === 'harness_v2' &&
        (doc.scope === 'global' || doc.channel === 'history_archive' || target.scope !== 'global'))
        return 'OVERRIDES is strictly cross-scope (project -> global); use CONFLICTS_WITH for incompatible same-scope rules';
      if (!target || (target.scope !== doc.scope && !(type === 'OVERRIDES' && target.scope === 'global')))
        return 'scoped linking violation';
      return undefined;
    };
    const validSourceSchema = ExtractionSchema.superRefine((value, ctx) => {
      if (this.system === 'harness_v2' && doc.channel === 'history_archive' && !value.rules.length)
        ctx.addIssue({ code: 'custom', path: ['rules'], message: 'extract the historical policies and parameters even if deprecated' });
      value.rules.forEach((rule, index) => {
        if (sourceExcerpt(doc.content, rule.excerpt) === undefined) ctx.addIssue({ code: 'custom', path: ['rules', index, 'excerpt'], message: 'excerpt is not present in source after formatting normalization' });
        rule.links.forEach((link, linkIndex) => {
          const target = candidates.find(u => u.unit_id === link.target_unit_id);
          const violation = invalidLink(link.type, target);
          if (violation) ctx.addIssue({ code: 'custom', path: ['rules', index, 'links', linkIndex], message: violation });
          else if (target!.topic_key !== linkedTopic(rule)) ctx.addIssue({ code: 'custom', path: ['rules', index, 'links', linkIndex], message: 'links disagree on canonical topic' });
        });
      });
    });
    const schema = validSourceSchema.superRefine((value, ctx) => {
      const seen = new Set<string>();
      value.rules.forEach((rule, index) => {
        const topic = linkedTopic(rule);
        if (seen.has(topic)) ctx.addIssue({ code: 'custom', path: ['rules', index, 'topic_key'], message: `duplicate topic_key ${topic} in one document; merge all complementary clauses into ONE complete rule` });
        seen.add(topic);
      });
    });
    const canonical_topic_keys = Object.keys(this.config.unit_ids[doc.doc_id] ?? {});
    const result = await ledger.json(this.chat, 'extract', { document: doc, concepts: this.retrieval.aliases.concepts, canonical_topic_keys, candidates }, schema, candidates, this.mode, { finalAttemptSchema: validSourceSchema, feedback: true });
    const fragments: KnowledgeUnit[] = result.rules.map(rule => {
      const excerpt = sourceExcerpt(doc.content, rule.excerpt)!;
      const links = rule.links.map(link => {
        const target = candidates.find(u => u.unit_id === link.target_unit_id);
        const violation = invalidLink(link.type, target);
        if (violation) throw new Error(violation);
        return { ...link, topic_key: target!.topic_key };
      });
      const topic_key = links[0]?.topic_key ?? rule.topic_key;
      if (links.some(l => l.topic_key !== topic_key)) throw new Error('links disagree on canonical topic');
      const configuredId = this.config.unit_ids[doc.doc_id]?.[topic_key];
      const unit_id = configuredId?.replace(/_v\d+$/, `_v${doc.doc_version}`) ?? `ku_${doc.doc_id.replace(/^doc_/, '')}_${topic_key}_v${doc.doc_version}`;
      return { unit_id, topic_key, scope: doc.scope, title: rule.title, claim_text: rule.claim_text, status: doc.status, authority_tier: doc.authority_tier, version: doc.doc_version,
        source_refs: [{ doc_id: doc.doc_id, doc_version: doc.doc_version, channel: doc.channel, locator: rule.locator, excerpt }],
        relations: links.map(({ topic_key: _topic, ...link }) => link), updated_at: new Date().toISOString() };
    });
    // Final-attempt fallback is local to this immutable document/version. Never merge across documents.
    const grouped = new Map<string, KnowledgeUnit[]>();
    for (const unit of fragments) grouped.set(unit.topic_key, [...grouped.get(unit.topic_key) ?? [], unit]);
    const unique = <T>(items: T[]) => [...new Map(items.map(item => [JSON.stringify(item), item])).values()];
    const units = [...grouped.values()].map(group => ({ ...group[0]!,
      claim_text: [...new Set(group.map(unit => unit.claim_text.trim()))].join('\n'),
      source_refs: unique(group.flatMap(unit => unit.source_refs)),
      relations: unique(group.flatMap(unit => unit.relations)),
    }));
    this.store.transaction(() => {
      for (const unit of units) this.store.putUnit({ ...unit, relations: [] });
      for (const unit of units) {
        if (this.system === 'harness_v2' && unit.status === 'pending_confirmation' && !unit.relations.some(edge => edge.type === 'SUPERSEDES')) {
          const peers = this.store.units([unit.scope]).filter(peer => peer.status === 'effective' && peer.topic_key === unit.topic_key);
          unit.relations = unique([...unit.relations, ...peers.map(peer => ({ type: 'CONFLICTS_WITH' as const, target_unit_id: peer.unit_id }))]);
        }
        this.store.putUnit(unit);
        for (const edge of unit.relations) if (edge.type === 'CONFLICTS_WITH') {
          const target = this.store.getUnit(edge.target_unit_id)!;
          this.store.putUnit({ ...target, relations: [...target.relations.filter(r => !(r.type === 'CONFLICTS_WITH' && r.target_unit_id === unit.unit_id)), { type: 'CONFLICTS_WITH', target_unit_id: unit.unit_id }] });
        }
      }
    });
    this.store.db.prepare('UPDATE ingestions SET status=? WHERE doc_id=? AND doc_version=?').run('complete', doc.doc_id, doc.doc_version);
    if (!existingLedger) { ledger.end(); ledger.seal(); }
    return { units, ledger };
    } catch (error) {
      this.store.db.prepare('UPDATE ingestions SET status=? WHERE doc_id=? AND doc_version=?').run('failed', doc.doc_id, doc.doc_version);
      if (!existingLedger) { ledger.end(); ledger.seal(); }
      throw error;
    }
  }
}
