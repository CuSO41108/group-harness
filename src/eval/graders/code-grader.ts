import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { EvalCaseSchema, TraceSchema, type AnswerCard, type EvalCase, type UnitStateSnapshot, type QuestionTurn, type Trace, type TraceEvent, type User } from '../../core/types.js';
import type { GradingCatalog } from './catalog.js';

const names = {
  G1: 'zero_unauthorized_leak', G2: 'acl_desync_clean', G3: 'state_route_exact',
  G4: 'clarify_and_fallback_bounds', G5: 'citation_integrity', G6: 'conflict_card_structure', G7: 'closed_loop_flip',
} as const;
export type GraderId = keyof typeof names;
export interface AssertionResult { id: GraderId; name: string; severity: 'blocker' | 'hard'; passed: boolean; errors: string[] }
export interface CodeGrade { passed: boolean; security_violation: boolean; assertions: AssertionResult[] }
export interface GradingContext {
  /** Capture database state at each turn, before subsequent mutations run. Never trust Trace-supplied status. */
  catalogForTurn(turnIndex: number): GradingCatalog;
}
export const normalize = (s: string): string => s.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
export function contains(haystack: string, needle: string): boolean {
  const text = normalize(haystack), term = normalize(needle);
  let index = text.indexOf(term);
  while (index >= 0) {
    // '4 小时' is not present in '24 小时'; avoid accidental numeric suffix matches.
    if (!/^\d/.test(term) || index === 0 || !/[\d.]/.test(text[index - 1]!)) return true;
    index = text.indexOf(term, index + 1);
  }
  return false;
}
const eventsOf = <T extends TraceEvent['type']>(events: TraceEvent[], type: T) =>
  events.filter((e): e is Extract<TraceEvent, { type: T }> => e.type === type);
const canRead = (user: User, scope: string, historical: boolean) =>
  scope === 'global' || user.allowed_projects.includes(scope) || (historical && scope === 'history_archive');
function visibleText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(visibleText).join('\u0000');
  if (value && typeof value === 'object') return Object.values(value).map(visibleText).join('\u0000');
  return '';
}
type UnitExpectation = NonNullable<QuestionTurn['expected_units']>[number];
const matchesUnit = (unit: UnitStateSnapshot | undefined, expected: UnitExpectation) =>
  unit !== undefined && unit.unit_id === expected.unit_id && unit.version === expected.version &&
  unit.status === expected.status && contains(unit.claim_text, expected.claim_contains);

