import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadWorkspace, parseSource, sourceFiles, Storage } from '../src/core/storage.js';
import { Retrieval } from '../src/core/retrieval.js';
import { SourceAdapter } from '../src/core/ingestion.js';
import { Harness } from '../src/core/harness.js';
import { ClosedLoop } from '../src/core/closed-loop.js';
import { OfflineChat, OfflineEmbedding } from '../src/eval/offline.js';
import { loadSuite } from '../scripts/validate-data.js';
import { gradeTrace } from '../src/eval/graders/code-grader.js';
import { TraceLedger } from '../src/core/trace.js';
import { metadataProbe } from '../src/core/acl.js';
import { instructions } from '../src/core/semantics.js';

export async function bootEngine() {
  mkdirSync('.tmp', { recursive: true }); const root = mkdtempSync(resolve('.tmp', 'harness-'));
  const base = resolve('data/workspaces/mvp_core'), { config, aliases } = loadWorkspace(base);
  const store = new Storage('mvp_core', ':memory:'); store.seed(config);
  const chat = new OfflineChat(), retrieval = new Retrieval(store, aliases, new OfflineEmbedding());
  const adapter = new SourceAdapter(store, retrieval, chat, config, root, 'eval', 'harness_v2');
  const docs = sourceFiles(base).map(parseSource).sort((a,b) => Number(b.scope === 'global')-Number(a.scope === 'global') || Number(a.channel === 'im_chat')-Number(b.channel === 'im_chat') || a.published_at.localeCompare(b.published_at));
  for (const doc of docs) await adapter.ingest(doc);
  return { root, store, chat, retrieval, adapter, harness: new Harness(store, retrieval, chat, root, 'eval', 'harness_v2'), closed: new ClosedLoop(store, adapter) };
}

test('short clarification replies recover the preceding topic with over forty unrelated units', async () => {
  const f = await bootEngine();
  try {
    const base = f.store.getUnit('ku_global_expense_v1')!;
    for (let i = 0; i < 45; i++) f.store.putUnit({ ...base, unit_id: `ku_noise_${i}`, topic_key: `noise_${i}`, title: `办公资料${i}`, claim_text: `设备登记条目${i}，领用后归还。`, relations: [] });
    for (const reply of ['项目B', '我也不确定，都看看', '团队通用规范层']) {
      const sessionId = f.harness.newSession('user_lisi');
      assert.equal((await f.harness.ask({ userId: 'user_lisi', sessionId, input: '品牌专区起投门槛是多少？' })).card.terminal_state, 'CLARIFY');
      const result = await f.harness.ask({ userId: 'user_lisi', sessionId, input: reply });
      const retrieval = result.ledger.trace.events.find(e => e.type === 'retrieval.stage1')!;
      assert.match(retrieval.data.query, /品牌专区起投门槛/);
      assert.equal(result.card.terminal_state, 'ANSWER_DIRECT');
      assert.match(result.card.text, reply === '团队通用规范层' ? /15 万/ : /10 万/);
      if (reply.includes('都看看')) { assert.ok(result.card.fallback); assert.match(result.card.text, /15 万/); }
    }
    const sessionId = f.harness.newSession('user_lisi');
    await f.harness.ask({ userId: 'user_lisi', sessionId, input: '审核 SLA 是多久？' });
    const changedTopic = await f.harness.ask({ userId: 'user_lisi', sessionId, input: '双12单日投放预算上限' });
    assert.equal(changedTopic.ledger.trace.events.find(e => e.type === 'retrieval.stage1')!.data.query, '双12单日投放预算上限');
    assert.match(instructions.select!, /short reply.*topic_hints/);
  } finally { f.store.close(); }
});

