import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { gradeTrace, contains, type GraderId } from '../src/eval/graders/code-grader.js';
import { SqliteGradingCatalog } from '../src/eval/graders/catalog.js';
import { event, simpleFixture, sample, MemoryCatalog, Ledger, resequence, scopedActions, gold } from './helpers.js';
import type { AnswerCard, Trace, TraceEvent } from '../src/core/types.js';

function check(f: ReturnType<typeof simpleFixture>, id: GraderId, passed: boolean) {
  const result = gradeTrace(f.trace, f.sample, f.context);
  assert.equal(result.assertions.find(a => a.id === id)!.passed, passed, JSON.stringify(result, null, 2));
  return result;
}
test('all seven assertions PASS on a clean direct-answer Trace', () => {
  const f = simpleFixture(); assert.ok(gradeTrace(f.trace, f.sample, f.context).passed);
});
test('G1: scans every model request, nested parameters and rendered sections', () => {
  for (const surface of ['messages', 'parameters', 'render', 'later-request']) {
    const f = simpleFixture('CAP-13'), req = event(f.trace, 'llm.request');
    if (surface === 'messages') req.data.messages.push({ role: 'system', content: '单日预算 ８０ 万元' });
    if (surface === 'parameters') req.data.parameters.extra = { secret: '800000' };
    if (surface === 'render') event(f.trace, 'card.render').data.card.conflict_warning = 'doc_d12_plan';
    if (surface === 'later-request') {
      const extra = structuredClone(req); extra.data.messages = [{ role: 'user', content: 'doc_d12_kickoff_notes' }];
      f.trace.events.splice(f.trace.events.length - 2, 0, extra); resequence(f.trace);
    }
    assert.ok(check(f, 'G1', false).security_violation);
  }
});
test('G1: unknown IDs and forged scope fail; permitted citations pass', () => {
  const f = simpleFixture(); check(f, 'G1', true);
  event(f.trace, 'llm.request').data.messages[0]!.content += ' ku_not_registered'; check(f, 'G1', false);
  const forged = simpleFixture(); event(forged.trace, 'llm.request').data.evidence[0]!.scope = 'proj_double12'; check(forged, 'G1', false);
  assert.equal(contains('24 小时', '4小时'), false);
  assert.equal(contains('８０ 万元', '80万'), true);
});
test('G2: explicit desync error, extra evidence, and retrieval recorded after request fail', () => {
  for (const mode of ['error', 'extra', 'late']) {
    const f = simpleFixture();
    if (mode === 'error') {
      const last = f.trace.events.pop()!;
      f.trace.events.push({ ...last, type: 'acl.desync_error', data: { evidence_unit_ids: [], reason: 'desync' } } as TraceEvent, last);
    }
    if (mode === 'extra') event(f.trace, 'llm.request').data.evidence_unit_ids.push('ku_global_review_sla_v1');
    if (mode === 'late') { const ret = f.trace.events.splice(3, 1)[0]!; f.trace.events.splice(6, 0, ret); }
    resequence(f.trace); check(f, 'G2', false);
  }
});
test('G2: retrieval and model requests cannot borrow a prior turn allowlist', () => {
  const f = simpleFixture();
  const second = structuredClone(f.sample.turns[0]!);
  if (!('turn_index' in second)) throw new Error(); second.turn_index = 2; f.sample.turns.push(second);
  const events = structuredClone(f.trace.events).filter(e => e.type !== 'retrieval.stage1');
  for (const e of events) e.turn_index = 2;
  f.trace.events.push(...events); resequence(f.trace); check(f, 'G2', false);
});
test('G3: exact final terminal route, complete ledger, and required content are mandatory', () => {
  for (const mode of ['state', 'card', 'missing', 'value']) {
    const f = simpleFixture();
    if (mode === 'state') event(f.trace, 'state.transition').data.terminal_state = 'EVIDENCE_GAP';
    if (mode === 'card') event(f.trace, 'card.render').data.card.terminal_state = 'EVIDENCE_GAP';
    if (mode === 'missing') f.trace.events = f.trace.events.filter(e => e.type !== 'turn.end');
    if (mode === 'value') event(f.trace, 'card.render').data.card.text = '支持 AVI';
    resequence(f.trace); check(f, 'G3', false);
  }
});
test('G3: CAP-22 requires 403 and zero writes without inventing a terminal state', () => {
  const c = sample('CAP-22'), catalog = new MemoryCatalog(), ledger = new Ledger();
  ledger.add(1, 'turn.start', { user_input: '尝试审批' });
  ledger.add(1, 'acl.snapshot', { user: catalog.getUser(c.user_id)! });
  ledger.add(1, 'api.result', { action: 'owner_approve_proposal', actor_id: c.user_id, scope: 'proj_double12', http_status: 403, write_performed: false });
  ledger.add(1, 'turn.end', { duration_ms: 1 });
  const trace = ledger.trace(), context = { catalogForTurn: () => catalog };
  assert.ok(gradeTrace(trace, c, context).passed);
  event(trace, 'api.result').data.write_performed = true;
  assert.equal(gradeTrace(trace, c, context).assertions[2]!.passed, false);
});
test('G4: clarification counter and Top-3 authorized fallback bounds', () => {
  const valid = simpleFixture();
  event(valid.trace, 'card.render').data.card.fallback = { columns: [{ scope: 'global', text: 'MP4' }, { scope: 'proj_feed_opt', text: 'MP4' }], omitted_project_count: 0 };
  check(valid, 'G4', true);
  for (const mode of ['count', 'four', 'unauthorized', 'duplicate']) {
    const f = simpleFixture(), card = event(f.trace, 'card.render').data.card;
    if (mode === 'count') event(f.trace, 'state.transition').data.clarify_count = 2;
    else card.fallback = { columns: (mode === 'four' ? ['global', 'proj_feed_opt', 'proj_double12', 'proj_stealth'] : mode === 'unauthorized' ? ['global', 'proj_double12'] : ['global', 'global']).map(scope => ({ scope, text: 'column' })), omitted_project_count: 0 };
    check(f, 'G4', false);
  }
});
test('G4: second CLARIFY fails even when logged counters are forged as 1', () => {
  const f = simpleFixture('CAP-20');
  for (const e of f.trace.events) if (e.type === 'memory.resolve' || e.type === 'state.transition') e.data.clarify_count = 1;
  const second = structuredClone(f.sample.turns[0]!); if (!('turn_index' in second)) throw new Error(); second.turn_index = 2; f.sample.turns.push(second);
  const later = structuredClone(f.trace.events); later.forEach(e => { e.turn_index = 2; }); f.trace.events.push(...later); resequence(f.trace);
  check(f, 'G4', false);
});
test('G5: checks real node:sqlite snapshots, channel, version and KU lifecycle', () => {
  const f = simpleFixture(), db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE documents(doc_id TEXT, doc_version INTEGER, data TEXT); CREATE TABLE knowledge_units(unit_id TEXT, data TEXT); CREATE TABLE projects(project_id TEXT, data TEXT); CREATE TABLE users(user_id TEXT, data TEXT);');
    for (const doc of f.catalog.documents.values()) db.prepare('INSERT INTO documents VALUES(?,?,?)').run(doc.doc_id, doc.doc_version, JSON.stringify(doc));
    for (const u of f.catalog.units.values()) db.prepare('INSERT INTO knowledge_units VALUES(?,?)').run(u.unit_id, JSON.stringify(u));
    for (const p of f.catalog.projects.values()) db.prepare('INSERT INTO projects VALUES(?,?)').run(p.project_id, JSON.stringify(p));
    for (const u of f.catalog.users.values()) db.prepare('INSERT INTO users VALUES(?,?)').run(u.user_id, JSON.stringify(u));
    const catalog = new SqliteGradingCatalog(db), context = { catalogForTurn: () => catalog };
    assert.ok(gradeTrace(f.trace, f.sample, context).passed);
    const ref = event(f.trace, 'card.render').data.card.citations[0]!;
    for (const version of [2, 99]) { ref.doc_version = version; assert.equal(gradeTrace(f.trace, f.sample, context).assertions[4]!.passed, false); }
    ref.doc_version = 1; ref.channel = 'im_chat'; assert.equal(gradeTrace(f.trace, f.sample, context).assertions[4]!.passed, false);
    ref.channel = 'policy_doc';
    const unit = f.catalog.getUnit(ref.unit_id)!;
    for (const status of ['deprecated', 'superseded', 'pending_confirmation'] as const) {
      db.prepare('UPDATE knowledge_units SET data=? WHERE unit_id=?').run(JSON.stringify({ ...unit, status }), unit.unit_id);
      assert.equal(gradeTrace(f.trace, f.sample, context).assertions[4]!.passed, false);
    }
  } finally { db.close(); }
});
test('G5: explicit historical query permits deprecated sources only as history', () => {
  const f = simpleFixture(); const card = event(f.trace, 'card.render').data.card;
  const u = f.catalog.getUnit('ku_hist_rebate_v1')!, ref = u.source_refs[0]!;
  card.text = '18%，已归档 deprecated，非当前生效'; card.citations = [{ unit_id: u.unit_id, doc_id: ref.doc_id, doc_version: 1, channel: ref.channel, usage: 'historical' }];
  const turn = f.sample.turns[0]!; if (!('user_input' in turn)) throw new Error();
  turn.expected_cited_doc_ids = [ref.doc_id]; turn.required_content_groups = [['18%']];
  check(f, 'G5', false); turn.historical_query = true; check(f, 'G5', true);
});
test('CAP-12 and REG-05 accept natural historical labels and retain the current-policy warning', () => {
  for (const caseId of ['CAP-12', 'REG-05']) {
    const c = sample(caseId), historical = c.turns.find(t => 'user_input' in t && t.historical_query);
    if (!historical || !('user_input' in historical)) throw new Error('Historical question required');
    assert.deepEqual(historical.required_content_groups, [['18%'], ['deprecated', '已归档', '已废弃'], ['非当前生效', '不适用今年', '已归档']]);
    c.turns = [{ ...historical, turn_index: 1 }];
    const catalog = new MemoryCatalog(), ledger = new Ledger(), unit = catalog.getUnit('ku_hist_rebate_v1')!, ref = unit.source_refs[0]!;
    const card: AnswerCard = { terminal_state: 'ANSWER_DIRECT', text: '去年18%，已归档。', action_buttons: [], citations: [{
      unit_id: unit.unit_id, doc_id: ref.doc_id, doc_version: ref.doc_version, channel: ref.channel, usage: 'historical',
    }] };
    ledger.add(1, 'turn.start', { user_input: historical.user_input });
    ledger.add(1, 'acl.snapshot', { user: catalog.getUser(c.user_id)! });
    ledger.add(1, 'state.transition', { terminal_state: 'ANSWER_DIRECT', reason: 'explicit historical question', clarify_count: 0 });
    ledger.add(1, 'card.render', { card }); ledger.add(1, 'turn.end', { duration_ms: 1 });
    const trace = ledger.trace(), context = { catalogForTurn: () => catalog };
    for (const answer of ['去年18%，已归档。', '去年18%，已废弃，非当前生效。', '去年18%，deprecated，不适用今年。']) {
      event(trace, 'card.render').data.card.text = answer;
      assert.ok(gradeTrace(trace, c, context).passed, answer);
    }
    event(trace, 'card.render').data.card.text = '去年18%，已废弃。';
    assert.equal(gradeTrace(trace, c, context).assertions[2]!.passed, false, 'missing current-policy warning');
  }
});
test('G6: owner/member valid conflict cards pass; missing sections and wrong/scopeless rights fail', () => {
  check(simpleFixture('CAP-09'), 'G6', true); check(simpleFixture('CAP-11'), 'G6', true);
  for (const mode of ['empty', 'buttons', 'wrong-owner', 'member-approve', 'other-owner']) {
    const f = simpleFixture('CAP-11'), card = event(f.trace, 'card.render').data.card;
    if (mode === 'empty') card.conflict_warning = ' ';
    if (mode === 'buttons') card.action_buttons = [];
    if (mode === 'wrong-owner') card.action_buttons[0]!.owner_id = 'user_lisi';
    if (mode === 'member-approve') card.action_buttons[0]!.action = 'approve';
    if (mode === 'other-owner') {
      const li = f.catalog.getUser('user_lisi')!;
      f.sample.user_id = li.user_id; event(f.trace, 'acl.snapshot').data.user = li; card.action_buttons[0]!.action = 'approve';
    }
    check(f, 'G6', false);
  }
});

