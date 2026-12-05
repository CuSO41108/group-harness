import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Storage, normalizeSource } from './storage.js';
import { SourceAdapter } from './ingestion.js';
import { TraceLedger } from './trace.js';
import { authorizeOwner, authorizeRead, userFor, ForbiddenError } from './acl.js';
import { ApprovalSchema, FeedbackSchema, tentativeWording } from './semantics.js';
import type { KnowledgeUnit, Mutation, UnitStateSnapshot } from './types.js';
const state = (u: KnowledgeUnit): UnitStateSnapshot => ({ unit_id: u.unit_id, version: u.version, status: u.status, claim_text: u.claim_text });
const parameters = (value: string) => [...value.normalize('NFKC').matchAll(/(\d+(?:\.\d+)?)\s*(%|毫秒|秒|分钟|小时|天|周|个月|元|万元|次|条|件|MB|GB)/giu)]
  .map(([, number, unit]) => `${Number(number)} ${unit!.toLowerCase()}`);
export type Change = { scope: string; topic_key: string; unit_id: string; title: string; claim_text: string };
export class ClosedLoop {
  onRegression: ((change: Change) => Promise<unknown>) | undefined;
  private jobs: Promise<unknown>[] = [];
  constructor(readonly store: Storage, readonly adapter: SourceAdapter) {}
  async requestConfirmation(userId: string, reference: string, ledger: TraceLedger) {
    const scope = this.store.unitScope(reference);
    if (!scope) throw new ForbiddenError();
    authorizeRead(userFor(this.store, userId), scope);
    const proposed = this.store.getUnit(reference)!;
    const target = proposed.relations.filter(r => r.type === 'CONFLICTS_WITH')
      .map(r => this.store.getUnit(r.target_unit_id))
      .find(u => u?.scope === scope && u.status === 'effective');
    if (!target) throw new Error('confirmation requires a linked effective rule');
    return this.apply({ action: 'submit_member_feedback', user_id: userId, payload: {
      unit_id: target.unit_id, topic_key: target.topic_key, scope,
      text: proposed.claim_text, proposal_ref: `proposal_${randomUUID().replace(/-/g,'')}`,
    } }, userId, ledger);
  }
  async drain() { await Promise.all(this.jobs); }
  private schedule(unit: KnowledgeUnit) {
    const id = `job_${randomUUID().replace(/-/g,'')}`, change = { scope: unit.scope, topic_key: unit.topic_key, unit_id: unit.unit_id, title: unit.title, claim_text: unit.claim_text };
    this.store.db.prepare('INSERT INTO regression_jobs VALUES(?,?,?,?,?)').run(id, unit.scope, unit.topic_key, 'pending', JSON.stringify(change));
    const task = Promise.resolve().then(async () => {
      const result = this.onRegression ? await this.onRegression(change) : { persisted: this.store.getUnit(unit.unit_id)?.status === 'effective' };
      if (!this.onRegression && !(result as { persisted: boolean }).persisted) throw new Error('updated unit is not effective');
      this.store.db.prepare('UPDATE regression_jobs SET status=?,data=? WHERE job_id=?').run('passed', JSON.stringify(result), id);
    }).catch(error => { this.store.db.prepare('UPDATE regression_jobs SET status=?,data=? WHERE job_id=?').run('failed', JSON.stringify({ error: String(error) }), id); });
    this.jobs.push(task);
  }
  async apply(mutation: Mutation, actorId: string, ledger: TraceLedger) {
    const action = mutation.action;
    if ('user_id' in mutation && mutation.user_id !== actorId) throw new ForbiddenError();
    if (action === 'ingest_chat') {
      const p = mutation.payload, actor = userFor(this.store, actorId); authorizeRead(actor, p.scope);
      const prior = new Map(this.store.units([p.scope]).filter(u => u.status === 'effective').map(u => [u.unit_id, u]));
      const result = await this.adapter.ingest(normalizeSource(p, p.text), actorId);
      const signal = result.units.find(u => u.relations.some(r => r.type === 'CONFLICTS_WITH' && prior.has(r.target_unit_id)));
      if (!signal) throw new Error('new message did not produce a linked pending signal');
      const before = prior.get(signal.relations.find(r => r.type === 'CONFLICTS_WITH' && prior.has(r.target_unit_id))!.target_unit_id)!;
      return this.audit(ledger, action, actorId, before, this.store.getUnit(before.unit_id)!, true, null, false, 'CONFLICTS_WITH', false, result.ledger.trace.trace_id);
    }
    if (action === 'submit_member_feedback') {
      const p = mutation.payload, scope = this.store.unitScope(p.unit_id);
      if (!scope) throw new ForbiddenError();
      authorizeRead(userFor(this.store, mutation.user_id), scope);
      if (this.store.getProposal(p.proposal_ref)) throw new Error('proposal identity already exists');
      const before = this.store.getUnit(p.unit_id)!;
      if (scope !== p.scope || before.topic_key !== p.topic_key) throw new ForbiddenError();
      if (before.status !== 'effective') throw new Error('feedback target is no longer effective');
      const evidence = this.adapter.retrieval.scopedCandidates(scope, userFor(this.store, mutation.user_id));
      const operationLedger = new TraceLedger(this.store, `feedback_${randomUUID().replace(/-/g,'')}`, this.adapter.system, this.adapter.traceRoot);
      operationLedger.start(p.text); operationLedger.add('acl.snapshot', { user: userFor(this.store, mutation.user_id) });
      operationLedger.add('retrieval.stage1', { query: p.text, allowed_unit_ids: evidence.map(u => u.unit_id), evidence: evidence.map(u => ({ unit_id: u.unit_id, doc_id: u.source_refs[0]!.doc_id, scope: u.scope, text: u.claim_text })), filtered_count: 0 });
      const parsed = await operationLedger.json(this.adapter.chat, 'feedback', { text: p.text, target: before }, FeedbackSchema, evidence, this.adapter.mode);
      operationLedger.end(); operationLedger.seal();
      const doc_id = `doc_${before.unit_id.replace(/^ku_/, '').replace(/_v\d+$/, '')}_feedback`;
      const doc = normalizeSource({ doc_id, doc_version: (this.store.getDocument(doc_id)?.doc_version ?? 0) + 1, scope, title: `${before.title}纠错反馈`, channel: 'im_chat', published_at: new Date().toISOString() }, p.text);
      const configuredId = this.adapter.config.unit_ids[doc_id]?.[before.topic_key];
      const unit_id = configuredId?.replace(/_v\d+$/, `_v${doc.doc_version}`) ?? `ku_${before.unit_id.replace(/^ku_/, '').replace(/_v\d+$/, '')}_feedback_pending_v${doc.doc_version}`;
      this.store.transaction(() => {
        authorizeRead(userFor(this.store, mutation.user_id), scope);
        const current = this.store.getUnit(before.unit_id)!;
        if (current.status !== 'effective' || current.version !== before.version || current.claim_text !== before.claim_text) throw new Error('feedback target changed during parsing');
        if (this.store.getProposal(p.proposal_ref)) throw new Error('proposal identity already exists');
        this.store.putDocument(doc);
        const signal: KnowledgeUnit = { ...before, unit_id, version: doc.doc_version, status: 'pending_confirmation', authority_tier: 'chat_informal', claim_text: parsed.claim_text, relations: [{ type: 'CONFLICTS_WITH', target_unit_id: before.unit_id }], source_refs: [{ doc_id, doc_version: doc.doc_version, channel: 'im_chat', locator: 'p1', excerpt: p.text }], updated_at: new Date().toISOString() };
        this.store.putUnit(signal); this.store.putUnit({ ...current, relations: [...current.relations, { type: 'CONFLICTS_WITH', target_unit_id: signal.unit_id }] });
        this.store.putProposal({ proposal_id: p.proposal_ref, unit_id: before.unit_id, topic_key: before.topic_key, scope, proposed_claim_text: parsed.claim_text, source_refs: [...before.source_refs, ...signal.source_refs], submitted_by: mutation.user_id, owner_id: this.store.getProject(scope)!.owner_id, status: 'pending', created_at: new Date().toISOString() });
      });
      return this.audit(ledger, action, mutation.user_id, before, this.store.getUnit(before.unit_id)!, true, p.proposal_ref, false, 'CONFLICTS_WITH', false, operationLedger.trace.trace_id);
    }
    const ref = action === 'owner_approve_proposal' ? mutation.proposal_ref : mutation.unit_id;
    const scope = this.store.proposalScope(ref) ?? this.store.unitScope(ref);
    if (!scope) throw new ForbiddenError();
    authorizeOwner(this.store, mutation.user_id, scope);
    if (action === 'owner_rollback_unit') {
      const before = this.store.getUnit(ref)!, previousId = before.relations.find(r => r.type === 'SUPERSEDES')?.target_unit_id;
      const previous = previousId ? this.store.getUnit(previousId) : undefined;
      if (!previous || before.status !== 'effective') throw new Error('no active rollback chain');
      const after = { ...previous, status: 'effective' as const, updated_at: new Date().toISOString() };
      this.store.transaction(() => { this.store.putUnit({ ...before, status: 'superseded' }); this.store.putUnit(after); });
      const audit = this.audit(ledger, action, mutation.user_id, before, after, false, null, false, 'SUPERSEDES', true); this.schedule(after); return audit;
    }
    const proposal = this.store.getProposal(ref), signal = this.store.getUnit(ref);
    const before = proposal ? this.store.getUnit(proposal.unit_id) : signal?.relations.map(r => this.store.getUnit(r.target_unit_id)).find(u => u?.status === 'effective' && u.scope === scope);
    if (!before || before.status !== 'effective' || (proposal ? proposal.status !== 'pending' : signal?.status !== 'pending_confirmation')) throw new Error('proposal is not pending or its target is no longer effective');
    let claim = proposal?.proposed_claim_text ?? signal!.claim_text;
    let title = before.title;
    let operationTrace: string | undefined;
    const references = proposal?.source_refs ?? signal!.source_refs;
    if (this.adapter.system === 'harness_v2') {
      const actor = authorizeOwner(this.store, actorId, scope);
      const evidence = signal ? [before, signal] : [before];
      const ledger = new TraceLedger(this.store, `approve_${randomUUID().replace(/-/g, '')}`, this.adapter.system, this.adapter.traceRoot);
      ledger.start('将已批准的规则写为正式口径');
      ledger.add('acl.snapshot', { user: actor });
      ledger.add('retrieval.stage1', { query: '批准正式化', allowed_unit_ids: evidence.map(unit => unit.unit_id),
        evidence: evidence.map(unit => ({ unit_id: unit.unit_id, doc_id: unit.source_refs[0]!.doc_id, scope: unit.scope, text: unit.claim_text })), filtered_count: 0 });
      const oldClaimParameters = parameters(before.claim_text);
      const knownParameters = new Set([...oldClaimParameters, ...parameters(claim)]);
      const newParameters = parameters(claim).filter(value => !oldClaimParameters.includes(value));
      const staleTitleParameters = parameters(before.title).filter(value => !newParameters.includes(value) &&
        (!parameters(claim).includes(value) || newParameters.some(next => next.split(' ')[1] === value.split(' ')[1])));
      const schema = ApprovalSchema.superRefine((rule, ctx) => {
        const titles = parameters(rule.title), claims = parameters(rule.claim_text);
        if (tentativeWording.test(rule.title + '。' + rule.claim_text) ||
            titles.some(value => staleTitleParameters.includes(value) || !knownParameters.has(value)) ||
            claims.some(value => !knownParameters.has(value)) || newParameters.some(value => !claims.includes(value)))
          ctx.addIssue({ code: 'custom', message: 'Use the approved parameters, remove pending language, and replace the prior title' });
      });
      try {
        const formal = await ledger.json(this.adapter.chat, 'approve_formalize', {
          prior: { title: before.title, claim_text: before.claim_text, topic_key: before.topic_key },
          proposed_claim_text: claim,
        }, schema, evidence, this.adapter.mode, { finalAttemptSchema: schema, feedback: false });
        ({ title, claim_text: claim } = formal);
        operationTrace = ledger.trace.trace_id;
      } finally { ledger.end(); ledger.seal(); }
    }
    const version = Math.max(...this.store.units([scope], true).filter(u => u.unit_id.replace(/_v\d+$/, '') === before.unit_id.replace(/_v\d+$/, '')).map(u => u.version)) + 1;
    const source = before.source_refs[0]!, document = this.store.getDocument(source.doc_id)!;
    const published_at = this.adapter.system === 'harness_v2'
      ? [new Date().toISOString().slice(0, 10), document.published_at, ...references.flatMap(ref => this.store.getDocument(ref.doc_id, ref.doc_version)?.published_at ?? [])]
        .sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1)!
      : document.published_at;
    const newDocument = { ...document, doc_version: document.doc_version + 1, published_at, content: document.content.includes(source.excerpt) ? document.content.replace(source.excerpt, claim) : `${document.content}\n\n## 正式更新\n${claim}` };
    const after: KnowledgeUnit = { ...before, unit_id: before.unit_id.replace(/_v\d+$/, `_v${version}`), version, title, claim_text: claim, status: 'effective',
      source_refs: [{ ...source, doc_version: newDocument.doc_version, excerpt: claim }], relations: [...before.relations.filter(r => r.type === 'OVERRIDES'), { type: 'SUPERSEDES', target_unit_id: before.unit_id }], updated_at: new Date().toISOString() };
    this.store.transaction(() => {
      if (this.adapter.system === 'harness_v2') {
        authorizeOwner(this.store, actorId, scope);
        if (!isDeepStrictEqual(this.store.getUnit(before.unit_id), before) ||
          (proposal ? !isDeepStrictEqual(this.store.getProposal(ref), proposal) : !isDeepStrictEqual(this.store.getUnit(ref), signal)))
          throw new Error('approval target or proposal changed during formalization');
      }
      this.store.putDocument(newDocument);
      for (const u of this.store.units([scope], true).filter(u => u.topic_key === before.topic_key)) this.store.putUnit({ ...u, status: u.unit_id === before.unit_id ? 'superseded' : u.status === 'pending_confirmation' ? 'deprecated' : u.status, relations: u.relations.filter(r => r.type !== 'CONFLICTS_WITH') });
      this.store.putUnit(after);
      if (proposal) this.store.putProposal({ ...proposal, status: 'approved' });
    });
    const audit = this.audit(ledger, action, mutation.user_id, before, after, false, null, true, 'SUPERSEDES', true, operationTrace); this.schedule(after); return audit;
  }
  reject(userId: string, reference: string) {
    const scope = this.store.proposalScope(reference) ?? this.store.unitScope(reference);
    if (!scope) throw new ForbiddenError(); const actor = authorizeOwner(this.store, userId, scope);
    const proposal = this.store.getProposal(reference);
    const signal = proposal ? this.store.units([scope]).find(u => u.status === 'pending_confirmation' && u.source_refs.some(ref => proposal.source_refs.some(p => p.doc_id === ref.doc_id && p.channel === 'im_chat'))) : this.store.getUnit(reference);
    if (!signal || signal.status !== 'pending_confirmation' || (proposal && proposal.status !== 'pending')) throw new Error('only pending proposals may be rejected');
    this.store.transaction(() => {
      for (const u of this.store.units([scope], true)) if (u.unit_id === signal.unit_id || u.relations.some(r => r.target_unit_id === signal.unit_id)) this.store.putUnit({ ...u, status: u.unit_id === signal.unit_id ? 'deprecated' : u.status, relations: u.unit_id === signal.unit_id ? [] : u.relations.filter(r => r.target_unit_id !== signal.unit_id) });
      if (proposal) this.store.putProposal({ ...proposal, status: 'rejected' });
    });
    const ledger = new TraceLedger(this.store, `reject_${randomUUID().replace(/-/g,'')}`, this.adapter.system, this.adapter.traceRoot);
    ledger.start('驳回待确认变更'); ledger.add('acl.snapshot', { user: actor });
    ledger.add('proposal.reject', { actor_id: userId, scope, signal_unit_id: signal.unit_id, proposal_id: proposal?.proposal_id ?? null }); ledger.end(); ledger.seal();
    return { signal_unit_id: signal.unit_id, trace_id: ledger.trace.trace_id };
  }
  private audit(ledger: TraceLedger, action: Mutation['action'], actor_id: string, before: KnowledgeUnit, after: KnowledgeUnit, pending_signal: boolean, proposal_id: string | null, snapshot_created: boolean, relation_type: 'CONFLICTS_WITH' | 'SUPERSEDES', conflict_resolved: boolean, operation_trace_id?: string) {
    const data = { mutation_index: ledger.trace.events.filter(e => e.type === 'mutation.apply').length + 1, action, actor_id, scope: before.scope, owner_id: this.store.getProject(before.scope)!.owner_id,
      http_status: 200, before: state(before), after: state(after), pending_signal, proposal_id, snapshot_created, relation_type, conflict_resolved, audit_id: `audit_${randomUUID().replace(/-/g,'')}` };
    const entry = { ...data, ...(operation_trace_id ? { operation_trace_id } : {}) };
    ledger.add('mutation.apply', entry); return entry;
  }
}
