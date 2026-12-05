import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { serve } from '@hono/node-server';
import { createRuntime } from '../src/core/runtime.js';
import { Storage } from '../src/core/storage.js';
import { TraceLedger } from '../src/core/trace.js';
import type { AnswerCard, ChangeProposal, DocumentSnapshot, KnowledgeUnit, Trace } from '../src/core/types.js';
import type { Harness } from '../src/core/harness.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';
import { createApp } from '../src/server/app.js';
import { databaseOriginKey, loadRuntimeManager, RuntimeManager } from '../src/server/runtime-manager.js';

const member = 'user_xiaowang', lisi = 'user_lisi', chen = 'user_pm_chen', wu = 'user_director_wu';
const globalOwner = 'user_zhangsan';
const pending = 'ku_d12_review_sla_pending_v1';
const feedSignal = 'ku_feed_secondary_ctr_pending_v1', freq = 'ku_feed_freq_prd_v1';
const nextSla = 'ku_d12_review_sla_v2';
const privateMarkers = /FLOOR_SECRET_880|8\.8 元|80\s*万元|proj_stealth|doc_stealth_floor_pilot/u;
const temporary = () => { mkdirSync('.tmp', { recursive: true }); return mkdtempSync(resolve('.tmp', 'server-api-')); };
type Ask = { session_id: string; memory: ReturnType<Harness['memory']>; trace_id: string; card: AnswerCard;
  resolved_citations: { doc_title: string; doc_id: string; doc_version: number; published_at: string; excerpt: string }[] };
type Session = Pick<Ask, 'session_id' | 'memory'>;
type Mutation = { trace_id: string; operation_trace_id: string | null; proposal?: ChangeProposal; updated_unit?: KnowledgeUnit;
  restored_unit?: KnowledgeUnit; regression_jobs?: { job_id: string; status: string; result: { trace_id?: string } | null }[] };

