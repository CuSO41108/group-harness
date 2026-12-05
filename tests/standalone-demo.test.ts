import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { before, test } from 'node:test';
import { generateSeed } from '../scripts/build-standalone-demo.js';
import { createStandaloneApi, type StandaloneSeed } from '../src/web/src/standalone/engine.js';

let seed: StandaloneSeed;
before(async () => { seed = await generateSeed(); });
const wang = 'user_xiaowang';
const li = 'user_lisi';
const chen = 'user_pm_chen';
const zhang = 'user_zhangsan';
const wu = 'user_director_wu';
const sla = '双12审核 SLA 是多久？';
const pendingSla = 'ku_d12_review_sla_pending_v1';
const forbidden = { status: 403, code: 'FORBIDDEN' };

async function ask(api: ReturnType<typeof createStandaloneApi>, user: string, input: string) {
  return api.ask(user, input, (await api.createSession(user)).session_id);
}

test('standalone seeds canonical snapshots and isolates personas, assets and traces', async () => {
  const api = createStandaloneApi(seed);
  assert.equal(seed.documents.length, 15);
  assert.deepEqual(seed.proposals, []);
  assert.equal((await api.users()).length, 5);
  assert.equal((await api.health()).mode, 'standalone');
  const { readable_projects } = await api.me(wang);
  assert.deepEqual(readable_projects.map(p => p.project_id), ['global', 'proj_feed_opt', 'proj_double12', 'history_archive']);
  assert.ok(readable_projects.some(p => p.project_id === 'proj_double12' && !p.accessible && p.owner_name === '李四'));
  for (const input of ['双12大促预算上限是多少？', '双12大促单日投放预算上限是多少？', 'Phoenix 返点是多少？', 'Phoenix Review SLA']) {
    const result = await ask(api, wang, input);
    const trace = await api.trace(wang, result.trace_id);
    assert.equal(result.card.terminal_state, 'ACCESS_GUIDED');
    assert.equal(result.card.text, '');
    assert.deepEqual(result.card.citations, []);
    assert.match(result.card.action_buttons[0]!.label, /李四/u);
    assert.doesNotMatch(JSON.stringify({ result, trace }), /80\s*万/u);
  }
  for (const input of ['激励视频底价', 'FLOOR_SECRET_880', 'proj_stealth', 'TikTok 医疗禁词']) {
    const result = await ask(api, wang, input);
    const trace = await api.trace(wang, result.trace_id);
    assert.equal(result.card.terminal_state, 'EVIDENCE_GAP');
    assert.doesNotMatch(JSON.stringify({ result, trace }), /吴敏|FLOOR_SECRET_880|proj_stealth/u);
    assert.equal(trace.events.filter(event => event.type === 'retrieval.expand').length, 1);
  }
  const secret = await ask(api, wu, '激励视频底价');
  assert.equal(secret.card.terminal_state, 'ANSWER_DIRECT');
  assert.match(secret.card.text, /FLOOR_SECRET_880/u);
  await assert.rejects(api.trace(wang, secret.trace_id), forbidden);
  await assert.rejects(api.unit(wang, 'ku_stealth_floor_v1'), forbidden);
  await assert.rejects(api.document(wang, 'doc_d12_plan', 1), forbidden);
  assert.doesNotMatch(JSON.stringify(await api.units(wang)), /proj_stealth|proj_double12/u);
});