test('expanded retrieval adds aliases and widens ten candidates to twenty-four', async () => {
  const f = await bootEngine();
  try {
    const base = f.store.getUnit('ku_global_expense_v1')!;
    for (let i = 0; i < 30; i++) f.store.putUnit({ ...base, unit_id: `ku_aaa_noise_${i}`, topic_key: `office_${i}`, title: '普通资料', claim_text: '普通资料登记。', relations: [] });
    f.store.putUnit({ ...base, unit_id: 'ku_zzz_lighthouse', topic_key: 'lighthouse_window', title: '灯塔校验时限', claim_text: '灯塔校验时限为五个工作日。', relations: [] });
    const inputs: string[] = [];
    const retrieval = new Retrieval(f.store, { ...f.retrieval.aliases, concepts: [...f.retrieval.aliases.concepts, { topic_key: 'lighthouse_window', canonical_name: '灯塔校验时限', aliases: ['LighthouseWindow'] }] },
      { model: 'zero-vectors', embed: async texts => { inputs.push(...texts); return texts.map(() => [0,0]); } });
    const user = f.store.getUser('user_xiaowang')!;
    const standard = await retrieval.search('LighthouseWindow', user, { expand: false });
    assert.equal(standard.length, 10); assert.ok(!standard.some(u => u.unit_id === 'ku_zzz_lighthouse')); assert.equal(inputs[0], 'LighthouseWindow');
    inputs.length = 0;
    const expanded = await retrieval.search('LighthouseWindow', user, { expand: true });
    assert.equal(expanded.length, 24); assert.equal(expanded[0]!.unit_id, 'ku_zzz_lighthouse'); assert.match(inputs[0]!, /灯塔校验时限/);
  } finally { f.store.close(); }
});

test('metadata probes distinguish restricted-exclusive topics from shared missing policies and normalize topic aliases', async () => {
  const f = await bootEngine();
  try {
    const user = f.store.getUser('user_xiaowang')!;
    assert.deepEqual(metadataProbe(f.store, user, '海外 Review SLA 政策', f.retrieval.aliases, ['review_sla']), []);
    assert.equal(metadataProbe(f.store, user, '单日预算', f.retrieval.aliases, ['daily_budget_cap'])[0]!.project_id, 'proj_double12');
    assert.equal(metadataProbe(f.store, user, '双１２审核', f.retrieval.aliases, ['review_sla'])[0]!.project_id, 'proj_double12');
    for (const [input, expected] of [['海外 Review SLA 政策', 'EVIDENCE_GAP'], ['Ｄａｉｌｙ　Ｂｕｄｇｅｔ　Ｃａｐ', 'ACCESS_GUIDED']] as const) {
      const result = await f.harness.ask({ userId: user.user_id, sessionId: f.harness.newSession(user.user_id), input });
      assert.equal(result.card.terminal_state, expected);
      if (expected === 'EVIDENCE_GAP') {
        const owner = f.store.getUser(f.store.getProject('global')!.owner_id)!;
        assert.ok(result.card.text.includes(owner.name));
        assert.match(result.card.text, /当前知识库未收录相关专项条款/);
      }
    }
  } finally { f.store.close(); }
});

