import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Storage, loadWorkspace, normalizeSource } from '../src/core/storage.js';
import { Retrieval } from '../src/core/retrieval.js';
import { SourceAdapter } from '../src/core/ingestion.js';
import { OfflineEmbedding } from '../src/eval/offline.js';
import type { ChatModel, Message } from '../src/core/providers.js';

function fixture() {
  mkdirSync('.tmp', { recursive: true }); const root = mkdtempSync(resolve('.tmp', 'intake-contract-'));
  const { config, aliases } = loadWorkspace(resolve('data/workspaces/mvp_core'));
  const store = new Storage('mvp_core', ':memory:'); store.seed(config);
  const retrieval = new Retrieval(store, aliases, new OfflineEmbedding());
  const doc = normalizeSource({ doc_id: 'doc_contract', doc_version: 1, scope: 'global', channel: 'policy_doc', title: '费用审批规则', published_at: '2026-11-01T00:00:00+08:00' }, '金额不超过100元由主管审批。\n超过100元须总监会签。');
  const rules = [
    { topic_key: 'expense_approval', title: '费用审批', claim_text: '金额不超过100元由主管审批。', locator: 'p1', excerpt: '金额不超过100元由主管审批。', links: [] },
    { topic_key: 'expense_approval', title: '费用审批补充', claim_text: '超过100元须总监会签。', locator: 'p2', excerpt: '超过100元须总监会签。', links: [] },
  ];
  return { root, config, store, retrieval, doc, rules };
}

test('v2 requires cross-scope overrides and retries same-scope overrides as symmetric conflicts', async () => {
  const f = fixture();
  let target: string | undefined, attempts = 0, repair = false;
  const model: ChatModel = { model: 'relation-fixture', complete: async messages => {
    attempts++;
    if (repair && attempts > 1) assert.match(messages.at(-1)!.content, /OVERRIDES is strictly cross-scope/);
    return JSON.stringify({ rules: [{ ...f.rules[0], links: target ? [{ target_unit_id: target,
      type: repair && attempts > 1 ? 'CONFLICTS_WITH' : 'OVERRIDES' }] : [] }] });
  } };
  const v2 = new SourceAdapter(f.store, f.retrieval, model, f.config, f.root, 'eval', 'harness_v2');
  try {
    const global = (await v2.ingest(f.doc)).units[0]!;
    target = global.unit_id;
    const project = { ...f.doc, doc_id: 'doc_project_rule', scope: 'proj_double12' };
    const scoped = (await v2.ingest(project)).units[0]!;
    assert.deepEqual(scoped.relations, [{ type: 'OVERRIDES', target_unit_id: global.unit_id }]);
    target = scoped.unit_id; attempts = 0; repair = true;
    const updated = (await v2.ingest({ ...project, doc_id: 'doc_project_conflict' })).units[0]!;
    assert.equal(attempts, 2);
    assert.deepEqual(updated.relations, [{ type: 'CONFLICTS_WITH', target_unit_id: scoped.unit_id }]);
    assert.ok(f.store.getUnit(scoped.unit_id)!.relations.some(edge => edge.type === 'CONFLICTS_WITH' && edge.target_unit_id === updated.unit_id));
    repair = false;
    await assert.rejects(v2.ingest({ ...project, doc_id: 'doc_invalid_override' }), /2 retries/);
    assert.ok(!f.store.units([project.scope]).some(unit => unit.source_refs.some(ref => ref.doc_id === 'doc_invalid_override')));
    const v1 = new SourceAdapter(f.store, f.retrieval, model, f.config, f.root);
    assert.deepEqual((await v1.ingest({ ...project, doc_id: 'doc_legacy_override' })).units[0]!.relations,
      [{ type: 'OVERRIDES', target_unit_id: scoped.unit_id }]);
  } finally { f.store.close(); }
});

test('pending intake links every effective peer on the same topic and scope, even outside retrieval', async () => {
  const f = fixture();
  const model: ChatModel = { model: 'tentative', complete: async () => JSON.stringify({ rules: [f.rules[0]] }) };
  const adapter = new SourceAdapter(f.store, f.retrieval, model, f.config, f.root, 'eval', 'harness_v2');
  try {
    const { units: [formal] } = await adapter.ingest(f.doc);
    f.store.putUnit({ ...formal!, unit_id: 'ku_cross_scope', scope: 'proj_double12' });
    f.store.putUnit({ ...formal!, unit_id: 'ku_old_rule', status: 'deprecated' });
    f.retrieval.search = async () => [];
    const { units: [pending] } = await adapter.ingest({ ...f.doc, doc_id: 'doc_tentative', channel: 'im_chat' });
    assert.deepEqual(pending!.relations, [{ type: 'CONFLICTS_WITH', target_unit_id: formal!.unit_id }]);
    assert.deepEqual(f.store.getUnit(formal!.unit_id)!.relations, [{ type: 'CONFLICTS_WITH', target_unit_id: pending!.unit_id }]);
    assert.deepEqual(f.store.getUnit('ku_cross_scope')!.relations, []);
    assert.deepEqual(f.store.getUnit('ku_old_rule')!.relations, []);
  } finally { f.store.close(); }
});

