import type {
  ApiErrorBody,
  ApproveResult,
  AskResult,
  ChatInput,
  ConfirmResult,
  DemoPresets,
  DocumentIngestInput,
  DocumentIngestResult,
  DocumentSnapshot,
  FeedbackResult,
  Health,
  Job,
  MeResponse,
  ProposalsResponse,
  RejectResult,
  RollbackResult,
  Session,
  Trace,
  UnitDetail,
  UserSummary,
  KnowledgeUnit,
  WriteResult,
} from '../types/api';

import { createStandaloneApi, type StandaloneSeed } from '../standalone/engine';
import { ApiFailure } from './failure';

export { ApiFailure } from './failure';

declare const __STANDALONE_SEED__: StandaloneSeed;

export function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

const base = '/api';

async function request<T>(path: string, init: RequestInit = {}, userId?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('Content-Type', 'application/json');
  if (userId) headers.set('X-User-Id', userId);
  let response: Response;
  try {
    response = await fetch(base + path, { ...init, headers });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiFailure(0, 'NETWORK', '无法连接本地服务，请确认后端已启动。');
  }
  if (!response.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await response.json()) as ApiErrorBody;
    } catch {
      body = null;
    }
    throw new ApiFailure(
      response.status,
      body?.error?.code ?? 'UNKNOWN',
      body?.error?.message ?? `请求失败（${response.status}）`,
      body?.error?.details,
    );
  }
  return (await response.json()) as T;
}

async function requestText(path: string, userId: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(base + path, {
    headers: { 'X-User-Id': userId },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    throw new ApiFailure(response.status, 'UNKNOWN', `导出失败（${response.status}）`);
  }
  return response.text();
}

const post = (body: unknown = {}, signal?: AbortSignal): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  ...(signal ? { signal } : {}),
});

const httpApi = {
  health: () => request<Health>('/health'),
  users: () => request<UserSummary[]>('/users'),
  me: (userId: string, signal?: AbortSignal) => request<MeResponse>('/me', signal ? { signal } : {}, userId),
  presets: (userId: string, signal?: AbortSignal) =>
    request<DemoPresets>('/demo/presets', signal ? { signal } : {}, userId),
  createSession: (userId: string, signal?: AbortSignal) =>
    request<Session>('/sessions', post({}, signal), userId),
  setProject: (userId: string, sessionId: string, activeProject: string | null, signal?: AbortSignal) =>
    request<Session>(
      `/sessions/${sessionId}/project`,
      { method: 'PATCH', body: JSON.stringify({ active_project: activeProject }), ...(signal ? { signal } : {}) },
      userId,
    ),
  ask: (userId: string, input: string, sessionId: string, signal?: AbortSignal) =>
    request<AskResult>('/chat/ask', post({ input, session_id: sessionId }, signal), userId),
  units: (userId: string, includeHistorical = true, signal?: AbortSignal) =>
    request<KnowledgeUnit[]>(
      `/units?include_historical=${includeHistorical ? 'true' : 'false'}`,
      signal ? { signal } : {},
      userId,
    ),
  unit: (userId: string, unitId: string, signal?: AbortSignal) =>
    request<UnitDetail>(`/units/${unitId}`, signal ? { signal } : {}, userId),
  document: (userId: string, docId: string, version: number, signal?: AbortSignal) =>
    request<{ document: DocumentSnapshot; versions: number[] }>(
      `/documents/${docId}?version=${version}`,
      signal ? { signal } : {},
      userId,
    ),
  ingestChat: (userId: string, input: ChatInput, signal?: AbortSignal) =>
    request<WriteResult>('/ingest/chat', post(input, signal), userId),
  ingestDocument: (userId: string, input: DocumentIngestInput, signal?: AbortSignal) =>
    request<DocumentIngestResult>('/ingest/document', post(input, signal), userId),
  feedback: (
    userId: string,
    input: { unit_id: string; topic_key: string; scope: string; text: string },
    signal?: AbortSignal,
  ) => request<FeedbackResult>('/feedback', post(input, signal), userId),
  confirm: (userId: string, unitId: string, signal?: AbortSignal) =>
    request<ConfirmResult>('/confirmations', post({ unit_id: unitId }, signal), userId),
  proposals: (userId: string, signal?: AbortSignal) =>
    request<ProposalsResponse>('/proposals', signal ? { signal } : {}, userId),
  approve: (userId: string, ref: string, signal?: AbortSignal) =>
    request<ApproveResult>(
      `/proposals/${encodeURIComponent(ref)}/approve`,
      post({ await_regression: false }, signal),
      userId,
    ),
  reject: (userId: string, ref: string, signal?: AbortSignal) =>
    request<RejectResult>(`/proposals/${encodeURIComponent(ref)}/reject`, post({}, signal), userId),
  rollback: (userId: string, unitId: string, signal?: AbortSignal) =>
    request<RollbackResult>(
      `/units/${encodeURIComponent(unitId)}/rollback`,
      post({ await_regression: false }, signal),
      userId,
    ),
  jobs: (userId: string, signal?: AbortSignal) =>
    request<Job[]>('/regression-jobs', signal ? { signal } : {}, userId),
  trace: (userId: string, traceId: string, signal?: AbortSignal) =>
    request<Trace>(`/traces/${encodeURIComponent(traceId)}`, signal ? { signal } : {}, userId),
  traceMarkdown: (userId: string, traceId: string, signal?: AbortSignal) =>
    requestText(`/traces/${encodeURIComponent(traceId)}/markdown`, userId, signal),
  reset: (userId: string) => request<{ ok: true }>('/workspace/reset', post(), userId),
};

export const api: typeof httpApi = import.meta.env.VITE_STANDALONE_DEMO === 'true'
  ? createStandaloneApi(__STANDALONE_SEED__)
  : httpApi;

export function friendlyError(error: unknown): string {
  if (isAbortError(error)) return '请求已取消。';
  if (error instanceof ApiFailure) {
    switch (error.code) {
      case 'FORBIDDEN':
        return '当前身份无权完成这次请求。可以切换角色后再试。';
      case 'CONFLICT':
        return '操作与当前状态冲突，可能已被其他人处理。请刷新后重试。';
      case 'VALIDATION_ERROR':
        return '输入不符合接口要求，请检查内容后重试。';
      case 'NOT_FOUND':
        return '没有找到这条记录，可能已被后续变更替代。';
      case 'NETWORK':
        return error.message;
      case 'INTERNAL_ERROR':
        return '服务内部错误，请稍后重试。';
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : '发生了未知错误。';
}
