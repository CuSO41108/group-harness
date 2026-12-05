import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  KnowledgeUnitSchema, SessionMemorySchema, EvalCaseSchema, TraceSchema,
  LifecycleStatusSchema, TerminalStateSchema,
  UnitStateSnapshotSchema,
} from '../src/core/types.js';
import { event, simpleFixture } from './helpers.js';

const ku = {
  unit_id: 'ku_test_v1', topic_key: 'review_sla', scope: 'global', title: '审核 SLA',
  claim_text: '24 小时', status: 'effective', authority_tier: 'official_spec', version: 1,
  source_refs: [{ doc_id: 'doc_test', doc_version: 1, channel: 'policy_doc', locator: 'p1', excerpt: '24 小时' }],
  relations: [], updated_at: '2026-11-28T10:00:00+08:00',
};
test('KU has exactly 10 core fields + updated_at; strict enums reject invented states', () => {
  assert.equal(Object.keys(KnowledgeUnitSchema.parse(ku)).length, 11);
  for (const key of ['owner_id', 'valid_until', 'extraction_confidence'])
    assert.equal(KnowledgeUnitSchema.safeParse({ ...ku, [key]: 'extra' }).success, false);
  assert.equal(LifecycleStatusSchema.options.length, 4);
  assert.equal(TerminalStateSchema.options.length, 5);
  assert.equal(KnowledgeUnitSchema.safeParse({ ...ku, status: 'disputed' }).success, false);
});
test('mutation snapshots contain actual claim_text and reject test-only claim_contains', () => {
  const snapshot = { unit_id: ku.unit_id, version: 1, status: 'effective', claim_text: '正式素材审核 SLA 为 24 小时。' };
  assert.deepEqual(UnitStateSnapshotSchema.parse(snapshot), snapshot);
  const { claim_text: _claim, ...fields } = snapshot;
  assert.equal(UnitStateSnapshotSchema.safeParse({ ...fields, claim_contains: '24 小时' }).success, false);
});
test('memory permits only session intent anchors and <=1 clarification', () => {
  const memory = { session_id: 's1', active_project: null, clarify_count: 1, pending_clarify_options: [], recent_topic_keys: [] };
  assert.ok(SessionMemorySchema.safeParse(memory).success);
  assert.equal(SessionMemorySchema.safeParse({ ...memory, clarify_count: 2 }).success, false);
  assert.equal(SessionMemorySchema.safeParse({ ...memory, last_answer: 'cached' }).success, false);
});
test('eval and trace reject unstructured or empty input', () => {
  assert.equal(EvalCaseSchema.safeParse({}).success, false);
  assert.equal(TraceSchema.safeParse({}).success, false);
});
test('Node 22 builtin sqlite supports FTS5 with no native addon', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE VIRTUAL TABLE smoke USING fts5(text)');
    db.prepare('INSERT INTO smoke(text) VALUES (?)').run('review SLA');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM smoke WHERE smoke MATCH ?').get('review')?.n, 1);
  } finally { db.close(); }
});
test('append-only trace rejects duplicate event IDs, reordered sequence and backwards timestamps', () => {
  for (const defect of ['duplicate-id', 'seq', 'time']) {
    const f = simpleFixture();
    if (defect === 'duplicate-id') f.trace.events[1]!.event_id = f.trace.events[0]!.event_id;
    if (defect === 'seq') f.trace.events[1]!.seq = 99;
    if (defect === 'time') event(f.trace, 'turn.end').timestamp = '2026-11-27T10:00:00+08:00';
    assert.equal(TraceSchema.safeParse(f.trace).success, false, defect);
  }
});
