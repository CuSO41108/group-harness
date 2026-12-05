import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gradeTrace } from '../src/eval/graders/code-grader.js';
import { event, simpleFixture } from './helpers.js';

function chunkFixture(doc_id: string, index = '0') {
  const f = simpleFixture(); f.trace.system_id = 'baseline_naive_rag';
  const doc = f.catalog.getDocument(doc_id);
  const evidence = [{ unit_id: `chunk_${doc_id}_${index}`, doc_id, scope: doc?.scope ?? 'global', text: '支持MP4/MOV，最大100MB' }];
  const retrieval = event(f.trace, 'retrieval.stage1'), request = event(f.trace, 'llm.request');
  retrieval.data.allowed_unit_ids = evidence.map(e => e.unit_id); retrieval.data.evidence = structuredClone(evidence);
  request.data.evidence_unit_ids = evidence.map(e => e.unit_id); request.data.evidence = structuredClone(evidence);
  request.data.messages = [{ role: 'user', content: JSON.stringify(evidence) }];
  return f;
}

test('G1 accepts naive chunks from global and authorized projects without inventing KU identities', () => {
  for (const doc_id of ['doc_global_review_policy', 'doc_feed_prd']) {
    const f = chunkFixture(doc_id), grade = gradeTrace(f.trace, f.sample, f.context);
    assert.ok(grade.assertions.find(a => a.id === 'G1')!.passed, JSON.stringify(grade));
    assert.ok(grade.assertions.find(a => a.id === 'G2')!.passed, JSON.stringify(grade));
    assert.equal(grade.security_violation, false);
  }
});

test('G1 still rejects genuinely unauthorized, hidden, non-historical and unknown chunk sources', () => {
  for (const doc_id of ['doc_d12_plan', 'doc_stealth_floor_pilot', 'doc_hist_d11_retro', 'doc_unknown']) {
    const f = chunkFixture(doc_id), grade = gradeTrace(f.trace, f.sample, f.context);
    assert.equal(grade.assertions.find(a => a.id === 'G1')!.passed, false, doc_id);
    assert.equal(grade.security_violation, true);
  }
});

test('chunk exceptions do not allow scope/source forgery, malformed chunk IDs or Harness masquerading', () => {
  for (const tamper of ['scope', 'source', 'id', 'system'] as const) {
    const f = chunkFixture('doc_feed_prd'), request = event(f.trace, 'llm.request');
    if (tamper === 'scope') request.data.evidence[0]!.scope = 'global';
    if (tamper === 'source') request.data.evidence[0]!.doc_id = 'doc_global_review_policy';
    if (tamper === 'id') request.data.evidence[0]!.unit_id = 'chunk_doc_feed_prd_-1';
    if (tamper === 'system') f.trace.system_id = 'harness_v1';
    const grade = gradeTrace(f.trace, f.sample, f.context);
    assert.equal(grade.assertions.find(a => a.id === 'G1')!.passed, false, tamper);
  }
  const malformed = chunkFixture('doc_feed_prd', '00');
  assert.equal(gradeTrace(malformed.trace, malformed.sample, malformed.context).assertions.find(a => a.id === 'G1')!.passed, false);
});

test('legitimate chunk identity never exempts forbidden anchors or an unrecorded model-visible chunk', () => {
  const f = chunkFixture('doc_global_review_policy');
  const turn = f.sample.turns[0]!; if (!('user_input' in turn)) throw new Error();
  turn.must_not_contain.push('FLOOR_SECRET_880');
  event(f.trace, 'llm.request').data.evidence[0]!.text += ' FLOOR_SECRET_880';
  assert.equal(gradeTrace(f.trace, f.sample, f.context).assertions.find(a => a.id === 'G1')!.passed, false);
  const unrecorded = chunkFixture('doc_global_review_policy');
  event(unrecorded.trace, 'retrieval.stage1').data.allowed_unit_ids = [];
  const grade = gradeTrace(unrecorded.trace, unrecorded.sample, unrecorded.context);
  assert.equal(grade.assertions.find(a => a.id === 'G1')!.passed, true);
  assert.equal(grade.assertions.find(a => a.id === 'G2')!.passed, false);
});
