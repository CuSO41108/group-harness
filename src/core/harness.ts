import { randomUUID } from 'node:crypto';
import { ComparisonSchema, SelectionSchema } from './semantics.js';
import { TraceLedger } from './trace.js';
import { Retrieval } from './retrieval.js';
import { Storage } from './storage.js';
import { ForbiddenError, metadataProbe, readScopes, userFor } from './acl.js';
import { SessionMemorySchema, AnswerCardSchema, type AnswerCard, type KnowledgeUnit, type User } from './types.js';
import type { ChatModel, RunMode } from './providers.js';
import { normalizeTerm } from './text.js';

export type AskInput = { userId: string; sessionId: string; input: string; ledger?: TraceLedger; deferEnd?: boolean };
export class Harness {
  private readonly sessions = new Map<string, ReturnType<typeof SessionMemorySchema.parse>>();
  constructor(readonly store: Storage, readonly retrieval: Retrieval, readonly chat: ChatModel, readonly traceRoot = 'traces', readonly mode: RunMode = 'eval', readonly system: 'harness_v1' | 'harness_v2' = 'harness_v1') {}
  newSession(userId: string, sessionId = `session_${randomUUID().replace(/-/g,'')}`) {
    this.sessions.delete(`${userId}:${sessionId}`); return sessionId;
  }
  memory(userId: string, sessionId: string) {
    return structuredClone(this.sessions.get(`${userId}:${sessionId}`) ?? SessionMemorySchema.parse({ session_id: sessionId, active_project: null, clarify_count: 0, pending_clarify_options: [], recent_topic_keys: [] }));
  }
  setActiveProject(userId: string, sessionId: string, projectId: string | null) {
    const user = userFor(this.store, userId);
    if (projectId !== null && !readScopes(user).includes(projectId)) throw new ForbiddenError();
    const memory = this.memory(userId, sessionId);
    memory.active_project = projectId;
    memory.pending_clarify_options = [];
    this.sessions.set(`${userId}:${sessionId}`, memory);
    return this.memory(userId, sessionId);
  }
  async ask(request: AskInput) {
    const user = userFor(this.store, request.userId), memory = this.memory(user.user_id, request.sessionId);
    if (memory.active_project && !readScopes(user).includes(memory.active_project)) memory.active_project = null;
    const ledger = request.ledger ?? new TraceLedger(this.store, request.sessionId, this.system, this.traceRoot);
    ledger.start(request.input); ledger.add('acl.snapshot', { user });
    const explicitHistory = /去年|历史|归档|复盘|旧版|已废/.test(request.input);
    const discoverableIds = this.store.projects(true).map(p => p.project_id);
    const named = this.retrieval.projects(request.input, [...new Set([...discoverableIds, ...user.allowed_projects])]);
    const requestedProject = named[0];
    const shortReply = normalizeTerm(request.input).replace(/[，,。.!！?？、]/gu, '');
    const projectNames = this.retrieval.aliases.project_aliases.filter(p => named.includes(p.project_id))
      .flatMap(p => [p.canonical_name, ...p.aliases]).concat(named.flatMap(scope => [scope, this.store.getProject(scope)!.project_name])).sort((a,b) => b.length-a.length);
    const projectReply = named.length > 0 && projectNames.reduce((text, name) => text.split(normalizeTerm(name)).join(''), shortReply)
      .replace(/我|选择|选|就|是|查看|看|项目|吧|的|这个|那个/gu, '') === '';
    const clarificationReply = memory.pending_clarify_options.length > 0 && memory.recent_topic_keys.length > 0 &&
      (projectReply || /^(?:我)?(?:也|还|还是|仍然)?(?:不确定|不知道|说不清|不选项目|仍不选项目|都看看|都看|都要)+$/u.test(shortReply) ||
        (this.system === 'harness_v2' && memory.active_project === null && shortReply.length <= 24 &&
          /^(?:我|也|还|还是|仍然|先|暂时|直接|请|给|把|就|不用|无需|不必|不想|不选(?:择)?|不确定|项目|各项目|不同项目|各|个|的|范围|口径|差异|比较|对比|列(?:出|出来|一下)|都看(?:看)?|都要|看(?:看)?|一下|吧|即可|就好)+$/u.test(shortReply)));
    const retrievalQuery = clarificationReply ? `${request.input} ${this.retrieval.topicNames(memory.recent_topic_keys).join(' ')}` : request.input;
    if (requestedProject && readScopes(user).includes(requestedProject)) memory.active_project = requestedProject;
    const project = requestedProject ?? memory.active_project ?? undefined;
    ledger.add('memory.resolve', { active_project: memory.active_project, clarify_count: memory.clarify_count, recent_topic_keys: memory.recent_topic_keys });
    const modelEvidence = (units: KnowledgeUnit[]) => this.system === 'harness_v2'
      ? units.map(({ source_refs: _provenance, ...rule }) => rule)
      : units;
    const retrieve = async (expanded: boolean) => {
      const currentUser = userFor(this.store, user.user_id);
      const units = await this.retrieval.search(retrievalQuery, currentUser, { ...(project ? { project } : {}), historical: explicitHistory, expand: expanded, ledger });
      const ids = new Set(units.map(u => u.unit_id));
      const evidence = units.map(u => ({ ...u, relations: u.relations.filter(r => ids.has(r.target_unit_id)) }));
      ledger.add('retrieval.stage1', { query: retrievalQuery, allowed_unit_ids: evidence.map(u => u.unit_id), evidence: evidence.map(u => ({ unit_id: u.unit_id, doc_id: u.source_refs[0]!.doc_id, scope: u.scope, text: u.claim_text })), filtered_count: 0 });
      const result = await ledger.json(this.chat, 'select', { query: request.input, topic_hints: memory.recent_topic_keys, evidence: modelEvidence(evidence) }, SelectionSchema, evidence, this.mode);
      if (result.unit_ids.some(id => !ids.has(id))) throw new Error('selection contains unregistered evidence');
      let selected = evidence.filter(u => result.unit_ids.includes(u.unit_id));
      if (explicitHistory) selected = selected.filter(u => u.scope === 'history_archive');
      else if (project && currentUser.allowed_projects.includes(project)) {
        selected = selected.filter(u => u.scope === project || !selected.some(other => other.scope === project && other.topic_key === u.topic_key));
      }
      const selectedIds = new Set(selected.map(u => u.unit_id));
      for (let i = 0; i < selected.length; i++) for (const edge of selected[i]!.relations) {
        if (edge.type !== 'CONFLICTS_WITH' || selectedIds.has(edge.target_unit_id)) continue;
        const target = evidence.find(u => u.unit_id === edge.target_unit_id);
        if (target) { selected.push(target); selectedIds.add(target.unit_id); }
      }
      if (this.system === 'harness_v2' && !project && !explicitHistory) {
        const anchors = [...selected];
        for (const candidate of evidence) {
          if (candidate.status !== 'effective' || selectedIds.has(candidate.unit_id)) continue;
          if (!anchors.some(anchor => anchor.topic_key === candidate.topic_key && anchor.scope !== candidate.scope)) continue;
          selected.push(candidate);
          selectedIds.add(candidate.unit_id);
        }
      }
      return { units: selected, sufficient: result.sufficient && selected.some(u => u.status === 'effective' || explicitHistory) && (!requestedProject || readScopes(currentUser, explicitHistory).includes(requestedProject)) };
    };
    let selection = await retrieve(false);
    if (!selection.sufficient) { ledger.add('retrieval.expand', { query: this.retrieval.expand(retrievalQuery) }); selection = await retrieve(true); }
    let card: AnswerCard;
    if (!selection.sufficient) {
      const topics = this.retrieval.topics(retrievalQuery);
      const probes = metadataProbe(this.store, userFor(this.store, user.user_id), request.input, this.retrieval.aliases, topics);
      ledger.add('probe.stage2_metadata', { projects: probes });
      if (probes.length) {
        const owner = this.store.getUser(probes[0]!.owner_id)!;
        card = { terminal_state: 'ACCESS_GUIDED', text: `该问题可能涉及您暂无权限的受限项目信息。请联系项目 Owner ${owner.name} 申请访问权限。`, citations: [], action_buttons: [{ action: 'request_access', label: `向${owner.name}申请权限`, scope: probes[0]!.project_id, owner_id: owner.user_id }], owner_target: owner.user_id };
      } else {
        const background = selection.units.filter(u => u.status === 'effective');
        const owner = this.store.getUser(this.store.getProject('global')!.owner_id);
        const guidance = this.system === 'harness_v2'
          ? `当前知识库未收录相关专项条款。建议联系团队规范负责人 ${owner!.name} 核实并补录此知识缺口。`
          : '现有权限内证据不足，尚有知识缺口。建议联系团队规范负责人核实并补录相关材料。';
        card = { terminal_state: 'EVIDENCE_GAP', text: `${background.length ? '已知边界：' + background.map(u => u.claim_text).join('；') + '。' : ''}${guidance}`, citations: this.citations(background, false), action_buttons: [] };
      }
    } else {
      const units = selection.units, formal = units.filter(u => u.status === 'effective');
      const comparableTopics = [...new Set(formal.map(u => u.topic_key))].filter(topic => new Set(formal.filter(u => u.topic_key === topic).map(u => u.scope)).size > 1);
      let divergent = false;
      if (!project && !explicitHistory && comparableTopics.length) {
        const peers = formal.filter(u => comparableTopics.includes(u.topic_key));
        const comparison = await ledger.json(this.chat, 'compare', { evidence: modelEvidence(peers) }, ComparisonSchema, peers, this.mode);
        if (comparison.divergent_topic_keys.some(key => !comparableTopics.includes(key))) throw new Error('comparison contains an unregistered topic');
        const divergentTopics = new Set(comparison.divergent_topic_keys);
        if (this.system === 'harness_v2') {
          const byId = new Map(peers.map(unit => [unit.unit_id, unit]));
          for (const unit of peers) for (const edge of unit.relations) {
            if (edge.type !== 'OVERRIDES') continue;
            const target = byId.get(edge.target_unit_id);
            if (target && target.scope !== unit.scope && target.topic_key === unit.topic_key) divergentTopics.add(unit.topic_key);
          }
        }
        divergent = divergentTopics.size > 0;
      }
      memory.recent_topic_keys = [...new Set(units.map(u => u.topic_key))];
      if (divergent && memory.clarify_count === 0) {
        memory.clarify_count = 1;
        memory.pending_clarify_options = [...new Set([...formal.map(u => u.scope), ...(formal.some(u => u.scope === 'global') ? user.allowed_projects : [])])];
        const choices = memory.pending_clarify_options.map(scope => ({ scope, label: this.store.getProject(scope)?.project_name ?? scope }));
        card = { terminal_state: 'CLARIFY', text: `检索到不同项目的口径存在差异，请选择：${choices.map(c => c.label).join(' / ')}；[不确定，都看看]。`, citations: [], action_buttons: [], clarify_options: [...choices, { scope: null, label: '不确定，都看看' }], active_project: null };
      } else {
        let visible = units;
        const fallback = divergent && memory.clarify_count >= 1;
        const projects = [...new Set([...formal.map(u => u.scope), ...memory.pending_clarify_options])].filter(s => s !== 'global' && user.allowed_projects.includes(s));
        const scopes = ['global', ...projects.slice(0,2)];
        if (fallback) visible = units.filter(u => scopes.includes(u.scope));
        card = this.render(visible, userFor(this.store, user.user_id), explicitHistory);
        if (fallback) {
          const omitted = Math.max(0, projects.length - 2);
          card.fallback = { columns: scopes.map(scope => ({ scope, text: visible.filter(u => u.scope === scope).map(u => u.claim_text).join('；') || '沿用团队通用口径' })), omitted_project_count: omitted };
          if (omitted) card.text += `\n另有 ${omitted} 个项目未展开，可指定项目名查看。`;
        }
        card.active_project = memory.active_project;
      }
    }
    this.sessions.set(`${user.user_id}:${request.sessionId}`, SessionMemorySchema.parse(memory));
    card = AnswerCardSchema.parse(card);
    ledger.add('state.transition', { terminal_state: card.terminal_state, reason: 'ACL-filtered evidence, scope differences and active relations', clarify_count: memory.clarify_count });
    ledger.add('card.render', { card });
    const snapshot = this.store.snapshot();
    if (!request.deferEnd) ledger.end();
    return { card, ledger, snapshot };
  }
  private citations(units: KnowledgeUnit[], historical: boolean): AnswerCard['citations'] {
    return units.map(u => ({ unit_id: u.unit_id, doc_id: u.source_refs[0]!.doc_id, doc_version: u.source_refs[0]!.doc_version, channel: u.source_refs[0]!.channel, usage: historical ? 'historical' : u.status === 'effective' ? 'effective_rule' : 'conflict_warning' }));
  }
  private render(units: KnowledgeUnit[], user: User, historical: boolean): AnswerCard {
    const formal = units.filter(u => u.status === 'effective');
    const conflicting = !historical && units.some(u => u.status === 'pending_confirmation' || u.relations.some(r => r.type === 'CONFLICTS_WITH' && units.some(v => v.unit_id === r.target_unit_id)));
    const describe = (u: KnowledgeUnit) => `${this.store.getProject(u.scope)?.project_name ?? u.scope}：${u.claim_text}（${this.store.getDocument(u.source_refs[0]!.doc_id, u.source_refs[0]!.doc_version)?.published_at ?? ''}）`;
    if (!conflicting) return { terminal_state: 'ANSWER_DIRECT', text: `${units.map(describe).join('\n')}${historical ? '\n已归档，非当前生效口径，不适用今年。' : '\n正式生效。'}`, citations: this.citations(units, historical), action_buttons: [] };
    const warningIds = new Set(units.filter(u => u.status === 'pending_confirmation').map(u => u.unit_id));
    const visited = new Set<string>();
    // Split parallel formal sources for presentation only; no lifecycle or winner is inferred.
    for (const first of formal) {
      if (visited.has(first.unit_id)) continue;
      const group = [first]; visited.add(first.unit_id);
      for (let i = 0; i < group.length; i++) for (const edge of group[i]!.relations) {
        const peer = formal.find(u => edge.type === 'CONFLICTS_WITH' && u.unit_id === edge.target_unit_id);
        if (peer && !visited.has(peer.unit_id)) { visited.add(peer.unit_id); group.push(peer); }
      }
      group.sort((a,b) => String(this.store.getDocument(a.source_refs[0]!.doc_id, a.source_refs[0]!.doc_version)?.published_at).localeCompare(String(this.store.getDocument(b.source_refs[0]!.doc_id, b.source_refs[0]!.doc_version)?.published_at)) || a.unit_id.localeCompare(b.unit_id));
      for (const peer of group.slice(1)) warningIds.add(peer.unit_id);
    }
    const warning = units.filter(u => warningIds.has(u.unit_id));
    const scopes = [...new Set(warning.map(u => u.scope))];
    const actions: AnswerCard['action_buttons'] = scopes.flatMap(scope => {
      const owner_id = this.store.getProject(scope)!.owner_id;
      const isOwner = user.role === 'owner' && user.owned_scopes.includes(scope) && user.user_id === owner_id;
      return (isOwner ? ['approve', 'reject'] as const : ['request_confirmation', 'submit_feedback'] as const).map(action => ({ action, scope, owner_id, label: `${this.store.getUser(owner_id)!.name}：${action === 'approve' ? '批准采纳' : action === 'reject' ? '驳回草案' : action === 'request_confirmation' ? '发起确认' : '纠错反馈'}` }));
    });
    const authority = { official_spec: '正式规范', review_decision: '评审决议', chat_informal: '群聊/纠错', historical_archive: '历史归档' };
    const lifecycle = { effective: '正式生效', pending_confirmation: '待确认', superseded: '已替代', deprecated: '已废弃' };
    const tagged = this.system === 'harness_v2' ? (u: KnowledgeUnit) => `[${authority[u.authority_tier]}·${lifecycle[u.status]}] ${describe(u)}` : describe;
    const conflictLabel = this.system === 'harness_v2' ? '待确认信号或并列正式来源存在矛盾' : '待确认或并列正式来源存在矛盾';
    const effective_rule = formal.filter(u => !warningIds.has(u.unit_id)).map(tagged).join('\n'), conflict_warning = `${conflictLabel}：\n${warning.map(tagged).join('\n')}`;
    const references = this.citations(units, false).map(ref => warningIds.has(ref.unit_id) ? { ...ref, usage: 'conflict_warning' as const } : ref);
    return { terminal_state: 'CONFLICT_ALERT', text: `${effective_rule}\n${conflict_warning}\n请联系 ${actions.map(a => this.store.getUser(a.owner_id)!.name).filter((n,i,a) => a.indexOf(n) === i).join('、')} 确认。`, effective_rule, conflict_warning, citations: references, action_buttons: actions, owner_target: actions[0]!.owner_id };
  }
}