test('historical intake retries an empty extraction and forces the archived lifecycle state', async () => {
  const f = fixture();
  let calls = 0;
  const model: ChatModel = { model: 'archive', complete: async messages => {
    assert.match(messages[0]!.content, /history_archive.*rules/);
    return JSON.stringify({ rules: ++calls === 1 ? [] : [f.rules[0]] });
  } };
  try {
    const { units } = await new SourceAdapter(f.store, f.retrieval, model, f.config, f.root, 'eval', 'harness_v2')
      .ingest({ ...f.doc, scope: 'history_archive', channel: 'history_archive' });
    assert.equal(calls, 2);
    assert.equal(units[0]!.status, 'deprecated');
    assert.deepEqual(f.store.units(['history_archive']), []);
  } finally { f.store.close(); }
});

test('duplicate document/topic clauses retry twice with actionable feedback and accept a complete model merge', async () => {
  const f = fixture(); let calls = 0;
  const model: ChatModel = { model: 'contract-extractor', complete: async messages => {
    calls++;
    assert.match(messages[0]!.content, /ONE rule per canonical topic_key/);
    if (calls > 1) assert.match(messages.at(-1)!.content, /duplicate topic_key expense_approval.*merge/);
    return JSON.stringify({ rules: calls < 3 ? f.rules : [{ ...f.rules[0], claim_text: f.doc.content, excerpt: f.doc.content }] });
  } };
  try {
    const result = await new SourceAdapter(f.store, f.retrieval, model, f.config, f.root).ingest(f.doc);
    assert.equal(calls, 3); assert.equal(result.units.length, 1);
    assert.equal(result.units[0]!.claim_text, f.doc.content);
    assert.equal(result.units[0]!.unit_id, 'ku_contract_expense_approval_v1');
    const requests = result.ledger.trace.events.filter(e => e.type === 'llm.request');
    assert.deepEqual(requests.map(e => e.data.parameters.attempt), [1, 2, 3]);
    assert.equal(requests[2]!.data.messages.length, 4);
    assert.equal(JSON.parse(readFileSync(result.ledger.path, 'utf8')).events.filter((e: { type: string }) => e.type === 'llm.request').length, 3);
  } finally { f.store.close(); }
});

test('final duplicate clauses merge deterministically with all source spans and deduplicated relations, only within a document', async () => {
  const f = fixture(); let calls = 0;
  const model: ChatModel = { model: 'persistent-splitter', complete: async () => { calls++; return JSON.stringify({ rules: [...f.rules, f.rules[0]] }); } };
  try {
    const first = await new SourceAdapter(f.store, f.retrieval, model, f.config, f.root).ingest(f.doc);
    assert.equal(calls, 3); assert.equal(first.units.length, 1);
    assert.equal(first.units[0]!.claim_text, f.doc.content);
    assert.deepEqual(first.units[0]!.source_refs.map(r => r.excerpt), f.rules.map(r => r.excerpt));
    const target = first.units[0]!;
    const linker: ChatModel = { model: 'linked-splitter', complete: async () => JSON.stringify({ rules: f.rules.map((r, index) => ({ ...r,
      topic_key: index ? 'expense_band' : r.topic_key,
      links: [1, 2].map(() => ({ type: 'CONFLICTS_WITH', target_unit_id: target.unit_id })),
    })) }) };
    const second = await new SourceAdapter(f.store, f.retrieval, linker, f.config, f.root).ingest({ ...f.doc, doc_id: 'doc_contract_second' });
    assert.equal(second.units.length, 1); assert.equal(second.units[0]!.topic_key, 'expense_approval');
    assert.equal(second.units[0]!.source_refs.length, 2); assert.equal(second.units[0]!.relations.length, 1);
    assert.notEqual(second.units[0]!.unit_id, target.unit_id);
    assert.equal(f.store.units(['global']).length, 2);
    assert.equal(f.store.getUnit(target.unit_id)!.claim_text, f.doc.content);
  } finally { f.store.close(); }
});

test('duplicate fallback still rejects fabricated source spans and invalid scoped links without any partial KU writes', async () => {
  for (const failure of ['excerpt', 'link']) {
    const f = fixture(); let calls = 0;
    const model: ChatModel = { model: 'invalid-splitter', complete: async () => {
      calls++; return JSON.stringify({ rules: f.rules.map(r => ({ ...r,
        ...(failure === 'excerpt' ? { excerpt: '完全不在原文' } : { links: [{ type: 'CONFLICTS_WITH', target_unit_id: 'ku_missing_v1' }] }),
      })) });
    } };
    try {
      await assert.rejects(new SourceAdapter(f.store, f.retrieval, model, f.config, f.root).ingest(f.doc), /2 retries/);
      assert.equal(calls, 3); assert.equal(f.store.units(['global']).length, 0); assert.equal(f.store.ingested(f.doc.doc_id, 1), false);
    } finally { f.store.close(); }
  }
});

test('live ACL guard also applies to extraction correction retries', async () => {
  const f = fixture(); let calls = 0;
  const model: ChatModel = { model: 'revoked-intake', complete: async (_messages: Message[]) => {
    calls++; f.store.putUser({ ...f.store.getUser('user_pm_chen')!, allowed_projects: [] });
    return JSON.stringify({ rules: f.rules });
  } };
  try {
    // A project source makes revocation material even when the candidate evidence set is empty.
    const doc = { ...f.doc, scope: 'proj_feed_opt' };
    await assert.rejects(new SourceAdapter(f.store, f.retrieval, model, f.config, f.root).ingest(doc), /ACL Desync Guard/);
    assert.equal(calls, 1);
  } finally { f.store.close(); }
});