test('conflict cards show each source once across current and warning sections', async () => {
  const f = await bootEngine();
  try {
    for (const input of ['双12审核 SLA', '信息流首屏频控上限']) {
      const result = await f.harness.ask({ userId: 'user_lisi', sessionId: f.harness.newSession('user_lisi'), input });
      assert.equal(result.card.terminal_state, 'CONFLICT_ALERT');
      for (const ref of result.card.citations) {
        const claim = f.store.getUnit(ref.unit_id)!.claim_text;
        assert.equal(result.card.text.split(claim).length - 1, 1, claim);
      }
      assert.ok(result.card.effective_rule); assert.ok(result.card.conflict_warning); assert.ok(result.card.action_buttons.length);
      assert.match(result.card.text, /\[(?:正式规范|[^\]]+·正式生效)\]/);
      assert.match(result.card.conflict_warning, input.includes('SLA') ? /群聊\/纠错·待确认/ : /评审决议·正式生效/);
    }
  } finally { f.store.close(); }
});
test('scope backstop compares authorized retrieved peers even when selection keeps only global', async () => {
  const f = await bootEngine();
  try {
    const comparedScopes: string[][] = [];
    const global = f.store.units(['global']).find(unit => unit.topic_key === 'brand_zone_threshold')!;
    f.store.putUnit({ ...global, unit_id: 'ku_scope_probe', scope: 'proj_stealth', relations: [] });
    const harness = new Harness(f.store, f.retrieval, { model: 'pruned-select', complete: async messages => {
      const payload = JSON.parse(messages[1]!.content);
      if ('query' in payload) {
        const global = payload.evidence.find((u: { scope: string; topic_key: string }) => u.scope === 'global' && u.topic_key === 'brand_zone_threshold');
        return JSON.stringify({ unit_ids: global ? [global.unit_id] : [], sufficient: Boolean(global), historical: false });
      }
      comparedScopes.push(payload.evidence.map((u: { scope: string }) => u.scope));
      return JSON.stringify({ divergent_topic_keys: [] });
    } }, f.root, 'eval', 'harness_v2');
    for (const userId of ['user_lisi', 'user_xiaowang']) {
      const result = await harness.ask({ userId, sessionId: harness.newSession(userId), input: '品牌专区起投门槛是多少？' });
      assert.equal(result.card.terminal_state, userId === 'user_lisi' ? 'CLARIFY' : 'ANSWER_DIRECT');
    }
    assert.equal(comparedScopes.length, 1);
    assert.ok(comparedScopes[0]!.includes('proj_double12'));
    assert.ok(!comparedScopes[0]!.includes('proj_stealth'));
    const sessionId = harness.newSession('user_lisi');
    await harness.ask({ userId: 'user_lisi', sessionId, input: '品牌专区起投门槛是多少？' });
    const followup = await harness.ask({ userId: 'user_lisi', sessionId, input: '还是不选，直接给比较' });
    assert.match(followup.ledger.trace.events.find(e => e.type === 'retrieval.stage1')!.data.query, /品牌专区起投门槛/);
    assert.ok(followup.card.fallback);
    const legacy = new Harness(f.store, f.retrieval, harness.chat, f.root, 'eval', 'harness_v1');
    const legacyResult = await legacy.ask({ userId: 'user_lisi', sessionId: legacy.newSession('user_lisi'), input: '品牌专区起投门槛是多少？' });
    assert.equal(legacyResult.card.terminal_state, 'ANSWER_DIRECT');
  } finally { f.store.close(); }
});

test('matching effective scope rules without an override remain non-divergent', async () => {
  const f = await bootEngine();
  try {
    const global = f.store.getUnit('ku_global_review_sla_v1')!;
    const scoped = f.store.getUnit('ku_feed_review_sla_v1')!;
    f.retrieval.search = async () => [{ ...global, relations: [] }, { ...scoped, claim_text: global.claim_text, relations: [] }];
    const result = await f.harness.ask({ userId: 'user_xiaowang', sessionId: f.harness.newSession('user_xiaowang'), input: '审核 SLA 是多久？' });
    assert.equal(result.card.terminal_state, 'ANSWER_DIRECT');
    assert.ok(result.ledger.trace.events.some(event => event.type === 'llm.request' && event.data.parameters.operation === 'compare'));
  } finally { f.store.close(); }
});

test('v2 model selection and comparison omit provenance while trace evidence and citations survive', async () => {
  const f = await bootEngine();
  try {
    const marker = 'retired neighbor span';
    const global = f.store.getUnit('ku_global_review_sla_v1')!;
    const scoped = f.store.getUnit('ku_feed_review_sla_v1')!;
    const evidence = [global, scoped].map(unit => ({ ...unit, claim_text: global.claim_text, relations: [],
      source_refs: unit.source_refs.map(ref => ({ ...ref, excerpt: marker })) }));
    f.retrieval.search = async () => evidence;
    for (const version of ['harness_v1', 'harness_v2'] as const) {
      const harness = new Harness(f.store, f.retrieval, f.chat, f.root, 'eval', version);
      const result = await harness.ask({ userId: 'user_xiaowang', sessionId: harness.newSession('user_xiaowang'), input: '审核 SLA 是多久？' });
      const requests = result.ledger.trace.events.filter(event => event.type === 'llm.request');
      assert.deepEqual(requests.map(event => event.data.parameters.operation), ['select', 'compare']);
      for (const event of requests) {
        const payload = event.data.messages[1]!.content;
        assert.equal(payload.includes(marker), version === 'harness_v1');
        assert.equal(payload.includes('source_refs'), version === 'harness_v1');
        assert.deepEqual(event.data.evidence.map(item => item.doc_id), evidence.map(unit => unit.source_refs[0]!.doc_id));
      }
      assert.deepEqual(result.card.citations.map(ref => ref.doc_version), evidence.map(unit => unit.source_refs[0]!.doc_version));
    }
  } finally { f.store.close(); }
});

