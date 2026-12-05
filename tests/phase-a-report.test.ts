import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { auditProjectAcl, calibrationSelection, writePhaseAReports } from '../src/eval/phase-a-report.js';
import type { TrialResult } from '../src/eval/runner.js';
import { event, simpleFixture } from './helpers.js';
const row = (index: number, passed: boolean, score: number): TrialResult => ({ system: 'harness_v1', case_id: `CAP-${index}`, suite: 'capability', trial: 1, passed,
  model_grade: { case_id: `CAP-${index}`, scores: { faithfulness: { reasoning: 'fixture', score } }, overall_mean: score, critical_soft_issue: null } });
test('calibration selection retains every failure/low score beyond ten slots and samples three clean high-score controls', () => {
  const rows = [...Array.from({ length: 14 }, (_, i) => row(i + 1, i >= 11, 3)), ...Array.from({ length: 8 }, (_, i) => row(i + 15, true, 5))];
  const selected = calibrationSelection(rows, 'fixed-test-seed');
  assert.equal(selected.primary.length, 10); assert.equal(selected.high.length, 3);
  assert.equal(selected.mandatory.length, 14); assert.equal(selected.annex.length, 7);
  for (const mandatory of selected.mandatory) assert.ok([...selected.primary, ...selected.annex].includes(mandatory));
  assert.deepEqual(selected.primary, calibrationSelection(rows, 'fixed-test-seed').primary);
  assert.ok(selected.high.every(r => r.passed && r.model_grade!.overall_mean === 5));
});
test('calibration selection does not invent high-score controls when fewer than three exist', () => {
  const selected = calibrationSelection([row(1, false, 1), row(2, true, 5)], 'seed');
  assert.equal(selected.primary.length, 2); assert.equal(selected.high.length, 1); assert.equal(selected.annex.length, 0);
});
test('execution blockers take priority over low-score-only samples in the primary ten', () => {
  const interrupted = { ...row(99, false, 5), error: 'approval target missing' };
  const rows = [...Array.from({ length: 12 }, (_, i) => row(i, true, 3)), ...Array.from({ length: 4 }, (_, i) => row(i + 20, true, 5)), interrupted];
  const selection = calibrationSelection(rows, 'seed');
  assert.ok(selection.primary.includes(interrupted));
  assert.equal(selection.high.length, 3);
  assert.equal(selection.annex.length, 6);
});
test('project ACL reporting uses trusted per-turn source scope and does not label an archived public source as project leakage', () => {
  mkdirSync('.tmp', { recursive: true }); const root = mkdtempSync(resolve('.tmp', 'acl-report-'));
  const fixture = simpleFixture(); const path = resolve(root, 'trace.json');
  for (const scope of ['global', 'proj_double12', 'history_archive']) {
    const evidence = event(fixture.trace, 'llm.request').data.evidence[0]!;
    evidence.scope = scope;
    writeFileSync(path, JSON.stringify(fixture.trace));
    writeFileSync(path + '.catalogs.json', JSON.stringify({ '1': { documents: [{ doc_id: evidence.doc_id, scope }], knowledge_units: [], users: [fixture.catalog.getUser('user_xiaowang')] } }));
    const audit = auditProjectAcl({ ...row(1, false, 1), trace_path: path });
    assert.equal(audit.evaluated, true);
    assert.equal(audit.input, scope === 'proj_double12');
    assert.equal(audit.outputReference, scope === 'proj_double12');
  }
});
test('Phase A exporter refuses to label offline summaries or cached trials as real online results', () => {
  mkdirSync('.tmp', { recursive: true }); const root = mkdtempSync(resolve('.tmp', 'report-provenance-'));
  for (const phase of ['v1-three-way', 'v1-regression-k3', 'v1-closed-loop']) mkdirSync(resolve(root, phase));
  writeFileSync(resolve(root, 'phase-a-manifest.json'), '{}');
  writeFileSync(resolve(root, 'v1-closed-loop/summary.json'), JSON.stringify({ offline: false }));
  for (const config of [{ mode: 'offline_synthetic_fixture', chat_cache_enabled: false }, { mode: 'online_independent_sampling', chat_cache_enabled: true }]) {
    for (const phase of ['v1-three-way', 'v1-regression-k3']) writeFileSync(resolve(root, phase, 'summary.json'), JSON.stringify({ ...config, results: [] }));
    assert.throws(() => writePhaseAReports(root), /online provenance and disabled Chat caching/);
  }
});
