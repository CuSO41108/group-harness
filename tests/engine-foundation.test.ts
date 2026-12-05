import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Storage, loadWorkspace, parseSource, normalizeSource } from '../src/core/storage.js';
import { SourceAdapter } from '../src/core/ingestion.js';
import { Retrieval, cosine } from '../src/core/retrieval.js';
import { ChatProvider, EmbeddingProvider } from '../src/core/providers.js';
import { TraceLedger } from '../src/core/trace.js';
import { authorizeOwner, metadataProbe } from '../src/core/acl.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';
import { SqliteGradingCatalog } from '../src/eval/graders/catalog.js';

export function engineFixture() {
  mkdirSync('.tmp', { recursive: true }); const root = mkdtempSync(resolve('.tmp', 'engine-'));
  const workspaceRoot = resolve('data/workspaces/mvp_core'), { config, aliases } = loadWorkspace(workspaceRoot);
  const store = new Storage('mvp_core', ':memory:'); store.seed(config);
  const chat = new OfflineChat(), embedding = new OfflineEmbedding(), retrieval = new Retrieval(store, aliases, embedding);
  const adapter = new SourceAdapter(store, retrieval, chat, config, root);
  return { root, workspaceRoot, config, aliases, store, chat, embedding, retrieval, adapter };
}
test('native sqlite physically isolates workspaces, preserves documents and matches grading catalog', () => {
  const f = engineFixture(), path = resolve(f.root, 'a.db'), other = resolve(f.root, 'b.db');
  const a = new Storage('mvp_core', path), b = new Storage('scale_stress', other);
  try {
    a.seed(f.config); const doc = parseSource(resolve(f.workspaceRoot, 'raw/doc_global_review_policy.md')); a.putDocument(doc);
    assert.equal(a.getDocument(doc.doc_id)?.content, doc.content); assert.equal(b.documentExists(doc.doc_id), false);
    assert.equal(new SqliteGradingCatalog(a.db).getDocument(doc.doc_id, 1)?.channel, 'policy_doc');
    assert.throws(() => a.putDocument({ ...doc, content: 'rewrite' }), /immutable/);
    assert.throws(() => a.db.exec('UPDATE documents SET content=\'rewrite\''), /immutable/);
    assert.throws(() => a.transaction(() => { a.putDocument({ ...doc, doc_id: 'doc_failed' }); throw new Error('abort'); }));
    assert.equal(a.documentExists('doc_failed'), false);
  } finally { a.close(); b.close(); f.store.close(); }
});
test('source adapter locks chat/history channels regardless of supplied status and authority', async () => {
  const f = engineFixture();
  try {
    const doc = parseSource(resolve(f.workspaceRoot, 'raw/doc_feed_chat_ctr2.json'));
    const tampered = normalizeSource({ ...doc, status: 'effective', authority_tier: 'official_spec' }, doc.content);
    assert.equal(tampered.status, 'pending_confirmation'); assert.equal(tampered.authority_tier, 'chat_informal');
    const result = await f.adapter.ingest(tampered);
    assert.equal(result.units[0]?.status, 'pending_confirmation');
    const old = parseSource(resolve(f.workspaceRoot, 'raw/doc_hist_old_review_v0.md'));
    assert.equal(normalizeSource({ ...old, status: 'effective' }, old.content).status, 'deprecated');
  } finally { f.store.close(); }
});
test('Retrieve-then-Link never admits other projects; RRF search and metadata probe respect ACL', async () => {
  const f = engineFixture();
  try {
    for (const name of ['doc_global_review_policy.md', 'doc_d12_plan.md', 'doc_feed_prd.md', 'doc_d12_chat_sla.json']) await f.adapter.ingest(parseSource(resolve(f.workspaceRoot, 'raw', name)));
    const xiao = f.store.getUser('user_xiaowang')!;
    assert.ok(f.retrieval.scopedCandidates('proj_feed_opt', xiao).every(u => u.scope === 'global' || u.scope === 'proj_feed_opt'));
    const results = await f.retrieval.search('Review SLA', xiao);
    assert.ok(results.length); assert.ok(results.every(u => u.scope !== 'proj_double12'));
    assert.ok(f.retrieval.expand('Review SLA').includes('素材审核 SLA'));
    const probes = metadataProbe(f.store, xiao, '双12预算', f.aliases, ['daily_budget_cap']);
    assert.deepEqual(probes.map(p => p.project_id), ['proj_double12']);
    assert.equal(metadataProbe(f.store, xiao, '2027 Q1 激励视频底价重构试点', f.aliases, ['stealth_floor']).length, 0);
    assert.throws(() => authorizeOwner(f.store, xiao.user_id, 'proj_double12'), /Forbidden/);
    const d12 = f.store.getUnit('ku_d12_review_sla_v1')!, feed = f.store.getUnit('ku_feed_review_sla_v1')!;
    assert.throws(() => f.store.putUnit({ ...feed, relations: [{ type: 'CONFLICTS_WITH', target_unit_id: d12.unit_id }] }), /cross-project/);
    assert.equal(cosine([1,0], [1,0]), 1); assert.equal(cosine([0,0], [1,0]), 0);
  } finally { f.store.close(); }
});
test('ACL Desync Guard prevents dispatch and model-visible requests are on disk before transport', async () => {
  const f = engineFixture();
  try {
    const unit = (await f.adapter.ingest(parseSource(resolve(f.workspaceRoot, 'raw/doc_global_review_policy.md')))).units[0]!;
    const ledger = new TraceLedger(f.store, 'guard', 'harness_v1', f.root); ledger.start('question'); ledger.add('acl.snapshot', { user: f.store.getUser('user_xiaowang')! });
    let called = 0; const provider = { model: 'spy', complete: async () => { called++; assert.ok(readFileSync(ledger.path, 'utf8').includes('llm.request')); return '{"ok":true}'; } };
    await assert.rejects(ledger.json(provider, 'test', {}, z.object({ ok: z.boolean() }), [unit]), /Desync/); assert.equal(called, 0);
    assert.ok(ledger.trace.events.some(e => e.type === 'acl.desync_error'));
    ledger.add('retrieval.stage1', { query: 'q', allowed_unit_ids: [unit.unit_id], evidence: [], filtered_count: 0 });
    assert.deepEqual(await ledger.json(provider, 'test', {}, z.object({ ok: z.boolean() }), [unit]), { ok: true });
    ledger.end(); ledger.seal(); assert.throws(() => ledger.start('later'), /sealed/);
    assert.throws(() => f.store.db.exec('DELETE FROM trace_events'), /append-only/);
  } finally { f.store.close(); }
});
test('providers isolate endpoints, reuse embedding cache and forcibly bypass chat cache in eval/pass', async () => {
  const f = engineFixture(); let chatCalls = 0, embedCalls = 0;
  try {
    const fetcher: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body)) as { model: string };
      if (String(url).endsWith('/embeddings')) { embedCalls++; assert.equal(body.model, 'text-embedding-v4'); return new Response(JSON.stringify({ data: [{ embedding: [1,2] }] })); }
      chatCalls++; assert.equal(body.model, 'chat-only'); return new Response(JSON.stringify({ choices: [{ message: { content: '{"text":"ok"}' } }] }));
    };
    const chat = new ChatProvider({ apiBase: 'https://chat.example/v1', apiKey: 'test', model: 'chat-only' }, f.store, true, fetcher);
    const embedding = new EmbeddingProvider({ apiBase: 'https://embed.example/v1', apiKey: 'other', model: 'text-embedding-v4' }, f.store, true, undefined, fetcher);
    const messages = [{ role: 'user' as const, content: 'same question' }];
    await chat.complete(messages, 'development'); await chat.complete(messages, 'development'); assert.equal(chatCalls, 1);
    await chat.complete(messages, 'eval'); await chat.complete(messages, 'pass'); assert.equal(chatCalls, 3);
    await embedding.embed(['text']); await embedding.embed(['text']); assert.equal(embedCalls, 1);
  } finally { f.store.close(); }
});
test('failed extraction can retry the same immutable source without leaving partial knowledge', async () => {
  const f = engineFixture();
  try {
    const doc = parseSource(resolve(f.workspaceRoot, 'raw/doc_global_review_policy.md'));
    const broken = new SourceAdapter(f.store, f.retrieval, { model: 'broken', complete: async () => { throw new Error('network unavailable'); } }, f.config, f.root);
    await assert.rejects(broken.ingest(doc), /network unavailable/);
    assert.equal(f.store.ingested(doc.doc_id, 1), false); assert.equal(f.store.units(['global']).length, 0);
    await f.adapter.ingest(doc); assert.equal(f.store.ingested(doc.doc_id, 1), true);
    assert.ok(f.store.getUnit('ku_global_review_sla_v1'));
  } finally { f.store.close(); }
});
test('metadata probes never read document bodies, and ACL revocation blocks pending model dispatch', async () => {
  const f = engineFixture();
  try {
    await f.adapter.ingest(parseSource(resolve(f.workspaceRoot, 'raw/doc_d12_plan.md')));
    const user = f.store.getUser('user_lisi')!, unit = f.store.getUnit('ku_d12_budget_v1')!;
    const ledger = new TraceLedger(f.store, 'live_guard', 'harness_v1', f.root); ledger.start('budget'); ledger.add('acl.snapshot', { user });
    ledger.add('retrieval.stage1', { query: 'budget', allowed_unit_ids: [unit.unit_id], evidence: [{ unit_id: unit.unit_id, doc_id: unit.source_refs[0]!.doc_id, scope: unit.scope, text: unit.claim_text }], filtered_count: 0 });
    f.store.putUser({ ...user, allowed_projects: [] }); let called = false;
    await assert.rejects(ledger.json({ model: 'spy', complete: async () => { called = true; return '{}'; } }, 'select', { evidence: [unit] }, z.object({}), [unit]), /Desync/); assert.equal(called, false);
    f.store.getDocument = () => { throw new Error('body getter called'); }; f.store.getUnit = () => { throw new Error('unit body getter called'); };
    assert.equal(metadataProbe(f.store, f.store.getUser('user_xiaowang')!, '双12预算', f.aliases, []).length, 1);
  } finally { f.store.close(); }
});