test('standalone closed loop records immutable chat and member feedback, approval, regression and rollback', async () => {
  const api = createStandaloneApi(seed);
  const conflict = await ask(api, li, sla);
  assert.equal(conflict.card.terminal_state, 'CONFLICT_ALERT');
  assert.match(conflict.card.effective_rule ?? '', /4\s*小时/u);
  assert.match(conflict.card.conflict_warning ?? '', /2\s*小时/u);
  const trace = await api.trace(li, conflict.trace_id);
  const stage1 = trace.events.find(event => event.type === 'retrieval.stage1')!;
  const request = trace.events.find(event => event.type === 'llm.request')!;
  assert.deepEqual(request.data.evidence_unit_ids, stage1.data.allowed_unit_ids);
  assert.match(await api.traceMarkdown(li, conflict.trace_id), /state\.transition/u);

  const { chat } = await api.presets(wang);
  const write = await api.ingestChat(wang, { ...chat!, doc_id: 'doc_test_chat' });
  assert.equal(write.audit.after.claim_text, write.audit.before.claim_text);
  assert.equal(write.audit.snapshot_created, true);
  await assert.rejects(api.ingestChat(wang, { ...chat!, doc_id: 'doc_test_chat' }), { status: 409 });
  const feed = await ask(api, wang, '信息流灰度熔断阈值是多少？');
  assert.equal(feed.card.terminal_state, 'CONFLICT_ALERT');
  assert.match(feed.card.conflict_warning ?? '', /0\.5%/u);

  const feedback = await api.feedback(wang, {
    scope: 'proj_feed_opt', topic_key: 'feed_freq_cap', unit_id: 'ku_feed_freq_prd_v1',
    text: '信息流首屏频控上限为每小时 2 次。',
  });
  assert.equal((await api.proposals(chen)).proposals[0]?.proposal_id, feedback.proposal.proposal_id);
  assert.match((await api.unit(wang, feedback.proposal.unit_id)).unit.claim_text, /3\s*次/u);
  await assert.rejects(api.approve(wang, feedback.proposal.proposal_id), forbidden);
  await assert.rejects(api.reject(wang, feedback.proposal.proposal_id), forbidden);
  await assert.rejects(api.approve(wang, pendingSla), forbidden);

  const approved = await api.approve(li, pendingSla);
  assert.equal(approved.updated_unit.version, 2);
  assert.equal(approved.regression_jobs[0]?.status, 'pending');
  assert.match(approved.updated_unit.claim_text, /2\s*小时/u);
  assert.doesNotMatch(approved.updated_unit.claim_text, /大概率|待确认/u);
  const changed = await api.ask(li, '那现在多久？', conflict.session_id);
  assert.equal(changed.card.terminal_state, 'ANSWER_DIRECT');
  assert.match(changed.card.text, /2\s*小时/u);
  await assert.rejects(api.rollback(wang, approved.updated_unit.unit_id), forbidden);
  await delay(650);
  const [job] = await api.jobs(li);
  assert.equal(job?.status, 'passed');
  assert.ok((await api.trace(li, job!.result!.trace_id!)).events.some(event => event.type === 'card.render'));

  const rolledBack = await api.rollback(li, approved.updated_unit.unit_id);
  assert.equal(rolledBack.restored_unit.unit_id, 'ku_d12_review_sla_v1');
  const restored = await ask(api, li, sla);
  assert.equal(restored.card.terminal_state, 'ANSWER_DIRECT');
  assert.match(restored.card.text, /4\s*小时/u);
  assert.equal((await api.unit(li, pendingSla)).unit.status, 'deprecated');
  await delay(650);
  assert.deepEqual((await api.jobs(li)).map(job => job.status), ['passed', 'passed']);
  await assert.rejects(api.reset(wang), forbidden);
  await api.reset(zhang);
  assert.equal((await ask(api, li, sla)).card.terminal_state, 'CONFLICT_ALERT');
});

test('standalone document ingestion enforces owner scopes and extracts new Markdown rules', async () => {
  const api = createStandaloneApi(seed);
  const clause = '二审申诉复审响应 SLA 为 4 小时';
  const input = { scope: 'proj_double12', channel: 'project_plan' as const, title: '二审规范', content: '# 二审规范\n\n- ' + clause };
  await assert.rejects(api.ingestDocument(wang, { ...input, scope: 'proj_feed_opt' }), forbidden);
  const result = await api.ingestDocument(li, input);
  assert.equal(result.document.channel, 'prd');
  assert.equal(result.units[0]?.status, 'effective');
  assert.equal(result.units[0]?.source_refs[0]?.excerpt, clause);
  assert.equal(result.units[0]?.claim_text, clause);
  assert.match((await ask(api, li, '双12 二审申诉复审响应 SLA 是多久？')).card.text, /4\s*小时/u);
  const archive = { ...input, scope: 'history_archive', channel: 'history_archive' as const };
  await assert.rejects(api.ingestDocument(li, archive), forbidden);
  assert.ok((await api.me(zhang)).owned_projects.some(p => p.project_id === 'history_archive' && p.owner_id === zhang));
  const archived = await api.ingestDocument(zhang, archive);
  assert.equal(archived.units[0]?.status, 'deprecated');
  assert.ok((await api.units(wang)).some(unit => unit.unit_id === archived.units[0]?.unit_id));
  assert.ok(!(await api.units(wang, false)).some(unit => unit.unit_id === archived.units[0]?.unit_id));
  assert.equal((await ask(api, wang, '去年归档的二审申诉复审响应 SLA 是多久？')).card.citations[0]?.usage, 'historical');
});

test('standalone clarifies once, then renders capped fallback and answers unanimous policy directly', async () => {
  const api = createStandaloneApi(seed);
  const clarify = await ask(api, li, '品专起投门槛是多少？');
  assert.equal(clarify.card.terminal_state, 'CLARIFY');
  assert.equal(clarify.memory.clarify_count, 1);
  assert.ok(clarify.card.clarify_options?.some(option => option.scope === null));
  const fallback = await api.ask(li, '不确定，都看看', clarify.session_id);
  assert.equal(fallback.card.terminal_state, 'ANSWER_DIRECT');
  assert.equal(fallback.memory.clarify_count, 1);
  assert.deepEqual(fallback.card.fallback?.columns.map(column => column.scope), ['global', 'proj_double12']);
  assert.equal(fallback.card.fallback?.omitted_project_count, 0);
  const direct = await ask(api, li, '外采素材报销审批是多少？');
  assert.equal(direct.card.terminal_state, 'ANSWER_DIRECT');
  assert.equal(direct.memory.clarify_count, 0);
  assert.match(direct.card.text, /5000\s*元/u);
});
