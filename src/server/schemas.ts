import { z } from 'zod';
import { ChangeProposalSchema, LifecycleStatusSchema, SourceDateSchema } from '../core/types.js';

export const id = z.string().regex(/^[A-Za-z0-9_-]+$/u).max(128);
const text = z.string().trim().min(1).max(8000);
const name = text.max(256);
export const input = <T extends z.ZodRawShape>(shape: T) => z.strictObject({ ...shape, user_id: id.optional() });
const scope = id.optional();
const bool = z.enum(['true', 'false']).transform(value => value === 'true');
const number = (max: number) => z.string().regex(/^[1-9]\d*$/u).transform(Number).pipe(z.number().int().max(max));

export const schemas = {
  empty: input({}),
  project: input({ active_project: id.nullable() }),
  ask: input({ input: text, session_id: id.optional() }),
  unitList: input({ scope, topic_key: id.optional(), status: LifecycleStatusSchema.optional(), include_historical: bool.optional() }),
  scope: input({ scope }),
  document: input({ version: number(Number.MAX_SAFE_INTEGER).optional() }),
  chat: input({ scope: id, group_name: name, sender: name, text, doc_id: id.optional(), title: name.optional(), timestamp: SourceDateSchema.optional() }),
  ingestDocument: input({
    scope: id, channel: z.enum(['prd', 'project_plan', 'meeting_notes', 'im_chat', 'history_archive']),
    title: name, content: text, doc_id: id.optional(), published_at: SourceDateSchema.optional(),
    group_name: name.optional(), sender: name.optional(),
  }),
  feedback: input({ unit_id: id, topic_key: id, scope: id, text, proposal_ref: id.optional() }),
  confirmation: input({ unit_id: id }),
  proposals: input({ scope, status: ChangeProposalSchema.shape.status.optional() }),
  waitBody: input({ await_regression: z.boolean().optional() }),
  waitQuery: input({ await_regression: bool.optional() }),
  traces: input({ limit: number(100).optional() }),
  jobs: input({ scope, topic_key: id.optional() }),
};