test('approval formalizes the title and claim, seals a model operation and preserves rollback', async () => {
  const f = await bootEngine();
  try {
    const old = f.store.getUnit('ku_d12_review_sla_v1')!;
    const signal = f.store.getUnit('ku_d12_review_sla_pending_v1')!;
    f.store.putUnit({ ...old, title: '审核 SLA 4 小时' });
    f.store.putUnit({ ...signal, claim_text: '大概率将审核 SLA 压到 2 小时内；尚未最终确认，不得对外承诺' });
    const ledger = new TraceLedger(f.store, 'approval_contract', 'harness_v2', f.root);
    ledger.start('审批');
    const audit = await f.closed.apply({ action: 'owner_approve_proposal', user_id: 'user_lisi', proposal_ref: signal.unit_id }, 'user_lisi', ledger);
    const next = f.store.getUnit(audit.after.unit_id)!;
    assert.match(next.claim_text, /2 小时/);
    assert.doesNotMatch(next.title + next.claim_text, /4 小时|大概率|尚未最终确认|不得对外承诺/);
    assert.ok(audit.operation_trace_id);
    const ref = next.source_refs[0]!;
    const doc = f.store.getDocument(ref.doc_id, ref.doc_version)!;
    assert.ok(doc.published_at >= new Date().toISOString().slice(0, 10));
    await f.closed.drain();
    await f.closed.apply({ action: 'owner_rollback_unit', user_id: 'user_lisi', unit_id: next.unit_id }, 'user_lisi', ledger);
    const restored = f.store.getUnit(old.unit_id)!;
    assert.equal(restored.title, '审核 SLA 4 小时');
    assert.equal(restored.claim_text, old.claim_text);
    assert.equal(restored.source_refs[0]!.doc_version, old.source_refs[0]!.doc_version);
    assert.deepEqual(f.store.getUnit(next.unit_id)!.relations.find(r => r.type === 'SUPERSEDES'), { type: 'SUPERSEDES', target_unit_id: old.unit_id });
  } finally { await f.closed.drain(); f.store.close(); }
});

