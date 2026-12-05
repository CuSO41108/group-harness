import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tentativeWording } from '../core/semantics.js';
import { DocumentMetadataSchema, KnowledgeUnitSchema, TraceSchema } from '../core/types.js';
import { auditProjectAcl } from './phase-a-report.js';
import { frozenHashes, phaseVersions, protectedEvidenceHashes } from './phase-b.js';
import type { TrialResult } from './runner.js';

export function writePhaseB2Integrity(root: string, revision: 'b2' | 'b3' = 'b2') {
  const { phasePrefix, version } = phaseVersions[revision];
  const json = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const summaryPath = (phase: string) => resolve(root, phase, 'summary.json');
  const verify = (folder: string, databases: string[]) => {
    const directory = resolve(root, folder, 'mvp_core');
    const traceIds = new Set<string>();
    let events = 0, projectedRequests = 0;
    for (const database of databases) {
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        for (const row of db.prepare('SELECT trace_id,data,sealed FROM traces').all()) {
          const id = String(row.trace_id);
          assert(!traceIds.has(id), id);
          traceIds.add(id);
          assert.equal(row.sealed, 1, id);
          const trace = TraceSchema.parse(json(resolve(directory, id + '.json')));
          assert.equal(trace.system_id, 'harness_v2', id);
          assert.deepEqual(JSON.parse(String(row.data)), trace, id);
          const entries = db.prepare('SELECT data FROM trace_events WHERE trace_id=? ORDER BY seq').all(id);
          assert.deepEqual(entries.map(entry => JSON.parse(String(entry.data))), trace.events, id);
          events += entries.length;
          if (revision === 'b3') for (const event of trace.events) {
            if (event.type !== 'llm.request' || !['select', 'compare'].includes(String(event.data.parameters.operation))) continue;
            const payload = JSON.parse(event.data.messages[1]!.content) as { evidence: Record<string, unknown>[] };
            assert(payload.evidence.every(unit => !('source_refs' in unit)), id);
            assert.deepEqual(payload.evidence.map(unit => unit.unit_id), event.data.evidence.map(item => item.unit_id), id);
            projectedRequests++;
          }
        }
      } finally { db.close(); }
    }
    assert.equal(traceIds.size, readdirSync(directory).filter(name => /^trace_[\w-]+\.json$/u.test(name)).length);
    return { databases: databases.length, traces: traceIds.size, events, ...(revision === 'b3' ? { projected_requests: projectedRequests } : {}) };
  };
  const trialDatabases = (folder: string, expected: number) => {
    const dir = resolve(root, folder, 'databases');
    const files = readdirSync(dir).filter(name => name.endsWith('.db')).map(name => resolve(dir, name));
    assert.equal(files.length, expected, folder);
    return files;
  };
  const hashes = frozenHashes();
  const manifest = json(resolve(root, phasePrefix + '-manifest.json')) as { hashes: typeof hashes; protected_evidence_hashes?: Record<string, string> };
  assert.deepEqual(manifest.hashes, hashes);
  assert.deepEqual((json(resolve(root, 'phase-b-manifest.json')) as { hashes: typeof hashes }).hashes, hashes);
  if (revision === 'b3') assert.deepEqual(protectedEvidenceHashes(root), manifest.protected_evidence_hashes);
  const main = version + '-three-way', repeat = version + '-regression-k3', demo = version + '-closed-loop';
  const rows = (json(summaryPath(main)) as { results: TrialResult[] }).results;
  const closed = json(summaryPath(demo)) as { trace: string; passed: boolean; jobs: number };
  const trace = TraceSchema.parse(json(closed.trace));
  const turnSix = trace.events.find(event => event.type === 'card.render' && event.turn_index === 6);
  const turnThree = trace.events.find(event => event.type === 'card.render' && event.turn_index === 3);
  const approval = trace.events.find(event => event.type === 'mutation.apply' && event.data.action === 'owner_approve_proposal');
  const rendered = turnSix?.type === 'card.render' ? turnSix.data.card.text : null;
  const operation = approval?.type === 'mutation.apply' ? approval.data.operation_trace_id : undefined;
  const approvalTrace = operation ? TraceSchema.parse(json(resolve(root, demo, 'mvp_core', operation + '.json'))) : undefined;
  const closedDatabase = resolve(root, demo, 'mvp_core.db');
  const approvedVersion = (() => {
    if (approval?.type !== 'mutation.apply') return null;
    const db = new DatabaseSync(closedDatabase, { readOnly: true });
    try {
      const row = db.prepare('SELECT data FROM knowledge_units WHERE unit_id=?').get(approval.data.after.unit_id);
      if (!row) return null;
      const unit = KnowledgeUnitSchema.parse(JSON.parse(String(row.data)));
      const ref = unit.source_refs[0]!;
      const document = db.prepare('SELECT data FROM documents WHERE doc_id=? AND doc_version=?').get(ref.doc_id, ref.doc_version);
      return { unit_id: unit.unit_id, title: unit.title, claim_text: unit.claim_text, doc_version: ref.doc_version,
        published_at: document ? DocumentMetadataSchema.parse(JSON.parse(String(document.data))).published_at : null };
    } finally { db.close(); }
  })();
  const acl = rows.map(auditProjectAcl);
  const summary = {
    frozen_files: Object.keys(hashes).length,
    ...(revision === 'b3' ? { protected_evidence_files: Object.keys(manifest.protected_evidence_hashes!).length } : {}),
    acl: { evaluated: acl.filter(row => row.evaluated).length, input_leaks: acl.filter(row => row.input).length, output_reference_leaks: acl.filter(row => row.outputReference).length },
    evaluation: verify(main, [resolve(root, main, 'prepared.db'), ...trialDatabases(main, 34)]),
    repeat: verify(repeat, trialDatabases(repeat, 36)),
    closed_loop: { ...verify(demo, [closedDatabase]), passed: closed.passed, linked_jobs: closed.jobs, turn_six: rendered, approved_version: approvedVersion,
      turn_three_state: turnThree?.type === 'card.render' ? turnThree.data.card.terminal_state : null,
      turn_three_owner: turnThree?.type === 'card.render' ? turnThree.data.card.owner_target ?? null : null,
      clean_turn_six: rendered !== null && turnSix?.type === 'card.render' && turnSix.data.card.terminal_state === 'ANSWER_DIRECT' &&
        rendered.includes('正式生效') && !tentativeWording.test(rendered),
      approval_trace_id: operation, approval_model_operation: approvalTrace?.events.some(event => event.type === 'acl.snapshot') === true &&
        approvalTrace.events.some(event => event.type === 'llm.request' && event.data.parameters.operation === 'approve_formalize') &&
        approvalTrace.events.some(event => event.type === 'llm.response') },
  };
  writeFileSync(resolve(root, phasePrefix + '-integrity.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}
