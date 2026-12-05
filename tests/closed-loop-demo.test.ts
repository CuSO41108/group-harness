import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runClosedLoopDemo } from '../src/eval/closed-loop-demo.js';
import { TraceSchema } from '../src/core/types.js';

test('blueprint six-step script runs continuously in one database with successful async regressions and identical dual traces', async () => {
  mkdirSync('.tmp', { recursive: true });
  const output = mkdtempSync(resolve('.tmp', 'six-step-'));
  const result = await runClosedLoopDemo(output);
  assert.ok(result.grade.passed); assert.equal(result.grade.assertions.length, 7);
  assert.match(readFileSync(result.report, 'utf8'), /六步|SUPERSEDES/);
  const db = new DatabaseSync(result.database);
  try {
    const jobs = db.prepare('SELECT status,data FROM regression_jobs').all();
    assert.equal(jobs.length, 2); assert.ok(jobs.every(job => job.status === 'passed'), JSON.stringify(jobs));
    const rows = db.prepare('SELECT trace_id,data,sealed FROM traces').all();
    assert.ok(rows.length >= 20);
    for (const row of rows) {
      assert.equal(row.sealed, 1);
      const file = TraceSchema.parse(JSON.parse(readFileSync(resolve(dirname(result.trace), `${row.trace_id}.json`), 'utf8')));
      assert.deepEqual(file, JSON.parse(String(row.data)));
      const events = db.prepare('SELECT data FROM trace_events WHERE trace_id=? ORDER BY seq').all(row.trace_id!);
      assert.deepEqual(events.map(e => JSON.parse(String(e.data))), file.events);
    }
    const units = db.prepare('SELECT unit_id,status,data FROM knowledge_units WHERE unit_id IN (?,?)').all('ku_d12_review_sla_v1', 'ku_d12_review_sla_v2');
    assert.equal(units.find(u => u.unit_id === 'ku_d12_review_sla_v1')!.status, 'effective');
    assert.equal(units.find(u => u.unit_id === 'ku_d12_review_sla_v2')!.status, 'superseded');
    assert.equal(db.prepare('SELECT json_extract(data,\'$.status\') status FROM proposals WHERE proposal_id=?').get('proposal_feed_frequency')!.status, 'pending');
  } finally { db.close(); }
});