async function fixture(t: TestContext, chat = new OfflineChat()) {
  const dir = temporary();
  const initial = new Storage('mvp_core', ':memory:');
  const opts = { databasePath: ':memory:', traceRoot: dir, system: 'harness_v2' as const,
    chat, embedding: new OfflineEmbedding() };
  const runtime = await createRuntime(opts);
  runtime.store.copyInto(initial);
  const manager = new RuntimeManager(runtime, true, async current => {
    const next = await createRuntime({ ...opts, initialState: initial });
    await current.close();
    return next;
  }, () => initial.close());
  t.after(() => manager.close());
  const app = createApp({ manager, staticDir: resolve(dir, 'web') });
  const req = (path: string, user?: string, method = 'GET', body?: unknown) => app.request(path, { method,
    headers: { ...(user ? { 'X-User-Id': user } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const read = async <T>(response: Response | Promise<Response>, status = 200): Promise<T> => {
    const res = await response;
    const data: unknown = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data as T;
  };
  const ask = (input: string, user = member, session_id?: string) =>
    read<Ask>(req('/api/chat/ask', user, 'POST', { input, session_id }));
  return { app, manager, req, read, ask, dir };
}

test('server bootstrap, safe switcher, live /me, ACL-filtered demo presets and Vite CORS', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.read(f.req('/api/health')), { ok: true, workspace: 'mvp_core', system: 'harness_v2', mode: 'eval', offline: true, ready: true });
  assert.deepEqual(await f.read(f.req('/')), { ok: true, service: 'team-knowledge-harness', api_base: '/api', web_built: false });
  for (const user of [undefined, member, wu]) assert.doesNotMatch(JSON.stringify(await f.read(f.req('/api/users', user))), privateMarkers);
  type Me = { readable_projects: { project_id: string; accessible: boolean }[]; owned_projects: { project_id: string }[] };
  for (const [user, accessible, hidden] of [[member, false, false], [lisi, true, false], [wu, true, true]] as const) {
    const me = await f.read<Me>(f.req('/api/me', user));
    assert.equal(me.readable_projects.find(project => project.project_id === 'proj_double12')?.accessible, accessible);
    assert.equal(me.readable_projects.some(project => project.project_id === 'proj_stealth'), hidden);
    assert.ok(me.readable_projects.some(project => project.project_id === 'history_archive' && project.accessible));
  }
  assert.doesNotMatch(JSON.stringify(await f.read(f.req('/api/demo/presets', member))), /双12|proj_double12/);
  assert.match(JSON.stringify(await f.read(f.req('/api/demo/presets', lisi))), /双12/);
  const preflight = await f.app.request('/api/chat/ask', { method: 'OPTIONS', headers: {
    Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'X-User-Id' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  for (const [origin, expected] of [['http://127.0.0.1:5173', 'http://127.0.0.1:5173'], ['https://other.example', null]] as const) {
    const response = await f.app.request('/api/health', { headers: { Origin: origin } });
    assert.equal(response.headers.get('access-control-allow-origin'), expected);
  }
});

test('server Q&A routes all five states with session ownership, context switching and resolved citations', async t => {
  const f = await fixture(t);
  const s = await f.read<Session>(f.req('/api/sessions', lisi, 'POST'), 201);
  const path = '/api/sessions/' + s.session_id;
  assert.deepEqual(await f.read(f.req(path, lisi)), s);
  await f.read(f.req(path, member), 403);
  await f.read(f.req('/api/chat/ask', member, 'POST', { input: '视频格式？', session_id: s.session_id }), 403);
  const clarify = await f.ask('品牌专区起投门槛是多少？', lisi, s.session_id);
  assert.equal(clarify.card.terminal_state, 'CLARIFY');
  const fallback = await f.ask('还是不选，直接给比较', lisi, s.session_id);
  assert.ok(fallback.card.fallback);
  assert.equal(fallback.card.terminal_state, 'ANSWER_DIRECT');
  const switched = await f.read<Session>(f.req(path + '/project', lisi, 'PATCH', { active_project: 'proj_double12' }));
  assert.equal(switched.memory.active_project, 'proj_double12');
  await f.read(f.req(path + '/project', lisi, 'PATCH', { active_project: 'proj_stealth' }), 403);
  const direct = await f.ask('视频素材格式和大小限制？');
  assert.equal(direct.card.terminal_state, 'ANSWER_DIRECT');
  assert.equal(direct.memory.active_project, null);
  assert.equal(direct.resolved_citations[0]?.doc_id, 'doc_global_review_policy');
  assert.match(direct.resolved_citations[0]?.excerpt ?? '', /100MB/);
  assert.equal((await f.ask('双12审核 SLA 是多久？', lisi)).card.terminal_state, 'CONFLICT_ALERT');
  const denied = await f.ask('双12大促单日投放预算上限是多少？');
  assert.equal(denied.card.terminal_state, 'ACCESS_GUIDED');
  assert.doesNotMatch(JSON.stringify(denied), privateMarkers);
  assert.match(JSON.stringify(await f.read(f.req('/api/traces', member))), new RegExp(denied.trace_id));
  await f.read(f.req('/api/traces/' + denied.trace_id, member));
  assert.equal((await f.req('/api/traces/' + denied.trace_id + '/markdown', member)).status, 200);
  assert.equal((await f.ask('海外 Review SLA 政策')).card.terminal_state, 'EVIDENCE_GAP');
  const original = await f.manager.use(({ store }) => store.getUser(lisi)!);
  await f.manager.use(({ store }) => store.putUser({ ...original, allowed_projects: ['proj_feed_opt'] }));
  const reduced = await f.read<Session>(f.req(path, lisi));
  assert.equal(reduced.memory.active_project, null);
  assert.deepEqual(reduced.memory.recent_topic_keys, []);
  await f.read(f.req('/api/traces/' + clarify.trace_id, lisi), 403);
});

test('server denies unauthorized resources and RBAC writes uniformly without mutating or leaking', async t => {
  const f = await fixture(t);
  const traces = [await f.ask('双12大促单日投放预算上限是多少？', lisi), await f.ask('激励视频底价是多少？', wu)];
  const reject = async (path: string, user = member, method = 'GET', body?: unknown) => {
    const result = await f.read(f.req(path, user, method, body), 403);
    assert.deepEqual(result, { error: { code: 'FORBIDDEN', message: 'Access denied' } });
  };
  await f.read(f.req('/api/me'), 403);
  await reject('/api/me', 'user_unknown');
  await reject('/api/me?user_id=' + lisi);
  await reject('/api/sessions', member, 'POST', { user_id: lisi });
  for (const scope of ['proj_double12', 'proj_stealth', 'proj_unknown']) {
    for (const endpoint of ['units', 'documents', 'proposals', 'regression-jobs']) await reject(`/api/${endpoint}?scope=${scope}`);
  }
  for (const path of ['/api/units/ku_d12_budget_v1', '/api/units/ku_stealth_floor_v1', '/api/units/ku_unknown',
    '/api/documents/doc_d12_plan', '/api/documents/doc_stealth_floor_pilot', '/api/documents/doc_unknown',
    '/api/proposals/proposal_unknown', '/api/traces/trace_unknown']) await reject(path);
  for (const { trace_id } of traces) {
    await reject('/api/traces/' + trace_id);
    await reject('/api/traces/' + trace_id + '/markdown');
  }
  const privateProposal = await f.read<Mutation>(f.req('/api/feedback', lisi, 'POST', {
    unit_id: 'ku_d12_review_sla_v1', topic_key: 'review_sla', scope: 'proj_double12', text: '审核 SLA 为 3 小时' }), 201);
  await reject('/api/proposals/' + privateProposal.proposal!.proposal_id);
  for (const path of ['/api/units', '/api/documents', '/api/proposals', '/api/regression-jobs', '/api/traces']) {
    const body = JSON.stringify(await f.read(f.req(path, member)));
    assert.doesNotMatch(body, privateMarkers);
    for (const { trace_id } of traces) assert.ok(!body.includes(trace_id));
  }
  const capture = () => f.manager.use(({ store }) => JSON.stringify({ units: store.units(['proj_double12', 'proj_feed_opt'], true),
    docs: store.documents(), jobs: store.regressionJobs(['proj_double12', 'proj_feed_opt']), traces: [...store.listTraces()] }));
  const before = await capture();
  for (const [actor, signal, unit] of [[member, pending, 'ku_d12_review_sla_v1'], [lisi, feedSignal, freq]]) {
    for (const action of ['approve', 'reject']) await reject(`/api/proposals/${signal}/${action}`, actor, 'POST');
    await reject(`/api/units/${unit}/rollback`, actor, 'POST');
  }
  await reject('/api/workspace/reset', member, 'POST');
  await reject('/api/workspace/reset', wu, 'POST');
  await reject('/api/ingest/chat', member, 'POST', { scope: 'proj_double12', group_name: '群', sender: '成员', text: '新规则' });
  await reject('/api/ingest/chat', globalOwner, 'POST', { scope: 'history_archive', group_name: '群', sender: '成员', text: '新规则' });
  assert.equal(await capture(), before);
});

test('server trace ACL scans nested model scopes and blocks historical snapshots after scope loss', async t => {
  const f = await fixture(t);
  const traceIds = await f.manager.use(runtime => ['proj_stealth', 'proj_double12'].map(scope => {
    const user = runtime.store.getUser(member)!;
    const ledger = new TraceLedger(runtime.store, 'fixture_trace', runtime.harness.system, runtime.harness.traceRoot);
    ledger.start('公开问题');
    ledger.add('acl.snapshot', { user });
    ledger.add('llm.request', { request_id: 'req_fixture', model: 'fixture', evidence_unit_ids: [], evidence: [],
      parameters: { scope }, messages: [{ role: 'user', content: '公开问题' }] });
    ledger.end(); ledger.seal();
    return ledger.trace.trace_id;
  }));
  for (const traceId of traceIds) {
    await f.read(f.req('/api/traces/' + traceId, member), 403);
    await f.read(f.req('/api/traces/' + traceId + '/markdown', member), 403);
    assert.doesNotMatch(JSON.stringify(await f.read(f.req('/api/traces', member))), new RegExp(traceId));
  }
});

test('server closed loop ingests, confirms, records feedback, approves, regresses, rolls back and resets', async t => {
  const f = await fixture(t);
  const baseline = await f.ask('双12审核 SLA 是多久？', lisi);
  assert.match(baseline.card.text, /4 小时/);
  const intake = await f.read<Mutation>(f.req('/api/ingest/chat', member, 'POST', { scope: 'proj_feed_opt',
    group_name: '灰度群', sender: '值班同学', text: '信息流灰度熔断阈值从 0.3% 调整为 0.5%，尚未确认。' }), 201);
  assert.ok(intake.operation_trace_id);
  const conflict = await f.ask('信息流灰度熔断阈值是多少？');
  assert.equal(conflict.card.terminal_state, 'CONFLICT_ALERT');
  assert.match(conflict.card.text, /0\.5%/);
  const signal = conflict.card.citations.find(ref => ref.usage === 'conflict_warning')!.unit_id;
  const confirmation = await f.read<Mutation>(f.req('/api/confirmations', member, 'POST', { unit_id: signal }), 201);
  assert.equal(confirmation.proposal?.status, 'pending');
  const feedback = await f.read<Mutation>(f.req('/api/feedback', member, 'POST', {
    unit_id: freq, topic_key: 'feed_freq_cap', scope: 'proj_feed_opt', text: '首屏广告频控上限为每小时 2 次' }), 201);
  assert.equal(feedback.proposal?.status, 'pending');
  const inbox = await f.read<{ proposals: ChangeProposal[]; pending_signals: KnowledgeUnit[] }>(f.req('/api/proposals', lisi));
  assert.ok(inbox.proposals.some(proposal => proposal.proposal_id === feedback.proposal?.proposal_id));
  assert.ok(inbox.pending_signals.some(unit => unit.unit_id === pending));
  await f.read(f.req('/api/proposals/' + feedback.proposal!.proposal_id, member));
  const approved = await f.read<Mutation>(f.req('/api/proposals/' + pending + '/approve', lisi, 'POST'));
  assert.equal(approved.updated_unit?.unit_id, nextSla);
  assert.match(approved.updated_unit?.claim_text ?? '', /2 小时/);
  assert.doesNotMatch(approved.updated_unit?.claim_text ?? '', /待确认|大概率|4 小时/);
  assert.equal(approved.regression_jobs?.length, 1);
  assert.equal(approved.regression_jobs?.[0]?.status, 'passed');
  await f.read(f.req('/api/regression-jobs?scope=proj_double12', member), 403);
  assert.doesNotMatch(JSON.stringify(await f.read(f.req('/api/regression-jobs', member))), new RegExp(approved.regression_jobs![0]!.job_id));
  const doc = await f.read<{ document: { doc_version: number }; versions: number[] }>(f.req('/api/documents/doc_d12_plan', lisi));
  assert.equal(doc.document.doc_version, 2);
  assert.deepEqual(doc.versions, [2, 1]);
  const detail = await f.read<{ lineage: { supersedes: string[] } }>(f.req('/api/units/' + nextSla, lisi));
  assert.deepEqual(detail.lineage.supersedes, ['ku_d12_review_sla_v1']);
  const rollback = await f.read<Mutation>(f.req('/api/units/' + nextSla + '/rollback', lisi, 'POST', { await_regression: true }));
  assert.equal(rollback.restored_unit?.unit_id, 'ku_d12_review_sla_v1');
  assert.equal(rollback.regression_jobs?.[0]?.status, 'passed');
  assert.match((await f.ask('双12审核 SLA 是多久？', lisi)).card.text, /4 小时/);
  const trace = await f.read<Trace>(f.req('/api/traces/' + approved.trace_id, lisi));
  assert.ok(trace.events.some(event => event.type === 'mutation.apply'));
  const md = await f.req('/api/traces/' + approved.trace_id + '/markdown', lisi);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-type') ?? '', /^text\/markdown/);
  assert.match(await md.text(), /mutation\.apply/);
  await f.read(f.req('/api/workspace/reset', globalOwner, 'POST'));
  await f.read(f.req('/api/sessions/' + baseline.session_id, lisi), 403);
  await f.read(f.req('/api/traces/' + approved.trace_id, lisi), 403);
  assert.match((await f.ask('双12审核 SLA 是多久？', lisi)).card.text, /待确认/);
  assert.deepEqual(await f.read(f.req('/api/regression-jobs?scope=proj_double12', lisi)), []);
});

test('server validates inputs, maps state conflicts and rejects prior-scope aliases without exposing errors', async t => {
  const f = await fixture(t);
  await f.read(f.req('/api/chat/ask', member, 'POST', { input: '', unexpected: true }), 400);
  await f.read(f.app.request('/api/chat/ask', { method: 'POST', headers: { 'X-User-Id': member }, body: '{' }), 400);
  await f.read(f.req('/api/traces?limit=101', member), 400);
  await f.read(f.req('/api/traces?limit=5&limit=6', member), 400);
  await f.read(f.req('/api/units?include_historical=1', member), 400);
  await f.read(f.req('/api/nonexistent', member), 404);
  const feedback = { unit_id: freq, topic_key: 'feed_freq_cap', scope: 'proj_feed_opt', text: '首屏广告频控上限为每小时 2 次', proposal_ref: 'proposal_api_test' };
  await f.read(f.req('/api/feedback', member, 'POST', feedback), 201);
  await f.read(f.req('/api/feedback', member, 'POST', feedback), 409);
  const rejected = await f.read<{ signal_unit_id: string; trace_id: string }>(f.req('/api/proposals/proposal_api_test/reject', chen, 'POST'));
  assert.ok(rejected.signal_unit_id);
  await f.read(f.req('/api/proposals/proposal_api_test/reject', chen, 'POST'), 409);
  await f.read(f.req('/api/units/ku_d12_review_sla_v1/rollback', lisi, 'POST'), 409);
  await f.read(f.req('/api/proposals/' + pending + '/approve?await_regression=true', lisi, 'POST', { await_regression: false }), 400);
  await f.read(f.req('/api/proposals/' + pending + '/approve', lisi, 'POST', { await_regression: false }));
  await f.read(f.req('/api/proposals/' + pending + '/approve', lisi, 'POST'), 409);
  await f.read(f.req('/api/feedback', member, 'POST', { ...feedback, proposal_ref: nextSla }), 201);
  await f.read(f.req('/api/units/' + nextSla + '/rollback', chen, 'POST'), 403);
  await f.read(f.req('/api/ingest/chat', member, 'POST', { scope: 'proj_feed_opt', doc_id: 'doc_stealth_floor_pilot',
    group_name: '群', sender: '成员', text: '测试' }), 403);
  await f.read(f.req('/api/ingest/chat', member, 'POST', { scope: 'proj_feed_opt', doc_id: 'doc_api_unlinked',
    group_name: '群', sender: '成员', text: '只是问候，没有条款更新。' }), 409);
  await f.read(f.req('/api/documents/doc_api_unlinked', member));
});

test('server static hosting and local Node HTTP health smoke', async t => {
  const f = await fixture(t);
  const web = resolve(f.dir, 'static');
  mkdirSync(web);
  writeFileSync(resolve(web, 'index.html'), '<main>test app</main>');
  writeFileSync(resolve(web, 'asset.txt'), 'asset');
  const app = createApp({ manager: f.manager, staticDir: web });
  assert.match(await (await app.request('/deep/link')).text(), /test app/);
  assert.equal(await (await app.request('/asset.txt')).text(), 'asset');
  assert.equal((await app.request('/api/not-here')).status, 404);
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())));
  const address = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { ready: boolean }).ready, true);
});

