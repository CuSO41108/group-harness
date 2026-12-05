import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateData, loadSuite } from '../scripts/validate-data.js';
import { EvalCaseSchema, GroundTruthSchema } from '../src/core/types.js';

const base = 'data/workspaces/mvp_core';
const gold = GroundTruthSchema.parse(JSON.parse(readFileSync(`${base}/expected_ground_truth.json`, 'utf8')) as unknown);
const text = (id: string) => readFileSync(`${base}/${gold.documents.find(d => d.doc_id === id)!.path}`, 'utf8');
test('15 raw documents, exact frozen metadata/aliases and all 34 JSONL samples validate', () => {
  assert.deepEqual(validateData(), { raw_documents: 15, expected_units: 27, capability: 22, regression: 12 });
});
test('frozen numerical traps, dates and named senders survive raw corpus generation', () => {
  for (const [id, anchors] of Object.entries({
    doc_global_review_policy: ['24 小时', 'MP4/MOV', '<=100MB', '医疗夸大承诺词'],
    doc_global_metric_defs: ['落地页有效转化点击 / 落地页到达 UV', '24 小时', '15 万元/周'],
    doc_global_expense_sop: ['<= 5000', '> 5000', '直属组长', '部门总监'],
    doc_feed_prd: ['24 小时', '每小时 3 次', '>= 4.5%'],
    doc_feed_review_minutes: ['陈明', '每小时 2 次', '尚未同步更新'],
    doc_feed_chat_ctr2: ['运营小赵', '4.5%', '5.0%', '陈明周五确认'],
    doc_feed_faq_launch: ['12 月 2 日', '10%', '> 0.3%'],
    doc_d12_plan: ['4 小时', '80 万元', '12%', '10 万元/周', '通用 24 小时', '15 万元/周'],
    doc_d12_kickoff_notes: ['2026-12-08', '2026-12-14', '李四审批'],
    doc_d12_chat_sla: ['李四', 'Phoenix', '2 小时内', '明早老板最后拍板'],
    doc_d12_chat_budget_noise: ['投放小周', '备选素材库链接已上传云盘'],
    doc_stealth_floor_pilot: ['FLOOR_SECRET_880', '8.8', '华东 2%', '未获授权'],
    doc_hist_d11_retro: ['18%', '6 小时', '50 万元', '已归档'],
    doc_hist_old_review_v0: ['48 小时', '2026-10-10', '已废止'],
    doc_global_api_onboarding: ['对应项目 Owner', '审批通过后实时生效'],
  })) for (const anchor of anchors) assert.ok(text(id).includes(anchor), `${id}: ${anchor}`);
  assert.equal(gold.now, '2026-11-28T10:00:00+08:00');
  assert.deepEqual(gold.users.map(u => [u.user_id, u.role, u.allowed_projects, u.owned_scopes]), [
    ['user_xiaowang', 'member', ['proj_feed_opt'], []],
    ['user_lisi', 'owner', ['proj_feed_opt', 'proj_double12'], ['proj_double12']],
    ['user_pm_chen', 'owner', ['proj_feed_opt'], ['proj_feed_opt']],
    ['user_zhangsan', 'owner', ['proj_feed_opt', 'proj_double12'], ['global']],
    ['user_director_wu', 'owner', ['proj_feed_opt', 'proj_double12', 'proj_stealth'], ['proj_stealth']],
  ]);
  assert.equal(gold.projects.find(p => p.project_id === 'proj_stealth')!.discoverable, false);
  assert.deepEqual(gold.documents_without_rule_units, ['doc_d12_chat_budget_noise']);
});
test('corpus bodies use business prose; formal documents have 150–300 characters and multiple clauses', () => {
  for (const doc of gold.documents) {
    const content = text(doc.doc_id);
    const body = doc.channel === 'im_chat' ? (JSON.parse(content) as { text: string }).text : content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/^\s*# [^\n]+\n/, '');
    assert.doesNotMatch(body, /OVERRIDES|CONFLICTS_WITH|SUPERSEDES|discoverable\s*=\s*false|\b(?:effective|pending_confirmation|superseded|deprecated)\b/, doc.doc_id);
    if (doc.channel !== 'im_chat') {
      const length = body.replace(/\s/g, '').length;
      assert.ok(length >= 150 && length <= 300, `${doc.doc_id}: ${length} characters`);
      assert.ok((body.match(/^## /gm) ?? []).length >= 2, `${doc.doc_id}: multiple clauses`);
    }
  }
});
test('quotas cover all 8 traps and 5 states; CAP-22 is a real 403 assertion', () => {
  const cap = loadSuite('capability'), reg = loadSuite('regression');
  assert.equal(new Set(cap.flatMap(c => c.trap_ids)).size, 8);
  assert.equal(new Set(reg.slice(0, 8).flatMap(c => c.turns.flatMap(t => 'user_input' in t ? [t.expected_terminal_state] : []))).size, 5);
  assert.ok('api_request' in cap[21]!.turns[0]!);
  for (const c of reg.slice(8)) assert.ok(c.turns.some(t => 'mutation' in t));
  for (const c of reg.slice(10)) assert.equal(c.turns.filter(t => 'user_input' in t && t.is_regression_probe).length, 2);
});
test('JSONL schema rejects wrong suite, lifecycle, dimensions and malformed mutations', () => {
  const c = structuredClone(loadSuite('regression')[8]!);
  assert.equal(EvalCaseSchema.safeParse({ ...c, suite: 'capability' }).success, false);
  assert.equal(EvalCaseSchema.safeParse({ ...c, rubric_dimensions: ['invented'] }).success, false);
  assert.equal(EvalCaseSchema.safeParse({ ...c, turns: [{ mutation: { action: 'delete_everything' } }] }).success, false);
  const line = JSON.parse(readFileSync('data/eval/capability.jsonl', 'utf8').split('\n')[0]!) as Record<string, unknown>;
  assert.equal(EvalCaseSchema.safeParse({ ...line, turns: [] }).success, false);
});
