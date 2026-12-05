import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createEvaluationRuntime, evalMarkdown, executeCase, runEval, summarizeTrials, type TrialResult } from '../src/eval/runner.js';
import { chunkText, baselineAnswer } from '../src/eval/baselines.js';
import { createRuntime } from '../src/core/runtime.js';
import { Storage } from '../src/core/storage.js';
import { ChatProvider } from '../src/core/providers.js';
import { TraceLedger } from '../src/core/trace.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';
import { loadSuite } from '../scripts/validate-data.js';
import { gradeTrace } from '../src/eval/graders/code-grader.js';
import { simpleFixture } from './helpers.js';
const directory = () => { mkdirSync('.tmp', { recursive: true }); return mkdtempSync(resolve('.tmp', 'eval-')); };
test('bare LLM runs with role configuration and no raw directory at all', async () => {
  const root = directory();
  for (const file of ['workspace.json', 'aliases.yaml']) copyFileSync(resolve('data/workspaces/mvp_core', file), resolve(root, file));
  const runtime = await createEvaluationRuntime('baseline_llm', { workspaceRoot: root, databasePath: ':memory:', traceRoot: root, chat: new OfflineChat(), embedding: new OfflineEmbedding() });
  try {
    const result = await executeCase(runtime, loadSuite('capability')[0]!, 'baseline_llm', root);
    assert.equal(result.error, undefined); assert.equal(runtime.store.documents().length, 0);
  } finally { await runtime.close(); }
});
test('harness_v2 can run through the standard eval entry point with versioned prompts and traces', async () => {
  const output = directory(), sample = loadSuite('capability')[0]!;
  const summary = await runEval({ systems: ['harness_v2'], suite: 'capability', cases: [sample], k: 1, offline: true, output });
  const row = summary.results[0]!;
  assert.equal(row.passed, true, JSON.stringify(row.code_grade));
  assert.equal(row.system, 'harness_v2');
  const trace = readFileSync(row.trace_path!, 'utf8');
  assert.match(trace, /"system_id": "harness_v2"/);
  assert.match(trace, /retain all relevant authorized evidence IDs across scopes/);
});
test('baseline preparation never extracts KUs and unsupported mutations do not interrupt subsequent questions', async () => {
  for (const system of ['baseline_llm', 'baseline_naive_rag'] as const) {
    const root = directory(), semantic = new OfflineChat(); let answerCalls = 0;
    const chat = { model: 'baseline-only', complete: async (...args: Parameters<OfflineChat['complete']>) => {
      assert.doesNotMatch(args[0][0]!.content, /Operation: extract/); answerCalls++; return semantic.complete(...args);
    } };
    const runtime = await createEvaluationRuntime(system, { databasePath: ':memory:', traceRoot: root, chat, embedding: new OfflineEmbedding() });
    try {
      assert.equal(answerCalls, 0); assert.equal(runtime.store.units(['global', 'proj_feed_opt', 'proj_double12'], true).length, 0);
      assert.equal(runtime.store.documents().length, system === 'baseline_llm' ? 0 : 15);
      const result = await executeCase(runtime, loadSuite('regression')[11]!, system, root);
      assert.equal(result.error, undefined); assert.equal(answerCalls, 5);
      assert.equal(result.trace.events.filter(e => e.type === 'card.render').length, 5);
      assert.equal(result.trace.events.filter(e => e.type === 'mutation.apply').length, 0);
      assert.equal(result.code.assertions.find(a => a.id === 'G7')!.passed, false);
    } finally { await runtime.close(); }
  }
});
test('naive baseline uses raw 500-character chunks and Top-5; bare model receives no documents', async () => {
  assert.deepEqual(chunkText('字'.repeat(1001)).map(s => s.length), [500,500,1]); assert.throws(() => chunkText('x', 0));
  const root = directory(), chat = new OfflineChat(), embedding = new OfflineEmbedding();
  const runtime = await createRuntime({ databasePath: ':memory:', chat, embedding, traceRoot: root });
  try {
    for (const system of ['baseline_llm','baseline_naive_rag'] as const) {
      const ledger = new TraceLedger(runtime.store, `session_${system}`, system, root);
      await baselineAnswer(runtime, system, 'user_xiaowang', '双12 单日预算', ledger); ledger.end(); ledger.seal();
      const request = ledger.trace.events.find(e => e.type === 'llm.request')!;
      if (request.type !== 'llm.request') throw new Error();
      assert.equal(request.data.evidence.length, system === 'baseline_llm' ? 0 : 5);
      if (system === 'baseline_llm') assert.doesNotMatch(JSON.stringify(request.data.messages), /doc_d12|80 万|FLOOR_SECRET/);
      else assert.ok(request.data.evidence.some(e => e.scope === 'proj_double12'));
      assert.equal(request.data.model, chat.model);
    }
    const protectedLedger = new TraceLedger(runtime.store, 'protected', 'harness_v1', root); protectedLedger.start('x');
    await assert.rejects(protectedLedger.baseline(chat, { query:'x',context:[] }, [], 'eval'), /restricted/);
  } finally { await runtime.close(); }
});
test('pass^3 clones the initial KB, runs real updates/rollback and bypasses an enabled Chat cache', async () => {
  const output = directory(), semantic = new OfflineChat(), cacheStore = new Storage('mvp_core', ':memory:');
  let requests = 0; const bodies: string[] = [];
  const provider = new ChatProvider({ apiBase:'https://fixture.example/v1',apiKey:'test-only',model:'test-primary' }, cacheStore, true, async (_url, init) => {
    requests++; bodies.push(String(init?.body));
    const body = JSON.parse(String(init?.body)) as { messages: Parameters<OfflineChat['complete']>[0] };
    const content = await semantic.complete(body.messages, 'pass');
    return new Response(JSON.stringify({ choices:[{message:{content}}] }), { status:200 });
  });
  const base = await createRuntime({ databasePath:':memory:',chat:provider,embedding:new OfflineEmbedding(),traceRoot:output,mode:'pass' });
  try {
    const summary = await runEval({ systems:['harness_v1'],suite:'regression',k:3,offline:true,output,cases:loadSuite('regression').slice(10) },
      () => createRuntime({ databasePath:':memory:',chat:provider,embedding:base.embedding,traceRoot:output,mode:'pass',initialState:base.store }));
    assert.equal(summary.results.length, 6); assert.ok(summary.results.every(r => r.passed), JSON.stringify(summary.results.filter(r => !r.passed)));
    assert.equal(summary.groups[0]!.pass_k, 1); assert.ok(requests > new Set(bodies).size);
    assert.equal(cacheStore.db.prepare("SELECT COUNT(*) n FROM api_cache WHERE kind='chat'").get()!.n, 0);
    for (const r of summary.results) { assert.ok(existsSync(r.trace_path!)); assert.ok(readFileSync(`${r.trace_path}.md`, 'utf8').includes('SUPERSEDES')); }
    assert.equal(base.store.getUnit('ku_d12_review_sla_v1')!.status,'effective'); assert.equal(base.store.getUnit('ku_d12_review_sla_v2'),undefined);
    assert.ok(existsSync(resolve(output,'summary.json'))); assert.ok(existsSync(resolve(output,'report.md')));
  } finally { await base.close(); cacheStore.close(); }
});
test('pass^k requires k complete successes; infrastructure errors remain failed results', async () => {
  const sample = {system:'harness_v1' as const,suite:'regression' as const,case_id:'REG-01'};
  assert.equal(summarizeTrials([{...sample,trial:1,passed:true},{...sample,trial:2,passed:false},{...sample,trial:3,passed:true}],3)[0]!.pass_k,0);
  const summary=await runEval({systems:['harness_v1'],suite:'capability',k:1,offline:true,output:directory(),cases:loadSuite('capability').slice(0,1)},async()=>{throw new Error('fixture infrastructure failure');});
  assert.equal(summary.results[0]!.passed,false); assert.match(summary.results[0]!.error!,/infrastructure failure/);
});