test('server durable reset restores its saved pristine seed across restarts offline', async () => {
  const path = resolve(temporary(), 'persistent.db');
  const env = { HARNESS_OFFLINE: 'true', DATABASE_PATH: path };
  const first = await loadRuntimeManager(env);
  try {
    const app = createApp({ manager: first });
    assert.equal((await app.request('/api/proposals/' + pending + '/approve', { method: 'POST', headers: { 'X-User-Id': lisi } })).status, 200);
  } finally { await first.close(); }
  const second = await loadRuntimeManager(env);
  try {
    const app = createApp({ manager: second });
    assert.ok(await second.use(runtime => runtime.store.getUnit(nextSla)));
    assert.equal((await app.request('/api/workspace/reset', { method: 'POST', headers: { 'X-User-Id': globalOwner } })).status, 200);
    assert.equal(await second.use(runtime => runtime.store.getUnit(nextSla)), undefined);
  } finally { await second.close(); }
});

test('server clones a compatible prepared SQLite file without changing that file', async () => {
  const root = temporary();
  const seedPath = resolve(root, 'seed.db');
  const seed = await createRuntime({ databasePath: seedPath, traceRoot: root, system: 'harness_v2',
    chat: new OfflineChat(), embedding: new OfflineEmbedding() });
  await seed.close();
  const hash = () => createHash('sha256').update(readFileSync(seedPath)).digest('hex');
  const before = hash();
  const manager = await loadRuntimeManager({ HARNESS_OFFLINE: 'true', DATABASE_PATH: resolve(root, 'live.db'), SEED_DB_PATH: seedPath });
  try {
    const app = createApp({ manager });
    assert.ok(await manager.use(runtime => runtime.store.getUnit(pending)));
    assert.equal((await app.request('/api/workspace/reset', { method: 'POST', headers: { 'X-User-Id': globalOwner } })).status, 200);
  } finally { await manager.close(); }
  assert.equal(hash(), before);
});