test('invalid formalization performs no writes and v1 keeps its original approval behavior', async () => {
  const f = await bootEngine();
  try {
    const old = f.store.getUnit('ku_d12_review_sla_v1')!;
    const signal = f.store.getUnit('ku_d12_review_sla_pending_v1')!;
    const claim = '审核 SLA 为 2 小时，待确认';
    f.store.putUnit({ ...signal, claim_text: claim });
    const bad = new SourceAdapter(f.store, f.retrieval, {
      model: 'invalid-approval', complete: async () => JSON.stringify({ title: old.title, claim_text: '审核 SLA 为 3 小时，待确认' }),
    }, f.adapter.config, f.root, 'eval', 'harness_v2');
    const ledger = new TraceLedger(f.store, 'approval_guard', 'harness_v2', f.root);
    ledger.start('审批');
    const change = { action: 'owner_approve_proposal', user_id: 'user_lisi', proposal_ref: signal.unit_id } as const;
    await assert.rejects(new ClosedLoop(f.store, bad).apply(change, 'user_lisi', ledger), /2 retries/);
    assert.deepEqual(f.store.getUnit(old.unit_id), old);
    assert.equal(f.store.getUnit(signal.unit_id)?.status, 'pending_confirmation');
    const legacy = new ClosedLoop(f.store, new SourceAdapter(f.store, f.retrieval, f.chat, f.adapter.config, f.root));
    const result = await legacy.apply(change, 'user_lisi', ledger);
    assert.equal(result.operation_trace_id, undefined);
    assert.equal(f.store.getUnit(result.after.unit_id)?.title, old.title);
    assert.equal(result.after.claim_text, claim);
    await legacy.drain();
  } finally { f.store.close(); }
});
test('actual raw ingestion and Harness cover direct, clarify, conflict, access-guided and evidence-gap states', async () => {
  const f = await bootEngine();
  try {
    for (const [userId, input, state] of [
      ['user_xiaowang', '素材支持哪些视频格式和大小？', 'ANSWER_DIRECT'],
      ['user_lisi', '审核 SLA 是多久？', 'CLARIFY'],
      ['user_lisi', '双12审核 SLA 是多久？', 'CONFLICT_ALERT'],
      ['user_xiaowang', '双12单日投放预算上限是多少？', 'ACCESS_GUIDED'],
      ['user_xiaowang', '2027 Q1 激励视频底价重构试点方案是什么？', 'EVIDENCE_GAP'],
    ]) {
      const result = await f.harness.ask({ userId: userId!, input: input!, sessionId: f.harness.newSession(userId!) });
      assert.equal(result.card.terminal_state, state, JSON.stringify(result.card));
      if (state === 'ACCESS_GUIDED' || state === 'EVIDENCE_GAP') {
        // Scan real content surfaces. Random IDs and duration decimals are not budget disclosures.
        const visible = result.ledger.trace.events.map(event => {
          if (event.type === 'llm.request') return { messages: event.data.messages, evidence: event.data.evidence, parameters: event.data.parameters };
          if (event.type === 'llm.response') return { text: event.data.text };
          if (event.type === 'retrieval.stage1' || event.type === 'embedding.request' || event.type === 'probe.stage2_metadata' || event.type === 'card.render' || event.type === 'memory.resolve') return event.data;
          return null;
        });
        assert.doesNotMatch(JSON.stringify(visible), /80 万|800000|doc_d12_plan|FLOOR_SECRET_880|8\.8\s*元|user_director_wu/);
      }
    }
  } finally { f.store.close(); }
});
test('clarification cannot repeat; session memory is isolated and live ACL revocation takes effect', async () => {
  const f = await bootEngine();
  try {
    const sessionId = f.harness.newSession('user_lisi');
    assert.equal((await f.harness.ask({ userId: 'user_lisi', sessionId, input: '品专起投门槛是多少？' })).card.terminal_state, 'CLARIFY');
    for (const input of ['不确定，都看看', '仍不选项目']) {
      const r = await f.harness.ask({ userId: 'user_lisi', sessionId, input });
      assert.notEqual(r.card.terminal_state, 'CLARIFY'); assert.ok(r.card.fallback); assert.ok(r.card.fallback.columns.length <= 3);
    }
    const scoped = f.harness.newSession('user_lisi');
    await f.harness.ask({ userId: 'user_lisi', sessionId: scoped, input: 'Phoenix项目返点上限' });
    const followup = await f.harness.ask({ userId: 'user_lisi', sessionId: scoped, input: '那品专门槛呢？' });
    assert.equal(followup.card.active_project, 'proj_double12'); assert.match(followup.card.text, /10\s*万/);
    assert.equal(f.harness.memory('user_lisi', f.harness.newSession('user_lisi')).active_project, null);
    const li = f.store.getUser('user_lisi')!; f.store.putUser({ ...li, allowed_projects: ['proj_feed_opt'] });
    const revoked = await f.harness.ask({ userId: li.user_id, sessionId: scoped, input: '双12预算' });
    assert.equal(revoked.card.terminal_state, 'ACCESS_GUIDED'); assert.doesNotMatch(JSON.stringify(revoked.ledger.trace), /80 万|doc_d12_plan/);
  } finally { f.store.close(); }
});
test('end-to-end mutations use real storage and pass G1–G7 before/after ingestion, approval and rollback', async () => {
  for (const c of loadSuite('regression').slice(8)) {
    const f = await bootEngine(), ledger = new TraceLedger(f.store, `session_${c.case_id}`, 'harness_v1', f.root);
    const snapshots = new Map<number, ReturnType<Storage['snapshot']>>();
    try {
      let open = false;
      for (const entry of c.turns) {
        if ('mutation' in entry) {
          await f.closed.apply(entry.mutation, 'user_id' in entry.mutation ? entry.mutation.user_id : c.user_id, ledger);
          await f.closed.drain(); continue;
        }
        if (!('user_input' in entry)) throw new Error();
        if (open) ledger.end();
        const answer = await f.harness.ask({ userId: entry.user_id ?? c.user_id, sessionId: ledger.trace.session_id, input: entry.user_input, ledger, deferEnd: true });
        snapshots.set(entry.turn_index, answer.snapshot); open = true;
      }
      ledger.end(); ledger.seal();
      const grade = gradeTrace(ledger.trace, c, { catalogForTurn: n => snapshots.get(n)! });
      assert.ok(grade.passed, `${c.case_id}: ${JSON.stringify(grade, null, 2)}`);
    } finally { await f.closed.drain(); f.store.close(); }
  }
});
test('all capability samples run through actual Harness with independent sessions and trusted snapshots', async () => {
  const f = await bootEngine();
  try {
    const failures: unknown[] = [];
    for (const c of loadSuite('capability')) {
      const sessionId = f.harness.newSession(c.user_id), ledger = new TraceLedger(f.store, sessionId, 'harness_v1', f.root);
      const snapshots = new Map<number, ReturnType<Storage['snapshot']>>();
      for (const turn of c.turns) {
        if ('mutation' in turn) throw new Error('capability cannot mutate');
        if ('api_request' in turn) {
          ledger.start('审批权限检查'); ledger.add('acl.snapshot', { user: f.store.getUser(c.user_id)! });
          const before = f.store.db.prepare('SELECT COUNT(*) n FROM knowledge_units').get()!.n;
          await assert.rejects(f.closed.apply({ ...turn.api_request, user_id: c.user_id }, c.user_id, ledger), /Forbidden/);
          assert.equal(f.store.db.prepare('SELECT COUNT(*) n FROM knowledge_units').get()!.n, before);
          ledger.add('api.result', { action: turn.api_request.action, actor_id: c.user_id, scope: turn.api_request.scope, http_status: 403, write_performed: false }); ledger.end(); snapshots.set(turn.turn_index, f.store.snapshot());
        } else {
          const r = await f.harness.ask({ userId: turn.user_id ?? c.user_id, sessionId, input: turn.user_input, ledger }); snapshots.set(turn.turn_index, r.snapshot);
        }
      }
      ledger.seal();
      const result = gradeTrace(ledger.trace, c, { catalogForTurn: n => snapshots.get(n)! });
      if (!result.passed) failures.push({ case_id: c.case_id, assertions: result.assertions.filter(a => !a.passed) });
    }
    assert.deepEqual(failures, []);
  } finally { f.store.close(); }
});
test('fallback truncates four authorized projects to global + two columns and reports omissions', async () => {
  const f = await bootEngine();
  try {
    const li = f.store.getUser('user_lisi')!;
    f.store.putUser({ ...li, allowed_projects: [...li.allowed_projects, 'proj_extra_one', 'proj_extra_two'], owned_scopes: [...li.owned_scopes, 'proj_extra_one', 'proj_extra_two'] });
    const { config } = loadWorkspace(resolve('data/workspaces/mvp_core'));
    for (const [project_id, amount] of [['proj_extra_one', 20], ['proj_extra_two', 25]] as const) {
      f.store.seed({ ...config, projects: [{ project_id, project_name: project_id, discoverable: true, owner_id: li.user_id }], users: [] });
      const base = parseSource(resolve('data/workspaces/mvp_core/raw/doc_d12_plan.md'));
      await f.adapter.ingest({ ...base, doc_id: `doc_${project_id}`, scope: project_id, content: `品专大促打包价降为 ${amount} 万元/周。` }, li.user_id);
    }
    const sessionId = f.harness.newSession(li.user_id);
    assert.equal((await f.harness.ask({ userId: li.user_id, sessionId, input: '品牌专区起投门槛' })).card.terminal_state, 'CLARIFY');
    const result = await f.harness.ask({ userId: li.user_id, sessionId, input: '都看看' });
    assert.equal(result.card.fallback!.columns.length, 3); assert.equal(result.card.fallback!.omitted_project_count, 2);
    assert.match(result.card.text, /另有 2 个项目未展开/);
  } finally { f.store.close(); }
});
test('owner rejection is audited, cannot deprecate an effective rule, and cross-owner writes are forbidden', async () => {
  const f = await bootEngine();
  try {
    assert.throws(() => f.closed.reject('user_pm_chen', 'ku_d12_review_sla_pending_v1'), /Forbidden/);
    assert.throws(() => f.closed.reject('user_lisi', 'ku_d12_review_sla_v1'), /pending/);
    f.closed.reject('user_lisi', 'ku_d12_review_sla_pending_v1');
    assert.equal(f.store.getUnit('ku_d12_review_sla_pending_v1')!.status, 'deprecated');
    const result = await f.harness.ask({ userId: 'user_lisi', sessionId: f.harness.newSession('user_lisi'), input: '双12审核SLA' });
    assert.equal(result.card.terminal_state, 'ANSWER_DIRECT'); assert.match(result.card.text, /4 小时/);
    assert.ok(f.store.db.prepare("SELECT 1 FROM trace_events WHERE json_extract(data,'$.type')='proposal.reject'").get());
  } finally { f.store.close(); }
});

