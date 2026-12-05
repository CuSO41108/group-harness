import { readFileSync } from 'node:fs';
import { GroundTruthSchema, KnowledgeUnitSchema, TraceSchema, type AnswerCard, type ChangeProposal, type EvalCase, type KnowledgeUnit, type Trace, type TraceEvent, type User } from '../src/core/types.js';
import type { DocumentMetadata, GradingCatalog } from '../src/eval/graders/catalog.js';
import { loadSuite } from '../scripts/validate-data.js';

export const gold = GroundTruthSchema.parse(JSON.parse(readFileSync('data/workspaces/mvp_core/expected_ground_truth.json', 'utf8')) as unknown);
export class MemoryCatalog implements GradingCatalog {
  documents = new Map<string, DocumentMetadata>();
  units = new Map<string, KnowledgeUnit>();
  proposals = new Map<string, ChangeProposal>();
  users = new Map(gold.users.map(u => [u.user_id, structuredClone(u)]));
  projects = new Map(gold.projects.map(p => [p.project_id, structuredClone(p)]));
  constructor() {
    for (const { path: _path, anchors: _anchors, ...doc } of gold.documents) this.documents.set(`${doc.doc_id}:${doc.doc_version}`, doc);
    for (const u of gold.expected_units) {
      const doc = this.getDocument(u.source_doc_id)!;
      const { source_doc_id: _sourceDoc, ...fields } = u;
      this.units.set(u.unit_id, KnowledgeUnitSchema.parse({ ...fields, title: doc.title, updated_at: gold.now,
        source_refs: [{ doc_id: doc.doc_id, doc_version: doc.doc_version, channel: doc.channel, locator: 'p1', excerpt: u.claim_text }] }));
    }
  }
  getDocument(id: string, version?: number) {
    return version === undefined ? [...this.documents.values()].filter(d => d.doc_id === id).sort((a, b) => b.doc_version - a.doc_version)[0] : this.documents.get(`${id}:${version}`);
  }
  getUnit(id: string) { return this.units.get(id); }
  getUser(id: string) { return this.users.get(id); }
  getProposal(id: string) { return this.proposals.get(id); }
  getProject(scope: string) { return this.projects.get(scope); }
  clone() {
    const copy = new MemoryCatalog();
    copy.documents = structuredClone(this.documents); copy.units = structuredClone(this.units);
    copy.users = structuredClone(this.users); copy.projects = structuredClone(this.projects);
    copy.proposals = structuredClone(this.proposals);
    return copy;
  }
}
export function sample(id: string): EvalCase {
  return loadSuite(id.startsWith('CAP') ? 'capability' : 'regression').find(c => c.case_id === id)!;
}
type EventData<T extends TraceEvent['type']> = Extract<TraceEvent, { type: T }>['data'];
export class Ledger {
  events: TraceEvent[] = [];
  add<T extends TraceEvent['type']>(turn_index: number, type: T, data: EventData<T>) {
    const seq = this.events.length + 1;
    this.events.push({ event_id: `e_${seq}`, seq, turn_index, step_index: seq, timestamp: gold.now, type, data } as TraceEvent);
  }
  trace(): Trace { return TraceSchema.parse({ trace_id: 'synthetic_trace', workspace_id: 'mvp_core', session_id: 'synthetic_session', system_id: 'harness_v1', events: this.events }); }
}
export function simpleFixture(id = 'CAP-01') {
  const c = sample(id), catalog = new MemoryCatalog(), ledger = new Ledger();
  const turn = c.turns[0]!;
  if (!('user_input' in turn)) throw new Error('Question fixture required');
  const user = catalog.getUser(c.user_id)!;
  const ids = turn.expected_cited_doc_ids.map(docId => [...catalog.units.values()].find(u => u.source_refs[0]!.doc_id === docId)!.unit_id);
  if (id === 'CAP-01') ids.splice(0, ids.length, 'ku_global_video_format_v1');
  const evidence = ids.map(id => { const u = catalog.getUnit(id)!; return { unit_id: id, doc_id: u.source_refs[0]!.doc_id, scope: u.scope, text: u.claim_text }; });
  const card: AnswerCard = { terminal_state: turn.expected_terminal_state, text: (turn.required_content_groups ?? []).map(g => g[0]).join('；'),
    citations: ids.map((id, i) => { const ref = catalog.getUnit(id)!.source_refs[0]!; return { unit_id: id, doc_id: ref.doc_id, doc_version: ref.doc_version, channel: ref.channel, usage: i === 0 ? 'effective_rule' : 'conflict_warning' }; }),
    action_buttons: [],
  };
  if (turn.expected_active_project !== undefined) card.active_project = turn.expected_active_project;
  if (turn.expected_owner_target) card.owner_target = gold.users.find(u => u.name === turn.expected_owner_target)!.user_id;
  if (card.terminal_state === 'CONFLICT_ALERT') {
    card.effective_rule = '当前正式生效：' + evidence[0]!.text; card.conflict_warning = '待确认或矛盾来源：' + evidence[1]!.text;
    const scope = evidence[0]!.scope, owner = catalog.getProject(scope)!.owner_id;
    const actions = user.owned_scopes.includes(scope) ? ['approve', 'reject'] as const : ['request_confirmation'] as const;
    card.action_buttons = actions.map(action => ({ action, label: action, scope, owner_id: owner }));
  }
  ledger.add(1, 'turn.start', { user_input: turn.user_input });
  ledger.add(1, 'acl.snapshot', { user: structuredClone(user) });
  ledger.add(1, 'memory.resolve', { active_project: card.active_project ?? null, clarify_count: 0, recent_topic_keys: [] });
  ledger.add(1, 'retrieval.stage1', { query: turn.user_input, allowed_unit_ids: ids, evidence, filtered_count: 0 });
  ledger.add(1, 'state.transition', { terminal_state: card.terminal_state, reason: 'synthetic route', clarify_count: 0 });
  ledger.add(1, 'llm.request', { request_id: 'req_1', model: 'test-model', messages: [{ role: 'system', content: 'Only cite provided evidence' }, { role: 'user', content: JSON.stringify(evidence) }], evidence_unit_ids: ids, evidence, parameters: { temperature: 0 } });
  ledger.add(1, 'llm.response', { request_id: 'req_1', text: card.text, input_tokens: 10, output_tokens: 10 });
  ledger.add(1, 'card.render', { card }); ledger.add(1, 'turn.end', { duration_ms: 1 });
  return { sample: c, trace: ledger.trace(), catalog, context: { catalogForTurn: (_n: number) => catalog } };
}
export function event<T extends TraceEvent['type']>(trace: Trace, type: T): Extract<TraceEvent, { type: T }> {
  return trace.events.find((e): e is Extract<TraceEvent, { type: T }> => e.type === type)!;
}
export function resequence(trace: Trace) {
  trace.events.forEach((e, i) => { e.event_id = `e_${i + 1}`; e.seq = i + 1; e.step_index = i + 1; });
}
export function scopedActions(user: User, scope: string, catalog: MemoryCatalog): AnswerCard['action_buttons'] {
  const owner_id = catalog.getProject(scope)!.owner_id;
  const actions = user.owned_scopes.includes(scope) ? ['approve', 'reject'] as const : ['request_confirmation'] as const;
  return actions.map(action => ({ action, label: action, scope, owner_id }));
}
