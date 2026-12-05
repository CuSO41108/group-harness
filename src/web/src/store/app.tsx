import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiFailure, friendlyError, isAbortError } from '../api/client';
import { displayTitle } from '../data/topicLabels';
import type {
  ActionButton,
  AskResult,
  DemoPresets,
  DocumentIngestInput,
  DocumentIngestResult,
  Health,
  Job,
  KnowledgeUnit,
  MeResponse,
  ProposalsResponse,
  Session,
  Trace,
  UserSummary,
} from '../types/api';

export type Page = 'ask' | 'approvals' | 'assets' | 'eval';

export interface AskMessage {
  id: string;
  role: 'user' | 'assistant';
  text?: string;
  result?: AskResult;
  error?: string;
  stale?: boolean;
}

export interface ChatLogItem {
  id: string;
  sender: string;
  text: string;
  at: string;
  traceId?: string;
  captured: boolean;
  note?: string;
}

export interface ChatState {
  scope: string;
  groupName: string;
  sender: string;
  text: string;
  log: ChatLogItem[];
  sending: boolean;
  notice: { tone: 'warning' | 'neutral' | 'danger'; text: string } | null;
}

export interface Toast {
  id: number;
  text: string;
  tone: 'ink' | 'success' | 'warning' | 'danger';
}

export interface MutationBanner {
  text: string;
  traceId?: string;
  question?: string;
}

export interface TraceState {
  open: boolean;
  id: string | null;
  data: Trace | null;
  loading: boolean;
  error: string | null;
}

export type CardDialog =
  | { type: 'feedback'; unitId: string; scope: string; unitTitle: string; topicKey: string }
  | { type: 'access'; ownerName: string; scopeName: string; ownerHint: string };

export type CardActionResult = { dialog: CardDialog } | undefined;

export interface LastAsk {
  question: string;
  citedUnitIds: string[];
  conflictUnitIds: string[];
}

interface StoreValue {
  ready: boolean;
  bootError: string | null;
  retryBoot: () => void;
  health: Health | null;
  users: UserSummary[];
  userId: string | null;
  me: MeResponse | null;
  session: Session | null;
  presets: DemoPresets | null;
  page: Page;
  setPage: (page: Page) => void;
  messages: AskMessage[];
  asking: boolean;
  composerSeed: string;
  setComposerSeed: (text: string) => void;
  splitOpen: boolean;
  toggleSplit: () => void;
  chat: ChatState;
  setChatField: (field: 'scope' | 'groupName' | 'sender' | 'text', value: string) => void;
  switchChatScope: (scope: string) => void;
  sendChat: () => Promise<void>;
  fillPresetChat: () => Promise<void>;
  proposals: ProposalsResponse;
  jobs: Job[];
  units: KnowledgeUnit[];
  workspaceEpoch: number;
  ingestedUnitIds: Set<string>;
  ingestDocument: (input: DocumentIngestInput, signal?: AbortSignal) => Promise<DocumentIngestResult | null>;
  dataLoading: boolean;
  refreshData: () => Promise<void>;
  lastAsk: LastAsk | null;
  citedUnitIds: Set<string>;
  conflictUnitIds: Set<string>;
  trace: TraceState;
  openTrace: (traceId: string) => Promise<void>;
  closeTrace: () => void;
  exportTrace: () => Promise<void>;
  toast: Toast | null;
  notify: (text: string, tone?: Toast['tone']) => void;
  demoTourOpen: boolean;
  toggleDemoTour: () => void;
  mutationBanner: MutationBanner | null;
  clearMutationBanner: () => void;
  busyAction: string | null;
  switchPersona: (userId: string) => Promise<void>;
  newSession: () => Promise<void>;
  ask: (text?: string) => Promise<void>;
  setActiveProject: (scope: string | null) => Promise<void>;
  approve: (ref: string) => Promise<void>;
  reject: (ref: string, scope?: string) => Promise<void>;
  rollback: (unitId: string) => Promise<void>;
  runCardAction: (button: ActionButton, result: AskResult) => Promise<CardActionResult>;
  submitFeedback: (input: {
    unitId: string;
    scope: string;
    topicKey: string;
    text: string;
  }) => Promise<boolean>;
  canOwn: (scope: string) => boolean;
  canReset: boolean;
  resetWorkspace: () => Promise<void>;
  resetAsGlobalOwner: () => Promise<void>;
  projectName: (scope: string) => string;
  userName: (userId: string) => string;
}

const AppContext = createContext<StoreValue | null>(null);

const initialChat: ChatState = {
  scope: 'global',
  groupName: '#团队规范同步群',
  sender: '',
  text: '',
  log: [],
  sending: false,
  notice: null,
};

const emptyProposals: ProposalsResponse = { proposals: [], pending_signals: [] };
const emptyTrace: TraceState = { open: false, id: null, data: null, loading: false, error: null };

function nowHM(): string {
  const date = new Date();
  return [date.getHours(), date.getMinutes()].map((value) => String(value).padStart(2, '0')).join(':');
}

function groupFor(scope: string): string {
  if (scope === 'proj_double12') return '#双12大促专项群';
  if (scope === 'proj_feed_opt') return '#信息流改版群';
  if (scope === 'history_archive') return '#历史归档';
  return '#团队规范同步群';
}

function defaultScope(me: MeResponse): string {
  const accessible = me.readable_projects.filter((project) => project.accessible);
  return (
    accessible.find((project) => project.project_id === 'proj_double12')?.project_id ??
    accessible.find((project) => project.project_id === 'proj_feed_opt')?.project_id ??
    accessible[0]?.project_id ??
    'global'
  );
}

