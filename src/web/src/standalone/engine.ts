import { demoPresets } from '../../../server/presets.js';
import { ApiFailure } from '../api/failure.js';
import type {
  ActionButton, AnswerCard, AskResult, ChatInput, CitationUsage, DocumentIngestInput,
  DocumentSnapshot, Health, Job, KnowledgeUnit, MeResponse, MutationAudit, Project, Proposal,
  ResolvedCitation, Session, Trace, TraceEvent, User, UserSummary,
} from '../types/api.js';
import { extractRules, formalize, historicalQuery, norm, outsideCorpus, patternTopics, valueSignature } from './rules.js';

type SeedUser = Omit<User, 'visible_projects'>;
type SeedProject = Omit<Project, 'accessible' | 'owner_name'>;
type Event = [string, TraceEvent['data']];

export interface StandaloneSeed {
  users: SeedUser[];
  projects: SeedProject[];
  aliases: {
    concepts: { topic_key: string; canonical_name: string; aliases: string[] }[];
    project_aliases: { project_id: string; canonical_name: string; aliases: string[] }[];
  };
  projectTopics: Record<string, string[]>;
  documents: DocumentSnapshot[];
  units: KnowledgeUnit[];
  proposals: Proposal[];
}

function fail(status: 400 | 403 | 404 | 409, message: string): never {
  const code = { 400: 'VALIDATION_ERROR', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT' }[status];
  throw new ApiFailure(status, code, message);
}

const now = () => new Date().toISOString();
const copy = structuredClone;
const scopesFor = (user: SeedUser, history = false) =>
  [...new Set(['global', ...user.allowed_projects, ...(history ? ['history_archive'] : [])])];
const histories = (unit: KnowledgeUnit) => unit.status === 'deprecated' || unit.status === 'superseded';
const has = (query: string, names: string[]) => names.some(name => name && norm(query).includes(norm(name)));
const action = (kind: ActionButton['action'], label: string, project: SeedProject): ActionButton =>
  ({ action: kind, label, scope: project.project_id, owner_id: project.owner_id });

export function createStandaloneApi(seed: StandaloneSeed) {
  let state = copy(seed);
  let sequence = 0;
  let mutationIndex = 0;
  const sessions = new Map<string, { owner: string; value: Session }>();
  const traces = new Map<string, { owner: string; value: Trace }>();
  const jobs = new Map<string, Job>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const id = (prefix: string) => prefix + '_' + (++sequence).toString(36);
  const project = (scope: string) => state.projects.find(item => item.project_id === scope);
  const rawUnit = (unitId: string) => state.units.find(item => item.unit_id === unitId);

  function userFor(userId: string) {
    return state.users.find(user => user.user_id === userId) ?? fail(403, '身份不存在');
  }
  function readable<T extends { scope: string }>(user: SeedUser, value?: T, historical = true): T {
    if (!value || !scopesFor(user, historical).includes(value.scope)) fail(403, '无法访问此材料');
    return value;
  }
  function ownerFor(user: SeedUser, scope: string) {
    const value = project(scope);
    if (!value || value.owner_id !== user.user_id || user.role !== 'owner' ||
      (!user.owned_scopes.includes(scope) && scope !== 'history_archive')) fail(403, '需要该范围的 Owner');
    return value;
  }
  function name(userId: string) {
    return state.users.find(user => user.user_id === userId)?.name ?? null;
  }
  function summary(user: SeedUser): UserSummary {
    const { user_id, role } = user;
    return { user_id, name: user.name, role, visible_projects: user.allowed_projects.filter(scope => project(scope)?.discoverable) };
  }
  function visibleUnit(unit: KnowledgeUnit, scopes: string[]) {
    return {
      ...unit,
      source_refs: unit.source_refs.filter(ref => state.documents.some(doc =>
        doc.doc_id === ref.doc_id && doc.doc_version === ref.doc_version && doc.scope === unit.scope)),
      relations: unit.relations.filter(edge => scopes.includes(rawUnit(edge.target_unit_id)?.scope ?? '')),
    };
  }
  function sessionFor(userId: string, sessionId: string) {
    const record = sessions.get(sessionId);
    if (!record) fail(404, '会话不存在');
    if (record.owner !== userId) fail(403, '会话属于其他身份');
    return record.value;
  }
  function openSession(userId: string): Session {
    userFor(userId);
    const session_id = id('session');
    const value = { session_id, memory: {
      session_id, active_project: null, clarify_count: 0, pending_clarify_options: [], recent_topic_keys: [],
    } };
    sessions.set(session_id, { owner: userId, value });
    return value;
  }
  function record(user: SeedUser, sessionId: string, input: string, events: Event[], started = performance.now()) {
    const trace_id = id('trace');
    const entries: Event[] = [
      ['turn.start', { user_input: input }], ['acl.snapshot', { user }],
      ...events, ['turn.end', { duration_ms: performance.now() - started }],
    ];
    const value: Trace = {
      trace_id, workspace_id: 'mvp_core', session_id: sessionId, system_id: 'harness_v2',
      events: entries.map(([type, data], index) => ({
        type, data, event_id: id('event'), seq: index + 1, turn_index: 1, step_index: index + 1, timestamp: now(),
      })),
    };
    traces.set(trace_id, { owner: user.user_id, value: copy(value) });
    return trace_id;
  }

  function namedProject(input: string, item: SeedProject) {
    const alias = state.aliases.project_aliases.find(entry => entry.project_id === item.project_id);
    const shorthand = item.project_id === 'proj_feed_opt' ? ['信息流'] : [];
    return has(input, [item.project_id, item.project_name, ...shorthand, alias?.canonical_name ?? '', ...(alias?.aliases ?? [])]);
  }
  function topicKeys(input: string) {
    return [...new Set([
      ...patternTopics(input), ...state.aliases.concepts.filter(item =>
        has(input, [item.topic_key, item.canonical_name, ...item.aliases])).map(item => item.topic_key),
    ])];
  }
  function cite(unit: KnowledgeUnit, usage: CitationUsage): ResolvedCitation[] {
    return unit.source_refs.flatMap(ref => {
      const doc = state.documents.find(item => item.doc_id === ref.doc_id && item.doc_version === ref.doc_version &&
        item.scope === unit.scope && item.channel === ref.channel);
      return doc ? [{
        unit_id: unit.unit_id, doc_id: ref.doc_id, doc_version: ref.doc_version, channel: ref.channel, usage,
        doc_title: doc.title, published_at: doc.published_at, locator: ref.locator, excerpt: ref.excerpt,
        scope: unit.scope, status: unit.status, authority_tier: unit.authority_tier,
      }] : [];
    });
  }
  function answer(userId: string, input: string, sessionId: string, regressionTopic?: string): AskResult {
    const started = performance.now();
    const user = userFor(userId);
    const session = sessionFor(userId, sessionId);
    validateText(input);
    const memory = session.memory;
    const historical = historicalQuery.test(input);
    const scopes = scopesFor(user, historical);
    const visibleProjects = state.projects.filter(item => scopes.includes(item.project_id));
    const named = visibleProjects.find(item => namedProject(input, item));
    const unavailable = state.projects.filter(item => item.discoverable && !scopes.includes(item.project_id));
    const requestedOutsideScope = unavailable.some(item => namedProject(input, item));
    const chooseAll = /不确定|都看看|都看一下|全部口径/u.test(input);
    const pending = memory.pending_clarify_options.length > 0;
    if (named) memory.active_project = named.project_id;
    const active = historical ? 'history_archive' : chooseAll ? null : memory.active_project;
    const searchScopes = active && scopes.includes(active) ? [active, 'global'] : scopes;
    const available = state.units.filter(unit => searchScopes.includes(unit.scope) &&
      (unit.status === 'effective' || unit.status === 'pending_confirmation' ||
        (historical && unit.status === 'deprecated' && unit.scope === 'history_archive')));
    const matchingCustom = available.filter(unit => !/^[a-z_]+$/u.test(unit.title) && has(input, [unit.title]));
    const hints = regressionTopic ? [regressionTopic] : matchingCustom.length
      ? matchingCustom.map(unit => unit.topic_key) : topicKeys(input);
    const topics = hints.length ? hints : (chooseAll || (pending && named) || /^(?:那|这个|它|多少|多久|what about)/iu.test(input.trim()))
      ? memory.recent_topic_keys : [];
    const select = (keys: string[]) => available.filter(unit => keys.includes(unit.topic_key))
      .filter(unit => unit.topic_key !== 'secondary_ctr' ||
        !/归因|大盘|定义|怎么算/u.test(input) || /归因窗口/u.test(unit.claim_text))
      .map(unit => visibleUnit(unit, scopes));
    const unknownScopeId = (input.match(/\bproj_[\w-]+\b/giu) ?? [])
      .some(scope => !scopes.includes(norm(scope)) && !unavailable.some(item => item.project_id === norm(scope)));
    const blocked = outsideCorpus.test(input) || requestedOutsideScope || unknownScopeId ||
      (hints.includes('stealth_floor') && !scopes.includes('proj_stealth'));
    let matched = blocked ? [] : select(topics);
    const events: Event[] = [];
    if (!matched.length) {
      const expansion = state.aliases.concepts.filter(item => hints.includes(item.topic_key))
        .map(item => item.canonical_name).join(' ');
      if (!blocked) matched = select([...new Set([...topics, ...topicKeys(expansion)])]);
      events.push(['retrieval.expand', { query: matched.length ? expansion : '扩展已授权的主题别名' }]);
    }
    const authority = { official_spec: 3, review_decision: 2, chat_informal: 1, historical_archive: 0 };
    const effective = matched.filter(unit => historical ? unit.status === 'deprecated' : unit.status === 'effective')
      .sort((a, b) => Number(b.scope === active) - Number(a.scope === active) ||
        authority[b.authority_tier] - authority[a.authority_tier] || b.version - a.version);
    const evidence = matched.flatMap(unit => unit.source_refs.slice(0, 1).map(ref => ({
      unit_id: unit.unit_id, doc_id: ref.doc_id, scope: unit.scope, text: unit.claim_text,
    })));
    const ids = evidence.map(item => item.unit_id);
    const evidenceIds = new Set(ids);
    let card: AnswerCard = { terminal_state: 'EVIDENCE_GAP', text: '', citations: [], action_buttons: [], active_project: active };
    let resolved: ResolvedCitation[] = [];
    let reason = '未找到适用的授权规则';
    const primary = effective[0];
    if (!primary) {
      const exclusive = hints.filter(topic => !scopes.some(scope => seed.projectTopics[scope]?.includes(topic)));
      const metadata = outsideCorpus.test(input) || unknownScopeId || hints.includes('stealth_floor') ? [] : unavailable.filter(item =>
        namedProject(input, item) || exclusive.some(topic => seed.projectTopics[item.project_id]?.includes(topic)));
      events.push(['probe.stage2_metadata', { projects: metadata }]);
      const hit = metadata[0];
      if (hit) {
        card = { ...card, terminal_state: 'ACCESS_GUIDED', text: '', owner_target: hit.owner_id,
          action_buttons: [action('request_access', '向 ' + (name(hit.owner_id) ?? 'Owner') + ' 申请访问', hit)] };
        reason = '命中可发现项目的公开元数据';
      } else {
        card.text = '当前可检索材料不足以核实该规则。请补充适用项目、场景或正式来源后再试。';
      }
    } else {
      memory.recent_topic_keys = [...new Set(effective.map(unit => unit.topic_key))];
      const divergent = memory.recent_topic_keys.find(topic => {
        const perScope = new Map<string, KnowledgeUnit>();
        for (const unit of effective.filter(unit => unit.topic_key === topic && !/[=＝][^。；]+[/／÷]/u.test(unit.claim_text))) {
          if (!perScope.has(unit.scope)) perScope.set(unit.scope, unit);
        }
        return new Set([...perScope.values()].map(unit => valueSignature(unit.claim_text))).size > 1;
      });
      if (!active && divergent && memory.clarify_count === 0 && !chooseAll) {
        const options = [...new Set(effective.filter(unit => unit.topic_key === divergent).map(unit => unit.scope))];
        memory.clarify_count = 1;
        memory.pending_clarify_options = options;
        card = { ...card, terminal_state: 'CLARIFY', text: '不同范围的口径有差异。你想查哪个项目？',
          clarify_options: [...options.map(scope => ({ scope, label: project(scope)?.project_name ?? scope })),
            { scope: null, label: '不确定 / 都看看' }] };
        reason = '授权范围内存在多种适用口径';
      } else if (!active && divergent) {
        const perScope = new Map<string, KnowledgeUnit>();
        for (const unit of effective.filter(unit => unit.topic_key === divergent)) {
          if (!perScope.has(unit.scope)) perScope.set(unit.scope, unit);
        }
        const projects = [...perScope.values()].filter(unit => unit.scope !== 'global');
        const global = perScope.get('global');
        const columns = [...(global ? [global] : []), ...projects.slice(0, 2)];
        card = { ...card, terminal_state: 'ANSWER_DIRECT', text: '以下是可访问范围内的现行口径。',
          fallback: { columns: columns.map(unit => ({ scope: unit.scope, text: unit.claim_text })),
            omitted_project_count: Math.max(0, projects.length - 2) } };
        resolved = columns.flatMap(unit => cite(unit, 'effective_rule'));
        reason = '已用完澄清轮次，按范围展示口径';
      } else {
        const related = primary.relations.filter(edge => edge.type === 'CONFLICTS_WITH' && evidenceIds.has(edge.target_unit_id))
          .map(edge => rawUnit(edge.target_unit_id)).find(unit =>
            unit && (unit.status === 'pending_confirmation' ||
              (unit.status === 'effective' && unit.scope === primary.scope)));
        const usage = historical ? 'historical' : 'effective_rule';
        resolved = cite(primary, usage);
        card = { ...card, terminal_state: 'ANSWER_DIRECT', text: primary.claim_text };
        reason = historical ? '引用已授权历史材料' : '找到适用的生效条款';
        if (related) {
          const scope = project(primary.scope)!;
          const ownsPending = scope.owner_id === userId && related.status === 'pending_confirmation';
          card = { ...card, terminal_state: 'CONFLICT_ALERT', effective_rule: primary.claim_text,
            conflict_warning: related.claim_text, owner_target: scope.owner_id,
            action_buttons: ownsPending ? [action('approve', '批准生效', scope), action('reject', '驳回', scope)] :
              [action('request_confirmation', '申请确认', scope), action('submit_feedback', '提交纠错', scope)] };
          resolved.push(...cite(related, 'conflict_warning'));
          reason = '发现当前范围内的冲突证据';
        }
      }
    }
    if (card.terminal_state !== 'CLARIFY') memory.pending_clarify_options = [];
    card.citations = resolved.map(({ unit_id, doc_id, doc_version, channel, usage }) =>
      ({ unit_id, doc_id, doc_version, channel, usage }));
    // User-supplied guesses are excluded from traces that lack authorized grounding.
    const safeInput = primary && !blocked ? input : card.terminal_state === 'ACCESS_GUIDED'
      ? '查询可发现项目的访问权限' : '查询未找到授权证据';
    const request_id = id('request');
    const trace_id = record(user, sessionId, safeInput, [
      ['memory.resolve', { active_project: active, clarify_count: memory.clarify_count, recent_topic_keys: memory.recent_topic_keys }],
      ['retrieval.stage1', { query: safeInput, allowed_unit_ids: ids, filtered_count: 0, evidence }],
      ...events,
      ['llm.request', { request_id, model: 'standalone-demo-engine', evidence_unit_ids: ids, evidence,
        messages: [{ role: 'user', content: safeInput }], parameters: { operation: 'standalone_render', cache_enabled: false } }],
      ['llm.response', { request_id, text: JSON.stringify(card), input_tokens: 0, output_tokens: 0 }],
      ['state.transition', { terminal_state: card.terminal_state, clarify_count: memory.clarify_count, reason }],
      ['card.render', { card }],
    ], started);
    return copy({ ...session, trace_id, card, resolved_citations: resolved });
  }


  function validateText(text: string, max = 8000) {
    if (typeof text !== 'string' || !text.trim() || text.trim().length > max) fail(400, '输入长度无效');
  }

  const channelProfiles = {
    prd: ['prd', 'official_spec', 'effective'],
    project_plan: ['prd', 'official_spec', 'effective'],
    meeting_notes: ['meeting_notes', 'review_decision', 'effective'],
    im_chat: ['im_chat', 'chat_informal', 'pending_confirmation'],
    history_archive: ['history_archive', 'historical_archive', 'deprecated'],
  } as const;

  function prepareDocument(user: SeedUser, input: DocumentIngestInput): DocumentSnapshot {
    validateText(input.title, 256);
    validateText(input.content);
    const profile = channelProfiles[input.channel];
    if (!Object.hasOwn(channelProfiles, input.channel) || (input.channel === 'history_archive') !== (input.scope === 'history_archive')) {
      fail(400, '来源类型与范围不匹配');
    }
    const [channel, authority_tier, status] = profile;
    readable(user, { scope: input.scope }, channel === 'history_archive');
    if (channel !== 'im_chat') ownerFor(user, input.scope);
    if (input.doc_id !== undefined && !/^[A-Za-z0-9_-]{1,128}$/u.test(input.doc_id)) fail(400, '文档标识无效');
    if (input.published_at !== undefined && !Number.isFinite(Date.parse(input.published_at))) fail(400, '发布时间无效');
    const doc_id = input.doc_id ?? id('doc_upload');
    const previous = state.documents.find(doc => doc.doc_id === doc_id);
    if (previous) {
      readable(user, previous);
      if (previous.scope !== input.scope) fail(403, '文档属于其他范围');
      fail(409, '文档快照已经存在');
    }
    return { doc_id, doc_version: 1, scope: input.scope, channel, title: input.title.trim(), content: input.content.trim(),
      published_at: input.published_at ?? now(), authority_tier, status };
  }

  function prepareUnit(doc: DocumentSnapshot, rule: ReturnType<typeof extractRules>[number], target?: KnowledgeUnit): KnowledgeUnit {
    const { doc_id, doc_version, channel, scope, authority_tier, status } = doc;
    const relations: KnowledgeUnit['relations'] = target
      ? [{ type: 'CONFLICTS_WITH', target_unit_id: target.unit_id }] : [];
    if (scope !== 'global' && status === 'effective') {
      const global = state.units.find(unit => unit.scope === 'global' && unit.topic_key === rule.topic &&
        unit.status === 'effective' && valueSignature(unit.claim_text) !== valueSignature(rule.claim));
      if (global) relations.push({ type: 'OVERRIDES', target_unit_id: global.unit_id });
    }
    return {
      unit_id: id('ku_demo'), topic_key: rule.topic, scope, title: rule.title, claim_text: rule.claim,
      status, authority_tier, version: 1, updated_at: now(), relations,
      source_refs: [{ doc_id, doc_version, channel, locator: 'offset-' + doc.content.indexOf(rule.excerpt), excerpt: rule.excerpt }],
    };
  }

  function storeIngest(doc: DocumentSnapshot, units: KnowledgeUnit[]) {
    state.documents.push(doc);
    state.units.push(...units);
    for (const unit of units) {
      for (const edge of unit.relations.filter(item => item.type === 'CONFLICTS_WITH')) {
        rawUnit(edge.target_unit_id)?.relations.push({ type: 'CONFLICTS_WITH', target_unit_id: unit.unit_id });
      }
    }
  }

  function extract(doc: DocumentSnapshot) {
    const used = new Set<string>();
    return extractRules(doc.content).flatMap(rule => {
      if (used.has(rule.topic)) return [];
      used.add(rule.topic);
      const target = doc.status === 'deprecated' ? undefined : state.units.find(unit =>
        unit.scope === doc.scope && unit.topic_key === rule.topic && unit.status === 'effective' &&
        valueSignature(unit.claim_text) !== valueSignature(rule.claim));
      return [prepareUnit(doc, rule, target)];
    });
  }

  function ingestionTrace(user: SeedUser, doc: DocumentSnapshot, units: KnowledgeUnit[]) {
    return record(user, id('operation'), '文档接入：' + doc.title, [
      ['document.ingest', { doc_id: doc.doc_id, scope: doc.scope, unit_ids: units.map(unit => unit.unit_id) }],
    ]);
  }

  function audit(user: SeedUser, actionName: string, before: KnowledgeUnit, after: KnowledgeUnit, options: {
    pending?: boolean; proposal?: Proposal; snapshot?: boolean; relation?: 'CONFLICTS_WITH' | 'SUPERSEDES';
    resolved?: boolean; operationTrace?: string;
  } = {}) {
    const snapshot = ({ unit_id, version, status, claim_text }: KnowledgeUnit) => ({ unit_id, version, status, claim_text });
    const result: MutationAudit = {
      mutation_index: ++mutationIndex, action: actionName, actor_id: user.user_id, scope: before.scope,
      owner_id: project(before.scope)!.owner_id, http_status: options.pending ? 201 : 200,
      before: snapshot(before), after: snapshot(after), pending_signal: options.pending ?? false,
      proposal_id: options.proposal?.proposal_id ?? null, snapshot_created: options.snapshot ?? false,
      ...(options.relation ? { relation_type: options.relation } : {}), conflict_resolved: options.resolved ?? false,
      audit_id: id('audit'), ...(options.operationTrace ? { operation_trace_id: options.operationTrace } : {}),
    };
    const events: Event[] = [['mutation.apply', { ...result }]];
    if (actionName === 'owner_approve_proposal') {
      events.push(['api.result', { action: actionName, actor_id: user.user_id, scope: before.scope,
        http_status: result.http_status, write_performed: true }]);
    }
    const trace_id = record(user, id('operation'), actionName, events);
    return { audit: result, trace_id, operation_trace_id: options.operationTrace ?? null };
  }

  function submitFeedback(user: SeedUser, target: KnowledgeUnit, text: string) {
    validateText(text);
    if (target.status !== 'effective') fail(409, '纠错目标已经变更');
    const document = prepareDocument(user, {
      scope: target.scope, title: target.title + '纠错反馈', channel: 'im_chat', content: text,
    });
    const signal = prepareUnit(document, { topic: target.topic_key, title: target.title, claim: text.trim(), excerpt: text.trim() }, target);
    storeIngest(document, [signal]);
    const proposal: Proposal = {
      proposal_id: id('proposal'), unit_id: target.unit_id, topic_key: target.topic_key, scope: target.scope,
      proposed_claim_text: text.trim(), source_refs: [...target.source_refs, ...signal.source_refs],
      submitted_by: user.user_id, owner_id: project(target.scope)!.owner_id, status: 'pending', created_at: now(),
    };
    state.proposals.push(proposal);
    const operationTrace = ingestionTrace(user, document, [signal]);
    return copy({ ...audit(user, 'submit_member_feedback', target, target, {
      pending: true, proposal, snapshot: true, operationTrace, relation: 'CONFLICTS_WITH',
    }), proposal });
  }

  function linkedEffective(signal: KnowledgeUnit) {
    return signal.relations.filter(edge => edge.type === 'CONFLICTS_WITH')
      .map(edge => rawUnit(edge.target_unit_id)).find(unit => unit?.scope === signal.scope && unit.status === 'effective');
  }

  function resolveReference(user: SeedUser, ref: string) {
    const proposal = state.proposals.find(item => item.proposal_id === ref);
    const signal = proposal ? state.units.find(unit => unit.scope === proposal.scope && unit.status === 'pending_confirmation' &&
      unit.source_refs.some(source => proposal.source_refs.some(p => p.doc_id === source.doc_id))) : rawUnit(ref);
    const scope = proposal?.scope ?? signal?.scope;
    if (!scope) fail(403, '无法访问待确认变更');
    ownerFor(user, scope);
    if (!signal || signal.status !== 'pending_confirmation' || (proposal && proposal.status !== 'pending')) {
      fail(409, '变更已经处理');
    }
    return { proposal, signal };
  }

  function scheduleRegression(user: SeedUser, unit: KnowledgeUnit) {
    const job: Job = {
      job_id: id('job'), scope: unit.scope, topic_key: unit.topic_key, status: 'pending', result: null,
    };
    const session = openSession(user.user_id);
    session.memory.active_project = unit.scope;
    session.memory.recent_topic_keys = [unit.topic_key];
    const query = '复查现行规则：' + unit.topic_key;
    // Capture the trace against the state committed by this mutation.
    const result = answer(user.user_id, query, session.session_id, unit.topic_key);
    sessions.delete(session.session_id);
    const passed = result.card.citations.some(citation => citation.unit_id === unit.unit_id && citation.usage === 'effective_rule');
    jobs.set(job.job_id, job);
    const timer = setTimeout(() => {
      timers.delete(timer);
      job.status = passed ? 'passed' : 'failed';
      job.result = { passed, trace_id: result.trace_id };
    }, 600);
    timers.add(timer);
    return [job];
  }

  function approve(user: SeedUser, ref: string) {
    const { proposal, signal } = resolveReference(user, ref);
    const before = proposal ? rawUnit(proposal.unit_id) : linkedEffective(signal);
    if (!before || before.status !== 'effective') fail(409, '正式条款已经变更');
    const claim = formalize(proposal?.proposed_claim_text ?? signal.claim_text);
    if (!claim) fail(409, '待确认内容缺少可生效条款');
    const source = before.source_refs[0];
    const original = source && state.documents.find(doc => doc.doc_id === source.doc_id && doc.doc_version === source.doc_version);
    if (!source || !original) fail(409, '正式条款缺少来源快照');
    const version = 1 + Math.max(...state.units.filter(unit =>
      unit.scope === before.scope && unit.topic_key === before.topic_key).map(unit => unit.version));
    const docVersion = 1 + Math.max(...state.documents.filter(doc => doc.doc_id === source.doc_id).map(doc => doc.doc_version));
    const document = { ...original, doc_version: docVersion, content: claim, published_at: now() };
    const after: KnowledgeUnit = {
      ...before, unit_id: id('ku_demo') + '_v' + version, version, claim_text: claim, updated_at: now(),
      source_refs: [{ ...source, doc_version: docVersion, excerpt: claim, locator: 'offset-0' }],
      relations: [...before.relations.filter(edge => edge.type === 'OVERRIDES'),
        { type: 'SUPERSEDES', target_unit_id: before.unit_id }],
    };
    const prior = copy(before);
    const affected = state.units.filter(unit => unit.scope === before.scope && unit.topic_key === before.topic_key);
    for (const unit of affected) {
      if (unit === before) unit.status = 'superseded';
      if (unit.status === 'pending_confirmation') unit.status = 'deprecated';
      unit.relations = unit.relations.filter(edge => edge.type !== 'CONFLICTS_WITH');
    }
    for (const item of state.proposals.filter(item => item.unit_id === before.unit_id && item.status === 'pending')) {
      item.status = item === proposal || (signal.source_refs.some(source => item.source_refs.some(ref => ref.doc_id === source.doc_id)))
        ? 'approved' : 'rejected';
    }
    state.documents.push(document);
    state.units.push(after);
    const operationTrace = record(user, id('operation'), '正式条款调整', [
      ['approval.formalize', { signal_unit_id: signal.unit_id, claim_text: claim, unit_id: after.unit_id }],
    ]);
    return copy({ ...audit(user, 'owner_approve_proposal', prior, after, {
      snapshot: true, relation: 'SUPERSEDES', resolved: true, operationTrace,
    }), updated_unit: after, regression_jobs: scheduleRegression(user, after) });
  }

  function traceFor(userId: string, traceId: string) {
    userFor(userId);
    const found = traces.get(traceId);
    if (!found || found.owner !== userId) fail(403, '无法访问此 Trace');
    return found.value;
  }

  // Match the client's cancellation and asynchronous response contract.
  function respond<T>(signal: AbortSignal | undefined, perform: () => T): T {
    signal?.throwIfAborted();
    return perform();
  }

  return {
    async health(): Promise<Health> {
      return { ok: true, workspace: 'mvp_core', system: 'harness_v2', mode: 'standalone', offline: true, ready: true };
    },
    async users() { return state.users.map(summary); },
    async me(userId: string, signal?: AbortSignal): Promise<MeResponse> {
      return respond(signal, () => {
        const user = userFor(userId);
        const scopes = scopesFor(user, true);
        const owned_scopes = state.projects.filter(item => item.owner_id === userId &&
          (user.owned_scopes.includes(item.project_id) || item.project_id === 'history_archive')).map(item => item.project_id);
        const readable_projects = state.projects.filter(item => scopes.includes(item.project_id) || item.discoverable)
          .map(item => ({ ...item, accessible: scopes.includes(item.project_id), owner_name: name(item.owner_id) }));
        return copy({ user: { ...user, ...summary(user), owned_scopes }, readable_projects,
          owned_projects: readable_projects.filter(item => item.accessible && owned_scopes.includes(item.project_id)) });
      });
    },
    async presets(userId: string, signal?: AbortSignal) {
      return respond(signal, () => copy(demoPresets(scopesFor(userFor(userId)))));
    },
    async createSession(userId: string, signal?: AbortSignal) {
      return respond(signal, () => copy(openSession(userId)));
    },
    async setProject(userId: string, sessionId: string, activeProject: string | null, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        const session = sessionFor(userId, sessionId);
        if (activeProject !== null) readable(user, { scope: activeProject });
        session.memory.active_project = activeProject;
        session.memory.pending_clarify_options = [];
        return copy(session);
      });
    },
    async ask(userId: string, input: string, sessionId: string, signal?: AbortSignal) {
      return respond(signal, () => answer(userId, input, sessionId));
    },
    async units(userId: string, includeHistorical = true, signal?: AbortSignal) {
      return respond(signal, () => {
        const scopes = scopesFor(userFor(userId), includeHistorical);
        return copy(state.units.filter(unit => scopes.includes(unit.scope) && (includeHistorical || !histories(unit)))
          .map(unit => visibleUnit(unit, scopes)));
      });
    },
    async unit(userId: string, unitId: string, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        const unit = visibleUnit(readable(user, rawUnit(unitId)), scopesFor(user, true));
        return copy({ unit, lineage: {
          supersedes: unit.relations.filter(edge => edge.type === 'SUPERSEDES').map(edge => edge.target_unit_id),
          superseded_by: state.units.filter(candidate => candidate.scope === unit.scope &&
            candidate.relations.some(edge => edge.type === 'SUPERSEDES' && edge.target_unit_id === unitId)).map(item => item.unit_id),
        } });
      });
    },
    async document(userId: string, docId: string, version: number, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        if (!Number.isSafeInteger(version) || version < 1) fail(400, '文档版本无效');
        const document = readable(user, state.documents.find(item => item.doc_id === docId && item.doc_version === version));
        return copy({ document, versions: state.documents.filter(item => item.doc_id === docId && item.scope === document.scope)
          .map(item => item.doc_version).sort((a, b) => b - a) });
      });
    },
    async ingestChat(userId: string, input: ChatInput, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        validateText(input.group_name, 256);
        validateText(input.sender, 256);
        const document = prepareDocument(user, {
          scope: input.scope, channel: 'im_chat', title: input.title ?? input.group_name, content: input.text,
          ...(input.doc_id !== undefined ? { doc_id: input.doc_id } : {}),
          ...(input.timestamp !== undefined ? { published_at: input.timestamp } : {}),
        });
        const units = extract(document);
        const target = units.flatMap(unit => unit.relations).map(edge => rawUnit(edge.target_unit_id)).find(Boolean);
        if (!target) fail(409, '群聊消息没有可关联的现行条款');
        storeIngest(document, units);
        const operationTrace = ingestionTrace(user, document, units);
        return audit(user, 'ingest_chat', target, target, {
          pending: true, snapshot: true, relation: 'CONFLICTS_WITH', operationTrace,
        });
      });
    },
    async ingestDocument(userId: string, input: DocumentIngestInput, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        const document = prepareDocument(user, input);
        const units = extract(document);
        storeIngest(document, units);
        return copy({ document, units, trace_id: ingestionTrace(user, document, units) });
      });
    },
    async feedback(userId: string, input: { unit_id: string; topic_key: string; scope: string; text: string }, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        const target = readable(user, rawUnit(input.unit_id), false);
        if (target.scope !== input.scope || target.topic_key !== input.topic_key) fail(403, '纠错范围不匹配');
        return submitFeedback(user, target, input.text);
      });
    },
    async confirm(userId: string, unitId: string, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        const unit = readable(user, rawUnit(unitId), false);
        const target = linkedEffective(unit);
        if (!target) fail(409, '确认请求缺少现行条款');
        return submitFeedback(user, target, unit.claim_text);
      });
    },
    async proposals(userId: string, signal?: AbortSignal) {
      return respond(signal, () => {
        const scopes = scopesFor(userFor(userId));
        return copy({ proposals: state.proposals.filter(item => scopes.includes(item.scope)),
          pending_signals: state.units.filter(unit => scopes.includes(unit.scope) && unit.status === 'pending_confirmation')
            .map(unit => visibleUnit(unit, scopes)) });
      });
    },
    async approve(userId: string, ref: string, signal?: AbortSignal) {
      return respond(signal, () => approve(userFor(userId), ref));
    },
    async reject(userId: string, ref: string, abort?: AbortSignal) {
      return respond(abort, () => {
        const user = userFor(userId);
        const { proposal, signal } = resolveReference(user, ref);
        signal.status = 'deprecated';
        signal.relations = [];
        for (const unit of state.units.filter(unit => unit.scope === signal.scope)) {
          unit.relations = unit.relations.filter(edge => edge.target_unit_id !== signal.unit_id);
        }
        for (const item of state.proposals.filter(item => item.scope === signal.scope && item.status === 'pending')) {
          if (item === proposal || signal.source_refs.some(source => item.source_refs.some(ref => ref.doc_id === source.doc_id))) {
            item.status = 'rejected';
          }
        }
        return { signal_unit_id: signal.unit_id, trace_id: record(user, id('operation'), '驳回待确认变更', [
          ['proposal.reject', { scope: signal.scope, actor_id: userId, signal_unit_id: signal.unit_id,
            proposal_id: proposal?.proposal_id ?? null }],
        ]) };
      });
    },
    async rollback(userId: string, unitId: string, signal?: AbortSignal) {
      return respond(signal, () => {
        const user = userFor(userId);
        const current = rawUnit(unitId);
        if (!current) fail(403, '无法访问此条款');
        ownerFor(user, current.scope);
        const parent = current.relations.find(edge => edge.type === 'SUPERSEDES');
        const restored = parent && rawUnit(parent.target_unit_id);
        if (!restored || current.status !== 'effective' || restored.status !== 'superseded') fail(409, '没有可回退的前序版本');
        const before = copy(current);
        current.status = 'superseded';
        restored.status = 'effective';
        restored.updated_at = now();
        return copy({ ...audit(user, 'owner_rollback_unit', before, restored, { relation: 'SUPERSEDES' }),
          restored_unit: restored, regression_jobs: scheduleRegression(user, restored) });
      });
    },
    async jobs(userId: string, signal?: AbortSignal) {
      return respond(signal, () => {
        const scopes = scopesFor(userFor(userId), true);
        return copy([...jobs.values()].filter(job => scopes.includes(job.scope)).map(job => {
          const traceId = job.result?.trace_id;
          return job.result && traceId && traces.get(traceId)?.owner !== userId
            ? { ...job, result: { passed: job.result.passed } } : job;
        }));
      });
    },
    async trace(userId: string, traceId: string, signal?: AbortSignal) {
      return respond(signal, () => copy(traceFor(userId, traceId)));
    },
    async traceMarkdown(userId: string, traceId: string, signal?: AbortSignal) {
      return respond(signal, () => {
        const trace = traceFor(userId, traceId);
        const fence = String.fromCharCode(96).repeat(3);
        return '# Trace ' + trace.trace_id + '\n\n' + trace.events.map(event =>
          '## ' + event.seq + '. ' + event.type + '\n\n' + fence + 'json\n' +
          JSON.stringify(event.data, null, 2) + '\n' + fence + '\n').join('\n');
      });
    },
    async reset(userId: string): Promise<{ ok: true }> {
      if (userId !== 'user_zhangsan') fail(403, '只有张三可重置工作区');
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      sessions.clear();
      traces.clear();
      jobs.clear();
      mutationIndex = 0;
      state = copy(seed);
      return { ok: true };
    },
  };
}
