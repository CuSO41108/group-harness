import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as yaml } from 'yaml';
import { z } from 'zod';
import { AliasRegistrySchema, ChangeProposalSchema, DocumentMetadataSchema, DocumentSnapshotSchema, KnowledgeUnitSchema, ProjectSchema, TraceSchema, UserSchema, WorkspaceIdSchema, type KnowledgeUnit, type DocumentSnapshot } from './types.js';

export const WorkspaceConfigSchema = z.strictObject({
  workspace_id: WorkspaceIdSchema, projects: z.array(ProjectSchema), users: z.array(UserSchema),
  unit_ids: z.record(z.string(), z.record(z.string(), z.string())),
});
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;
export const tokenize = (text: string) => [...new Intl.Segmenter('zh-CN', { granularity: 'word' }).segment(text.normalize('NFKC').toLowerCase())]
  .filter(s => s.isWordLike).map(s => s.segment).join(' ');

export class Storage {
  readonly db: DatabaseSync;
  readonly workspace: z.infer<typeof WorkspaceIdSchema>;
  constructor(workspace: string, path?: string, readOnly = false) {
    this.workspace = WorkspaceIdSchema.parse(workspace);
    const file = path ?? resolve('data/workspaces', `${this.workspace}.db`);
    if (!readOnly && file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file, { readOnly });
    if (readOnly) return;
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS documents(doc_id TEXT, doc_version INTEGER, scope TEXT NOT NULL, channel TEXT NOT NULL, data TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(doc_id,doc_version));
      CREATE TABLE IF NOT EXISTS knowledge_units(unit_id TEXT PRIMARY KEY, scope TEXT NOT NULL, topic_key TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects(project_id TEXT PRIMARY KEY, discoverable INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS users(user_id TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS proposals(proposal_id TEXT PRIMARY KEY,scope TEXT NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ku_embeddings(unit_id TEXT,model TEXT,vector TEXT NOT NULL,content_hash TEXT NOT NULL,PRIMARY KEY(unit_id,model));
      CREATE TABLE IF NOT EXISTS traces(trace_id TEXT PRIMARY KEY,data TEXT NOT NULL,sealed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS trace_events(trace_id TEXT,seq INTEGER,event_id TEXT UNIQUE,data TEXT NOT NULL,PRIMARY KEY(trace_id,seq));
      CREATE TABLE IF NOT EXISTS api_cache(cache_key TEXT PRIMARY KEY,kind TEXT NOT NULL,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_topics(project_id TEXT,topic_key TEXT,PRIMARY KEY(project_id,topic_key));
      CREATE TABLE IF NOT EXISTS regression_jobs(job_id TEXT PRIMARY KEY,scope TEXT,topic_key TEXT,status TEXT,data TEXT);
      CREATE TABLE IF NOT EXISTS ingestions(doc_id TEXT,doc_version INTEGER,status TEXT,PRIMARY KEY(doc_id,doc_version));
      CREATE VIRTUAL TABLE IF NOT EXISTS ku_fts USING fts5(unit_id UNINDEXED,scope UNINDEXED,tokens);
      CREATE TRIGGER IF NOT EXISTS documents_immutable_update BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'immutable document'); END;
      CREATE TRIGGER IF NOT EXISTS documents_immutable_delete BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT,'immutable document'); END;
      CREATE TRIGGER IF NOT EXISTS events_immutable_update BEFORE UPDATE ON trace_events BEGIN SELECT RAISE(ABORT,'append-only event'); END;
      CREATE TRIGGER IF NOT EXISTS events_immutable_delete BEFORE DELETE ON trace_events BEGIN SELECT RAISE(ABORT,'append-only event'); END;`);
  }
  close() { this.db.close(); }
  copyInto(target: Storage) {
    if (target.workspace !== this.workspace) throw new Error('cannot clone across workspaces');
    target.transaction(() => {
      for (const table of ['documents','knowledge_units','projects','users','proposals','ku_embeddings','api_cache','project_topics','ku_fts','ingestions']) {
        const rows = this.db.prepare(`SELECT * FROM ${table}`).all();
        for (const row of rows) {
          const keys = Object.keys(row);
          target.db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key]!));
        }
      }
    });
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  seed(config: WorkspaceConfig) {
    if (config.workspace_id !== this.workspace) throw new Error('workspace configuration mismatch');
    this.transaction(() => {
      for (const p of config.projects) this.db.prepare('INSERT OR IGNORE INTO projects VALUES(?,?,?)').run(p.project_id, Number(p.discoverable), JSON.stringify(p));
      for (const u of config.users) this.db.prepare('INSERT OR IGNORE INTO users VALUES(?,?)').run(u.user_id, JSON.stringify(u));
    });
  }
  putDocument(value: DocumentSnapshot) {
    const { content, ...metadata } = DocumentSnapshotSchema.parse(value);
    const existing = this.getDocument(metadata.doc_id, metadata.doc_version);
    if (existing) { if (JSON.stringify(existing) !== JSON.stringify({ ...metadata, content })) throw new Error('immutable document version collision'); return; }
    this.db.prepare('INSERT INTO documents VALUES(?,?,?,?,?,?)').run(metadata.doc_id, metadata.doc_version, metadata.scope, metadata.channel, JSON.stringify(metadata), content);
  }
  getDocument(id: string, version?: number) {
    const statement = this.db.prepare(`SELECT data,content FROM documents WHERE doc_id=? ${version === undefined ? 'ORDER BY doc_version DESC' : 'AND doc_version=?'} LIMIT 1`);
    const row = version === undefined ? statement.get(id) : statement.get(id, version);
    return row ? DocumentSnapshotSchema.parse({ ...JSON.parse(String(row.data)) as object, content: row.content }) : undefined;
  }
  documentExists(id: string) { return Boolean(this.db.prepare('SELECT 1 FROM documents WHERE doc_id=? LIMIT 1').get(id)); }
  documentScope(id: string) { return this.db.prepare('SELECT scope FROM documents WHERE doc_id=? LIMIT 1').get(id)?.scope as string | undefined; }
  ingestionStatus(id: string, version: number) { return this.db.prepare('SELECT status FROM ingestions WHERE doc_id=? AND doc_version=?').get(id, version)?.status; }
  ingested(id: string, version: number) { return this.ingestionStatus(id, version) === 'complete'; }
  snapshot() {
    const clone = (table: string, key: string) => new Map(this.db.prepare(`SELECT ${key},data FROM ${table}`).all().map(r => [String(r[key]), JSON.parse(String(r.data)) as unknown]));
    const documents = this.db.prepare('SELECT doc_id,doc_version,data FROM documents').all();
    const units = clone('knowledge_units', 'unit_id'), projects = clone('projects', 'project_id'), users = clone('users', 'user_id'), proposals = clone('proposals', 'proposal_id');
    return {
      getDocument: (id: string, version?: number) => { const row = documents.filter(r => r.doc_id === id && (version === undefined || r.doc_version === version)).sort((a,b) => Number(b.doc_version)-Number(a.doc_version))[0]; return row ? DocumentSnapshotSchema.omit({ content: true }).parse(JSON.parse(String(row.data))) : undefined; },
      getUnit: (id: string) => units.has(id) ? KnowledgeUnitSchema.parse(units.get(id)) : undefined,
      getProject: (id: string) => projects.has(id) ? ProjectSchema.parse(projects.get(id)) : undefined,
      getUser: (id: string) => users.has(id) ? UserSchema.parse(users.get(id)) : undefined,
      getProposal: (id: string) => proposals.has(id) ? ChangeProposalSchema.parse(proposals.get(id)) : undefined,
    };
  }
  getUser(id: string) { const row = this.db.prepare('SELECT data FROM users WHERE user_id=?').get(id); return row ? UserSchema.parse(JSON.parse(String(row.data))) : undefined; }
  users() { return this.db.prepare('SELECT data FROM users ORDER BY user_id').all().map(row => UserSchema.parse(JSON.parse(String(row.data)))); }
  putUser(value: z.infer<typeof UserSchema>) { const u = UserSchema.parse(value); this.db.prepare('INSERT INTO users VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(u.user_id, JSON.stringify(u)); }
  getProject(id: string) { const row = this.db.prepare('SELECT data FROM projects WHERE project_id=?').get(id); return row ? ProjectSchema.parse(JSON.parse(String(row.data))) : undefined; }
  projects(discoverableOnly = false) { return this.db.prepare(`SELECT data FROM projects${discoverableOnly ? ' WHERE discoverable=1' : ''}`).all().map(r => ProjectSchema.parse(JSON.parse(String(r.data)))); }
  documents() { return this.db.prepare('SELECT data,content FROM documents d WHERE doc_version=(SELECT MAX(doc_version) FROM documents WHERE doc_id=d.doc_id) ORDER BY doc_id').all().map(r => DocumentSnapshotSchema.parse({ ...JSON.parse(String(r.data)) as object, content: r.content })); }
  documentsForScopes(scopes: string[]) {
    if (!scopes.length) return [];
    return this.db.prepare(`SELECT data FROM documents d WHERE scope IN (${scopes.map(() => '?').join(',')})
      AND doc_version=(SELECT MAX(doc_version) FROM documents WHERE doc_id=d.doc_id) ORDER BY doc_id`)
      .all(...scopes).map(row => DocumentMetadataSchema.parse(JSON.parse(String(row.data))));
  }
  documentVersions(id: string, scope: string) {
    return this.db.prepare('SELECT doc_version FROM documents WHERE doc_id=? AND scope=? ORDER BY doc_version DESC')
      .all(id, scope).map(row => Number(row.doc_version));
  }
  unitScope(id: string) { return this.db.prepare('SELECT scope FROM knowledge_units WHERE unit_id=?').get(id)?.scope as string | undefined; }
  getUnit(id: string) { const row = this.db.prepare('SELECT data FROM knowledge_units WHERE unit_id=?').get(id); return row ? KnowledgeUnitSchema.parse(JSON.parse(String(row.data))) : undefined; }
  units(scopes: string[], historical = false): KnowledgeUnit[] {
    if (!scopes.length) return [];
    return this.db.prepare(`SELECT data FROM knowledge_units WHERE scope IN (${scopes.map(() => '?').join(',')}) AND status IN (${historical ? "'effective','pending_confirmation','superseded','deprecated'" : "'effective','pending_confirmation'"}) ORDER BY unit_id`).all(...scopes).map(r => KnowledgeUnitSchema.parse(JSON.parse(String(r.data))));
  }
  putUnit(value: KnowledgeUnit) {
    const u = KnowledgeUnitSchema.parse(value);
    for (const edge of u.relations) {
      const target = this.unitScope(edge.target_unit_id);
      if (!target || (target !== u.scope && !(edge.type === 'OVERRIDES' && target === 'global'))) throw new Error('cross-project or missing relation target');
    }
    this.db.prepare('INSERT INTO knowledge_units VALUES(?,?,?,?,?) ON CONFLICT(unit_id) DO UPDATE SET scope=excluded.scope,topic_key=excluded.topic_key,status=excluded.status,data=excluded.data').run(u.unit_id, u.scope, u.topic_key, u.status, JSON.stringify(u));
    this.db.prepare('DELETE FROM ku_fts WHERE unit_id=?').run(u.unit_id);
    this.db.prepare('INSERT INTO ku_fts(unit_id,scope,tokens) VALUES(?,?,?)').run(u.unit_id, u.scope, tokenize(`${u.title} ${u.topic_key} ${u.claim_text}`));
    this.db.prepare('INSERT OR IGNORE INTO project_topics VALUES(?,?)').run(u.scope, u.topic_key);
  }
  getProposal(id: string) { const row = this.db.prepare('SELECT data FROM proposals WHERE proposal_id=?').get(id); return row ? ChangeProposalSchema.parse(JSON.parse(String(row.data))) : undefined; }
  proposals(scopes: string[]) {
    if (!scopes.length) return [];
    return this.db.prepare(`SELECT data FROM proposals WHERE scope IN (${scopes.map(() => '?').join(',')}) ORDER BY rowid DESC`)
      .all(...scopes).map(row => ChangeProposalSchema.parse(JSON.parse(String(row.data))));
  }
  regressionJobs(scopes: string[]) {
    if (!scopes.length) return [];
    return this.db.prepare(`SELECT * FROM regression_jobs WHERE scope IN (${scopes.map(() => '?').join(',')}) ORDER BY rowid DESC`)
      .all(...scopes).map(row => ({ job_id: String(row.job_id), scope: String(row.scope), topic_key: String(row.topic_key),
        status: z.enum(['pending', 'passed', 'failed']).parse(row.status), data: JSON.parse(String(row.data)) as unknown }));
  }
  getTrace(id: string) {
    const row = this.db.prepare('SELECT data FROM traces WHERE trace_id=? AND sealed=1').get(id);
    return row ? TraceSchema.parse(JSON.parse(String(row.data))) : undefined;
  }
  *listTraces() {
    for (const row of this.db.prepare('SELECT data FROM traces WHERE sealed=1 ORDER BY rowid DESC').iterate())
      yield TraceSchema.parse(JSON.parse(String(row.data)));
  }
  proposalScope(id: string) { return this.db.prepare('SELECT scope FROM proposals WHERE proposal_id=?').get(id)?.scope as string | undefined; }
  putProposal(value: z.infer<typeof ChangeProposalSchema>) { const p = ChangeProposalSchema.parse(value); this.db.prepare('INSERT INTO proposals VALUES(?,?,?) ON CONFLICT(proposal_id) DO UPDATE SET data=excluded.data').run(p.proposal_id, p.scope, JSON.stringify(p)); }
  cacheGet(key: string): unknown { const r = this.db.prepare('SELECT data FROM api_cache WHERE cache_key=?').get(key); return r ? JSON.parse(String(r.data)) as unknown : undefined; }
  cachePut(key: string, kind: string, data: unknown) { this.db.prepare('INSERT OR REPLACE INTO api_cache VALUES(?,?,?)').run(key, kind, JSON.stringify(data)); }
}

export function loadWorkspace(root: string) {
  return { config: WorkspaceConfigSchema.parse(JSON.parse(readFileSync(resolve(root, 'workspace.json'), 'utf8'))), aliases: AliasRegistrySchema.parse(yaml(readFileSync(resolve(root, 'aliases.yaml'), 'utf8'))) };
}
export function parseSource(path: string): DocumentSnapshot {
  const raw = readFileSync(path, 'utf8');
  let metadata: Record<string, unknown>, content: string;
  if (path.endsWith('.json')) { const value = JSON.parse(raw) as Record<string, unknown>; metadata = value; content = String(value.text); }
  else { const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/); if (!match) throw new Error('source requires YAML frontmatter'); metadata = yaml(match[1]!) as Record<string, unknown>; content = match[2]!.trim(); }
  return normalizeSource(metadata, content);
}
export function normalizeSource(metadata: Record<string, unknown>, content: string): DocumentSnapshot {
  const channel = String(metadata.channel);
  const status = channel === 'im_chat' ? 'pending_confirmation' : channel === 'history_archive' ? 'deprecated' : metadata.status ?? 'effective';
  const authority_tier = channel === 'im_chat' ? 'chat_informal' : channel === 'history_archive' ? 'historical_archive' : metadata.authority_tier ?? (channel === 'meeting_notes' ? 'review_decision' : 'official_spec');
  return DocumentSnapshotSchema.parse(Object.fromEntries([...Object.keys(DocumentSnapshotSchema.shape).filter(k => !['content', 'status', 'authority_tier'].includes(k)).map(k => [k, metadata[k]]), ['status', status], ['authority_tier', authority_tier], ['content', content]]));
}
export const sourceFiles = (root: string) => readdirSync(resolve(root, 'raw')).filter(f => /\.(md|json)$/.test(f)).map(f => resolve(root, 'raw', f));