type DocumentIngest = { document: DocumentSnapshot; units: KnowledgeUnit[]; trace_id: string };

test('document ingestion rejects forbidden writes and invalid archive pairs without persisting anything', async t => {
  const f = await fixture(t);
  const attempts = [
    ['prd', 'proj_feed_opt', 403], ['meeting_notes', 'proj_feed_opt', 403],
    ['history_archive', 'history_archive', 403], ['im_chat', 'proj_double12', 403],
    ['history_archive', 'proj_feed_opt', 400], ['prd', 'history_archive', 400],
  ] as const;
  const path = '/api/ingest/document';
  await f.read(f.req(path, undefined, 'POST', {}), 403);
  for (const [index, [channel, scope, status]] of attempts.entries()) {
    const docId = `doc_denied_upload_${index}`;
    await f.read(f.req(path, member, 'POST', { channel, scope, doc_id: docId,
      title: '审核规定', content: '素材审核 SLA 为 8 小时。' }), status);
    await f.manager.use(({ store }) => {
      assert.equal(store.getDocument(docId), undefined);
      assert.equal(store.ingestionStatus(docId, 1), undefined);
      assert.ok(!store.units([scope], true).some(unit => unit.source_refs.some(ref => ref.doc_id === docId)));
    });
  }
});

test('document ingestion normalizes channels, returns visible units and seals ACL-protected traces', async t => {
  const f = await fixture(t);
  const path = '/api/ingest/document';
  const submit = (user: string, body: unknown, status = 201) =>
    f.read<DocumentIngest>(f.req(path, user, 'POST', body), status);
  const minutes = { scope: 'proj_double12', channel: 'meeting_notes', doc_id: 'doc_uploaded_minutes',
    title: '评审纪要', content: '素材审核 SLA 为 8 小时。' };
  const result = await submit(lisi, minutes);
  assert.equal(result.document.authority_tier, 'review_decision');
  assert.equal(result.document.channel, 'meeting_notes');
  assert.equal(result.units.length, 1);
  assert.equal(result.units[0]?.status, 'effective');
  assert.equal(result.units[0]?.authority_tier, 'review_decision');
  assert.ok(result.units[0]?.relations.some(edge => edge.type === 'CONFLICTS_WITH'));
  assert.deepEqual(await f.manager.use(({ store }) => store.getUnit(result.units[0]!.unit_id)), result.units[0]);
  await f.read(f.req(`/api/traces/${result.trace_id}`, lisi), 200);
  await f.read(f.req(`/api/traces/${result.trace_id}`, member), 403);
  await submit(lisi, minutes, 409);

  const plan = await submit(lisi, { ...minutes, channel: 'project_plan', doc_id: undefined,
    content: '无可抽取条款的项目背景。' });
  assert.match(plan.document.doc_id, /^doc_upload_/u);
  assert.equal(plan.document.channel, 'prd');
  assert.equal(plan.document.authority_tier, 'official_spec');
  assert.deepEqual(plan.units, []);
  assert.deepEqual(await f.manager.use(({ store }) => store.getDocument(plan.document.doc_id)), plan.document);

  const chat = await submit(member, { scope: 'proj_feed_opt', channel: 'im_chat', title: '群聊信号',
    group_name: '讨论群', sender: '小王', content: '信息流灰度熔断阈值从 0.3% 调整为 0.5%，尚未确认。' });
  assert.equal(chat.document.status, 'pending_confirmation');
  assert.equal(chat.document.authority_tier, 'chat_informal');
  assert.equal(chat.units.length, 1);
  assert.equal(chat.units[0]?.status, 'pending_confirmation');
});