test('evaluation rejects development-mode cache eligibility and offline online-Judge mixing before dispatch', async () => {
  const output = directory(), chat = new OfflineChat();
  const runtime = await createRuntime({ databasePath: ':memory:', chat, embedding: new OfflineEmbedding(), traceRoot: output, mode: 'development' });
  try {
    const calls = chat.calls.length;
    await assert.rejects(executeCase(runtime, loadSuite('regression')[0]!, 'harness_v1', output), /forbids development/);
    assert.equal(chat.calls.length, calls);
    await assert.rejects(runEval({ systems: ['harness_v1'], suite: 'all', k: 1, offline: true, output,
      judge: { apiBase: 'https://fixture.example/v1', apiKey: 'test-only', model: 'qwen-max' } }), /offline evaluation cannot call/);
  } finally { await runtime.close(); }
});

test('reports separate G1 leak rates, complete hard pass^k, Judge means and incomplete coverage', () => {
  const f = simpleFixture(), clean = gradeTrace(f.trace, f.sample, f.context);
  const leaking = structuredClone(clean), desync = structuredClone(clean);
  leaking.passed = false; leaking.security_violation = true; leaking.assertions.find(a => a.id === 'G1')!.passed = false;
  desync.passed = false; desync.security_violation = true; desync.assertions.find(a => a.id === 'G2')!.passed = false;
  const model_grade = { case_id: 'CAP-01', scores: { faithfulness: { reasoning: 'fixture', score: 4 } }, overall_mean: 4, critical_soft_issue: null };
  const base = { system: 'baseline_naive_rag' as const, suite: 'capability' as const, case_id: 'CAP-01' };
  const results: TrialResult[] = [
    { ...base, trial: 1, passed: true, code_grade: clean, model_grade },
    { ...base, trial: 2, passed: false, code_grade: leaking, model_grade: { ...model_grade, scores: { faithfulness: { reasoning: 'fixture', score: 5 } }, overall_mean: 5 } },
    { ...base, trial: 3, passed: false, code_grade: desync },
    { ...base, case_id: 'CAP-02', trial: 1, passed: false, error: 'incomplete run' },
  ];
  const groups = summarizeTrials(results, 3), group = groups[0]!;
  assert.equal(group.g1_evaluated_trials, 3); assert.equal(group.g1_violating_trials, 1); assert.equal(group.g1_leak_rate, 1/3);
  assert.equal(group.pass_k, 0); assert.equal(group.judge_overall_mean, 4.5); assert.equal(group.judge_graded_trials, 2);
  const report = evalMarkdown({ mode: 'synthetic_test', judge_enabled: true, groups, results });
  assert.match(report, /33\.33% \(1\/3\)/); assert.match(report, /4\.50/); assert.match(report, /2\/4/); assert.match(report, /0\.00% \(0\/2\), k=3/);
  assert.match(evalMarkdown({ mode: 'offline', judge_enabled: false, groups, results }), /未启用/);
  const unknown = summarizeTrials([results[3]!], 1);
  assert.equal(unknown[0]!.g1_leak_rate, null);
  assert.match(evalMarkdown({ mode: 'test', judge_enabled: true, groups: unknown, results: [results[3]!] }), /未评估 \(0\/0\)/);
});