function pageFromHash(): Page {
  const head = window.location.hash.replace(/^#\/?/, '').split('/')[0];
  return head === 'ask' || head === 'approvals' || head === 'assets' || head === 'eval' ? head : 'ask';
}

function isLinkedFalse(details: unknown): boolean {
  return (
    typeof details === 'object' &&
    details !== null &&
    'linked' in details &&
    (details as { linked?: unknown }).linked === false
  );
}

const ACTION_TARGET_ERROR = '该条变更已被处理或无法唯一匹配，请前往「待办审批」确认。';
const ROLLBACK_TARGET_ERROR = '该条回退目标已变化或无法唯一匹配，请前往「待办审批」确认。';
const AMBIGUOUS_TARGET_ERROR = '当前卡片命中多条待处理变更，请前往「待办审批」或「知识资产」明确选择目标。';

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [health, setHealth] = useState<Health | null>(null);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [userId, setUserId] = useState<string | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [presets, setPresets] = useState<DemoPresets | null>(null);
  const [page, setPageState] = useState<Page>(pageFromHash);
  const setPage = useCallback((next: Page) => {
    setPageState(next);
    window.history.replaceState(null, '', `#/${next}`);
  }, []);
  const [messages, setMessages] = useState<AskMessage[]>([]);
  const [asking, setAsking] = useState(false);
  const [composerSeed, setComposerSeed] = useState('');
  const [splitOpen, setSplitOpen] = useState(false);
  const [chat, setChat] = useState<ChatState>(initialChat);
  const [proposals, setProposals] = useState<ProposalsResponse>(emptyProposals);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [units, setUnits] = useState<KnowledgeUnit[]>([]);
  const [workspaceEpoch, setWorkspaceEpoch] = useState(0);
  const [ingestedUnitIds, setIngestedUnitIds] = useState<Set<string>>(new Set());
  const [lastAsk, setLastAsk] = useState<LastAsk | null>(null);
  const [trace, setTrace] = useState<TraceState>(emptyTrace);
  const [toast, setToast] = useState<Toast | null>(null);
  const [demoTourOpen, setDemoTourOpen] = useState(false);
  const [mutationBanner, setMutationBanner] = useState<MutationBanner | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const generation = useRef(0);
  const userRef = useRef<string | null>(null);
  const meRef = useRef<MeResponse | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const presetsRef = useRef<DemoPresets | null>(null);
  const usersRef = useRef<UserSummary[]>([]);
  const chatRef = useRef<ChatState>(initialChat);
  const traceRef = useRef<TraceState>(trace);
  const askingRef = useRef(false);
  const toastTimer = useRef<number | null>(null);
  const lastQuestionRef = useRef('');
  const canResetRef = useRef(false);
  const bootRun = useRef(-1);
  const personaAbort = useRef<AbortController | null>(null);
  const sessionOpSeq = useRef(0);
  const memoryOpSeq = useRef(0);
  const traceAbort = useRef<AbortController | null>(null);
  const traceReqId = useRef(0);
  const trackedJobs = useRef<Set<string>>(new Set());
  const jobsToken = useRef(0);
  const jobsPolling = useRef(false);
  if (!personaAbort.current) personaAbort.current = new AbortController();

  useEffect(() => {
    chatRef.current = chat;
  }, [chat]);
  useEffect(() => {
    traceRef.current = trace;
  }, [trace]);
  useEffect(() => {
    usersRef.current = users;
  }, [users]);
  useEffect(() => {
    meRef.current = me;
    canResetRef.current = Boolean(me?.owned_projects.some((project) => project.project_id === 'global'));
  }, [me]);

  const isActive = useCallback(
    (capturedUser: string, capturedGen: number) =>
      userRef.current === capturedUser && generation.current === capturedGen,
    [],
  );

  const notify = useCallback((text: string, tone: Toast['tone'] = 'ink') => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ id, text, tone });
    toastTimer.current = window.setTimeout(() => {
      setToast((current) => (current?.id === id ? null : current));
    }, 2800);
  }, []);

  const abortTrace = useCallback(() => {
    traceAbort.current?.abort();
    traceAbort.current = null;
    traceReqId.current += 1;
  }, []);

  const resetTrace = useCallback(() => {
    abortTrace();
    setTrace(emptyTrace);
  }, [abortTrace]);

  const closeTrace = useCallback(() => {
    abortTrace();
    setTrace((current) => ({ ...current, open: false, loading: false }));
  }, [abortTrace]);

  const cancelJobs = useCallback(() => {
    jobsToken.current += 1;
    jobsPolling.current = false;
    trackedJobs.current.clear();
  }, []);

  const restartPersona = useCallback(() => {
    personaAbort.current?.abort();
    const controller = new AbortController();
    personaAbort.current = controller;
    cancelJobs();
    return controller.signal;
  }, [cancelJobs]);

  useEffect(
    () => () => {
      personaAbort.current?.abort();
      traceAbort.current?.abort();
      jobsToken.current += 1;
      jobsPolling.current = false;
      trackedJobs.current.clear();
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  // Every prior answer was produced against the old evidence set. Keep it readable,
  // but disable its write actions until the user re-asks.
  const markMessagesStale = useCallback((scope: string) => {
    setMessages((prev) =>
      prev.map((message) => {
        if (message.role !== 'assistant' || !message.result) return message;
        const { card, resolved_citations: citations } = message.result;
        const touchesScope =
          citations.some((citation) => citation.scope === scope) ||
          (card.action_buttons ?? []).some((button) => button.scope === scope) ||
          card.active_project === scope ||
          (card.clarify_options ?? []).some((option) => option.scope === scope) ||
          (card.fallback?.columns ?? []).some((column) => column.scope === scope);
        return touchesScope ? { ...message, stale: true } : message;
      }),
    );
  }, []);

  const refreshData = useCallback(async (requestSignal?: AbortSignal) => {
    const currentUser = userRef.current;
    if (!currentUser) return;
    const generationAtStart = generation.current;
    const signal = requestSignal ?? personaAbort.current?.signal;
    if (signal?.aborted) return;
    try {
      const [nextProposals, nextUnits, nextJobs] = await Promise.all([
        api.proposals(currentUser, signal),
        api.units(currentUser, true, signal),
        api.jobs(currentUser, signal),
      ]);
      if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
      setProposals(nextProposals);
      setUnits(nextUnits);
      setJobs(nextJobs);
    } catch (error) {
      /* A transient refresh failure must not interrupt the conversation. */
      if (isAbortError(error)) return;
    }
  }, [isActive]);

  const activate = useCallback(
    async (nextUserId: string) => {
      const signal = restartPersona();
      resetTrace();
      const generationAtStart = ++generation.current;
      sessionOpSeq.current += 1;
      userRef.current = nextUserId;
      setUserId(nextUserId);
      setReady(false);
      setBootError(null);
      setMessages([]);
      setLastAsk(null);
      setSession(null);
      sessionRef.current = null;
      setMe(null);
      meRef.current = null;
      setPresets(null);
      presetsRef.current = null;
      setProposals(emptyProposals);
      setUnits([]);
      setJobs([]);
      setIngestedUnitIds(new Set());
      setMutationBanner(null);
      setComposerSeed('');
      setAsking(false);
      askingRef.current = false;
      setSplitOpen(false);
      setChat({ ...initialChat });
      setBusyAction(null);
      lastQuestionRef.current = '';
      try {
        const [nextMe, nextSession, nextPresets] = await Promise.all([
          api.me(nextUserId, signal),
          api.createSession(nextUserId, signal),
          api.presets(nextUserId, signal),
        ]);
        if (!isActive(nextUserId, generationAtStart) || signal.aborted) return;
        meRef.current = nextMe;
        setMe(nextMe);
        sessionRef.current = nextSession;
        setSession(nextSession);
        presetsRef.current = nextPresets;
        setPresets(nextPresets);
        const scope = defaultScope(nextMe);
        setChat({
          ...initialChat,
          scope,
          groupName: groupFor(scope),
          sender: nextMe.user.name,
        });
        const [nextProposals, nextUnits, nextJobs] = await Promise.all([
          api.proposals(nextUserId, signal),
          api.units(nextUserId, true, signal),
          api.jobs(nextUserId, signal),
        ]);
        if (!isActive(nextUserId, generationAtStart) || signal.aborted) return;
        setProposals(nextProposals);
        setUnits(nextUnits);
        setJobs(nextJobs);
        setReady(true);
      } catch (error) {
        if (isAbortError(error) || signal.aborted || !isActive(nextUserId, generationAtStart)) return;
        setBootError(friendlyError(error));
        setReady(false);
      }
    },
    [isActive, resetTrace, restartPersona],
  );

  const boot = useCallback(async () => {
    setBootError(null);
    setReady(false);
    try {
      const nextHealth = await api.health().catch(() => null);
      setHealth(nextHealth);
      const nextUsers = await api.users();
      setUsers(nextUsers);
      usersRef.current = nextUsers;
      const initial =
        nextUsers.find((user) => user.user_id === 'user_lisi') ??
        nextUsers.find((user) => user.role === 'owner') ??
        nextUsers[0];
      if (!initial) throw new Error('没有可用的演示角色');
      await activate(initial.user_id);
    } catch (error) {
      setBootError(friendlyError(error));
      setReady(false);
    }
  }, [activate]);

  useEffect(() => {
    if (bootRun.current === retryNonce) return;
    bootRun.current = retryNonce;
    void boot();
    return () => {
      // React StrictMode probes effects by unmounting once; allow the re-run to boot.
      if (bootRun.current === retryNonce) bootRun.current = -1;
    };
  }, [boot, retryNonce]);

  useEffect(() => {
    if (!ready) return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      const currentUser = userRef.current;
      if (!currentUser) return;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      void Promise.all([api.proposals(currentUser, signal), api.jobs(currentUser, signal)])
        .then(([nextProposals, nextJobs]) => {
          if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
          setProposals(nextProposals);
          setJobs(nextJobs);
        })
        .catch((error) => {
          if (isAbortError(error)) return;
        });
    };
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [isActive, ready]);

  useEffect(() => {
    if (!ready) return;
    const poll = () => {
      if (document.visibilityState !== 'visible') return;
      void api
        .health()
        .then((nextHealth) => setHealth(nextHealth))
        .catch(() => setHealth(null));
    };
    const timer = window.setInterval(poll, 15000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [ready]);

  const switchPersona = useCallback(
    async (nextUserId: string) => {
      if (nextUserId === userRef.current) return;
      await activate(nextUserId);
    },
    [activate],
  );

  const newSession = useCallback(async () => {
    const currentUser = userRef.current;
    if (!currentUser) return;
    const generationAtStart = generation.current;
    const signal = personaAbort.current?.signal;
    const seq = ++sessionOpSeq.current;
    askingRef.current = false;
    setAsking(false);
    resetTrace();
    try {
      const nextSession = await api.createSession(currentUser, signal);
      if (
        !isActive(currentUser, generationAtStart) ||
        signal?.aborted ||
        seq !== sessionOpSeq.current
      )
        return;
      sessionRef.current = nextSession;
      setSession(nextSession);
      setMessages([]);
      setLastAsk(null);
      setMutationBanner(null);
      setComposerSeed('');
      setChat((current) => ({ ...current, log: [], notice: null }));
      notify('已开始新会话，语境与澄清次数已清空。');
    } catch (error) {
      if (isAbortError(error) || !isActive(currentUser, generationAtStart) || seq !== sessionOpSeq.current) return;
      notify(friendlyError(error), 'danger');
    }
  }, [isActive, notify, resetTrace]);

  const ask = useCallback(
    async (text?: string) => {
      const currentUser = userRef.current;
      const currentSession = sessionRef.current;
      const input = (text ?? composerSeed).trim();
      if (!currentUser || !currentSession) {
        notify('会话尚未就绪，请稍后重试。', 'warning');
        return;
      }
      if (!input || askingRef.current) return;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      const seq = sessionOpSeq.current;
      const memoryOp = ++memoryOpSeq.current;
      const sessionId = currentSession.session_id;
      askingRef.current = true;
      setAsking(true);
      setComposerSeed('');
      lastQuestionRef.current = input;
      setMessages((current) => [...current, { id: `u_${Date.now()}`, role: 'user', text: input }]);
      try {
        const result = await api.ask(currentUser, input, sessionId, signal);
        if (
          !isActive(currentUser, generationAtStart) ||
          signal?.aborted ||
          seq !== sessionOpSeq.current ||
          sessionRef.current?.session_id !== sessionId ||
          result.session_id !== sessionId
        )
          return;
        if (memoryOp === memoryOpSeq.current) {
          sessionRef.current = { session_id: result.session_id, memory: result.memory };
          setSession(sessionRef.current);
        }
        setMessages((current) => [
          ...current,
          { id: `a_${result.trace_id}_${current.length}`, role: 'assistant', result },
        ]);
        setLastAsk({
          question: input,
          citedUnitIds: result.resolved_citations
            .filter((citation) => citation.usage === 'effective_rule')
            .map((citation) => citation.unit_id),
          conflictUnitIds: result.resolved_citations
            .filter((citation) => citation.usage === 'conflict_warning')
            .map((citation) => citation.unit_id),
        });
        void refreshData();
      } catch (error) {
        if (
          isAbortError(error) ||
          !isActive(currentUser, generationAtStart) ||
          seq !== sessionOpSeq.current ||
          sessionRef.current?.session_id !== sessionId
        )
          return;
        setMessages((current) => [
          ...current,
          { id: `e_${Date.now()}`, role: 'assistant', error: friendlyError(error) },
        ]);
      } finally {
        if (isActive(currentUser, generationAtStart) && seq === sessionOpSeq.current) {
          askingRef.current = false;
          setAsking(false);
        }
      }
    },
    [composerSeed, isActive, notify, refreshData],
  );

  const setActiveProject = useCallback(
    async (scope: string | null) => {
      const currentUser = userRef.current;
      const currentSession = sessionRef.current;
      if (!currentUser || !currentSession) return;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      const seq = sessionOpSeq.current;
      const op = ++memoryOpSeq.current;
      const sessionId = currentSession.session_id;
      try {
        const nextSession = await api.setProject(currentUser, sessionId, scope, signal);
        if (
          !isActive(currentUser, generationAtStart) ||
          signal?.aborted ||
          seq !== sessionOpSeq.current ||
          op !== memoryOpSeq.current ||
          sessionRef.current?.session_id !== sessionId
        )
          return;
        sessionRef.current = nextSession;
        setSession(nextSession);
        notify(scope ? `已锁定会话语境：${projectNameFrom(meRef.current, scope)}` : '已清除会话语境，下一轮将重新检索。');
      } catch (error) {
        if (isAbortError(error) || signal?.aborted || !isActive(currentUser, generationAtStart) ||
          seq !== sessionOpSeq.current || op !== memoryOpSeq.current) return;
        notify(friendlyError(error), 'danger');
      }
    },
    [isActive, notify],
  );

  const pollJobs = useCallback(async () => {
    if (jobsPolling.current) return;
    const currentUser = userRef.current;
    if (!currentUser) return;
    const token = jobsToken.current;
    const generationAtStart = generation.current;
    jobsPolling.current = true;
    try {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const signal = personaAbort.current?.signal;
        if (token !== jobsToken.current || !isActive(currentUser, generationAtStart) || signal?.aborted) break;
        const nextJobs = await api.jobs(currentUser, signal).catch((error) => {
          if (isAbortError(error)) return null;
          return null;
        });
        if (
          !nextJobs ||
          token !== jobsToken.current ||
          !isActive(currentUser, generationAtStart) ||
          signal?.aborted
        )
          break;
        setJobs(nextJobs);
        const tracked = [...trackedJobs.current];
        if (!tracked.length) break;
        const pending = nextJobs.filter(
          (job) => tracked.includes(job.job_id) && job.status === 'pending',
        );
        for (const job of nextJobs) {
          if (tracked.includes(job.job_id) && job.status !== 'pending') trackedJobs.current.delete(job.job_id);
        }
        if (!pending.length) break;
        await new Promise((resolve) => window.setTimeout(resolve, 1200));
      }
      if (token === jobsToken.current && isActive(currentUser, generationAtStart)) void refreshData();
    } finally {
      if (token === jobsToken.current) jobsPolling.current = false;
    }
  }, [isActive, refreshData]);

  const trackJobs = useCallback(
    (ids: string[]) => {
      let added = false;
      for (const id of ids) {
        if (!trackedJobs.current.has(id)) {
          trackedJobs.current.add(id);
          added = true;
        }
      }
      if (added) void pollJobs();
    },
    [pollJobs],
  );

  const approve = useCallback(
    async (ref: string) => {
      const currentUser = userRef.current;
      if (!currentUser) return;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      setBusyAction(`approve:${ref}`);
      try {
        const result = await api.approve(currentUser, ref, signal);
        if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
        setMutationBanner({
          text: `已批准生效：${displayTitle(result.updated_unit)} v${result.updated_unit.version} · ${result.updated_unit.claim_text}`,
          traceId: result.operation_trace_id ?? result.trace_id,
          question: lastQuestionRef.current,
        });
        markMessagesStale(result.audit.scope);
        notify('已批准生效，关联回归评测已排队。', 'success');
        await refreshData();
        if (isActive(currentUser, generationAtStart) && !signal?.aborted)
          trackJobs(result.regression_jobs.map((job) => job.job_id));
      } catch (error) {
        if (isAbortError(error) || !isActive(currentUser, generationAtStart)) return;
        notify(friendlyError(error), 'danger');
      } finally {
        if (isActive(currentUser, generationAtStart)) setBusyAction(null);
      }
    },
    [isActive, markMessagesStale, notify, refreshData, trackJobs],
  );

  const reject = useCallback(
    async (ref: string, scope?: string) => {
      const currentUser = userRef.current;
      if (!currentUser) return;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      setBusyAction(`reject:${ref}`);
      try {
        const result = await api.reject(currentUser, ref, signal);
        if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
        setMutationBanner({
          text: '已驳回该待确认变更，原生效规则保持不变。',
          traceId: result.trace_id,
          question: lastQuestionRef.current,
        });
        if (scope) markMessagesStale(scope);
        notify('已驳回该变更提议。', 'success');
        await refreshData();
      } catch (error) {
        if (isAbortError(error) || !isActive(currentUser, generationAtStart)) return;
        notify(friendlyError(error), 'danger');
      } finally {
        if (isActive(currentUser, generationAtStart)) setBusyAction(null);
      }
    },
    [isActive, markMessagesStale, notify, refreshData],
  );

  const rollback = useCallback(
    async (unitId: string) => {
      const currentUser = userRef.current;
      if (!currentUser) return;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      setBusyAction(`rollback:${unitId}`);
      try {
        const result = await api.rollback(currentUser, unitId, signal);
        if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
        setMutationBanner({
          text: `已回退：${displayTitle(result.restored_unit)} v${result.restored_unit.version} 恢复生效 · ${result.restored_unit.claim_text}`,
          traceId: result.operation_trace_id ?? result.trace_id,
          question: lastQuestionRef.current,
        });
        markMessagesStale(result.audit.scope);
        notify('已回退至上一版本，关联回归评测已排队。', 'success');
        await refreshData();
        if (isActive(currentUser, generationAtStart) && !signal?.aborted)
          trackJobs(result.regression_jobs.map((job) => job.job_id));
      } catch (error) {
        if (isAbortError(error) || !isActive(currentUser, generationAtStart)) return;
        notify(friendlyError(error), 'danger');
      } finally {
        if (isActive(currentUser, generationAtStart)) setBusyAction(null);
      }
    },
    [isActive, markMessagesStale, notify, refreshData, trackJobs],
  );

  const submitFeedback = useCallback(
    async (input: { unitId: string; scope: string; topicKey: string; text: string }) => {
      const currentUser = userRef.current;
      if (!currentUser) return false;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      setBusyAction(`feedback:${input.unitId}`);
      try {
        const result = await api.feedback(
          currentUser,
          {
            unit_id: input.unitId,
            topic_key: input.topicKey,
            scope: input.scope,
            text: input.text,
          },
          signal,
        );
        if (!isActive(currentUser, generationAtStart) || signal?.aborted) return false;
        setMutationBanner({
          text: `已提交纠错，Owner 待办中生成提案：${result.proposal.proposed_claim_text}`,
          traceId: result.operation_trace_id ?? result.trace_id,
          question: lastQuestionRef.current,
        });
        markMessagesStale(input.scope);
        notify('纠错已提交，等待 Owner 确认。', 'success');
        await refreshData();
        return isActive(currentUser, generationAtStart) && !signal?.aborted;
      } catch (error) {
        if (isAbortError(error) || !isActive(currentUser, generationAtStart)) return false;
        notify(friendlyError(error), 'danger');
        return false;
      } finally {
        if (isActive(currentUser, generationAtStart)) setBusyAction(null);
      }
    },
    [isActive, markMessagesStale, notify, refreshData],
  );

  const ingestDocument = useCallback(
    async (input: DocumentIngestInput, externalSignal?: AbortSignal): Promise<DocumentIngestResult | null> => {
      const currentUser = userRef.current;
      if (!currentUser) return null;
      const generationAtStart = generation.current;
      const personaSignal = personaAbort.current?.signal;
      const controller = new AbortController();
      const forwardAbort = () => controller.abort();
      personaSignal?.addEventListener('abort', forwardAbort, { once: true });
      externalSignal?.addEventListener('abort', forwardAbort, { once: true });
      try {
        if (personaSignal?.aborted || externalSignal?.aborted) return null;
        const result = await api.ingestDocument(currentUser, input, controller.signal);
        if (!isActive(currentUser, generationAtStart) || externalSignal?.aborted || controller.signal.aborted) return null;
        await refreshData(controller.signal);
        if (!isActive(currentUser, generationAtStart) || externalSignal?.aborted || controller.signal.aborted) return null;
        setIngestedUnitIds(new Set(result.units.map((unit) => unit.unit_id)));
        if (result.units.length) {
          setUnits((current) => {
            const byId = new Map(current.map((unit) => [unit.unit_id, unit]));
            for (const unit of result.units) byId.set(unit.unit_id, unit);
            return [...byId.values()];
          });
        }
        return result;
      } finally {
        personaSignal?.removeEventListener('abort', forwardAbort);
        externalSignal?.removeEventListener('abort', forwardAbort);
      }
    },
    [isActive, refreshData],
  );

  const runCardAction = useCallback(
    async (button: ActionButton, result: AskResult): Promise<CardActionResult> => {
      const currentUser = userRef.current;
      if (!currentUser) return undefined;
      const generationAtStart = generation.current;
      const signal = personaAbort.current?.signal;
      const scope = button.scope;
      const ownerName =
        meRef.current?.readable_projects.find((project) => project.project_id === scope)?.owner_name ??
        usersRef.current.find((user) => user.user_id === button.owner_id)?.name ??
        '项目负责人';
      if (button.action === 'request_access') {
        return {
          dialog: {
            type: 'access',
            ownerName,
            scopeName: projectNameFrom(meRef.current, scope),
            ownerHint: button.owner_id,
          },
        };
      }
      setBusyAction(`${button.action}:${scope}`);
      try {
        const fresh = await api.proposals(currentUser, signal);
        if (!isActive(currentUser, generationAtStart) || signal?.aborted) return undefined;
        const scopedCitations = result.resolved_citations.filter(
          (citation) => citation.scope === scope,
        );
        const conflictIds = scopedCitations
          .filter((citation) => citation.usage === 'conflict_warning')
          .map((citation) => citation.unit_id);
        const effectiveIds = scopedCitations
          .filter((citation) => citation.usage === 'effective_rule')
          .map((citation) => citation.unit_id);
        if (button.action === 'submit_feedback') {
          const targets = [...new Set(effectiveIds)];
          if (targets.length > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
          const [unitId] = targets;
          if (!unitId) throw new Error('当前回答没有可纠错的生效引用。');
          const detail = await api.unit(currentUser, unitId, signal);
          if (!isActive(currentUser, generationAtStart) || signal?.aborted) return undefined;
          return {
            dialog: {
              type: 'feedback',
              unitId: detail.unit.unit_id,
              scope: detail.unit.scope,
              unitTitle: displayTitle(detail.unit),
              topicKey: detail.unit.topic_key,
            },
          };
        }

        const citedIds = new Set([...conflictIds, ...effectiveIds]);
        const pendingSignals = fresh.pending_signals.filter(
          (candidateSignal) => candidateSignal.scope === scope,
        );
        const pendingProposals = fresh.proposals.filter(
          (proposal) => proposal.status === 'pending' && proposal.scope === scope,
        );
        const paired = (candidateSignal: KnowledgeUnit, proposal: { unit_id: string }) =>
          proposal.unit_id === candidateSignal.unit_id ||
          candidateSignal.relations.some(
            (relation) =>
              relation.type === 'CONFLICTS_WITH' && relation.target_unit_id === proposal.unit_id,
          );
        const exactSignals = pendingSignals.filter(
          (candidateSignal) =>
            citedIds.has(candidateSignal.unit_id) ||
            candidateSignal.relations.some(
              (relation) =>
                relation.type === 'CONFLICTS_WITH' && citedIds.has(relation.target_unit_id),
            ),
        );
        const exactProposals = pendingProposals.filter(
          (proposal) =>
            citedIds.has(proposal.unit_id) ||
            exactSignals.some((candidateSignal) => paired(candidateSignal, proposal)),
        );

        const topics = new Set([...exactSignals, ...exactProposals].map((target) => target.topic_key));
        if (!topics.size) {
          const details = await Promise.all([...citedIds].map((id) => api.unit(currentUser, id, signal)));
          if (!isActive(currentUser, generationAtStart) || signal?.aborted) return undefined;
          for (const { unit } of details) if (unit.scope === scope) topics.add(unit.topic_key);
        }
        if (topics.size > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
        const [citedTopic] = topics;
        const topicSignals = citedTopic
          ? pendingSignals.filter((candidateSignal) => candidateSignal.topic_key === citedTopic)
          : [];
        const topicProposals = citedTopic
          ? pendingProposals.filter((proposal) => proposal.topic_key === citedTopic)
          : [];

        if (button.action === 'approve' || button.action === 'reject') {
          if (exactProposals.length > 1 || exactSignals.length > 1)
            throw new Error(AMBIGUOUS_TARGET_ERROR);
          if (
            exactProposals.length === 1 &&
            exactSignals.length === 1 &&
            !paired(exactSignals[0]!, exactProposals[0]!)
          )
            throw new Error(AMBIGUOUS_TARGET_ERROR);
          let proposalMatch: (typeof pendingProposals)[number] | undefined = exactProposals[0];
          let signalMatch: KnowledgeUnit | undefined = proposalMatch ? undefined : exactSignals[0];
          if (!proposalMatch && !signalMatch) {
            if (topicProposals.length > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
            if (topicProposals.length === 1) {
              const chosen = topicProposals[0]!;
              if (topicSignals.some((candidateSignal) => !paired(candidateSignal, chosen)))
                throw new Error(AMBIGUOUS_TARGET_ERROR);
              proposalMatch = chosen;
              signalMatch = topicSignals.find((candidateSignal) => paired(candidateSignal, chosen));
            } else if (topicSignals.length > 1) {
              throw new Error(AMBIGUOUS_TARGET_ERROR);
            } else {
              signalMatch = topicSignals[0];
            }
          }
          const ref = proposalMatch?.proposal_id ?? signalMatch?.unit_id;
          if (!ref) throw new Error(ACTION_TARGET_ERROR);
          if (button.action === 'approve') await approve(ref);
          else await reject(ref, scope);
          return undefined;
        }

        if (button.action === 'request_confirmation') {
          if (exactSignals.length > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
          let signalMatch: KnowledgeUnit | undefined = exactSignals[0];
          if (!signalMatch) {
            if (topicSignals.length > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
            signalMatch = topicSignals[0];
          }
          const unitId = signalMatch?.unit_id;
          if (!unitId) throw new Error(ACTION_TARGET_ERROR);
          const confirmation = await api.confirm(currentUser, unitId, signal);
          if (!isActive(currentUser, generationAtStart) || signal?.aborted) return undefined;
          setMutationBanner({
            text: '已发起确认，Owner 待办中已生成变更提案。',
            traceId: confirmation.trace_id,
            question: lastQuestionRef.current,
          });
          markMessagesStale(scope);
          notify('已发起确认，等待 Owner 处理。', 'success');
          await refreshData();
          return undefined;
        }

        if (button.action === 'rollback') {
          const allUnits = await api.units(currentUser, true, signal);
          if (!isActive(currentUser, generationAtStart) || signal?.aborted) return undefined;
          const hasSupersedes = (unit: KnowledgeUnit) =>
            unit.relations.some((relation) => relation.type === 'SUPERSEDES');
          const scopedTargets = allUnits.filter(
            (unit) =>
              unit.status === 'effective' && unit.scope === scope && hasSupersedes(unit),
          );
          const exactTargets = scopedTargets.filter((unit) => effectiveIds.includes(unit.unit_id));
          if (exactTargets.length > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
          let target = exactTargets[0];
          if (!target) {
            const topicTargets = citedTopic
              ? scopedTargets.filter((unit) => unit.topic_key === citedTopic)
              : [];
            if (topicTargets.length > 1) throw new Error(AMBIGUOUS_TARGET_ERROR);
            target = topicTargets[0];
          }
          if (!target) throw new Error(ROLLBACK_TARGET_ERROR);
          await rollback(target.unit_id);
          return undefined;
        }
      } catch (error) {
        if (isAbortError(error) || !isActive(currentUser, generationAtStart)) return undefined;
        notify(friendlyError(error), 'danger');
      } finally {
        if (isActive(currentUser, generationAtStart)) setBusyAction(null);
      }
      return undefined;
    },
    [approve, isActive, markMessagesStale, notify, refreshData, reject, rollback],
  );

  const sendChat = useCallback(async () => {
    const currentUser = userRef.current;
    const current = chatRef.current;
    const text = current.text.trim();
    if (!currentUser || !text || current.sending) return;
    const generationAtStart = generation.current;
    const signal = personaAbort.current?.signal;
    setChat((state) => ({ ...state, sending: true, notice: null }));
    try {
      const result = await api.ingestChat(
        currentUser,
        {
          scope: current.scope,
          group_name: current.groupName,
          sender: current.sender || '演示成员',
          text,
        },
        signal,
      );
      if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
      setChat((state) => ({
        ...state,
        sending: false,
        text: '',
        log: [
          ...state.log,
          {
            id: `chat_${Date.now()}`,
            sender: current.sender || '演示成员',
            text,
            at: nowHM(),
            traceId: result.trace_id,
            captured: true,
          },
        ],
      }));
      markMessagesStale(current.scope);
      notify('群聊快照已接入，待确认信号已进入待办审批。', 'success');
      await refreshData();
    } catch (error) {
      if (isAbortError(error) || !isActive(currentUser, generationAtStart)) return;
      if (error instanceof ApiFailure && error.code === 'CONFLICT' && isLinkedFalse(error.details)) {
        setChat((state) => ({
          ...state,
          sending: false,
          text: '',
          log: [
            ...state.log,
            {
              id: `chat_${Date.now()}`,
              sender: current.sender || '演示成员',
              text,
              at: nowHM(),
              captured: false,
              note: '已归档消息快照，但未识别出与现行生效规则的冲突或关联变更。',
            },
          ],
        }));
        notify('消息已归档，但没有产生关联变更。', 'warning');
        await refreshData();
      } else {
        const message = friendlyError(error);
        setChat((state) => ({ ...state, sending: false, notice: { tone: 'danger', text: message } }));
        notify(message, 'danger');
      }
    }
  }, [isActive, markMessagesStale, notify, refreshData]);

  const fillPresetChat = useCallback(async () => {
    const currentPresets = presetsRef.current;
    if (!currentPresets?.chat) {
      notify('当前身份没有可用的群聊样例。', 'warning');
      return;
    }
    const preset = currentPresets.chat;
    setChat((state) => ({
      ...state,
      scope: preset.scope,
      groupName: preset.group_name,
      sender: preset.sender,
      text: preset.text,
      notice: null,
    }));
    setSplitOpen(true);
    notify('群聊样例已填入输入框，确认后发送即可接入。');
  }, [notify]);

  const switchChatScope = useCallback((scope: string) => {
    setChat((state) => ({ ...state, scope, groupName: groupFor(scope), notice: null }));
  }, []);

  const setChatField = useCallback((field: 'scope' | 'groupName' | 'sender' | 'text', value: string) => {
    setChat((state) => ({ ...state, [field]: value, notice: field === 'text' ? state.notice : null }));
  }, []);

  const openTrace = useCallback(
    async (traceId: string) => {
      const currentUser = userRef.current;
      if (!currentUser) return;
      const generationAtStart = generation.current;
      const requestId = ++traceReqId.current;
      traceAbort.current?.abort();
      const controller = new AbortController();
      traceAbort.current = controller;
      setTrace({ open: true, id: traceId, data: null, loading: true, error: null });
      try {
        const data = await api.trace(currentUser, traceId, controller.signal);
        if (
          requestId !== traceReqId.current ||
          !isActive(currentUser, generationAtStart) ||
          controller.signal.aborted
        )
          return;
        setTrace({ open: true, id: traceId, data, loading: false, error: null });
      } catch (error) {
        if (
          isAbortError(error) ||
          requestId !== traceReqId.current ||
          !isActive(currentUser, generationAtStart) ||
          controller.signal.aborted
        )
          return;
        setTrace({
          open: true,
          id: traceId,
          data: null,
          loading: false,
          error:
            error instanceof ApiFailure && error.status === 403
              ? '这条轨迹只对事件发生时的同一角色开放。'
              : friendlyError(error),
        });
      }
    },
    [isActive],
  );

  const exportTrace = useCallback(async () => {
    const currentUser = userRef.current;
    const currentTrace = traceRef.current;
    if (!currentUser || !currentTrace.id) return;
    const generationAtStart = generation.current;
    const traceId = currentTrace.id;
    const signal = traceAbort.current?.signal;
    try {
      const markdown = await api.traceMarkdown(currentUser, traceId, signal);
      if (!isActive(currentUser, generationAtStart) || signal?.aborted) return;
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${traceId}.md`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      notify('已导出 Markdown 轨迹报告。', 'success');
    } catch (error) {
      if (isAbortError(error) || !isActive(currentUser, generationAtStart) || signal?.aborted) return;
      notify(friendlyError(error), 'danger');
    }
  }, [isActive, notify]);

  const resetWorkspace = useCallback(async () => {
    const actor = userRef.current;
    if (!actor) return;
    if (!canResetRef.current) {
      notify('重置需要全局 Owner 张三，可切换身份后再试。', 'warning');
      return;
    }
    restartPersona();
    resetTrace();
    const resetGen = ++generation.current;
    try {
      await api.reset(actor);
      setWorkspaceEpoch((epoch) => epoch + 1);
      if (generation.current !== resetGen || userRef.current !== actor) {
        void refreshData();
        return;
      }
      await activate(actor);
      if (userRef.current === actor) notify('工作区已恢复到初始种子。', 'success');
    } catch (error) {
      if (isAbortError(error) || generation.current !== resetGen || userRef.current !== actor) return;
      notify(friendlyError(error), 'danger');
    }
  }, [activate, notify, refreshData, resetTrace, restartPersona]);

  const resetAsGlobalOwner = useCallback(async () => {
    const target =
      usersRef.current.find((user) => user.user_id === 'user_zhangsan') ??
      usersRef.current.find((user) => user.role === 'owner' && user.visible_projects.includes('global'));
    if (!target) {
      notify('没有找到全局 Owner 角色。', 'warning');
      return;
    }
    const activation = activate(target.user_id);
    const activationGen = generation.current;
    const activationSignal = personaAbort.current?.signal;
    await activation;
    if (!isActive(target.user_id, activationGen) || activationSignal?.aborted) return;
    restartPersona();
    resetTrace();
    const resetGen = ++generation.current;
    try {
      await api.reset(target.user_id);
      setWorkspaceEpoch((epoch) => epoch + 1);
      if (generation.current !== resetGen || userRef.current !== target.user_id) {
        void refreshData();
        return;
      }
      await activate(target.user_id);
      if (userRef.current === target.user_id) notify('已切换为张三并重置工作区。', 'success');
    } catch (error) {
      if (isAbortError(error) || generation.current !== resetGen || userRef.current !== target.user_id) return;
      notify(friendlyError(error), 'danger');
    }
  }, [activate, isActive, notify, refreshData, resetTrace, restartPersona]);

  const citedUnitIds = new Set(lastAsk?.citedUnitIds ?? []);
  const conflictUnitIds = new Set(lastAsk?.conflictUnitIds ?? []);
  const canOwn = useCallback(
    (scope: string) => Boolean(meRef.current?.owned_projects.some((project) => project.project_id === scope)),
    [],
  );

  const value: StoreValue = {
    ready,
    bootError,
    retryBoot: () => setRetryNonce((nonce) => nonce + 1),
    health,
    users,
    userId,
    me,
    session,
    presets,
    page,
    setPage,
    messages,
    asking,
    composerSeed,
    setComposerSeed,
    splitOpen,
    toggleSplit: () => setSplitOpen((open) => !open),
    chat,
    setChatField,
    switchChatScope,
    sendChat,
    fillPresetChat,
    proposals,
    jobs,
    units,
    workspaceEpoch,
    ingestedUnitIds,
    ingestDocument,
    dataLoading: !ready,
    refreshData,
    lastAsk,
    citedUnitIds,
    conflictUnitIds,
    trace,
    openTrace,
    closeTrace,
    exportTrace,
    toast,
    notify,
    demoTourOpen,
    toggleDemoTour: () => setDemoTourOpen((open) => !open),
    mutationBanner,
    clearMutationBanner: () => setMutationBanner(null),
    busyAction,
    switchPersona,
    newSession,
    ask,
    setActiveProject,
    approve,
    reject,
    rollback,
    runCardAction,
    submitFeedback,
    canOwn,
    canReset: Boolean(me?.owned_projects.some((project) => project.project_id === 'global')),
    resetWorkspace,
    resetAsGlobalOwner,
    projectName: (scope: string) => projectNameFrom(meRef.current, scope),
    userName: (id: string) => usersRef.current.find((user) => user.user_id === id)?.name ?? id,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

function projectNameFrom(me: MeResponse | null, scope: string): string {
  return me?.readable_projects.find((project) => project.project_id === scope)?.project_name ?? scope;
}

export function useApp(): StoreValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside AppProvider');
  return value;
}
