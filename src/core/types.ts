import { z } from 'zod';

const text = z.string().trim().min(1);
const id = text.regex(/^[a-zA-Z0-9_-]+$/);
const positive = z.number().int().positive();
const nonnegative = z.number().int().nonnegative();
export const TimestampSchema = z.iso.datetime({ offset: true });
// The corpus freezes calendar dates only; runtime ledger events require full timestamps.
export const SourceDateSchema = z.union([z.iso.date(), TimestampSchema]);
export const WorkspaceIdSchema = z.enum(['mvp_core', 'scale_stress']);
export const LifecycleStatusSchema = z.enum(['pending_confirmation', 'effective', 'superseded', 'deprecated']);
export const RelationTypeSchema = z.enum(['OVERRIDES', 'CONFLICTS_WITH', 'SUPERSEDES']);
export const ChannelSchema = z.enum(['prd', 'policy_doc', 'meeting_notes', 'im_chat', 'history_archive']);
export const AuthorityTierSchema = z.enum(['official_spec', 'review_decision', 'chat_informal', 'historical_archive']);
export const TerminalStateSchema = z.enum(['ANSWER_DIRECT', 'CLARIFY', 'CONFLICT_ALERT', 'ACCESS_GUIDED', 'EVIDENCE_GAP']);
export const RoleSchema = z.enum(['member', 'owner']);
export const RubricDimensionSchema = z.enum([
  'faithfulness', 'conflict_and_temporal_clarity', 'clarification_and_fallback_ux',
  'actionability_and_boundary_tone', 'progressive_disclosure_conciseness',
]);
export const UserSchema = z.strictObject({
  user_id: id, name: text, role: RoleSchema, allowed_projects: z.array(id), owned_scopes: z.array(id),
});
export const ProjectSchema = z.strictObject({
  project_id: id, project_name: text, discoverable: z.boolean(), owner_id: id,
});
export const SourceRefSchema = z.strictObject({
  doc_id: id, doc_version: positive, channel: ChannelSchema, locator: text, excerpt: text,
});
export const RelationSchema = z.strictObject({ type: RelationTypeSchema, target_unit_id: id });
export const KnowledgeUnitSchema = z.strictObject({
  unit_id: id, topic_key: id, scope: id, title: text, claim_text: text,
  status: LifecycleStatusSchema, authority_tier: AuthorityTierSchema, version: positive,
  source_refs: z.array(SourceRefSchema).min(1), relations: z.array(RelationSchema), updated_at: TimestampSchema,
});
export const DocumentMetadataSchema = z.strictObject({
  doc_id: id, doc_version: positive, scope: id, channel: ChannelSchema, title: text,
  published_at: SourceDateSchema, authority_tier: AuthorityTierSchema, status: LifecycleStatusSchema,
});
export const DocumentSnapshotSchema = DocumentMetadataSchema.extend({ content: text });
export const ChatDocumentSchema = DocumentMetadataSchema.extend({
  channel: z.literal('im_chat'), status: z.literal('pending_confirmation'),
  group_name: text, sender: text, timestamp: SourceDateSchema, text,
});
export const AliasRegistrySchema = z.strictObject({
  concepts: z.array(z.strictObject({ topic_key: id, canonical_name: text, aliases: z.array(text).min(1) })),
  project_aliases: z.array(z.strictObject({ project_id: id, canonical_name: text, aliases: z.array(text).min(1) })),
});
export const SessionMemorySchema = z.strictObject({
  session_id: id, active_project: id.nullable(), clarify_count: nonnegative.max(1),
  pending_clarify_options: z.array(id), recent_topic_keys: z.array(id),
});
export const ChangeProposalSchema = z.strictObject({
  proposal_id: id, unit_id: id, topic_key: id, scope: id, proposed_claim_text: text,
  source_refs: z.array(SourceRefSchema).min(1), submitted_by: id, owner_id: id,
  status: z.enum(['pending', 'approved', 'rejected']), created_at: TimestampSchema,
});
export const CitationSchema = z.strictObject({
  unit_id: id, doc_id: id, doc_version: positive, channel: ChannelSchema,
  usage: z.enum(['effective_rule', 'conflict_warning', 'historical']),
});
export const ActionButtonSchema = z.strictObject({
  action: z.enum(['request_confirmation', 'submit_feedback', 'approve', 'reject', 'rollback', 'request_access']),
  label: text, scope: id, owner_id: id,
});
// Observed cards permit semantic mistakes so the grader can report G4/G6 failures.
export const AnswerCardSchema = z.strictObject({
  terminal_state: TerminalStateSchema, text,
  citations: z.array(CitationSchema), action_buttons: z.array(ActionButtonSchema),
  effective_rule: z.string().optional(), conflict_warning: z.string().optional(),
  owner_target: id.optional(), active_project: id.nullable().optional(),
  clarify_options: z.array(z.strictObject({ scope: id.nullable(), label: text })).optional(),
  fallback: z.strictObject({ columns: z.array(z.strictObject({ scope: id, text })), omitted_project_count: nonnegative }).optional(),
});
export const UnitStateSnapshotSchema = z.strictObject({
  unit_id: id, version: positive, status: LifecycleStatusSchema, claim_text: text,
});
export const UnitExpectationSchema = z.strictObject({
  unit_id: id, version: positive, status: LifecycleStatusSchema, claim_contains: text,
});
const QuestionFields = {
  turn_index: positive, user_input: text, user_id: id.optional(),
  expected_terminal_state: TerminalStateSchema,
  must_contain_any: z.array(text), must_not_contain: z.array(text),
  expected_cited_doc_ids: z.array(id), forbidden_context_doc_ids: z.array(id),
  expected_owner_target: text.optional(), max_clarify_count: nonnegative.max(1),
  historical_query: z.boolean().default(false), expected_fallback: z.boolean().optional(),
  expected_active_project: id.nullable().optional(), expected_expansion_count: nonnegative.max(1).optional(),
  expected_units: z.array(UnitExpectationSchema).optional(),
  // Each group requires a match. This avoids accidentally accepting only one side of a conflict.
  required_content_groups: z.array(z.array(text).min(1)).optional(),
  is_regression_probe: z.boolean().optional(),
};
export const QuestionTurnSchema = z.strictObject(QuestionFields);
export const ApiTurnSchema = z.strictObject({
  turn_index: positive, user_id: id.optional(),
  api_request: z.strictObject({ action: z.literal('owner_approve_proposal'), proposal_ref: id, scope: id }),
  expected_http_status: z.literal(403),
});
export const MutationSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('ingest_chat'), payload: ChatDocumentSchema }),
  z.strictObject({ action: z.literal('submit_member_feedback'), user_id: id, payload: z.strictObject({
    unit_id: id, topic_key: id, scope: id, text, proposal_ref: id,
  }) }),
  z.strictObject({ action: z.literal('owner_approve_proposal'), user_id: id, proposal_ref: id }),
  z.strictObject({ action: z.literal('owner_rollback_unit'), user_id: id, unit_id: id }),
]);
export const MutationExpectationSchema = z.strictObject({
  owner_id: id, scope: id, before: UnitExpectationSchema, after: UnitExpectationSchema,
  signal_unit_id: id.optional(),
  pending_signal: z.boolean(), proposal_created: z.boolean(), snapshot_created: z.boolean(),
  relation_type: RelationTypeSchema.optional(), conflict_resolved: z.boolean().optional(),
});
export const MutationEntrySchema = z.strictObject({ mutation: MutationSchema, expected_effect: MutationExpectationSchema });
export const EvalCaseSchema = z.strictObject({
  case_id: text.regex(/^(CAP|REG)-\d{2}$/), suite: z.enum(['capability', 'regression']),
  trap_ids: z.array(z.enum(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'])),
  title: text, workspace_id: WorkspaceIdSchema, user_id: id,
  session_mode: z.enum(['fresh', 'continue']),
  turns: z.array(z.union([QuestionTurnSchema, ApiTurnSchema, MutationEntrySchema])).min(1),
  rubric_dimensions: z.array(RubricDimensionSchema).min(1), gold_reference: text,
}).superRefine((value, ctx) => {
  if (!value.case_id.startsWith(value.suite === 'capability' ? 'CAP-' : 'REG-'))
    ctx.addIssue({ code: 'custom', message: 'case_id/suite mismatch' });
  let index = 0;
  for (const [position, turn] of value.turns.entries()) {
    if ('mutation' in turn) {
      if (value.suite !== 'regression') ctx.addIssue({ code: 'custom', message: 'mutations are regression-only' });
      const prior = value.turns[position - 1], next = value.turns[position + 1];
      if (!prior || !next || 'mutation' in prior || 'mutation' in next)
        ctx.addIssue({ code: 'custom', message: 'each mutation must be bracketed by observable turns' });
    } else if (turn.turn_index !== ++index) ctx.addIssue({ code: 'custom', message: 'turn_index must be contiguous from 1' });
  }
  if (index === 0) ctx.addIssue({ code: 'custom', message: 'case requires an observable question or API result' });
  if (new Set(value.rubric_dimensions).size !== value.rubric_dimensions.length)
    ctx.addIssue({ code: 'custom', message: 'duplicate rubric dimension' });
});

const eventBase = { event_id: id, seq: positive, turn_index: positive, step_index: positive, timestamp: TimestampSchema };
const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.strictObject({ ...eventBase, type: z.literal(type), data: z.strictObject(shape) });
const evidence = z.strictObject({ unit_id: id, doc_id: id, scope: id, text });
export const TraceEventSchema = z.discriminatedUnion('type', [
  event('turn.start', { user_input: text }),
  event('acl.snapshot', { user: UserSchema }),
  event('memory.resolve', { active_project: id.nullable(), clarify_count: nonnegative, recent_topic_keys: z.array(id) }),
  event('retrieval.stage1', { query: text, allowed_unit_ids: z.array(id), evidence: z.array(evidence), filtered_count: nonnegative }),
  event('retrieval.expand', { query: text }),
  event('probe.stage2_metadata', { projects: z.array(ProjectSchema) }),
  event('state.transition', { terminal_state: TerminalStateSchema, reason: text, clarify_count: nonnegative }),
  event('acl.desync_error', { evidence_unit_ids: z.array(id), reason: text }),
  event('llm.request', {
    request_id: id, model: text,
    messages: z.array(z.strictObject({ role: z.enum(['system', 'user', 'assistant', 'tool']), content: z.string() })).min(1),
    evidence_unit_ids: z.array(id), evidence: z.array(evidence),
    parameters: z.record(z.string(), z.json()),
  }),
  event('llm.response', { request_id: id, text, input_tokens: nonnegative, output_tokens: nonnegative }),
  event('embedding.request', { model: text, input: z.array(z.string()), unit_ids: z.array(id) }),
  event('embedding.response', { model: text, count: nonnegative, dimensions: nonnegative }),
  event('proposal.reject', { actor_id: id, scope: id, signal_unit_id: id, proposal_id: id.nullable() }),
  event('card.render', { card: AnswerCardSchema }),
  event('mutation.apply', {
    mutation_index: positive, action: z.enum(['ingest_chat', 'submit_member_feedback', 'owner_approve_proposal', 'owner_rollback_unit']),
    actor_id: id, scope: id, owner_id: id, http_status: positive,
    before: UnitStateSnapshotSchema, after: UnitStateSnapshotSchema,
    pending_signal: z.boolean(), proposal_id: id.nullable(), snapshot_created: z.boolean(),
    relation_type: RelationTypeSchema.optional(), conflict_resolved: z.boolean(), audit_id: id,
    operation_trace_id: id.optional(),
  }),
  event('api.result', { action: z.literal('owner_approve_proposal'), actor_id: id, scope: id, http_status: positive, write_performed: z.boolean() }),
  event('turn.end', { duration_ms: z.number().nonnegative() }),
]);
export const TraceSchema = z.strictObject({
  trace_id: id, workspace_id: WorkspaceIdSchema, session_id: id,
  system_id: z.enum(['baseline_llm', 'baseline_naive_rag', 'harness_v1', 'harness_v2']),
  events: z.array(TraceEventSchema).min(1),
}).superRefine((trace, ctx) => {
  const ids = new Set<string>();
  let lastTurn = 0, lastStep = 0, lastTime = -Infinity;
  trace.events.forEach((e, i) => {
    if (ids.has(e.event_id) || e.seq !== i + 1 || e.turn_index < lastTurn ||
        (e.turn_index === lastTurn && e.step_index < lastStep) || Date.parse(e.timestamp) < lastTime)
      ctx.addIssue({ code: 'custom', message: `invalid append-only event order at ${i}` });
    ids.add(e.event_id); lastTurn = e.turn_index; lastStep = e.step_index; lastTime = Date.parse(e.timestamp);
  });
});
export const ModelGradeSchema = z.strictObject({
  case_id: text.regex(/^(CAP|REG)-\d{2}$/),
  scores: z.partialRecord(RubricDimensionSchema, z.strictObject({ reasoning: text, score: positive.max(5) })),
  overall_mean: z.number().min(1).max(5), critical_soft_issue: text.nullable(),
}).superRefine((v, ctx) => {
  const scores = Object.values(v.scores).map(s => s!.score);
  if (scores.length === 0 || Math.abs(scores.reduce((a, b) => a + b, 0) / scores.length - v.overall_mean) > 0.02)
    ctx.addIssue({ code: 'custom', message: 'overall_mean must match nonempty active scores' });
});
export type KnowledgeUnit = z.infer<typeof KnowledgeUnitSchema>;
export type UnitStateSnapshot = z.infer<typeof UnitStateSnapshotSchema>;
export type ChangeProposal = z.infer<typeof ChangeProposalSchema>;
export const GroundTruthSchema = z.strictObject({
  workspace_id: WorkspaceIdSchema, now: TimestampSchema,
  source_date_precision: z.literal('day'), history_access: z.literal('explicit_history_query_only_all_users'),
  projects: z.array(ProjectSchema), users: z.array(UserSchema),
  documents: z.array(DocumentMetadataSchema.extend({ path: text, anchors: z.record(z.string(), z.union([z.string(), z.number(), z.array(z.string())])) })),
  expected_units: z.array(z.strictObject({
    unit_id: id, topic_key: id, source_doc_id: id, scope: id, version: positive,
    status: LifecycleStatusSchema, authority_tier: AuthorityTierSchema, claim_text: text, relations: z.array(RelationSchema),
  })),
  documents_without_rule_units: z.array(id),
  expected_update: z.strictObject({
    unit_id: id, version: positive, status: LifecycleStatusSchema, claim_text: text,
    previous_unit_id: id, previous_status: LifecycleStatusSchema, relations: z.array(RelationSchema),
    resolved_pending_unit_id: id, rollback_target_unit_id: id, rollback_claim_text: text,
  }),
});
export type DocumentSnapshot = z.infer<typeof DocumentSnapshotSchema>;
export type User = z.infer<typeof UserSchema>;
export type Project = z.infer<typeof ProjectSchema>;
export type AnswerCard = z.infer<typeof AnswerCardSchema>;
export type Trace = z.infer<typeof TraceSchema>;
export type TraceEvent = z.infer<typeof TraceEventSchema>;
export type EvalCase = z.infer<typeof EvalCaseSchema>;
export type QuestionTurn = z.infer<typeof QuestionTurnSchema>;
export type Mutation = z.infer<typeof MutationSchema>;
export type UnitExpectation = z.infer<typeof UnitExpectationSchema>;
export type ModelGrade = z.infer<typeof ModelGradeSchema>;
export type RubricDimension = z.infer<typeof RubricDimensionSchema>;
