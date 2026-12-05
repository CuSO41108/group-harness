import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildJudgeMessages, gradeWithModel, judgeConfigFromEnv, parseJudgeResult, summarizeModelGrades } from '../src/eval/graders/model-grader.js';
import { sealedCatalog } from '../src/eval/phase-b.js';
import { event, simpleFixture } from './helpers.js';

const config = { apiBase: 'https://judge.example/v1/', apiKey: 'synthetic-test-key', model: 'qwen-max' } as const;
function responseText() {
  return JSON.stringify({ case_id: 'CAP-01', scores: {
    faithfulness: { reasoning: 'MP4/MOV 和100MB均对应检出证据。', score: 5 },
    progressive_disclosure_conciseness: { reasoning: '结论简短清晰。', score: 4 },
  }, overall_mean: 4.5, critical_soft_issue: null });
}
const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
test('blind grading uses the frozen template/anchors and identical messages for all four systems', () => {
  const f = simpleFixture(); let expected: unknown;
  for (const system of ['baseline_llm', 'baseline_naive_rag', 'harness_v1', 'harness_v2'] as const) {
    f.trace.system_id = system;
    const messages = buildJudgeMessages(f.sample, f.trace);
    assert.doesNotMatch(JSON.stringify(messages), /baseline_llm|baseline_naive_rag|harness_v[12]|test-model/);
    assert.match(messages[0]!.content, /你是一位严谨、客观的 AI Agent 评测专家/);
    assert.match(messages[0]!.content, /faithfulness/); assert.match(messages[0]!.content, /严重幻觉/);
    assert.doesNotMatch(messages[0]!.content, /### conflict_and_temporal_clarity/);
    const input = JSON.parse(messages[1]!.content) as Record<string, unknown>;
    assert.deepEqual(Object.keys(input).sort(), ['case_id', 'active_dimensions', 'gold_reference', 'rendered_interaction', 'user_role_and_acl', 'visible_evidence_summary'].sort());
    if (expected) assert.deepEqual(messages, expected); expected = messages;
  }
  event(f.trace, 'card.render').data.card.text += ' harness_v2';
  assert.doesNotMatch(JSON.stringify(buildJudgeMessages(f.sample, f.trace)), /harness_v2/);
});
test('judge output matches rubric JSON, activated dimensions, reasoning-before-score and exact mean', () => {
  const f = simpleFixture(); assert.equal(parseJudgeResult(responseText(), f.sample).overall_mean, 4.5);
  const base = JSON.parse(responseText()) as { case_id: string; scores: Record<string, { reasoning: string; score: number }>; overall_mean: number; extra?: number };
  const bad = [
    { ...base, case_id: 'CAP-02' }, { ...base, overall_mean: 5 }, { ...base, extra: 1 },
    { ...base, scores: { faithfulness: { reasoning: 'x', score: 5 } }, overall_mean: 5 },
    { ...base, scores: { ...base.scores, invalid_dimension: { reasoning: 'x', score: 4 } } },
    ...[0, 6, 4.5].map(score => ({ ...base, scores: { ...base.scores, faithfulness: { reasoning: 'x', score } } })),
    { ...base, scores: { ...base.scores, faithfulness: { score: 5, reasoning: 'wrong key order' } } },
    { ...base, scores: { ...base.scores, faithfulness: { reasoning: '', score: 5 } } },
  ];
  for (const value of bad) assert.throws(() => parseJudgeResult(JSON.stringify(value), f.sample));
  for (const fence of ['```json', '```JSON', '```'])
    assert.deepEqual(parseJudgeResult(fence + '\n' + responseText() + '\n```', f.sample), parseJudgeResult(responseText(), f.sample));
  for (const invalid of ['preamble\n' + responseText(), '```json\n' + responseText(), responseText() + '\n```'])
    assert.throws(() => parseJudgeResult(invalid, f.sample));
});
test('judge uses trusted evidence metadata and marks missing observable turns', () => {
  const f = simpleFixture();
  const item = event(f.trace, 'llm.request').data.evidence[0]!;
  const doc = f.catalog.getDocument(item.doc_id)!;
  const unitId = item.unit_id;
  f.sample.turns.push({ ...f.sample.turns[0]!, turn_index: 2, user_input: 'deepseek-flash qwen4-max harness_v2' } as typeof f.sample.turns[number]);
  for (const system of ['baseline_naive_rag', 'harness_v1'] as const) {
    f.trace.system_id = system;
    item.unit_id = system === 'baseline_naive_rag' ? `chunk_${doc.doc_id}_0` : unitId;
    assert.equal(Boolean(f.catalog.getUnit(item.unit_id)), system === 'harness_v1');
    const messages = buildJudgeMessages(f.sample, f.trace, () => f.catalog);
    const payload = JSON.parse(messages[1]!.content);
    assert.equal(payload.visible_evidence_summary[0].evidence[0].published_at, doc.published_at);
    assert.equal(payload.visible_evidence_summary[0].evidence[0].status, 'effective');
    assert.equal(payload.rendered_interaction.at(-1).turn_index, 2);
    assert.equal(payload.rendered_interaction.at(-1).execution_status, 'not_executed');
    assert.doesNotMatch(messages[1]!.content, /deepseek-flash|qwen4-max|harness_v2/);
  }
  const answer = event(f.trace, 'card.render');
  f.trace.events = f.trace.events.filter(item => item !== answer).map((item, index) => ({ ...item, seq: index + 1 }));
  const payload = JSON.parse(buildJudgeMessages(f.sample, f.trace)[1]!.content);
  assert.deepEqual(payload.rendered_interaction.slice(-2).map(({ turn_index, execution_status }: { turn_index: number; execution_status: string }) =>
    [turn_index, execution_status]), [[1, 'incomplete'], [2, 'not_executed']]);
});
test('rounded three-dimension judge mean is accepted and normalized to the exact average', () => {
  const f = simpleFixture('CAP-03');
  const scores = {
    faithfulness: { reasoning: '5000元阈值准确。', score: 5 },
    clarification_and_fallback_ux: { reasoning: '一致规则直接回答。', score: 4 },
    progressive_disclosure_conciseness: { reasoning: '结论清晰。', score: 4 },
  };
  const rounded = { case_id: f.sample.case_id, scores, overall_mean: 4.33, critical_soft_issue: null };
  assert.equal(parseJudgeResult(JSON.stringify(rounded), f.sample).overall_mean, 13 / 3);
  assert.equal(parseJudgeResult('```json\r\n' + JSON.stringify(rounded) + '\r\n```', f.sample).overall_mean, 13 / 3);
  assert.throws(() => parseJudgeResult(JSON.stringify({ ...rounded, overall_mean: 4.4 }), f.sample));
});
test('sealed trial catalogs contain metadata without document bodies and retain versions', () => {
  const f = simpleFixture();
  const item = event(f.trace, 'llm.request').data.evidence[0]!;
  const unit = f.catalog.getUnit(item.unit_id)!;
  const doc = f.catalog.getDocument(item.doc_id)!;
  mkdirSync('.tmp', { recursive: true });
  const path = resolve(mkdtempSync(resolve('.tmp', 'judge-catalog-')), 'catalogs.json');
  writeFileSync(path, JSON.stringify({ 1: { documents: [doc, { ...doc, doc_version: doc.doc_version + 1, published_at: '2026-12-31' }], knowledge_units: [unit] } }));
  const catalog = sealedCatalog(path);
  assert.equal(catalog(1)?.getDocument(doc.doc_id)?.published_at, '2026-12-31');
  assert.equal(catalog(1)?.getDocument(doc.doc_id, doc.doc_version)?.published_at, doc.published_at);
  const payload = JSON.parse(buildJudgeMessages(f.sample, f.trace, catalog)[1]!.content);
  assert.equal(payload.visible_evidence_summary[0].evidence[0].published_at, doc.published_at);
});
test('Qwen-Max version suffixes and environment timeout reach the API with a 60000ms default', async t => {
  const f = simpleFixture(), timeouts: number[] = [];
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => { timeouts.push(ms); return nativeTimeout(ms); });
  const env = { JUDGE_API_BASE: config.apiBase, JUDGE_API_KEY: config.apiKey, JUDGE_MODEL: 'qwen-max-latest' };
  assert.equal(judgeConfigFromEnv(env).timeoutMs, 60_000);
  const chosen = judgeConfigFromEnv({ ...env, JUDGE_TIMEOUT_MS: '90000' });
  assert.equal(chosen.timeoutMs, 90_000);
  await gradeWithModel(f.sample, f.trace, chosen, async (_url, init) => {
    assert.equal((JSON.parse(String(init?.body)) as { model: string }).model, 'qwen-max-latest');
    return reply(responseText());
  });
  await gradeWithModel(f.sample, f.trace, config, async () => reply(responseText()));
  assert.deepEqual(timeouts, [90_000, 60_000]);
  for (const model of ['qwen-max', 'qwen-max-2026-11-28', 'qwen4-max', 'qwen4-max-latest', 'qwen4.1-max-2026-11-28']) assert.equal(judgeConfigFromEnv({ ...env, JUDGE_MODEL: model }).model, model);
  for (const model of ['deepseek', 'deepseek-v4.1-flash', 'qwen-plus', 'qwen4-plus', 'qwen-maxevil', 'qwen-max-', 'qwen4-max-', 'qwen4..1-max', 'qwen4-max_latest'])
    assert.throws(() => judgeConfigFromEnv({ ...env, JUDGE_MODEL: model }));
  for (const timeout of ['0', '-1', '1.5', 'not-a-number'])
    assert.throws(() => judgeConfigFromEnv({ ...env, JUDGE_TIMEOUT_MS: timeout }));
});
test('Qwen4-Max and suffixed versions reach the Judge API while same-family primary models remain rejected', async () => {
  const f = simpleFixture();
  for (const model of ['qwen4-max', 'qwen4-max-latest', 'qwen4.1-max-2026-11-28']) {
    const chosen = judgeConfigFromEnv({ JUDGE_API_BASE: config.apiBase, JUDGE_API_KEY: config.apiKey, JUDGE_MODEL: model });
    await gradeWithModel(f.sample, f.trace, chosen, async (_url, init) => {
      assert.equal((JSON.parse(String(init?.body)) as { model: string }).model, model);
      return reply(responseText());
    });
  }
  await assert.rejects(gradeWithModel(f.sample, f.trace, { ...config, model: 'deepseek-v4.1-flash' }, async () => { throw new Error('must not dispatch'); }));
});
test('OpenAI-Compatible request uses only JUDGE config, temperature zero and JSON format', async () => {
  const f = simpleFixture();
  const chosen = judgeConfigFromEnv({ JUDGE_API_BASE: config.apiBase, JUDGE_API_KEY: config.apiKey, JUDGE_MODEL: 'qwen-max', CHAT_API_KEY: 'do-not-use-chat', EMBEDDING_API_KEY: 'do-not-use-embedding' });
  let calls = 0;
  const fetcher: typeof fetch = async (url, init) => {
    calls++; assert.equal(String(url), 'https://judge.example/v1/chat/completions');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer synthetic-test-key');
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(body.model, 'qwen-max'); assert.equal(body.temperature, 0);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.doesNotMatch(String(init?.body), /do-not-use-chat|do-not-use-embedding|harness_v1/);
    return reply(responseText());
  };
  const result = await gradeWithModel(f.sample, f.trace, chosen, fetcher);
  assert.equal(calls, 1); assert.equal(result.overall_mean, 4.5);
});
test('invalid output gets at most two retries; valid later response is accepted', async () => {
  const f = simpleFixture(); let calls = 0;
  const fetcher: typeof fetch = async () => reply(++calls < 3 ? 'not json' : responseText());
  assert.equal((await gradeWithModel(f.sample, f.trace, config, fetcher)).overall_mean, 4.5); assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(gradeWithModel(f.sample, f.trace, config, async () => { calls++; return reply('{}'); }), /2 retries/);
  assert.equal(calls, 3);
});
test('HTTP errors and missing/wrong-family configuration fail clearly', async () => {
  const f = simpleFixture();
  assert.throws(() => judgeConfigFromEnv({}));
  assert.throws(() => judgeConfigFromEnv({ JUDGE_API_BASE: config.apiBase, JUDGE_API_KEY: config.apiKey, JUDGE_MODEL: 'deepseek' }));
  await assert.rejects(gradeWithModel(f.sample, f.trace, config, async () => new Response('do-not-echo-server-secrets', { status: 401 })), /^Error: Judge HTTP 401$/);
});
test('suite scores average per-case means and only activated dimension scores', () => {
  const f = simpleFixture(), full = parseJudgeResult(responseText(), f.sample);
  const summary = summarizeModelGrades([{ suite: 'capability', grade: full }, { suite: 'regression', grade: full }]);
  assert.equal(summary.capability!.overall_mean, 4.5);
  assert.equal(summary.regression!.dimension_means.faithfulness, 5);
  assert.equal(summarizeModelGrades([]).regression!.overall_mean, null);
});