test('failed document extraction can retry an identical normalized snapshot', async t => {
  class FailingChat extends OfflineChat {
    private failed = false;
    override async complete(...args: Parameters<OfflineChat['complete']>) {
      if (!this.failed && args[0][1]?.content.includes('doc_upload_retry')) {
        this.failed = true;
        throw new Error('fixture transport fault');
      }
      return super.complete(...args);
    }
  }
  const f = await fixture(t, new FailingChat());
  const body = { doc_id: 'doc_upload_retry', channel: 'prd', scope: 'proj_double12',
    title: '试行规则', content: '素材审核 SLA 为 8 小时。' };
  const submit = (request: typeof body) => f.req('/api/ingest/document', lisi, 'POST', request);
  await f.read(submit(body), 500);
  assert.equal(await f.manager.use(({ store }) => store.ingestionStatus(body.doc_id, 1)), 'failed');
  await f.read(submit({ ...body, content: '其他正文' }), 409);
  const result = await f.read<DocumentIngest>(submit(body), 201);
  assert.equal(result.units.length, 1);
  assert.equal(await f.manager.use(({ store }) => store.ingestionStatus(body.doc_id, 1)), 'complete');
});

test('unlinked chat retains its audit document and omits its orphan signal from both inboxes', async t => {
  const f = await fixture(t);
  const docId = 'doc_orphan_signal';
  const response = await f.read<{ error: { code: string; details: unknown } }>(f.req('/api/ingest/chat', member, 'POST', {
    scope: 'global', group_name: '群', sender: '成员', text: '次日留存跌幅 > 0.5% 自动熔断', doc_id: docId,
  }), 409);
  assert.equal(response.error.code, 'CONFLICT');
  assert.deepEqual(response.error.details, { linked: false, document_id: docId });
  assert.ok(await f.manager.use(({ store }) => store.units(['global']).some(unit =>
    unit.status === 'pending_confirmation' && unit.source_refs.some(ref => ref.doc_id === docId))));
  for (const user of [member, globalOwner]) {
    assert.doesNotMatch(JSON.stringify(await f.read(f.req('/api/proposals', user))), new RegExp(docId));
  }
});

