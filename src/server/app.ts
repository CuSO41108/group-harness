import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { authorizeOwner, authorizeRead, ForbiddenError, readScopes, userFor } from '../core/acl.js';
import { TraceLedger } from '../core/trace.js';
import { normalizeSource } from '../core/storage.js';
import type { Runtime } from '../core/runtime.js';
import type { Mutation, User } from '../core/types.js';
import { traceMarkdown } from '../eval/report.js';
import { citations, jobsFor, requireReadable, scoped, traceFor, traceVisible, visibleUnit } from './access.js';
import type { RuntimeManager } from './runtime-manager.js';
import { id, schemas } from './schemas.js';
import { demoPresets } from './presets.js';

class Conflict extends Error {
  constructor(readonly details?: { linked: false; document_id: string }) { super('Operation conflicts with current state'); }
}
class InvalidJson extends Error {}
const stateConflict = /^(?:proposal identity already exists|feedback target (?:is no longer effective|changed during parsing)|proposal is not pending or its target is no longer effective|approval target or proposal changed during formalization|only pending proposals may be rejected|no active rollback chain|new message did not produce a linked pending signal|confirmation requires a linked effective rule|document version is already ingested|immutable document version collision|Reset unavailable)$/u;
const errorBody = (code: string, message: string) => ({ error: { code, message } });
const freshId = (prefix: string) => prefix + randomUUID().replaceAll('-', '');
const scopeFor = (runtime: Runtime, ref: string) => runtime.store.proposalScope(ref) ?? runtime.store.unitScope(ref);

async function mutate(runtime: Runtime, user: User, label: string, action: (ledger: TraceLedger) => ReturnType<Runtime['closedLoop']['apply']>) {
  const ledger = new TraceLedger(runtime.store, freshId('operation_'), runtime.harness.system, runtime.harness.traceRoot);
  ledger.start(label);
  ledger.add('acl.snapshot', { user });
  try {
    const audit = await action(ledger);
    return { audit, trace_id: ledger.trace.trace_id, operation_trace_id: audit.operation_trace_id ?? null };
  } finally { ledger.end(); ledger.seal(); }
}

