import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Storage, loadWorkspace, parseSource } from '../src/core/storage.js';
import { Retrieval } from '../src/core/retrieval.js';
import { SourceAdapter } from '../src/core/ingestion.js';
import { TraceLedger } from '../src/core/trace.js';
import { sourceExcerpt } from '../src/core/text.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';
import type { ChatModel } from '../src/core/providers.js';

function fixture() {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(resolve('.tmp', 'model-transport-'));
  const { config, aliases } = loadWorkspace(resolve('data/workspaces/mvp_core'));
  const store = new Storage('mvp_core', ':memory:'); store.seed(config);
  const retrieval = new Retrieval(store, aliases, new OfflineEmbedding());
  const ledger = (system: 'harness_v1' | 'baseline_llm' = 'harness_v1') => {
    const result = new TraceLedger(store, 'transport', system, root);
    result.start('transport'); result.add('acl.snapshot', { user: store.getUser('user_xiaowang')! });
    result.add('retrieval.stage1', { query: 'transport', allowed_unit_ids: [], evidence: [], filtered_count: 0 });
    return result;
  };
  return { root, config, store, retrieval, ledger };
}

test('Harness and baselines strip fences and retry syntax/Zod failures with every attempt persisted before dispatch', async () => {
  const f = fixture();
  try {
    for (const mode of ['harness_v1', 'baseline_llm'] as const) {
      const ledger = f.ledger(mode); let calls = 0;
      const replies = ['not JSON', '{"text":42}', '```JSON\r\n{"text":"ok"}\r\n```'];
      const model: ChatModel = { model: 'transport-spy', complete: async () => {
        calls++;
        const file = JSON.parse(readFileSync(ledger.path, 'utf8')) as { events: { type: string }[] };
        assert.equal(file.events.filter(e => e.type === 'llm.request').length, calls);
        assert.equal(f.store.db.prepare("SELECT COUNT(*) n FROM trace_events WHERE trace_id=? AND json_extract(data,'$.type')='llm.request'").get(ledger.trace.trace_id)!.n, calls);
        return replies[calls - 1]!;
      } };
      const answer = mode === 'harness_v1'
        ? (await ledger.json(model, 'test', {}, z.object({ text: z.string() }))).text
        : await ledger.baseline(model, { query: 'transport', context: [] }, [], 'eval');
      assert.equal(answer, 'ok'); assert.equal(calls, 3);
      ledger.end(); ledger.seal();
      const requests = ledger.trace.events.filter(e => e.type === 'llm.request');
      assert.equal(new Set(requests.map(e => e.data.request_id)).size, 3);
      assert.deepEqual(requests.map(e => e.data.parameters.attempt), [1,2,3]);
      assert.equal(ledger.trace.events.filter(e => e.type === 'llm.response').length, 3);
    }
  } finally { f.store.close(); }
});

test('JSON output retries stop at two and never swallow transport failures', async () => {
  const f = fixture();
  try {
    for (const mode of ['harness_v1', 'baseline_llm'] as const) {
      const ledger = f.ledger(mode); let calls = 0;
      const model: ChatModel = { model: 'invalid', complete: async () => { calls++; return '{}'; } };
      await assert.rejects(mode === 'harness_v1'
        ? ledger.json(model, 'test', {}, z.object({ text: z.string() }))
        : ledger.baseline(model, { query: 'test', context: [] }, [], 'eval'), /3 attempts \(2 retries\)/);
      assert.equal(calls, 3); ledger.end(); ledger.seal();
    }
    let calls = 0;
    const ledger = f.ledger();
    await assert.rejects(ledger.json({ model: 'transport-error', complete: async () => { calls++; throw new Error('HTTP 401'); } }, 'test', {}, z.object({})), /HTTP 401/);
    assert.equal(calls, 1); ledger.end(); ledger.seal();
  } finally { f.store.close(); }
});

