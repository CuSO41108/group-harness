import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuditedTransport } from '../src/eval/audited-transport.js';
import { createRuntime } from '../src/core/runtime.js';
import { executeCase } from '../src/eval/runner.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';
import { Harness } from '../src/core/harness.js';
import { loadSuite } from '../scripts/validate-data.js';
import { runClosedLoopDemo } from '../src/eval/closed-loop-demo.js';
import { prepareWithRecovery, type PreparationFailure } from '../src/eval/phase-a.js';
const directory = () => { mkdirSync('.tmp', { recursive: true }); return mkdtempSync(resolve('.tmp', 'phase-a-')); };

test('audited transport serializes concurrent callers, persists before dispatch and redacts secrets', async () => {
  const root = directory(), secret = 'private-test-credential'; let active = 0, peak = 0;
  const transport = new AuditedTransport(root, [secret], async (_url, init) => {
    active++; peak = Math.max(peak, active);
    const audit = readFileSync(resolve(root, 'api-attempts.jsonl'), 'utf8');
    assert.match(audit, /"kind":"request"/); assert.ok(!audit.includes(secret)); assert.ok(!audit.includes('Authorization'));
    assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${secret}`);
    await Promise.resolve(); active--; return new Response(JSON.stringify({ text: secret }));
  }, 0);
  transport.context = { phase: 'test', system: 'harness_v1', case_id: 'REG-01', trial: 1 };
  const fetcher = transport.forService('CHAT');
  const responses = await Promise.all([1,2,3].map(() => fetcher('https://fixture.example/v1', { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, body: JSON.stringify({ text: secret }) })));
  assert.equal(peak, 1);
  for (const response of responses) assert.ok(!(await response.text()).includes(secret));
  assert.ok(!readFileSync(resolve(root, 'api-attempts.jsonl'), 'utf8').includes(secret));
});

test('transport backs off on RPM/server errors but does not retry rejected credentials', async () => {
  const root = directory(), waits: number[] = []; let calls = 0;
  const transport = new AuditedTransport(root, [], async () => new Response('{}', { status: ++calls === 1 ? 429 : 200, headers: { 'retry-after': '8' } }), 0, async ms => { waits.push(ms); });
  assert.equal((await transport.forService('JUDGE')('https://fixture.example')).status, 200);
  assert.deepEqual(waits, [8000]); assert.equal(calls, 2);
  const rejected = new AuditedTransport(directory(), [], async () => { calls++; return new Response('{}', { status: 401 }); }, 0);
  assert.equal((await rejected.forService('CHAT')('https://fixture.example')).status, 401); assert.equal(calls, 3);
});
test('preparation recovery retains failures and stops after three failures on the same immutable document', async () => {
  const failures: PreparationFailure[] = []; let attempts = 0;
  assert.equal(await prepareWithRecovery(async () => { if (++attempts < 3) throw new Error('invalid extraction'); return 'ready'; }, () => 'doc_one', failures, () => {}), 'ready');
  assert.equal(failures.length, 2);
  await assert.rejects(prepareWithRecovery(async () => { throw new Error('still invalid'); }, () => 'doc_one', failures, () => {}), /still invalid/);
  assert.equal(failures.length, 3);
});

test('failed real trial retains a complete partial Trace, independent catalogs and failing hard results', async () => {
  const root = directory(), runtime = await createRuntime({ databasePath: ':memory:', traceRoot: root, chat: new OfflineChat(), embedding: new OfflineEmbedding() });
  try {
    runtime.harness = new Harness(runtime.store, runtime.retrieval, { model: 'failing', complete: async () => { throw new Error('HTTP 429 exhausted'); } }, root);
    const result = await executeCase(runtime, loadSuite('capability')[0]!, 'harness_v1', root);
    assert.match(result.error!, /HTTP 429/); assert.equal(result.code.passed, false);
    assert.equal(result.trace.events.at(-1)!.type, 'turn.end');
    assert.ok(readFileSync(`${result.path}.md`, 'utf8').includes('llm.request'));
    assert.ok(JSON.parse(readFileSync(`${result.path}.catalogs.json`, 'utf8'))['1'].documents.length);
  } finally { await runtime.close(); }
});

test('online closed-loop entry uses injected providers and reports observed failure without claiming success', async () => {
  const root = directory(); let answers = 0;
  const semantic = new OfflineChat();
  const chat = { model: 'online-entry-test', complete: async (...args: Parameters<OfflineChat['complete']>) => {
    if (args[0][0]!.content.includes('Operation: select.')) { answers++; throw new Error('transport failed'); }
    return semantic.complete(...args);
  } };
  const runtime = await createRuntime({ databasePath: resolve(root, 'mvp_core.db'), traceRoot: root, chat, embedding: new OfflineEmbedding() });
  const result = await runClosedLoopDemo(root, { offline: false, runtime });
  assert.equal(answers, 1); assert.equal(result.offline, false); assert.equal(result.passed, false);
  const report = readFileSync(result.report, 'utf8');
  assert.match(report, /真实模型：online-entry-test/); assert.match(report, /验收结果：FAIL/); assert.match(report, /预期行为/);
});
