import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as yaml } from 'yaml';
import { AliasRegistrySchema, ChatDocumentSchema, DocumentMetadataSchema, EvalCaseSchema, GroundTruthSchema } from '../src/core/types.js';

export function loadSuite(name: 'capability' | 'regression') {
  const lines = readFileSync(`data/eval/${name}.jsonl`, 'utf8').trimEnd().split(/\r?\n/);
  return lines.map((line, i) => {
    try { return EvalCaseSchema.parse(JSON.parse(line) as unknown); }
    catch (e) { throw new Error(`${name}.jsonl:${i + 1}: ${String(e)}`); }
  });
}
export function validateData() {
  const base = 'data/workspaces/mvp_core';
  const gold = GroundTruthSchema.parse(JSON.parse(readFileSync(`${base}/expected_ground_truth.json`, 'utf8')) as unknown);
  const blueprint = readFileSync('docs/eval/corpus-blueprint.md', 'utf8');
  const frozenRows = [...blueprint.matchAll(/^\|\s*\d+\s*\|\s*`(doc_\w+)`\s*\|\s*`v(\d+)`\s*\|\s*`(\w+)`\s*\|\s*`(\w+)`\s*\|\s*`([^`]+)`/gm)];
  assert.equal(frozenRows.length, 15);
  assert.equal(gold.documents.length, 15);
  assert.equal(readdirSync(`${base}/raw`).length, 15);
  assert.equal(new Set(gold.documents.map(d => d.doc_id)).size, 15);
  for (const [, id, ver, scope, channel, date] of frozenRows) {
    const doc = gold.documents.find(d => d.doc_id === id);
    assert.ok(doc, id);
    assert.equal(doc.doc_version, Number(ver)); assert.equal(doc.scope, scope); assert.equal(doc.channel, channel);
    assert.equal(doc.published_at, date!.length === 5 ? `2026-${date}` : date);
    const content = readFileSync(resolve(base, doc.path), 'utf8');
    let raw: unknown;
    if (doc.channel === 'im_chat') raw = ChatDocumentSchema.parse(JSON.parse(content) as unknown);
    else raw = yaml(content.match(/^---\r?\n([\s\S]+?)\r?\n---/)![1]!);
    const pickMetadata = (value: unknown) => Object.fromEntries(Object.keys(DocumentMetadataSchema.shape).map(key => [key, (value as Record<string, unknown>)[key]]));
    assert.deepEqual(DocumentMetadataSchema.parse(pickMetadata(raw)), DocumentMetadataSchema.parse(pickMetadata(doc)));
  }
  const aliasBlueprint = yaml(blueprint.match(/```yaml\r?\n([\s\S]*?)```/)![1]!);
  const aliases = AliasRegistrySchema.parse(yaml(readFileSync(`${base}/aliases.yaml`, 'utf8')));
  assert.deepEqual(aliases, AliasRegistrySchema.parse(aliasBlueprint));
  for (const unit of gold.expected_units) {
    const doc = gold.documents.find(d => d.doc_id === unit.source_doc_id);
    assert.ok(doc, unit.source_doc_id); assert.equal(unit.scope, doc.scope); assert.equal(unit.status, doc.status);
    for (const edge of unit.relations) {
      const target = gold.expected_units.find(u => u.unit_id === edge.target_unit_id);
      assert.ok(target, edge.target_unit_id);
      assert.ok(target.scope === unit.scope || target.scope === 'global', 'cross-project edge');
      if (edge.type === 'CONFLICTS_WITH') assert.ok(target.relations.some(r => r.type === edge.type && r.target_unit_id === unit.unit_id), 'missing reverse conflict edge');
    }
  }
  const knownDocs = new Set(gold.documents.map(d => d.doc_id));
  const suiteCounts: Record<string, number> = {};
  for (const [suite, count, prefix] of [['capability', 22, 'CAP'], ['regression', 12, 'REG']] as const) {
    const cases = loadSuite(suite);
    assert.equal(cases.length, count);
    assert.deepEqual(cases.map(c => c.case_id), Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(2, '0')}`));
    for (const c of cases) {
      assert.equal(c.suite, suite); assert.equal(c.workspace_id, 'mvp_core');
      assert.ok(gold.users.some(u => u.user_id === c.user_id));
      const injectedDocs = c.turns.flatMap(t => 'mutation' in t && t.mutation.action === 'ingest_chat' ? [t.mutation.payload.doc_id] : []);
      for (const t of c.turns) if ('user_input' in t) {
        for (const id of [...t.expected_cited_doc_ids, ...t.forbidden_context_doc_ids]) assert.ok(knownDocs.has(id) || injectedDocs.includes(id), `${c.case_id}: unknown doc ${id}`);
      }
    }
    suiteCounts[suite] = cases.length;
  }
  return { raw_documents: gold.documents.length, expected_units: gold.expected_units.length, ...suiteCounts };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log(validateData());
