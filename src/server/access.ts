import { authorizeRead, filterRelations, ForbiddenError, readScopes, userFor } from '../core/acl.js';
import type { Runtime } from '../core/runtime.js';
import type { AnswerCard, KnowledgeUnit, Trace, User } from '../core/types.js';
import { normalizeTerm } from '../core/text.js';
import { isDeepStrictEqual } from 'node:util';

export function scoped(runtime: Runtime, user: User, scope?: string, historical = false) {
  if (scope !== undefined) {
    authorizeRead(user, scope, historical);
    if (!runtime.store.getProject(scope)) throw new ForbiddenError();
    return [scope];
  }
  return readScopes(user, historical);
}

export function requireReadable<T extends { scope: string }>(user: User, value: T | undefined, historical = true): T {
  if (!value) throw new ForbiddenError();
  authorizeRead(user, value.scope, historical);
  return value;
}

export function visibleUnit(runtime: Runtime, user: User, unit: KnowledgeUnit) {
  const { store } = runtime;
  const visible = filterRelations(store, user, unit, true);
  return { ...visible, source_refs: visible.source_refs.filter(ref => store.getDocument(ref.doc_id, ref.doc_version)?.scope === unit.scope) };
}

export function citations(runtime: Runtime, user: User, card: AnswerCard) {
  return card.citations.map(citation => {
    const unit = requireReadable(user, runtime.store.getUnit(citation.unit_id), citation.usage === 'historical');
    const doc = requireReadable(user, runtime.store.getDocument(citation.doc_id, citation.doc_version), citation.usage === 'historical');
    const ref = unit.source_refs.find(ref => ref.doc_id === citation.doc_id && ref.doc_version === citation.doc_version &&
      ref.channel === citation.channel);
    if (!ref || doc.scope !== unit.scope || doc.channel !== ref.channel) throw new ForbiddenError();
    return { ...citation, doc_title: doc.title, published_at: doc.published_at, locator: ref.locator, excerpt: ref.excerpt,
      scope: unit.scope, status: unit.status, authority_tier: unit.authority_tier };
  });
}

export function traceVisible(runtime: Runtime, user: User, trace: Trace) {
  const { store } = runtime;
  if (trace.workspace_id !== store.workspace || trace.system_id !== runtime.harness.system) return false;
  const scopes = new Set(readScopes(user, true));
  const snapshots = trace.events.filter(event => event.type === 'acl.snapshot');
  if (snapshots.length === 0 || snapshots.some(({ data }) => data.user.user_id !== user.user_id ||
    [...readScopes(data.user, true), ...data.user.owned_scopes].some(scope => !scopes.has(scope)))) return false;
  if (trace.events.some(event => event.type === 'acl.desync_error')) return false;

  // The trace includes nested provider payloads and action/metadata scopes, not only citations.
  const serialized = JSON.stringify(trace.events);
  const discoverable = new Map(store.projects(true).map(project => [project.project_id, project]));
  const scopedEvents = trace.events.map(event => {
    if (event.type === 'probe.stage2_metadata') return { ...event, data: {
      projects: event.data.projects.filter(project => !isDeepStrictEqual(project, discoverable.get(project.project_id))),
    } };
    if (event.type !== 'card.render' || event.data.card.terminal_state !== 'ACCESS_GUIDED') return event;
    const action_buttons = event.data.card.action_buttons.map(button =>
      button.action === 'request_access' && discoverable.get(button.scope)?.owner_id === button.owner_id
        ? { ...button, scope: undefined } : button);
    return { ...event, data: { card: { ...event.data.card, action_buttons } } };
  });
  const scopeIds = JSON.stringify(scopedEvents).match(/\bproj_[\w-]+/gu) ?? [];
  if (scopeIds.some(scope => !scopes.has(scope))) return false;
  const normalized = normalizeTerm(serialized);
  if (store.projects().some(project => !project.discoverable && !scopes.has(project.project_id) &&
    [project.project_name, ...runtime.retrieval.aliases.project_aliases.filter(alias => alias.project_id === project.project_id)
      .flatMap(alias => [alias.canonical_name, ...alias.aliases])].some(name => normalized.includes(normalizeTerm(name))))) return false;
  for (const ref of new Set(serialized.match(/\b(?:doc|ku|proposal)_[\w-]+/gu) ?? [])) {
    const scope = ref.startsWith('doc_') ? store.documentScope(ref) : ref.startsWith('ku_') ? store.unitScope(ref) : store.proposalScope(ref);
    if (scope && !scopes.has(scope)) return false;
  }
  return trace.events.every(event => {
    if (event.type === 'retrieval.stage1' || event.type === 'llm.request')
      return event.data.evidence.every(item => scopes.has(item.scope) && store.documentScope(item.doc_id) === item.scope &&
        store.unitScope(item.unit_id) === item.scope);
    if (event.type === 'mutation.apply' || event.type === 'proposal.reject' || event.type === 'api.result')
      return scopes.has(event.data.scope);
    if (event.type === 'probe.stage2_metadata') return event.data.projects.every(project =>
      isDeepStrictEqual(project, discoverable.get(project.project_id)));
    if (event.type !== 'card.render') return true;
    const { card } = event.data;
    return card.action_buttons.every(button => scopes.has(button.scope) ||
      (card.terminal_state === 'ACCESS_GUIDED' && button.action === 'request_access' &&
        discoverable.get(button.scope)?.owner_id === button.owner_id)) &&
      (card.clarify_options ?? []).every(option => option.scope === null || scopes.has(option.scope)) &&
      (card.fallback?.columns ?? []).every(column => scopes.has(column.scope)) &&
      card.citations.every(ref => {
        const scope = store.getDocument(ref.doc_id, ref.doc_version)?.scope;
        return scope !== undefined && scopes.has(scope) && scope === store.unitScope(ref.unit_id);
      });
  });
}

export function traceFor(runtime: Runtime, user: User, traceId: string) {
  const trace = runtime.store.getTrace(traceId);
  if (!trace || !traceVisible(runtime, userFor(runtime.store, user.user_id), trace)) throw new ForbiddenError();
  return trace;
}

export function jobsFor(runtime: Runtime, user: User, scopes: string[]) {
  return runtime.store.regressionJobs(scopes).map(({ data, ...job }) => {
    const traceId = typeof data === 'object' && data !== null && 'trace_id' in data ? data.trace_id : undefined;
    const trace = typeof traceId === 'string' ? runtime.store.getTrace(traceId) : undefined;
    return { ...job, result: job.status === 'pending' ? null : { passed: job.status === 'passed',
      ...(trace && traceVisible(runtime, user, trace) ? { trace_id: trace.trace_id } : {}) } };
  });
}