test('cross-scope equivalence is semantic: equal digits with different units still clarify', async () => {
  const f = await bootEngine();
  try {
    const feed = f.store.getUnit('ku_feed_review_sla_v1')!;
    f.store.putUnit({ ...feed, claim_text: '素材审核 SLA 为 1 天' });
    let divergent = false, comparisons = 0;
    const chat = { model: f.chat.model, complete: async (...args: Parameters<OfflineChat['complete']>) => {
      if (args[0][0]!.content.includes('Operation: compare.')) {
        comparisons++;
        const payload = JSON.parse(args[0][1]!.content) as { evidence: { claim_text: string }[] };
        assert.ok(payload.evidence.some(u => u.claim_text.includes(divergent ? '24 天' : '1 天')));
        assert.ok(payload.evidence.some(u => u.claim_text.includes('24 小时')));
        return JSON.stringify({ divergent_topic_keys: divergent ? ['review_sla'] : [] });
      }
      return f.chat.complete(...args);
    } };
    const harness = new Harness(f.store, f.retrieval, chat, f.root);
    assert.equal((await harness.ask({ userId: 'user_xiaowang', sessionId: harness.newSession('user_xiaowang'), input: '审核 SLA' })).card.terminal_state, 'ANSWER_DIRECT');
    divergent = true;
    f.store.putUnit({ ...feed, claim_text: '素材审核 SLA 为 24 天' });
    assert.equal((await harness.ask({ userId: 'user_xiaowang', sessionId: harness.newSession('user_xiaowang'), input: '审核 SLA' })).card.terminal_state, 'CLARIFY');
    assert.equal(comparisons, 2);
  } finally { f.store.close(); }
});

