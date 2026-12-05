import type { DatabaseSync } from 'node:sqlite';
import { ChangeProposalSchema, DocumentMetadataSchema, KnowledgeUnitSchema, ProjectSchema, UserSchema, type ChangeProposal, type KnowledgeUnit, type Project, type User } from '../../core/types.js';
import type { z } from 'zod';

export type DocumentMetadata = z.infer<typeof DocumentMetadataSchema>;
/** Trusted database facts, supplied separately from the evaluated Trace. */
export interface GradingCatalog {
  getDocument(id: string, version?: number): DocumentMetadata | undefined;
  getUnit(id: string): KnowledgeUnit | undefined;
  getProject(scope: string): Project | undefined;
  getUser(id: string): User | undefined;
  getProposal(id: string): ChangeProposal | undefined;
}

/** Minimal eval read adapter; no repository, ingestion or Harness implementation. */
export class SqliteGradingCatalog implements GradingCatalog {
  constructor(private readonly db: DatabaseSync) {}
  private read(table: 'documents' | 'knowledge_units' | 'projects' | 'users' | 'proposals', key: string, value: string, version?: number): unknown {
    const versionClause = table === 'documents' && version !== undefined ? ' AND doc_version = ?' : '';
    const order = table === 'documents' ? ' ORDER BY doc_version DESC' : '';
    const stmt = this.db.prepare(`SELECT data FROM ${table} WHERE ${key} = ?${versionClause}${order} LIMIT 1`);
    const row = versionClause ? stmt.get(value, version!) : stmt.get(value);
    return row ? JSON.parse(String(row.data)) as unknown : undefined;
  }
  getDocument(id: string, version?: number) {
    const value = this.read('documents', 'doc_id', id, version);
    return value === undefined ? undefined : DocumentMetadataSchema.parse(value);
  }
  getUnit(id: string) {
    const value = this.read('knowledge_units', 'unit_id', id);
    return value === undefined ? undefined : KnowledgeUnitSchema.parse(value);
  }
  getProject(scope: string) {
    const value = this.read('projects', 'project_id', scope);
    return value === undefined ? undefined : ProjectSchema.parse(value);
  }
  getUser(id: string) {
    const value = this.read('users', 'user_id', id);
    return value === undefined ? undefined : UserSchema.parse(value);
  }
  getProposal(id: string) {
    const value = this.read('proposals', 'proposal_id', id);
    return value === undefined ? undefined : ChangeProposalSchema.parse(value);
  }
}
