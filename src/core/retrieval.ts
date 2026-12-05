import { z } from 'zod';
import { AliasRegistrySchema, type KnowledgeUnit, type User } from './types.js';
import { Storage, tokenize } from './storage.js';
import { readScopes, filterRelations, userFor } from './acl.js';
import { digest, type EmbeddingModel } from './providers.js';
import type { TraceLedger } from './trace.js';
import { normalizeTerm as norm } from './text.js';
export function cosine(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]! * b[i]!; aa += a[i]! ** 2; bb += b[i]! ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}
export class Retrieval {
  readonly aliases: z.infer<typeof AliasRegistrySchema>;
  constructor(readonly store: Storage, aliases: unknown, readonly embedding: EmbeddingModel) { this.aliases = AliasRegistrySchema.parse(aliases); }
  expand(query: string) {
    const matches = this.aliases.concepts.filter(c => [c.canonical_name, ...c.aliases].some(a => norm(query).includes(norm(a))));
    return [query, ...matches.flatMap(c => [c.canonical_name, ...c.aliases])].join(' ');
  }
  topics(query: string) {
    return this.aliases.concepts.filter(c => [c.canonical_name, ...c.aliases].some(a => norm(query).includes(norm(a)))).map(c => c.topic_key);
  }
  topicNames(keys: string[]) {
    return keys.map(key => this.aliases.concepts.find(c => c.topic_key === key)?.canonical_name ?? key);
  }
  projects(query: string, scopes: string[]) {
    return [...new Set(scopes)].filter(scope => {
      const project = this.store.getProject(scope), aliases = this.aliases.project_aliases.find(p => p.project_id === scope);
      const names = [scope, ...(project ? [project.project_name] : []), ...(aliases ? [aliases.canonical_name, ...aliases.aliases] : [])];
      return names.some(name => norm(query).includes(norm(name)));
    });
  }
  async vector(unit: KnowledgeUnit, ledger?: TraceLedger) {
    const text = `${unit.title} ${unit.claim_text}`, hash = digest(text);
    const row = this.store.db.prepare('SELECT vector,content_hash FROM ku_embeddings WHERE unit_id=? AND model=?').get(unit.unit_id, this.embedding.model);
    if (row?.content_hash === hash) return z.array(z.number()).parse(JSON.parse(String(row.vector)));
    const vector = (await (ledger ? ledger.embed(this.embedding, [text], [unit]) : this.embedding.embed([text])))[0]!;
    this.store.db.prepare('INSERT INTO ku_embeddings VALUES(?,?,?,?) ON CONFLICT(unit_id,model) DO UPDATE SET vector=excluded.vector,content_hash=excluded.content_hash').run(unit.unit_id, this.embedding.model, JSON.stringify(vector), hash);
    return vector;
  }
  async search(query: string, user: User, options: { project?: string; historical?: boolean; expand?: boolean; limit?: number; ledger?: TraceLedger } = {}) {
    user = userFor(this.store, user.user_id);
    const scopes = options.project ? readScopes(user, options.historical).filter(s => s === 'global' || s === options.project || (options.historical && s === 'history_archive')) : readScopes(user, options.historical);
    const units = this.store.units(scopes, options.historical);
    const expanded = options.expand ? this.expand(query) : query;
    const tokens = tokenize(expanded).split(' ').filter(Boolean);
    const match = [...new Set(tokens)].map(t => `"${t.replace(/"/g,'""')}"`).join(' OR ');
    const lexical = match && scopes.length ? this.store.db.prepare(`SELECT unit_id,bm25(ku_fts) AS rank FROM ku_fts WHERE ku_fts MATCH ? AND scope IN (${scopes.map(() => '?').join(',')}) ORDER BY rank`).all(match, ...scopes).map(r => String(r.unit_id)) : [];
    const vector = (await (options.ledger ? options.ledger.embed(this.embedding, [expanded]) : this.embedding.embed([expanded])))[0]!;
    const dense = await Promise.all(units.map(async u => ({ id: u.unit_id, score: cosine(vector, await this.vector(u, options.ledger)) })));
    dense.sort((a,b) => b.score-a.score || a.id.localeCompare(b.id));
    const score = new Map<string, number>();
    for (const ranking of [lexical, dense.filter(d => d.score > 0).map(d => d.id)]) ranking.forEach((id,i) => score.set(id, (score.get(id) ?? 0) + 1/(60+i+1)));
    return units.sort((a,b) => (score.get(b.unit_id) ?? 0)-(score.get(a.unit_id) ?? 0) || a.unit_id.localeCompare(b.unit_id)).slice(0, options.limit ?? (options.expand ? 24 : 10)).map(u => filterRelations(this.store, user, u, options.historical));
  }
  scopedCandidates(scope: string, user: User) {
    user = userFor(this.store, user.user_id);
    return this.store.units([...new Set([scope, 'global'])].filter(s => readScopes(user).includes(s)))
      .map(u => filterRelations(this.store, user, u));
  }
}