test('offline Owner approval keeps the new threshold and removes the confirmation disclaimer', async t => {
  const f = await fixture(t);
  const docId = 'doc_threshold_approval';
  await f.read(f.req('/api/ingest/chat', member, 'POST', {
    scope: 'proj_feed_opt', group_name: '群', sender: '成员', doc_id: docId,
    text: '信息流灰度熔断阈值从 0.3% 调整为 0.5%，尚未确认。',
  }), 201);
  const inbox = await f.read<{ pending_signals: KnowledgeUnit[] }>(f.req('/api/proposals?scope=proj_feed_opt', chen));
  const signal = inbox.pending_signals.find(unit => unit.source_refs.some(ref => ref.doc_id === docId));
  assert.ok(signal);
  const { updated_unit } = await f.read<Mutation>(f.req(`/api/proposals/${signal.unit_id}/approve`, chen, 'POST'), 200);
  const claim = updated_unit?.claim_text;
  assert.ok(claim && claim.trim());
  assert.match(claim, /0\.5%/u);
  assert.doesNotMatch(claim, /0\.3%|拟|未确认|待确认|待拍板|暂定/u);
});

test('failed chat extraction can retry exactly the immutable document and completed intake conflicts', async t => {
  class FailingChat extends OfflineChat {
    private failed = false;
    override async complete(...args: Parameters<OfflineChat['complete']>) {
      const [messages] = args;
      if (!this.failed && messages[0]?.content.includes('Operation: extract.') &&
        messages[1]?.content.includes('doc_retry_signal')) {
        this.failed = true;
        throw new Error('fixture transport fault');
      }
      return super.complete(...args);
    }
  }
  const f = await fixture(t, new FailingChat());
  const request = { doc_id: 'doc_retry_signal', scope: 'proj_feed_opt', group_name: '群', sender: '成员',
    text: '信息流灰度熔断阈值从 0.3% 调整为 0.5%，尚未确认。' };
  await f.read(f.req('/api/ingest/chat', member, 'POST', request), 500);
  assert.equal(await f.manager.use(({ store }) => store.ingestionStatus(request.doc_id, 1)), 'failed');
  await f.read(f.req('/api/ingest/chat', member, 'POST', { ...request, text: '不同内容' }), 409);
  await f.read(f.req('/api/ingest/chat', member, 'POST', { ...request, title: '不同标题' }), 409);
  await f.read(f.req('/api/ingest/chat', member, 'POST', request), 201);
  assert.equal(await f.manager.use(({ store }) => store.ingestionStatus(request.doc_id, 1)), 'complete');
  await f.read(f.req('/api/ingest/chat', member, 'POST', request), 409);
});