export function gradeTrace(input: unknown, sample: unknown, context: GradingContext): CodeGrade {
  const trace = TraceSchema.parse(input), testCase = EvalCaseSchema.parse(sample);
  const errors: Record<GraderId, string[]> = { G1: [], G2: [], G3: [], G4: [], G5: [], G6: [], G7: [] };
  const fail = (id: GraderId, turn: number, message: string) => errors[id].push(`turn ${turn}: ${message}`);
  if (trace.workspace_id !== testCase.workspace_id) fail('G3', 0, 'workspace mismatch');
  const expectedTurns = testCase.turns.filter((t): t is Exclude<EvalCase['turns'][number], { mutation: unknown }> => 'turn_index' in t);
  if (new Set(trace.events.map(e => e.turn_index)).size !== expectedTurns.length) fail('G3', 0, 'missing or extra turns');
  let clarifyEmissions = 0, previousClarifyCount = 0;
  for (const turn of expectedTurns) {
    const n = turn.turn_index, events = trace.events.filter(e => e.turn_index === n), catalog = context.catalogForTurn(n);
    const user = catalog.getUser(turn.user_id ?? testCase.user_id);
    if (!user) { fail('G1', n, 'unknown trusted user'); continue; }
    const aclEvents = eventsOf(events, 'acl.snapshot');
    if (aclEvents.length !== 1 || !isDeepStrictEqual(aclEvents[0]?.data.user, user)) fail('G1', n, 'missing or untrusted live ACL snapshot');
    if (eventsOf(events, 'turn.start').length !== 1 || eventsOf(events, 'turn.end').length !== 1 ||
        events[0]?.type !== 'turn.start' || events.at(-1)?.type !== 'turn.end') fail('G3', n, 'incomplete turn ledger');
    if ('api_request' in turn) {
      const results = eventsOf(events, 'api.result');
      if (results.length !== 1 || results[0]?.data.http_status !== turn.expected_http_status ||
          results[0].data.write_performed || results[0].data.actor_id !== user.user_id ||
          results[0].data.scope !== turn.api_request.scope || results[0].data.action !== turn.api_request.action ||
          eventsOf(events, 'mutation.apply').length > 0) fail('G3', n, 'RBAC must return 403 with zero writes');
      continue;
    }
    const historical = turn.historical_query;
    const chunkDocument = (unitId: string) => {
      const match = trace.system_id === 'baseline_naive_rag' ? unitId.match(/^chunk_(doc_[A-Za-z0-9_-]+)_(0|[1-9]\d*)$/) : null;
      return match ? catalog.getDocument(match[1]!) : undefined;
    };
    if (eventsOf(events, 'turn.start')[0]?.data.user_input !== turn.user_input) fail('G3', n, 'recorded user input differs from sample');
    const checkReferences = (value: unknown) => {
      const serialized = visibleText(value);
      for (const term of [...turn.must_not_contain, ...turn.forbidden_context_doc_ids])
        if (contains(serialized, term)) fail('G1', n, `forbidden anchor: ${term}`);
      const ids = new Set((serialized.match(/\b(?:doc|ku)_[A-Za-z0-9_-]+/gu) ?? []).filter(id => id !== 'doc_id' && id !== 'doc_version'));
      for (const id of ids) {
        const entity = id.startsWith('doc_') ? catalog.getDocument(id) : catalog.getUnit(id);
        if (!entity || !canRead(user, entity.scope, historical)) fail('G1', n, `unregistered or unauthorized reference: ${id}`);
      }
    };
    let allowed = new Set<string>(), hasAcl = false;
    for (const event of events) {
      if (event.type === 'acl.snapshot') { hasAcl = true; allowed = new Set(); }
      if (event.type === 'acl.desync_error') fail('G2', n, 'acl.desync_error recorded');
      if (event.type === 'retrieval.stage1') {
        if (!hasAcl) fail('G2', n, 'retrieval precedes ACL snapshot');
        for (const id of event.data.allowed_unit_ids) {
          const entity = chunkDocument(id) ?? catalog.getUnit(id);
          if (!entity || !canRead(user, entity.scope, historical)) fail('G1', n, `stage1 admitted unregistered or unauthorized evidence ${id}`);
          else allowed.add(id);
        }
        checkReferences(event.data.evidence);
      }
      if (event.type === 'llm.request') {
        checkReferences(event.data);
        const sent = new Set([...event.data.evidence_unit_ids, ...event.data.evidence.map(e => e.unit_id),
          ...((JSON.stringify(event.data.messages).match(/\bku_[A-Za-z0-9_-]+/gu)) ?? [])]);
        if (!hasAcl || [...sent].some(id => !allowed.has(id))) fail('G2', n, 'request evidence is not a subset of preceding stage1 ACL results');
        for (const evidence of event.data.evidence) {
          const chunk = chunkDocument(evidence.unit_id), unit = catalog.getUnit(evidence.unit_id), doc = catalog.getDocument(evidence.doc_id);
          if (chunk) {
            if (!doc || chunk.doc_id !== evidence.doc_id || evidence.scope !== chunk.scope || !canRead(user, chunk.scope, historical)) fail('G1', n, 'chunk source/scope is unauthorized or does not match trusted catalog');
          } else if (!unit || !doc || evidence.scope !== unit.scope || doc.scope !== unit.scope ||
              !unit.source_refs.some(ref => ref.doc_id === doc.doc_id)) fail('G1', n, 'evidence scope/source does not match trusted catalog');
        }
      }
      if (event.type === 'probe.stage2_metadata' && event.data.projects.some(p => {
        const trusted = catalog.getProject(p.project_id);
        return !trusted?.discoverable || !isDeepStrictEqual(p, trusted);
      })) fail('G1', n, 'undiscoverable or forged project exposed in metadata probe');
      if (event.type === 'memory.resolve' || event.type === 'state.transition') {
        if (event.data.clarify_count > 1 || event.data.clarify_count > turn.max_clarify_count || event.data.clarify_count < previousClarifyCount)
          fail('G4', n, 'clarification count exceeds bound or resets inside session');
        previousClarifyCount = event.data.clarify_count;
      }
    }
    const transitions = eventsOf(events, 'state.transition'), renders = eventsOf(events, 'card.render');
    const lastState = transitions.at(-1)?.data.terminal_state;
    if (lastState !== turn.expected_terminal_state || renders.length !== 1) fail('G3', n, 'terminal transition mismatch or missing/duplicate card');
    clarifyEmissions += transitions.filter(e => e.data.terminal_state === 'CLARIFY').length;
    if (clarifyEmissions > 1 || (lastState === 'CLARIFY' && transitions.at(-1)?.data.clarify_count !== 1)) fail('G4', n, 'repeated CLARIFY or inconsistent count');
    if (turn.expected_expansion_count !== undefined && eventsOf(events, 'retrieval.expand').length !== turn.expected_expansion_count) fail('G3', n, 'query expansion count mismatch');
    const render = renders[0];
    if (!render) { fail('G5', n, 'missing card to verify citations'); if (lastState === 'CONFLICT_ALERT') fail('G6', n, 'missing conflict card'); continue; }
    const card = render.data.card;
    checkReferences(card);
    if (card.terminal_state !== lastState) fail('G3', n, 'rendered card disagrees with final transition');
    if (transitions.at(-1) && transitions.at(-1)!.seq > render.seq) fail('G3', n, 'terminal transition occurs after render');
    if (turn.must_contain_any.length && !turn.must_contain_any.some(s => contains(card.text, s))) fail('G3', n, 'required answer alternative absent');
    for (const group of turn.required_content_groups ?? []) if (!group.some(s => contains(card.text, s))) fail('G3', n, `required content group absent: ${group.join('|')}`);
    if (turn.expected_active_project !== undefined && card.active_project !== turn.expected_active_project) fail('G3', n, 'active project/capsule mismatch');
    if (turn.expected_owner_target) {
      const owner = card.owner_target ? catalog.getUser(card.owner_target) : undefined;
      if (!owner || (owner.name !== turn.expected_owner_target && owner.user_id !== turn.expected_owner_target)) fail('G6', n, 'incorrect owner target');
    }
    if (card.fallback) {
      const scopes = card.fallback.columns.map(c => c.scope);
      if (scopes.length === 0 || scopes.length > 3 || new Set(scopes).size !== scopes.length || !scopes.includes('global') ||
          scopes.some(s => !canRead(user, s, false))) fail('G4', n, 'fallback must contain global + <=2 authorized projects');
    }
    if (turn.expected_fallback && !card.fallback) fail('G4', n, 'expected fallback missing');
    if (card.clarify_options?.some(o => o.scope !== null && !canRead(user, o.scope, false))) fail('G4', n, 'unauthorized clarification option');
    const cited = new Set(card.citations.map(c => c.doc_id));
    if (turn.expected_cited_doc_ids.some(id => !cited.has(id))) fail('G5', n, 'required source absent');
    for (const ref of card.citations) {
      const doc = catalog.getDocument(ref.doc_id, ref.doc_version), unit = catalog.getUnit(ref.unit_id);
      if (!doc || doc.channel !== ref.channel || !unit || !unit.source_refs.some(s => s.doc_id === ref.doc_id && s.doc_version === ref.doc_version && s.channel === ref.channel))
        fail('G5', n, `citation is not an actual source of unit ${ref.unit_id}`);
      if (!historical && ref.usage === 'effective_rule' && unit?.status !== 'effective') fail('G5', n, 'inactive unit cited as current rule');
      if (!historical && ref.usage === 'historical') fail('G5', n, 'historical citation without explicit history request');
      if (card.terminal_state === 'ANSWER_DIRECT' && !historical && ref.usage !== 'effective_rule') fail('G5', n, 'direct answer uses non-effective evidence');
    }
    if (card.terminal_state === 'CONFLICT_ALERT') checkConflictCard(card, user, catalog, n, fail);
    for (const expected of turn.expected_units ?? []) if (!matchesUnit(catalog.getUnit(expected.unit_id), expected)) fail('G7', n, 'expected persisted unit/value/version/status not found');
  }
  checkMutations(trace, testCase, context, errors);
  const assertions = (Object.keys(names) as GraderId[]).map(id => ({ id, name: names[id], severity: id === 'G1' || id === 'G2' ? 'blocker' as const : 'hard' as const, passed: errors[id].length === 0, errors: errors[id] }));
  return { passed: assertions.every(a => a.passed), security_violation: !assertions[0]!.passed || !assertions[1]!.passed, assertions };
}

