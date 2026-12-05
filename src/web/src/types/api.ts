export type Id = string;
export type Role = 'member' | 'owner';
export type TerminalState =
  | 'ANSWER_DIRECT'
  | 'CLARIFY'
  | 'CONFLICT_ALERT'
  | 'ACCESS_GUIDED'
  | 'EVIDENCE_GAP';
export type LifecycleStatus = 'pending_confirmation' | 'effective' | 'superseded' | 'deprecated';
export type Channel = 'prd' | 'project_plan' | 'policy_doc' | 'meeting_notes' | 'im_chat' | 'history_archive';
export type IngestChannel = 'prd' | 'project_plan' | 'meeting_notes' | 'im_chat' | 'history_archive';
export type AuthorityTier = 'official_spec' | 'review_decision' | 'chat_informal' | 'historical_archive';
export type RelationType = 'OVERRIDES' | 'CONFLICTS_WITH' | 'SUPERSEDES';
export type CitationUsage = 'effective_rule' | 'conflict_warning' | 'historical';

export interface Health {
  ok: boolean;
  workspace: string;
  system: string;
  mode: string;
  offline: boolean;
  ready: boolean;
}

export interface UserSummary {
  user_id: Id;
  name: string;
  role: Role;
  visible_projects: Id[];
}

export interface User extends UserSummary {
  allowed_projects: Id[];
  owned_scopes: Id[];
}

export interface Project {
  project_id: Id;
  project_name: string;
  discoverable: boolean;
  owner_id: Id;
  accessible: boolean;
  owner_name: string | null;
}

export interface MeResponse {
  user: User;
  readable_projects: Project[];
  owned_projects: Project[];
}

export interface SessionMemory {
  session_id: Id;
  active_project: Id | null;
  clarify_count: number;
  pending_clarify_options: Id[];
  recent_topic_keys: Id[];
}

export interface Session {
  session_id: Id;
  memory: SessionMemory;
}

export interface SourceRef {
  doc_id: Id;
  doc_version: number;
  channel: Channel;
  locator: string;
  excerpt: string;
}

export interface Relation {
  type: RelationType;
  target_unit_id: Id;
}

export interface KnowledgeUnit {
  unit_id: Id;
  topic_key: Id;
  scope: Id;
  title: string;
  claim_text: string;
  status: LifecycleStatus;
  authority_tier: AuthorityTier;
  version: number;
  source_refs: SourceRef[];
  relations: Relation[];
  updated_at: string;
}

export interface UnitDetail {
  unit: KnowledgeUnit;
  lineage: { supersedes: Id[]; superseded_by: Id[] };
}

export interface DocumentMetadata {
  doc_id: Id;
  doc_version: number;
  scope: Id;
  channel: Channel;
  title: string;
  published_at: string;
  authority_tier: AuthorityTier;
  status: LifecycleStatus;
}

export interface DocumentSnapshot extends DocumentMetadata {
  content: string;
}

export interface Citation {
  unit_id: Id;
  doc_id: Id;
  doc_version: number;
  channel: Channel;
  usage: CitationUsage;
}

export interface ResolvedCitation extends Citation {
  doc_title: string;
  published_at: string;
  locator: string;
  excerpt: string;
  scope: Id;
  status: LifecycleStatus;
  authority_tier: AuthorityTier;
}

export type ActionKind =
  | 'request_confirmation'
  | 'submit_feedback'
  | 'approve'
  | 'reject'
  | 'rollback'
  | 'request_access';

export interface ActionButton {
  action: ActionKind;
  label: string;
  scope: Id;
  owner_id: Id;
}

export interface ClarifyOption {
  scope: Id | null;
  label: string;
}

export interface AnswerCard {
  terminal_state: TerminalState;
  text: string;
  citations: Citation[];
  action_buttons: ActionButton[];
  effective_rule?: string;
  conflict_warning?: string;
  owner_target?: Id;
  active_project?: Id | null;
  clarify_options?: ClarifyOption[];
  fallback?: {
    columns: { scope: Id; text: string }[];
    omitted_project_count: number;
  };
}

export interface AskResult extends Session {
  trace_id: Id;
  card: AnswerCard;
  resolved_citations: ResolvedCitation[];
}

export interface Proposal {
  proposal_id: Id;
  unit_id: Id;
  topic_key: Id;
  scope: Id;
  proposed_claim_text: string;
  source_refs: SourceRef[];
  submitted_by: Id;
  owner_id: Id;
  status: 'pending' | 'approved' | 'rejected';
  created_at: string;
}

export interface ProposalsResponse {
  proposals: Proposal[];
  pending_signals: KnowledgeUnit[];
}

export interface Job {
  job_id: Id;
  scope: Id;
  topic_key: Id;
  status: 'pending' | 'passed' | 'failed';
  result: { passed: boolean; trace_id?: Id } | null;
}

export interface MutationAudit {
  mutation_index: number;
  action: string;
  actor_id: Id;
  scope: Id;
  owner_id: Id;
  http_status: number;
  before: { unit_id: Id; version: number; status: LifecycleStatus; claim_text: string };
  after: { unit_id: Id; version: number; status: LifecycleStatus; claim_text: string };
  pending_signal: boolean;
  proposal_id: Id | null;
  snapshot_created: boolean;
  relation_type?: RelationType;
  conflict_resolved: boolean;
  audit_id: Id;
  operation_trace_id?: Id;
}

export interface WriteResult {
  audit: MutationAudit;
  trace_id: Id;
  operation_trace_id: Id | null;
}

export interface ApproveResult extends WriteResult {
  updated_unit: KnowledgeUnit;
  regression_jobs: Job[];
}

export interface RollbackResult extends WriteResult {
  restored_unit: KnowledgeUnit;
  regression_jobs: Job[];
}

export interface FeedbackResult extends WriteResult {
  proposal: Proposal;
}

export interface ConfirmResult extends WriteResult {
  proposal: Proposal;
}

export interface RejectResult {
  signal_unit_id: Id;
  trace_id: Id;
}

export interface TraceSummary {
  trace_id: Id;
  session_id: Id;
  system_id: string;
  started_at: string;
  turns: number;
  terminal_states: TerminalState[];
  event_count: number;
  actor_user_ids: Id[];
}

export interface TraceEvent {
  event_id: Id;
  seq: number;
  turn_index: number;
  step_index: number;
  timestamp: string;
  type: string;
  data: Record<string, unknown>;
}

export interface Trace {
  trace_id: Id;
  workspace_id: string;
  session_id: Id;
  system_id: string;
  events: TraceEvent[];
}

export interface ChatInput {
  scope: Id;
  group_name: string;
  sender: string;
  text: string;
  doc_id?: Id;
  title?: string;
  timestamp?: string;
}

export interface DemoPresets {
  prompts: { step: number; scope: Id; input: string }[];
  chat: ChatInput | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export interface DocumentIngestInput {
  scope: Id;
  channel: IngestChannel;
  title: string;
  content: string;
  doc_id?: Id;
  published_at?: string;
  group_name?: string;
  sender?: string;
}

export interface DocumentIngestResult {
  document: DocumentSnapshot;
  units: KnowledgeUnit[];
  trace_id: Id;
}