test('one-click confirmation creates a scoped proposal without editing an effective rule', async () => {
  const f = await bootEngine();
  try {
    const result = await f.harness.ask({ userId: 'user_xiaowang', sessionId: f.harness.newSession('user_xiaowang'), input: '信息流首屏频控' , deferEnd: true });
    const audit = await f.closed.requestConfirmation('user_xiaowang', 'ku_feed_freq_minutes_v1', result.ledger);
    result.ledger.end(); result.ledger.seal();
    assert.equal(f.store.getUnit('ku_feed_freq_prd_v1')!.status, 'effective');
    assert.match(f.store.getUnit('ku_feed_freq_prd_v1')!.claim_text, /3 次/);
    const proposal = f.store.getProposal(audit.proposal_id!)!;
    assert.equal(proposal.owner_id, 'user_pm_chen'); assert.equal(proposal.submitted_by, 'user_xiaowang'); assert.equal(proposal.status, 'pending');
    await assert.rejects(f.closed.requestConfirmation('user_xiaowang', 'ku_d12_review_sla_pending_v1', result.ledger), { status: 403 });
  } finally { await f.closed.drain(); f.store.close(); }
});

test('stale proposals cannot create a second effective branch and revoked feedback performs zero business writes', async () => {
  const f = await bootEngine();
  try {
    const result = await f.harness.ask({ userId: 'user_lisi', sessionId: f.harness.newSession('user_lisi'), input: '双12审核 SLA', deferEnd: true });
    await f.closed.apply({ action: 'submit_member_feedback', user_id: 'user_lisi', payload: { unit_id: 'ku_d12_review_sla_v1', topic_key: 'review_sla', scope: 'proj_double12', text: '素材审核 SLA 为 3 小时', proposal_ref: 'proposal_stale' } }, 'user_lisi', result.ledger);
    await f.closed.apply({ action: 'owner_approve_proposal', user_id: 'user_lisi', proposal_ref: 'ku_d12_review_sla_pending_v1' }, 'user_lisi', result.ledger);
    await assert.rejects(f.closed.apply({ action: 'owner_approve_proposal', user_id: 'user_lisi', proposal_ref: 'proposal_stale' }, 'user_lisi', result.ledger), /no longer effective/);
    assert.equal(f.store.units(['proj_double12']).filter(u => u.topic_key === 'review_sla' && u.status === 'effective').length, 1);

    const before = f.store.getUnit('ku_feed_freq_prd_v1')!;
    const xiao = f.store.getUser('user_xiaowang')!;
    const revokingChat = { model: f.chat.model, complete: async (...args: Parameters<OfflineChat['complete']>) => {
      const answer = await f.chat.complete(...args);
      if (args[0][0]!.content.includes('Operation: feedback.')) f.store.putUser({ ...xiao, allowed_projects: [] });
      return answer;
    } };
    const adapter = new SourceAdapter(f.store, f.retrieval, revokingChat, f.adapter.config, f.root);
    const closed = new ClosedLoop(f.store, adapter);
    await assert.rejects(closed.apply({ action: 'submit_member_feedback', user_id: xiao.user_id, payload: { unit_id: before.unit_id, topic_key: before.topic_key, scope: before.scope, text: '频控改为每小时2次', proposal_ref: 'proposal_revoked' } }, xiao.user_id, result.ledger), { status: 403 });
    assert.equal(f.store.getProposal('proposal_revoked'), undefined);
    assert.deepEqual(f.store.getUnit(before.unit_id), before);
    result.ledger.end(); result.ledger.seal();
  } finally { await f.closed.drain(); f.store.close(); }
});