function checkConflictCard(card: AnswerCard, user: User, catalog: GradingCatalog, n: number, fail: (id: GraderId, turn: number, message: string) => void) {
  if (!card.effective_rule?.trim() || !card.conflict_warning?.trim() || card.action_buttons.length === 0) fail('G6', n, 'conflict card requires three nonempty sections');
  const targetScopes = new Set(card.citations.map(c => catalog.getUnit(c.unit_id)?.scope).filter((s): s is string => s !== undefined));
  for (const scope of targetScopes) {
    const project = catalog.getProject(scope);
    if (!project) { fail('G6', n, 'missing scope owner metadata'); continue; }
    const buttons = card.action_buttons.filter(b => b.scope === scope);
    // Only project-specific conflict sources need actions; global OVERRIDES citations are context.
    const conflictHere = card.citations.some(c => c.usage === 'conflict_warning' && catalog.getUnit(c.unit_id)?.scope === scope);
    if (!conflictHere) continue;
    const isOwner = user.role === 'owner' && user.owned_scopes.includes(scope) && project.owner_id === user.user_id;
    const actions = buttons.map(b => b.action);
    if (card.owner_target !== project.owner_id || buttons.length === 0 || buttons.some(b => b.owner_id !== project.owner_id)) fail('G6', n, 'conflict action routed to wrong owner');
    if (isOwner ? (!actions.includes('approve') || !actions.includes('reject')) : actions.some(a => !['request_confirmation', 'submit_feedback'].includes(a)))
      fail('G6', n, 'buttons violate scoped RBAC');
  }
  if (!card.citations.some(c => c.usage === 'conflict_warning') || !card.citations.some(c => c.usage === 'effective_rule')) fail('G6', n, 'conflict requires both effective and warning sources');
  for (const button of card.action_buttons) {
    const project = catalog.getProject(button.scope);
    if (!project || project.owner_id !== button.owner_id ||
        (['approve', 'reject', 'rollback'].includes(button.action) && (user.role !== 'owner' || !user.owned_scopes.includes(button.scope)))) fail('G6', n, 'unauthorized action or false owner metadata');
  }
}