export function createApp({ manager, corsOrigin = 'http://localhost:5173,http://127.0.0.1:5173', staticDir = resolve('dist/web') }:
  { manager: RuntimeManager; corsOrigin?: string; staticDir?: string }) {
  const app = new Hono();
  app.use('/api/*', async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });
  app.use('/api/*', cors({ origin: corsOrigin.split(',').map(origin => origin.trim()).filter(Boolean), allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'X-User-Id'] }));
  app.onError((error, c) => {
    if (error instanceof ForbiddenError) return c.json(errorBody('FORBIDDEN', 'Access denied'), 403);
    if (error instanceof InvalidJson || error instanceof z.ZodError) return c.json(errorBody('VALIDATION_ERROR', 'Invalid request'), 400);
    if (error instanceof Conflict || stateConflict.test(error.message)) {
      const { error: body } = errorBody('CONFLICT', 'Operation conflicts with current state');
      return c.json({ error: { ...body, ...(error instanceof Conflict && error.details ? { details: error.details } : {}) } }, 409);
    }
    return c.json(errorBody('INTERNAL_ERROR', 'Internal server error'), 500);
  });
  app.notFound(c => c.json(errorBody('NOT_FOUND', 'Route not found'), 404));

  function route<Q extends z.ZodType, B extends z.ZodType>(method: 'get' | 'post' | 'patch', path: string, query: Q, body: B,
    handler: (c: Context, runtime: Runtime, user: User, q: z.output<Q>, b: z.output<B>) => Response | Promise<Response>) {
    app[method]('/api' + path, c => manager.use(async runtime => {
      const caller = id.safeParse(c.req.header('X-User-Id'));
      if (!caller.success) throw new ForbiddenError();
      const user = userFor(runtime.store, caller.data);
      const params = new URL(c.req.url).searchParams;
      if (params.getAll('user_id').some(value => value !== user.user_id)) throw new ForbiddenError();
      if ([...params].length !== new Set(params.keys()).size) throw new InvalidJson();
      let payload: unknown = {};
      if (method !== 'get') {
        const raw = await c.req.text();
        if (raw) try { payload = JSON.parse(raw) as unknown; } catch { throw new InvalidJson(); }
        if (payload && typeof payload === 'object' && 'user_id' in payload && payload.user_id !== user.user_id)
          throw new ForbiddenError();
      }
      return handler(c, runtime, user, query.parse(Object.fromEntries(params)), body.parse(payload));
    }));
  }
  const noInput = schemas.empty;
  const param = (c: Context, key: string) => id.parse(c.req.param(key));
  const session = (user: User, sessionId: string) => {
    if (!manager.ownsSession(user.user_id, sessionId)) throw new ForbiddenError();
    return sessionId;
  };
  const state = (runtime: Runtime, user: User, sessionId: string) =>
    ({ session_id: sessionId, memory: runtime.harness.memory(user.user_id, sessionId) });
  const grant = (runtime: Runtime, user: User, ref: string) => {
    const scope = scopeFor(runtime, ref);
    if (!scope) throw new ForbiddenError();
    authorizeRead(user, scope);
    authorizeOwner(runtime.store, user.user_id, scope);
    return scope;
  };

  app.get('/api/health', c => manager.use(runtime => {
    noInput.parse(c.req.query());
    return c.json({ ok: true, workspace: runtime.store.workspace, system: runtime.harness.system,
      mode: runtime.mode, offline: manager.offline, ready: true });
  }));
  app.get('/api/users', c => manager.use(({ store }) => {
    noInput.parse(c.req.query());
    return c.json(store.users().map(({ user_id, name, role, allowed_projects }) => ({ user_id, name, role,
      visible_projects: allowed_projects.filter(scope => store.getProject(scope)?.discoverable) })));
  }));
  route('get', '/me', noInput, noInput, (c, { store }, user) => {
    const scopes = readScopes(user, true);
    const projects = store.projects().filter(project => scopes.includes(project.project_id) || project.discoverable)
      .map(project => ({ ...project, accessible: scopes.includes(project.project_id), owner_name: store.getUser(project.owner_id)?.name ?? null }));
    return c.json({ user: { ...user, owned_scopes: user.owned_scopes.filter(scope => scopes.includes(scope)) },
      readable_projects: projects, owned_projects: projects.filter(project => project.accessible && user.owned_scopes.includes(project.project_id)) });
  });
  route('get', '/demo/presets', noInput, noInput, (c, _runtime, user) => c.json(demoPresets(readScopes(user))));
  route('post', '/sessions', noInput, noInput, (c, runtime, user) => c.json(state(runtime, user, manager.openSession(user.user_id)), 201));
  route('get', '/sessions/:sessionId', noInput, noInput, (c, runtime, user) =>
    c.json(state(runtime, user, session(user, param(c, 'sessionId')))));
  route('patch', '/sessions/:sessionId/project', noInput, schemas.project, (c, runtime, user, _q, b) => {
    const sessionId = session(user, param(c, 'sessionId'));
    return c.json({ session_id: sessionId, memory: runtime.harness.setActiveProject(user.user_id, sessionId, b.active_project) });
  });
  route('post', '/chat/ask', noInput, schemas.ask, async (c, runtime, user, _q, b) => {
    const sessionId = b.session_id ? session(user, b.session_id) : manager.openSession(user.user_id);
    const ledger = new TraceLedger(runtime.store, sessionId, runtime.harness.system, runtime.harness.traceRoot);
    let result;
    try { result = await runtime.harness.ask({ userId: user.user_id, sessionId, input: b.input, ledger }); }
    catch (error) { if (ledger.turn) ledger.end(); throw error; }
    finally { if (ledger.turn) ledger.seal(); }
    const live = userFor(runtime.store, user.user_id);
    return c.json({ ...state(runtime, live, sessionId), trace_id: ledger.trace.trace_id, card: result.card,
      resolved_citations: citations(runtime, live, result.card) });
  });
  route('get', '/units', schemas.unitList, noInput, (c, runtime, user, q) =>
    c.json(runtime.store.units(scoped(runtime, user, q.scope, q.include_historical), q.include_historical || Boolean(q.status))
      .filter(unit => (!q.topic_key || unit.topic_key === q.topic_key) && (!q.status || unit.status === q.status))
      .map(unit => visibleUnit(runtime, user, unit))));
  route('get', '/units/:unitId', noInput, noInput, (c, runtime, user) => {
    const unit = visibleUnit(runtime, user, requireReadable(user, runtime.store.getUnit(param(c, 'unitId'))));
    return c.json({ unit, lineage: { supersedes: unit.relations.filter(edge => edge.type === 'SUPERSEDES').map(edge => edge.target_unit_id),
      superseded_by: runtime.store.units([unit.scope], true).filter(candidate => candidate.relations.some(edge =>
        edge.type === 'SUPERSEDES' && edge.target_unit_id === unit.unit_id)).map(candidate => candidate.unit_id) } });
  });
  route('get', '/documents', schemas.scope, noInput, (c, runtime, user, q) =>
    c.json(runtime.store.documentsForScopes(scoped(runtime, user, q.scope, true))));
  route('get', '/documents/:docId', schemas.document, noInput, (c, { store }, user, q) => {
    const document = requireReadable(user, store.getDocument(param(c, 'docId'), q.version));
    return c.json({ document, versions: store.documentVersions(document.doc_id, document.scope) });
  });
  route('post', '/ingest/document', noInput, schemas.ingestDocument, async (c, runtime, user, _q, b) => {
    const { store } = runtime;
    const historical = b.channel === 'history_archive';
    if (historical !== (b.scope === 'history_archive')) throw new InvalidJson();
    authorizeRead(user, b.scope, historical);
    if (historical) {
      if (user.role !== 'owner' || store.getProject(b.scope)?.owner_id !== user.user_id) throw new ForbiddenError();
    } else if (b.channel !== 'im_chat') {
      authorizeOwner(store, user.user_id, b.scope);
    }
    const docId = b.doc_id ?? freshId('doc_upload_');
    const prior = store.getDocument(docId);
    if (prior) {
      authorizeRead(user, prior.scope, prior.scope === 'history_archive');
      if (prior.scope !== b.scope) throw new ForbiddenError();
    }
    const source = normalizeSource({
      doc_id: docId, doc_version: 1, scope: b.scope, title: b.title,
      channel: b.channel === 'project_plan' ? 'prd' : b.channel,
      published_at: b.published_at ?? prior?.published_at ?? new Date().toISOString(),
      group_name: b.group_name, sender: b.sender,
    }, b.content);
    if (prior && (prior.doc_version !== 1 || store.ingestionStatus(docId, 1) !== 'failed' ||
      !isDeepStrictEqual(prior, source))) throw new Conflict();

    const ledger = new TraceLedger(store, freshId('operation_'), runtime.harness.system, runtime.harness.traceRoot);
    ledger.start(`文档接入：${source.title}`);
    ledger.add('acl.snapshot', { user });
    try {
      const { units } = await runtime.adapter.ingest(source, user.user_id, ledger);
      return c.json({ document: store.getDocument(docId, 1)!, units: units.map(unit => visibleUnit(runtime, user, unit)),
        trace_id: ledger.trace.trace_id }, 201);
    } finally { ledger.end(); ledger.seal(); }
  });
  route('post', '/ingest/chat', noInput, schemas.chat, async (c, runtime, user, _q, b) => {
    authorizeRead(user, b.scope);
    const docId = b.doc_id ?? freshId('doc_chat_');
    const prior = runtime.store.getDocument(docId);
    if (prior) {
      authorizeRead(user, prior.scope);
      if (prior.scope !== b.scope) throw new ForbiddenError();
    }
    const timestamp = b.timestamp ?? prior?.published_at ?? new Date().toISOString();
    const payload = { scope: b.scope, group_name: b.group_name, sender: b.sender, text: b.text, timestamp,
      doc_id: docId, doc_version: 1, title: b.title ?? prior?.title ?? '模拟群聊', published_at: timestamp,
      status: 'pending_confirmation', authority_tier: 'chat_informal', channel: 'im_chat' } as const;
    if (prior && (prior.doc_version !== 1 || runtime.store.ingestionStatus(docId, 1) !== 'failed' ||
      !isDeepStrictEqual(prior, normalizeSource(payload, b.text)))) throw new Conflict();
    try {
      return c.json(await mutate(runtime, user, '模拟群聊接入', ledger => runtime.closedLoop.apply({
        action: 'ingest_chat', payload,
      }, user.user_id, ledger)), 201);
    } catch (error) {
      if (error instanceof Error && error.message === 'new message did not produce a linked pending signal')
        throw new Conflict({ linked: false, document_id: docId });
      throw error;
    }
  });
  route('post', '/feedback', noInput, schemas.feedback, async (c, runtime, user, _q, b) => {
    const unit = requireReadable(user, runtime.store.getUnit(b.unit_id), false);
    if (unit.scope !== b.scope || unit.topic_key !== b.topic_key) throw new ForbiddenError();
    const ref = b.proposal_ref ?? freshId('proposal_');
    const existing = runtime.store.getProposal(ref);
    if (existing) { authorizeRead(user, existing.scope); throw new Conflict(); }
    const result = await mutate(runtime, user, '提交纠错', ledger => runtime.closedLoop.apply({ action: 'submit_member_feedback',
      user_id: user.user_id, payload: { unit_id: b.unit_id, topic_key: b.topic_key, scope: b.scope, text: b.text, proposal_ref: ref } }, user.user_id, ledger));
    return c.json({ ...result, proposal: runtime.store.getProposal(ref)! }, 201);
  });
  route('post', '/confirmations', noInput, schemas.confirmation, async (c, runtime, user, _q, b) => {
    requireReadable(user, runtime.store.getUnit(b.unit_id), false);
    const result = await mutate(runtime, user, '发起确认', ledger => runtime.closedLoop.requestConfirmation(user.user_id, b.unit_id, ledger));
    return c.json({ ...result, proposal: runtime.store.getProposal(result.audit.proposal_id!)! }, 201);
  });
  route('get', '/proposals', schemas.proposals, noInput, (c, runtime, user, q) => {
    const scopes = scoped(runtime, user, q.scope);
    const proposals = runtime.store.proposals(scopes).filter(proposal => !q.status || q.status === proposal.status)
      .map(proposal => ({ ...proposal, source_refs: proposal.source_refs.filter(ref =>
        runtime.store.getDocument(ref.doc_id, ref.doc_version)?.scope === proposal.scope) }));
    return c.json({ proposals, pending_signals: q.status && q.status !== 'pending' ? [] :
      runtime.store.units(scopes).filter(unit => unit.status === 'pending_confirmation' && unit.relations.some(edge => {
        const target = edge.type === 'CONFLICTS_WITH' ? runtime.store.getUnit(edge.target_unit_id) : undefined;
        return target?.status === 'effective' && target.scope === unit.scope;
      })).map(unit => visibleUnit(runtime, user, unit)) });
  });
  route('get', '/proposals/:ref', noInput, noInput, (c, { store }, user) => {
    const proposal = requireReadable(user, store.getProposal(param(c, 'ref')), false);
    return c.json({ ...proposal, source_refs: proposal.source_refs.filter(ref =>
      store.getDocument(ref.doc_id, ref.doc_version)?.scope === proposal.scope) });
  });
  for (const action of ['approve', 'rollback'] as const) {
    route('post', action === 'approve' ? '/proposals/:ref/approve' : '/units/:ref/rollback', schemas.waitQuery, schemas.waitBody,
      async (c, runtime, user, q, b) => {
        const ref = param(c, 'ref');
        const scope = action === 'approve' ? grant(runtime, user, ref)
          : requireReadable(user, runtime.store.getUnit(ref), false).scope;
        if (action === 'rollback') {
          authorizeOwner(runtime.store, user.user_id, scope);
          if (scopeFor(runtime, ref) !== scope) throw new ForbiddenError();
        }
        if (q.await_regression !== undefined && b.await_regression !== undefined && q.await_regression !== b.await_regression)
          throw new InvalidJson();
        const before = new Set(runtime.store.regressionJobs([scope]).map(job => job.job_id));
        const mutation: Mutation = action === 'approve' ? { action: 'owner_approve_proposal', user_id: user.user_id, proposal_ref: ref }
          : { action: 'owner_rollback_unit', user_id: user.user_id, unit_id: ref };
        const result = await mutate(runtime, user, action === 'approve' ? '批准采纳' : '回退条款',
          ledger => runtime.closedLoop.apply(mutation, user.user_id, ledger));
        if (b.await_regression ?? q.await_regression ?? true) await runtime.closedLoop.drain();
        const live = userFor(runtime.store, user.user_id);
        const unit = visibleUnit(runtime, live, requireReadable(live, runtime.store.getUnit(result.audit.after.unit_id)));
        return c.json({ ...result, ...(action === 'approve' ? { updated_unit: unit } : { restored_unit: unit }),
          regression_jobs: jobsFor(runtime, live, scoped(runtime, live, scope, true)).filter(job => !before.has(job.job_id)) });
      });
  }
  route('post', '/proposals/:ref/reject', noInput, noInput, (c, runtime, user) => {
    const ref = param(c, 'ref'); grant(runtime, user, ref);
    return c.json(runtime.closedLoop.reject(user.user_id, ref));
  });
  route('get', '/traces', schemas.traces, noInput, (c, runtime, user, q) => {
    const rows = [];
    for (const trace of runtime.store.listTraces()) {
      if (!traceVisible(runtime, user, trace)) continue;
      rows.push({ trace_id: trace.trace_id, session_id: trace.session_id, system_id: trace.system_id, started_at: trace.events[0]!.timestamp,
        turns: trace.events.filter(event => event.type === 'turn.start').length,
        terminal_states: trace.events.flatMap(event => event.type === 'state.transition' ? [event.data.terminal_state] : []),
        event_count: trace.events.length, actor_user_ids: [...new Set(trace.events.flatMap(event =>
          event.type === 'acl.snapshot' ? [event.data.user.user_id] : event.type === 'mutation.apply' ? [event.data.actor_id] : []))] });
      if (rows.length >= (q.limit ?? 20)) break;
    }
    return c.json(rows);
  });
  route('get', '/traces/:traceId', noInput, noInput, (c, runtime, user) => c.json(traceFor(runtime, user, param(c, 'traceId'))));
  route('get', '/traces/:traceId/markdown', noInput, noInput, (c, runtime, user) =>
    c.body(traceMarkdown(traceFor(runtime, user, param(c, 'traceId'))), 200, { 'Content-Type': 'text/markdown; charset=utf-8' }));
  route('get', '/regression-jobs', schemas.jobs, noInput, (c, runtime, user, q) =>
    c.json(jobsFor(runtime, user, scoped(runtime, user, q.scope)).filter(job => !q.topic_key || job.topic_key === q.topic_key)));
  route('post', '/workspace/reset', noInput, noInput, async (c, runtime, user) => {
    authorizeOwner(runtime.store, user.user_id, 'global');
    await manager.reset();
    return c.json({ ok: true });
  });

  if (existsSync(resolve(staticDir, 'index.html'))) {
    const assets = serveStatic({ root: staticDir }), fallback = serveStatic({ path: resolve(staticDir, 'index.html') });
    const isApi = (path: string) => path === '/api' || path.startsWith('/api/');
    app.get('*', (c, next) => isApi(c.req.path) ? next() : assets(c, next));
    app.get('*', (c, next) => isApi(c.req.path) ? next() : fallback(c, next));
  } else app.get('/', c => c.json({ ok: true, service: 'team-knowledge-harness', api_base: '/api', web_built: false }));
  return app;
}