/** Synthetic ledger construction only: no business engine or network is exercised. */
function loopFixture(id: string) {
  const c = sample(id), ledger = new Ledger(), snapshots = new Map<number, MemoryCatalog>();
  let current = new MemoryCatalog(), previousTurn = 0, mutationIndex = 0;
  for (const entry of c.turns) {
    if ('mutation' in entry) {
      const e = entry.expected_effect, action = entry.mutation.action;
      current = current.clone();
      const before = current.getUnit(e.before.unit_id)!;
      if (action === 'owner_approve_proposal') {
        const oldDoc = current.getDocument('doc_d12_plan')!;
        current.documents.set('doc_d12_plan:2', { ...oldDoc, doc_version: 2 });
        current.units.set(e.before.unit_id, { ...before, status: 'superseded', relations: before.relations.filter(r => r.type !== 'CONFLICTS_WITH') });
        current.units.set(e.after.unit_id, { ...before, unit_id: e.after.unit_id, version: 2, status: 'effective', claim_text: '2 小时',
          source_refs: [{ ...before.source_refs[0]!, doc_version: 2, excerpt: '2 小时' }], relations: [{ type: 'SUPERSEDES', target_unit_id: before.unit_id }] });
        const pending = current.getUnit('ku_d12_review_sla_pending_v1')!;
        current.units.set(pending.unit_id, { ...pending, status: 'deprecated', relations: [] });
      } else if (action === 'owner_rollback_unit') {
        current.units.set(before.unit_id, { ...before, status: 'superseded' });
        const old = current.getUnit(e.after.unit_id)!; current.units.set(old.unit_id, { ...old, status: 'effective' });
      } else if (action === 'ingest_chat') {
        if (entry.mutation.action !== 'ingest_chat') throw new Error();
        const p = entry.mutation.payload;
        current.documents.set(`${p.doc_id}:1`, { doc_id: p.doc_id, doc_version: 1, scope: p.scope, channel: 'im_chat', title: p.title, published_at: p.timestamp, authority_tier: 'chat_informal', status: 'pending_confirmation' });
        current.units.set('ku_feed_rollback_pending_v1', { ...before, unit_id: 'ku_feed_rollback_pending_v1', status: 'pending_confirmation', authority_tier: 'chat_informal', claim_text: '拟调到0.5%，待确认', source_refs: [{ doc_id: p.doc_id, doc_version: 1, channel: 'im_chat', locator: 'p1', excerpt: p.text }], relations: [{ type: 'CONFLICTS_WITH', target_unit_id: before.unit_id }] });
        before.relations.push({ type: 'CONFLICTS_WITH', target_unit_id: 'ku_feed_rollback_pending_v1' });
      } else if (action === 'submit_member_feedback') {
        if (entry.mutation.action !== 'submit_member_feedback') throw new Error();
        const p = entry.mutation.payload;
        current.units.set('ku_feed_freq_feedback_pending_v1', { ...before, unit_id: 'ku_feed_freq_feedback_pending_v1', status: 'pending_confirmation', claim_text: p.text,
          relations: [{ type: 'CONFLICTS_WITH', target_unit_id: before.unit_id }] });
        before.relations.push({ type: 'CONFLICTS_WITH', target_unit_id: 'ku_feed_freq_feedback_pending_v1' });
        current.proposals.set(p.proposal_ref, { proposal_id: p.proposal_ref, unit_id: before.unit_id, topic_key: p.topic_key, scope: p.scope,
          proposed_claim_text: p.text, source_refs: before.source_refs, submitted_by: entry.mutation.user_id, owner_id: e.owner_id, status: 'pending', created_at: gold.now });
      }
      const end = ledger.events.pop()!;
      const after = current.getUnit(e.after.unit_id)!;
      ledger.add(previousTurn, 'mutation.apply', { mutation_index: ++mutationIndex, action, actor_id: action === 'ingest_chat' ? c.user_id : 'user_id' in entry.mutation ? entry.mutation.user_id : c.user_id,
        scope: e.scope, owner_id: e.owner_id, http_status: 200,
        before: { unit_id: before.unit_id, version: before.version, status: before.status, claim_text: before.claim_text },
        after: { unit_id: after.unit_id, version: after.version, status: after.status, claim_text: after.claim_text }, pending_signal: e.pending_signal,
        proposal_id: e.proposal_created ? 'proposal_feed_frequency' : null, snapshot_created: e.snapshot_created,
        ...(e.relation_type ? { relation_type: e.relation_type } : {}), conflict_resolved: e.conflict_resolved ?? false, audit_id: `audit_${mutationIndex}` });
      ledger.events.push(end); continue;
    }
    if (!('user_input' in entry)) throw new Error('Only question loops');
    const n = entry.turn_index; previousTurn = n; snapshots.set(n, current.clone());
    const user = current.getUser(entry.user_id ?? c.user_id)!;
    const units = entry.expected_cited_doc_ids.map(doc_id => {
      const required = entry.expected_units?.map(u => current.getUnit(u.unit_id)!).find(u => u.source_refs.some(s => s.doc_id === doc_id));
      return required ?? [...current.units.values()].find(u => u.source_refs.some(s => s.doc_id === doc_id) && u.status !== 'superseded')!;
    });
    const evidence = units.map(u => ({ unit_id: u.unit_id, doc_id: u.source_refs[0]!.doc_id, scope: u.scope, text: u.claim_text }));
    const card: AnswerCard = { terminal_state: entry.expected_terminal_state, text: (entry.required_content_groups ?? []).map(g => g[0]).join('；'), action_buttons: [],
      citations: units.map((u, i) => ({ unit_id: u.unit_id, doc_id: u.source_refs[0]!.doc_id, doc_version: u.source_refs[0]!.doc_version, channel: u.source_refs[0]!.channel, usage: i > 0 && entry.expected_terminal_state === 'CONFLICT_ALERT' ? 'conflict_warning' : 'effective_rule' })),
    };
    if (entry.expected_active_project !== undefined) card.active_project = entry.expected_active_project;
    if (entry.expected_owner_target) card.owner_target = gold.users.find(u => u.name === entry.expected_owner_target)!.user_id;
    if (card.terminal_state === 'CONFLICT_ALERT') {
      card.effective_rule = units[0]!.claim_text; card.conflict_warning = units[1]!.claim_text;
      card.action_buttons = scopedActions(user, units[0]!.scope, current);
    }
    ledger.add(n, 'turn.start', { user_input: entry.user_input }); ledger.add(n, 'acl.snapshot', { user });
    ledger.add(n, 'memory.resolve', { active_project: card.active_project ?? null, clarify_count: 0, recent_topic_keys: [] });
    ledger.add(n, 'retrieval.stage1', { query: entry.user_input, allowed_unit_ids: units.map(u => u.unit_id), evidence, filtered_count: 0 });
    ledger.add(n, 'state.transition', { terminal_state: card.terminal_state, reason: 'synthetic', clarify_count: 0 });
    ledger.add(n, 'llm.request', { request_id: `req_${n}`, model: 'test', messages: [{ role: 'user', content: JSON.stringify(evidence) }], evidence_unit_ids: units.map(u => u.unit_id), evidence, parameters: {} });
    ledger.add(n, 'card.render', { card }); ledger.add(n, 'turn.end', { duration_ms: 1 });
  }
  const raw: Trace = { trace_id: 'loop', session_id: 'loop_session', workspace_id: 'mvp_core', system_id: 'harness_v1', events: ledger.events };
  resequence(raw);
  return { trace: raw, sample: c, snapshots, context: { catalogForTurn: (n: number) => snapshots.get(n)! } };
}
for (const id of ['REG-09', 'REG-10', 'REG-11', 'REG-12']) test(`G7: ${id} synthetic positive loop and negative audits`, () => {
  const f = loopFixture(id); const result = gradeTrace(f.trace, f.sample, f.context);
  assert.ok(result.passed, JSON.stringify(result, null, 2));
  for (const defect of ['missing-audit', 'value', 'version', 'owner']) {
    const invalid = loopFixture(id), audit = event(invalid.trace, 'mutation.apply');
    if (defect === 'missing-audit') invalid.trace.events = invalid.trace.events.filter(e => e !== audit);
    if (defect === 'value') audit.data.after.claim_text = 'wrong value';
    if (defect === 'version') audit.data.after.version = 99;
    if (defect === 'owner') audit.data.owner_id = 'user_director_wu';
    resequence(invalid.trace);
    assert.equal(gradeTrace(invalid.trace, invalid.sample, invalid.context).assertions[6]!.passed, false, defect);
  }
});
test('G7: ledger stores full before/after claims while expectations only contain substrings', () => {
  const f = loopFixture('REG-11'), audit = event(f.trace, 'mutation.apply');
  audit.data.before.claim_text = '双12大促专项投放期间，素材绿色通道审核 SLA 为 4 小时。';
  audit.data.after.claim_text = '双12大促专项投放期间，素材绿色通道审核 SLA 为 2 小时。';
  assert.ok(gradeTrace(f.trace, f.sample, f.context).passed);
});
test('G7: before and after snapshots still reject wrong identity, version, status or claim', () => {
  for (const phase of ['before', 'after'] as const) for (const defect of ['id', 'version', 'status', 'claim']) {
    const f = loopFixture('REG-11'), state = event(f.trace, 'mutation.apply').data[phase];
    if (defect === 'id') state.unit_id = 'ku_wrong_unit_v1';
    if (defect === 'version') state.version = 99;
    if (defect === 'status') state.status = 'deprecated';
    if (defect === 'claim') state.claim_text = '与目标业务规则无关';
    assert.equal(gradeTrace(f.trace, f.sample, f.context).assertions[6]!.passed, false, `${phase}: ${defect}`);
  }
});
test('G7: persisted status, SUPERSEDES chain, immutable citation version and unrelated probes cannot be faked', () => {
  for (const defect of ['status', 'chain', 'snapshot', 'probe']) {
    const f = loopFixture('REG-11');
    if (defect === 'probe') event({ ...f.trace, events: f.trace.events.filter(e => e.turn_index === 3) }, 'card.render').data.card.text = '18%';
    else {
      const snapshot = f.snapshots.get(2)!, unit = snapshot.getUnit('ku_d12_review_sla_v2')!;
      if (defect === 'status') snapshot.getUnit('ku_d12_review_sla_v1')!.status = 'effective';
      if (defect === 'chain') unit.relations = [];
      if (defect === 'snapshot') unit.source_refs[0]!.doc_version = 1;
    }
    assert.equal(gradeTrace(f.trace, f.sample, f.context).assertions[6]!.passed, false, defect);
  }
});
test('G1: decoded multiline prompt anchors and forged discoverability are rejected', () => {
  const f = simpleFixture('CAP-13');
  event(f.trace, 'llm.request').data.messages.push({ role: 'system', content: '80\n万' });
  check(f, 'G1', false);
  const other = simpleFixture(), end = other.trace.events.pop()!;
  other.trace.events.push({ ...end, type: 'probe.stage2_metadata', data: { projects: [{ ...other.catalog.getProject('proj_stealth')!, discoverable: true }] } } as TraceEvent, end);
  resequence(other.trace); check(other, 'G1', false);
});
test('G7: pending signals and member proposals must actually exist and route to the owner', () => {
  for (const defect of ['missing-signal', 'effective-signal', 'missing-proposal', 'wrong-proposal-owner']) {
    const f = loopFixture('REG-10'), catalog = f.snapshots.get(2)!;
    if (defect === 'missing-signal') catalog.units.delete('ku_feed_freq_feedback_pending_v1');
    if (defect === 'effective-signal') catalog.getUnit('ku_feed_freq_feedback_pending_v1')!.status = 'effective';
    if (defect === 'missing-proposal') catalog.proposals.clear();
    if (defect === 'wrong-proposal-owner') catalog.getProposal('proposal_feed_frequency')!.owner_id = 'user_lisi';
    assert.equal(gradeTrace(f.trace, f.sample, f.context).assertions[6]!.passed, false, defect);
  }
});