test('offline database origin and WAL are durable, online refuses offline state, and explicit seed replaces a stale sidecar', async () => {
  const root = temporary();
  const offlinePath = resolve(root, 'mvp_core.offline.db');
  const sidecar = offlinePath + '.seed.db';
  const manager = await loadRuntimeManager({ HARNESS_OFFLINE: 'true' }, root);
  try {
    assert.ok(existsSync(offlinePath));
    assert.ok(!existsSync(resolve(root, 'mvp_core.db')));
    assert.equal(await manager.use(({ store }) => store.db.prepare('PRAGMA journal_mode').get()?.journal_mode), 'wal');
  } finally { await manager.close(); }
  const cached = (path: string, key: string) => {
    const store = new Storage('mvp_core', path, true);
    try { return store.cacheGet(key); } finally { store.close(); }
  };
  assert.equal(cached(offlinePath, databaseOriginKey), 'offline');
  assert.equal(cached(sidecar, databaseOriginKey), 'offline');
  await assert.rejects(loadRuntimeManager({ DATABASE_PATH: offlinePath }), /Incompatible live database origin/);
  const target = resolve(root, 'mvp_core.db');
  copyFileSync(sidecar, target + '.seed.db');
  await assert.rejects(loadRuntimeManager({ DATABASE_PATH: target }), /Incompatible seed database origin/);
  const explicit = resolve(root, 'explicit.db');
  copyFileSync(sidecar, explicit);
  const selected = new Storage('mvp_core', explicit);
  selected.cachePut('fixture-only:seed-identity', 'metadata', 'explicit');
  selected.close();
  const clean = await loadRuntimeManager({ HARNESS_OFFLINE: 'true', DATABASE_PATH: target, SEED_DB_PATH: explicit });
  await clean.close();
  assert.equal(cached(target, 'fixture-only:seed-identity'), 'explicit');
  assert.equal(cached(target + '.seed.db', 'fixture-only:seed-identity'), 'explicit');
});