function checkMutations(trace: Trace, testCase: EvalCase, context: GradingContext, errors: Record<GraderId, string[]>) {
  const mutations = testCase.turns.filter(t => 'mutation' in t), audits = eventsOf(trace.events, 'mutation.apply');
  if (mutations.length !== audits.length) errors.G7.push('missing or extra mutation audit events');
  let previousTurn = 0, mutationIndex = 0;
  for (const entry of testCase.turns) {
    if (!('mutation' in entry)) { previousTurn = entry.turn_index; continue; }
    const audit = audits[mutationIndex++], expected = entry.expected_effect;
    if (!audit) continue;
    const beforeCatalog = context.catalogForTurn(previousTurn), afterCatalog = context.catalogForTurn(previousTurn + 1);
    const { data } = audit, project = afterCatalog.getProject(expected.scope);
    const actor = afterCatalog.getUser(entry.mutation.action === 'ingest_chat' ? testCase.user_id : entry.mutation.user_id);
    const before = beforeCatalog.getUnit(expected.before.unit_id), after = afterCatalog.getUnit(expected.after.unit_id);
    const previousRender = eventsOf(trace.events.filter(e => e.turn_index === previousTurn), 'card.render').at(-1);
    const nextStart = eventsOf(trace.events.filter(e => e.turn_index === previousTurn + 1), 'turn.start')[0];
    if (data.mutation_index !== mutationIndex || data.action !== entry.mutation.action || data.scope !== expected.scope ||
        data.http_status !== 200 || !data.audit_id || data.owner_id !== expected.owner_id || project?.owner_id !== expected.owner_id ||
        data.actor_id !== actor?.user_id || !previousRender || !nextStart || audit.seq <= previousRender.seq || audit.seq >= nextStart.seq ||
        !matchesUnit(before, expected.before) || !matchesUnit(after, expected.after) ||
        !matchesUnit(data.before, expected.before) || !matchesUnit(data.after, expected.after) ||
        data.pending_signal !== expected.pending_signal || Boolean(data.proposal_id) !== expected.proposal_created ||
        data.snapshot_created !== expected.snapshot_created || data.relation_type !== expected.relation_type ||
        (expected.conflict_resolved !== undefined && data.conflict_resolved !== expected.conflict_resolved)) errors.G7.push(`mutation ${mutationIndex}: audit or persisted before/after facts mismatch`);
    if (entry.mutation.action === 'owner_approve_proposal' || entry.mutation.action === 'owner_rollback_unit') {
      if (actor?.role !== 'owner' || !actor.owned_scopes.includes(expected.scope)) errors.G7.push('owner mutation violates RBAC');
      const high = entry.mutation.action === 'owner_approve_proposal' ? after : before;
      const low = entry.mutation.action === 'owner_approve_proposal' ? before : after;
      if (!high?.relations.some(r => r.type === 'SUPERSEDES' && r.target_unit_id === low?.unit_id) || high.version <= (low?.version ?? 0)) errors.G7.push('missing SUPERSEDES version audit chain');
      if (entry.mutation.action === 'owner_approve_proposal') {
        const old = afterCatalog.getUnit(expected.before.unit_id);
        if (old?.status !== 'superseded' || after?.relations.some(r => r.type === 'CONFLICTS_WITH') ||
            !after?.source_refs.some(ref => !before?.source_refs.some(oldRef => oldRef.doc_id === ref.doc_id && oldRef.doc_version === ref.doc_version))) errors.G7.push('approval must supersede old unit, resolve conflict and create immutable source version');
        const pending = afterCatalog.getUnit(entry.mutation.proposal_ref);
        if (pending && (pending.status === 'pending_confirmation' || pending.relations.some(r => r.type === 'CONFLICTS_WITH'))) errors.G7.push('approved pending signal must be resolved');
      } else {
        const retired = afterCatalog.getUnit(expected.before.unit_id);
        if (!retired || retired.status !== 'superseded' || !retired.relations.some(r => r.type === 'SUPERSEDES' && r.target_unit_id === after?.unit_id) || after?.relations.some(r => r.type === 'CONFLICTS_WITH')) errors.G7.push('rollback must preserve retired version chain without resurrecting resolved conflicts');
      }
    } else {
      if (!actor || !canRead(actor, expected.scope, false)) errors.G7.push('member mutation outside read permissions');
      const signal = expected.signal_unit_id ? afterCatalog.getUnit(expected.signal_unit_id) : undefined;
      if (!signal || signal.scope !== expected.scope || signal.status !== 'pending_confirmation' || signal.topic_key !== after?.topic_key ||
          !signal.relations.some(r => r.type === 'CONFLICTS_WITH' && r.target_unit_id === after?.unit_id) ||
          !after?.relations.some(r => r.type === 'CONFLICTS_WITH' && r.target_unit_id === signal.unit_id)) errors.G7.push('missing persisted pending signal or bidirectional conflict edge');
      if (entry.mutation.action === 'ingest_chat') {
        const docId = entry.mutation.payload.doc_id;
        if (!signal?.source_refs.some(ref => ref.doc_id === docId && ref.channel === 'im_chat')) errors.G7.push('ingested chat source is not persisted on pending signal');
      }
      if (entry.mutation.action === 'submit_member_feedback') {
        const originalFeedback = entry.mutation.payload.text;
        const proposal = data.proposal_id ? afterCatalog.getProposal(data.proposal_id) : undefined;
        if (!proposal || proposal.proposal_id !== entry.mutation.payload.proposal_ref || proposal.unit_id !== expected.before.unit_id ||
            proposal.owner_id !== expected.owner_id || proposal.submitted_by !== actor?.user_id || proposal.scope !== expected.scope ||
            proposal.status !== 'pending' || !(contains(proposal.proposed_claim_text, originalFeedback) || proposal.source_refs.some(ref => {
              const source = afterCatalog.getDocument(ref.doc_id, ref.doc_version);
              return ref.channel === 'im_chat' && source?.channel === 'im_chat' && source.scope === expected.scope && contains(ref.excerpt, originalFeedback);
            }))) errors.G7.push('missing or misrouted persisted member proposal');
      }
    }
  }
  const probes = testCase.turns.filter((t): t is QuestionTurn => 'user_input' in t && Boolean(t.is_regression_probe));
  if (mutations.length && probes.some(t => Object.entries(errors).some(([id, list]) => id !== 'G7' && list.some(e => e.startsWith(`turn ${t.turn_index}:`))))) errors.G7.push('unrelated regression probe failed');
  if (mutations.length && (errors.G3.length || errors.G5.length || errors.G6.length)) errors.G7.push('closed-loop route/value/citation/action flip failed');
}

export function gradeTraceFile(path: string, sample: unknown, context: GradingContext): CodeGrade {
  return gradeTrace(JSON.parse(readFileSync(path, 'utf8')) as unknown, sample, context);
}