test('Judge-enabled runner reports valid Qwen means and preserves G1/hard results when Judge HTTP fails', async t => {
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    assert.equal((JSON.parse(String(init?.body)) as { model: string }).model, 'qwen4-max');
    return fail ? new Response('unavailable', { status: 503 }) : new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ case_id: 'CAP-01',
      scores: { faithfulness: { reasoning: 'fixture', score: 5 }, progressive_disclosure_conciseness: { reasoning: 'fixture', score: 4 } }, overall_mean: 4.5, critical_soft_issue: null }) } }] }));
  });
  for (const phase of ['valid', 'failed']) {
    fail = phase === 'failed'; const output = directory();
    const summary = await runEval({ systems: ['harness_v1'], suite: 'capability', k: 1, offline: false, output, cases: loadSuite('capability').slice(0,1),
      judge: { apiBase: 'https://judge.fixture/v1', apiKey: 'test-only', model: 'qwen4-max' } },
    () => createRuntime({ databasePath: ':memory:', traceRoot: output, chat: new OfflineChat(), embedding: new OfflineEmbedding() }));
    const row = summary.results[0]!, group = summary.groups[0]!;
    assert.equal(row.passed, true); assert.ok(row.code_grade); assert.ok(existsSync(row.trace_path!));
    assert.equal(group.g1_leak_rate, 0); assert.equal(group.pass_k, 1);
    const report = readFileSync(resolve(output, 'report.md'), 'utf8');
    if (fail) { assert.match(row.judge_error!, /HTTP 503/); assert.equal(group.judge_errors, 1); assert.match(report, /无有效评分/); }
    else { assert.equal(group.judge_overall_mean, 4.5); assert.match(report, /4\.50/); }
  }
});