test('ACL Desync Guard rechecks live access before every retry and blocks a revoked second attempt', async () => {
  const f = fixture();
  try {
    const adapter = new SourceAdapter(f.store, f.retrieval, new OfflineChat(), f.config, f.root);
    const unit = (await adapter.ingest(parseSource(resolve('data/workspaces/mvp_core/raw/doc_feed_prd.md')))).units[0]!;
    const ledger = f.ledger();
    ledger.add('retrieval.stage1', { query: 'review', allowed_unit_ids: [unit.unit_id], evidence: [], filtered_count: 0 });
    let calls = 0;
    const model: ChatModel = { model: 'revoking', complete: async () => {
      calls++; const user = f.store.getUser('user_xiaowang')!; f.store.putUser({ ...user, allowed_projects: [] });
      return 'not JSON';
    } };
    await assert.rejects(ledger.json(model, 'test', { evidence: [unit] }, z.object({ text: z.string() }), [unit]), /ACL Desync Guard/);
    assert.equal(calls, 1); assert.equal(ledger.trace.events.filter(e => e.type === 'llm.request').length, 1);
    assert.equal(ledger.trace.events.filter(e => e.type === 'acl.desync_error').length, 1);
    ledger.end(); ledger.seal();
  } finally { f.store.close(); }
});

test('source excerpts tolerate formatting while retaining raw spans and preserving numeric/operator distinctions', () => {
  const source = '说明：次日留存跌幅 ＞ ０．３％（仅周末）。 后续条款';
  assert.equal(sourceExcerpt(source, '次日留存跌幅>0.3%(仅周末).'), '次日留存跌幅 ＞ ０．３％（仅周末）。');
  for (const text of ['次日留存跌幅>0.5%(仅周末).', '次日留存跌幅>=0.3%(仅周末).', '次日留存跌幅>03%(仅周末).', ' ']) assert.equal(sourceExcerpt(source, text), undefined);
  assert.equal(sourceExcerpt('使用“核心素材”，先核对。', '使用"核心素材",先核对.'), '使用“核心素材”，先核对。');
});

test('ingestion retries malformed extraction and supplies declared non-alias topic names without answer values', async () => {
  const f = fixture();
  try {
    const doc = { ...parseSource(resolve('data/workspaces/mvp_core/raw/doc_feed_faq_launch.md')), content: '次日留存跌幅 ＞ ０．３％ 自动熔断。' };
    let calls = 0;
    const model: ChatModel = { model: 'extractor', complete: async messages => {
      calls++;
      const payload = JSON.parse(messages[1]!.content) as { canonical_topic_keys: string[] };
      assert.deepEqual(payload.canonical_topic_keys, ['feed_launch', 'feed_rollback_threshold']);
      assert.match(messages[0]!.content, /canonical_topic_keys/);
      if (calls === 1) return 'not JSON';
      if (calls === 2) return '{"rules":[{}]}';
      return '```json\n' + JSON.stringify({ rules: [{ topic_key: 'feed_rollback_threshold', title: '信息流灰度熔断阈值', claim_text: '次日留存跌幅 > 0.3% 自动熔断', locator: 'p1', excerpt: '次日留存跌幅>0.3%自动熔断.', links: [] }] }) + '\n```';
    } };
    const result = await new SourceAdapter(f.store, f.retrieval, model, f.config, f.root).ingest(doc);
    assert.equal(calls, 3); assert.equal(result.units[0]!.unit_id, 'ku_feed_rollback_v1');
    assert.equal(result.units[0]!.source_refs[0]!.excerpt, doc.content);
    assert.equal(f.store.getDocument(doc.doc_id, 1)!.content, doc.content);
    assert.equal(result.ledger.trace.events.filter(e => e.type === 'llm.request').length, 3);
  } finally { f.store.close(); }
});

test('normalization cannot admit fabricated extraction values and exhausted retries leave zero units', async () => {
  const f = fixture();
  try {
    const doc = { ...parseSource(resolve('data/workspaces/mvp_core/raw/doc_feed_faq_launch.md')), content: '次日留存跌幅 > 0.3% 自动熔断。' };
    let calls = 0;
    const model: ChatModel = { model: 'fabricated', complete: async () => {
      calls++; return JSON.stringify({ rules: [{ topic_key: 'feed_rollback_threshold', title: '熔断', claim_text: '0.5%', locator: 'p1', excerpt: '次日留存跌幅 > 0.5% 自动熔断。', links: [] }] });
    } };
    await assert.rejects(new SourceAdapter(f.store, f.retrieval, model, f.config, f.root).ingest(doc), /2 retries/);
    assert.equal(calls, 3); assert.equal(f.store.units(['proj_feed_opt']).length, 0); assert.equal(f.store.ingested(doc.doc_id, 1), false);
  } finally { f.store.close(); }
});
