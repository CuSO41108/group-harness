import type { KnowledgeUnit, User } from './types.js';
import type { Storage } from './storage.js';
import { normalizeTerm as normalize } from './text.js';
export class ForbiddenError extends Error { readonly status = 403; constructor() { super('Forbidden'); } }
export function userFor(store: Storage, id: string): User { const user = store.getUser(id); if (!user) throw new ForbiddenError(); return user; }
export const readScopes = (user: User, historical = false) => [...new Set(['global', ...user.allowed_projects, ...(historical ? ['history_archive'] : [])])];
export function authorizeRead(user: User, scope: string, historical = false) { if (!readScopes(user, historical).includes(scope)) throw new ForbiddenError(); }
export function authorizeOwner(store: Storage, userId: string, scope: string) {
  const user = userFor(store, userId);
  if (user.role !== 'owner' || !user.owned_scopes.includes(scope) || store.getProject(scope)?.owner_id !== userId) throw new ForbiddenError();
  return user;
}
export function filterRelations(store: Storage, user: User, unit: KnowledgeUnit, historical = false): KnowledgeUnit {
  const scopes = readScopes(user, historical);
  return { ...unit, relations: unit.relations.filter(r => scopes.includes(store.unitScope(r.target_unit_id) ?? '')) };
}
export function metadataProbe(store: Storage, user: User, query: string, aliases: { project_aliases: { project_id: string; canonical_name: string; aliases: string[] }[] }, topics: string[]) {
  user = userFor(store, user.user_id);
  const readable = readScopes(user);
  const exclusiveTopics = topics.filter(topic => !store.db.prepare(`SELECT 1 FROM project_topics WHERE topic_key=? AND project_id IN (${readable.map(() => '?').join(',')}) LIMIT 1`).get(topic, ...readable));
  // Reads only the dedicated metadata tables. Never calls document/KU getters.
  return store.projects(true).filter(p => !readScopes(user).includes(p.project_id)).filter(p => {
    const names = aliases.project_aliases.find(a => a.project_id === p.project_id);
    const named = [p.project_name, ...(names ? [names.canonical_name, ...names.aliases] : [])].some(n => normalize(query).includes(normalize(n)));
    const topicHit = exclusiveTopics.some(t => store.db.prepare('SELECT 1 FROM project_topics WHERE project_id=? AND topic_key=?').get(p.project_id, t));
    return named || topicHit;
  });
}