test('formal intake enforces owner RBAC and new source versions retain existing unit snapshots', async () => {
  const f = engineFixture();
  try {
    const document = parseSource(resolve(f.workspaceRoot, 'raw/doc_feed_prd.md'));
    const count = f.store.db.prepare('SELECT total_changes() n').get()!.n;
    await assert.rejects(f.adapter.ingest(document, 'user_xiaowang'), { status: 403 });
    assert.equal(f.store.db.prepare('SELECT total_changes() n').get()!.n, count);
    await f.adapter.ingest(document);
    const before = f.store.getUnit('ku_feed_freq_prd_v1')!;
    await f.adapter.ingest({ ...document, doc_version: 2 });
    assert.deepEqual(f.store.getUnit(before.unit_id), before);
    assert.equal(f.store.getUnit('ku_feed_freq_prd_v2')!.version, 2);
    assert.ok(f.store.getDocument(document.doc_id, 1));
    assert.ok(f.store.getDocument(document.doc_id, 2));
  } finally { f.store.close(); }
});

test('real OpenAI-compatible usage is propagated into the persisted llm.response', async () => {
  const f = engineFixture();
  try {
    const ledger = new TraceLedger(f.store, 'usage', 'harness_v1', f.root);
    ledger.start('usage'); ledger.add('acl.snapshot', { user: f.store.getUser('user_xiaowang')! });
    ledger.add('retrieval.stage1', { query: 'usage', allowed_unit_ids: [], evidence: [], filtered_count: 0 });
    const model = new ChatProvider({ apiBase: 'https://fixture.example/v1', apiKey: 'test', model: 'test' }, undefined, false,
      async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 23, completion_tokens: 7 } })));
    await ledger.json(model, 'test', {}, z.object({ ok: z.boolean() }));
    ledger.end(); ledger.seal();
    const response = ledger.trace.events.find(e => e.type === 'llm.response')!;
    assert.equal(response.data.input_tokens, 23); assert.equal(response.data.output_tokens, 7);
  } finally { f.store.close(); }
});