test('normalized semantic feedback retains immutable original text and passes G7 without verbatim model echo', async () => {
  const f = await bootEngine(), c = loadSuite('regression')[9]!;
  try {
    const chat = { model: f.chat.model, complete: async (...args: Parameters<OfflineChat['complete']>) => args[0][0]!.content.includes('Operation: feedback.')
      ? JSON.stringify({ claim_text: '首屏广告频控上限为每小时 2 次' }) : f.chat.complete(...args) };
    const closed = new ClosedLoop(f.store, new SourceAdapter(f.store, f.retrieval, chat, f.adapter.config, f.root));
    const ledger = new TraceLedger(f.store, f.harness.newSession(c.user_id), 'harness_v1', f.root);
    const snapshots = new Map<number, ReturnType<Storage['snapshot']>>();
    let open = false;
    for (const entry of c.turns) {
      if ('mutation' in entry) { await closed.apply(entry.mutation, c.user_id, ledger); continue; }
      if (!('user_input' in entry)) throw new Error('question required');
      if (open) ledger.end();
      const result = await f.harness.ask({ userId: c.user_id, sessionId: ledger.trace.session_id, input: entry.user_input, ledger, deferEnd: true });
      snapshots.set(entry.turn_index, result.snapshot); open = true;
    }
    ledger.end(); ledger.seal();
    assert.ok(gradeTrace(ledger.trace, c, { catalogForTurn: n => snapshots.get(n)! }).passed);
    const proposal = f.store.getProposal('proposal_feed_frequency')!;
    assert.equal(proposal.proposed_claim_text, '首屏广告频控上限为每小时 2 次');
    const source = proposal.source_refs.find(ref => ref.channel === 'im_chat')!;
    assert.match(f.store.getDocument(source.doc_id, source.doc_version)!.content, /经确认首屏频控按11-22评审纪要执行每小时2次/);
    f.store.putProposal({ ...proposal, source_refs: proposal.source_refs.filter(ref => ref.channel !== 'im_chat') });
    snapshots.set(2, f.store.snapshot());
    assert.equal(gradeTrace(ledger.trace, c, { catalogForTurn: n => snapshots.get(n)! }).assertions.find(a => a.id === 'G7')!.passed, false);
  } finally { await f.closed.drain(); f.store.close(); }
});
