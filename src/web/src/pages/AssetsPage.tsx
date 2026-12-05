import { Check, FileText, LockKeyhole, Plus, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, friendlyError, isAbortError } from '../api/client';
import { displayTitle, topicLabelFor } from '../data/topicLabels';
import type { KnowledgeUnit, LifecycleStatus, UnitDetail } from '../types/api';
import { IngestDocumentModal } from '../components/IngestDocumentModal';
import { useApp } from '../store/app';
import { Button, EmptyState, Pill, SectionHint, Spinner, StatusPill, cx } from '../components/ui';

const statusOptions: { value: 'all' | LifecycleStatus; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'effective', label: '生效中' },
  { value: 'pending_confirmation', label: '待确认' },
  { value: 'superseded', label: '已替代' },
  { value: 'deprecated', label: '已归档' },
];

function unitBorder(status: LifecycleStatus): string {
  if (status === 'effective') return 'border-l-success/70';
  if (status === 'pending_confirmation') return 'border-l-warning/80';
  return 'border-l-line-strong';
}

function relationLabel(type: string): string {
  if (type === 'OVERRIDES') return '覆写通用层';
  if (type === 'CONFLICTS_WITH') return '与群聊信号冲突';
  return '替代旧版本';
}

export function AssetsPage() {
  const {
    ready,
    me,
    units,
    proposals,
    userId,
    workspaceEpoch,
    ingestedUnitIds,
    citedUnitIds,
    conflictUnitIds,
    canOwn,
    projectName,
    approve,
    reject,
    rollback,
    busyAction,
    switchPersona,
    notify,
    refreshData,
  } = useApp();
  const [scopeTab, setScopeTab] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | LifecycleStatus>('all');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<UnitDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [doc, setDoc] = useState<{ docId: string; title: string; publishedAt: string; content: string } | null>(null);
  const [docLoading, setDocLoading] = useState<string | null>(null);
  const [ingestOpen, setIngestOpen] = useState(false);
  const detailReq = useRef(0);
  const detailAbort = useRef<AbortController | null>(null);
  const docReq = useRef(0);
  const docAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    detailReq.current += 1;
    detailAbort.current?.abort();
    detailAbort.current = null;
    docReq.current += 1;
    docAbort.current?.abort();
    docAbort.current = null;
    setExpandedId(null);
    setDetail(null);
    setDoc(null);
    setDocLoading(null);
    setDetailLoading(false);
    setScopeTab('all');
    setStatusFilter('all');
    setSearch('');
    setIngestOpen(false);
  }, [userId, workspaceEpoch]);

  useEffect(
    () => () => {
      detailAbort.current?.abort();
      docAbort.current?.abort();
    },
    [],
  );

  const accessibleScopes = (me?.readable_projects ?? []).filter((project) => project.accessible);
  const lockedProjects = (me?.readable_projects ?? []).filter((project) => !project.accessible);
  const query = search.trim().toLowerCase();

  const filtered = units.filter((unit) => {
    if (scopeTab !== 'all' && unit.scope !== scopeTab) return false;
    if (statusFilter !== 'all' && unit.status !== statusFilter) return false;
    if (query && !`${unit.title} ${unit.claim_text} ${unit.topic_key}`.toLowerCase().includes(query)) return false;
    return true;
  });
  const unitTitle = (unitId: string) => {
    const unit = units.find((candidate) => candidate.unit_id === unitId);
    return unit ? displayTitle(unit) : topicLabelFor(unitId.replace(/^ku_/, '').replace(/_v\d+$/, ''));
  };
  const ownerNameOf = (scope: string) =>
    me?.readable_projects.find((project) => project.project_id === scope)?.owner_name ?? '项目负责人';

  const toggleUnit = async (unit: KnowledgeUnit) => {
    if (expandedId === unit.unit_id) {
      detailReq.current += 1;
      detailAbort.current?.abort();
      detailAbort.current = null;
      docReq.current += 1;
      docAbort.current?.abort();
      docAbort.current = null;
      setExpandedId(null);
      setDetail(null);
      setDoc(null);
      setDocLoading(null);
      setDetailLoading(false);
      return;
    }
    const requestId = ++detailReq.current;
    detailAbort.current?.abort();
    const controller = new AbortController();
    detailAbort.current = controller;
    docReq.current += 1;
    docAbort.current?.abort();
    docAbort.current = null;
    setExpandedId(unit.unit_id);
    setDetail(null);
    setDoc(null);
    setDocLoading(null);
    if (!userId) return;
    setDetailLoading(true);
    try {
      const result = await api.unit(userId, unit.unit_id, controller.signal);
      if (requestId !== detailReq.current || controller.signal.aborted) return;
      setDetail(result);
    } catch (error) {
      if (isAbortError(error) || requestId !== detailReq.current) return;
      notify(friendlyError(error), 'danger');
    } finally {
      if (requestId === detailReq.current) setDetailLoading(false);
    }
  };

  const previewDocument = async (docId: string, version: number) => {
    if (!userId) return;
    const requestId = ++docReq.current;
    docAbort.current?.abort();
    const controller = new AbortController();
    docAbort.current = controller;
    setDocLoading(docId);
    try {
      const result = await api.document(userId, docId, version, controller.signal);
      if (requestId !== docReq.current || controller.signal.aborted) return;
      setDoc({
        docId: result.document.doc_id,
        title: result.document.title,
        publishedAt: result.document.published_at,
        content: result.document.content,
      });
    } catch (error) {
      if (isAbortError(error) || requestId !== docReq.current) return;
      notify(friendlyError(error), 'danger');
    } finally {
      if (requestId === docReq.current) setDocLoading(null);
    }
  };

  const approvalRef = (unit: KnowledgeUnit): string => {
    const target = unit.relations.find((relation) => relation.type === 'CONFLICTS_WITH')?.target_unit_id;
    const proposal = proposals.proposals.find(
      (candidate) =>
        candidate.status === 'pending' &&
        candidate.scope === unit.scope &&
        (candidate.unit_id === unit.unit_id || candidate.unit_id === target),
    );
    return proposal?.proposal_id ?? unit.unit_id;
  };

  if (!ready) {
    return (
      <div className="mx-auto flex w-full max-w-[1100px] items-center gap-2 px-6 py-10 text-[12.5px] text-muted">
        <Spinner />
        正在读取知识资产…
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-6 pb-12 pt-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setScopeTab('all')}
          className={cx(
            'rounded-lg border px-2.5 py-1 text-[12px] transition-colors',
            scopeTab === 'all'
              ? 'border-line bg-surface font-medium text-ink'
              : 'border-transparent text-ink-2 hover:bg-hover',
          )}
        >
          全部可见 <span className="ml-1 font-mono text-[10.5px] text-dim">{units.length}</span>
        </button>
        {accessibleScopes.map((project) => {
          const count = units.filter((unit) => unit.scope === project.project_id).length;
          return (
            <button
              key={project.project_id}
              type="button"
              onClick={() => setScopeTab(project.project_id)}
              className={cx(
                'rounded-lg border px-2.5 py-1 text-[12px] transition-colors',
                scopeTab === project.project_id
                  ? 'border-line bg-surface font-medium text-ink'
                  : 'border-transparent text-ink-2 hover:bg-hover',
              )}
            >
              {project.project_name} <span className="ml-1 font-mono text-[10.5px] text-dim">{count}</span>
            </button>
          );
        })}
        <div className="ml-auto flex items-center gap-2">
          <label className="relative">
            <Search size={12} strokeWidth={1.75} className="absolute top-1/2 left-2 -translate-y-1/2 text-dim" />
            <input
              className="field !h-7 w-[210px] !pl-7 !text-[11.5px]"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索标题、结论或主题"
              aria-label="搜索知识资产"
            />
          </label>
          <Button size="sm" onClick={() => void refreshData()}>
            <RefreshCw size={12} strokeWidth={1.75} />
            刷新
          </Button>
          <Button size="sm" variant="primary" onClick={() => setIngestOpen(true)}>
            <Plus size={12} strokeWidth={1.75} />
            接入新知识
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {statusOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => setStatusFilter(option.value)}
            className={cx(
              'rounded-full border px-2.5 py-[3px] text-[11.5px] transition-colors',
              statusFilter === option.value
                ? 'border-ink bg-ink text-white'
                : 'border-line bg-surface text-ink-2 hover:border-line-strong',
            )}
          >
            {option.label}
          </button>
        ))}
        <span className="ml-auto text-[11px] text-dim">按当前身份实时过滤 · 历史归档需显式状态筛选</span>
      </div>

      {lockedProjects.length > 0 && (
        <div className="flex flex-col gap-2">
          {lockedProjects.map((project) => (
            <div
              key={project.project_id}
              className="flex flex-wrap items-center gap-3 rounded-card border border-dashed border-line-strong bg-surface/70 px-3.5 py-3"
            >
              <span className="grid size-7 place-items-center rounded-lg bg-canvas text-muted">
                <LockKeyhole size={14} strokeWidth={1.75} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[12.5px] font-medium text-ink">
                  {project.project_name} · 需申请项目权限
                </div>
                <div className="mt-0.5 text-[11.5px] text-muted">
                  负责人：{project.owner_name ?? '—'} · 正文与条目统计均不可见
                </div>
              </div>
              <Button size="sm" onClick={() => void switchPersona(project.owner_id)}>
                切到 {project.owner_name ?? '负责人'} 查看
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
        {filtered.map((unit) => {
          const expanded = expandedId === unit.unit_id;
          const cited = citedUnitIds.has(unit.unit_id);
          const conflict = conflictUnitIds.has(unit.unit_id);
          const ingested = ingestedUnitIds.has(unit.unit_id);
          const owned = canOwn(unit.scope);
          const highlight = ingested
            ? 'border-success/50 bg-success-soft/20'
            : conflict
              ? 'border-warning/50 bg-warning-soft/20'
              : cited
                ? 'border-accent/40 bg-accent-soft/20'
                : 'border-line';
          return (
            <article
              key={unit.unit_id}
              onClick={() => void toggleUnit(unit)}
              className={cx(
                'cursor-pointer rounded-card border border-l-[3px] bg-surface px-3.5 py-3 transition-colors',
                unitBorder(unit.status),
                highlight,
                expanded && 'border-line-strong',
              )}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[13px] font-medium text-ink">{displayTitle(unit)}</span>
                <Pill tone="neutral" mono>
                  v{unit.version}
                </Pill>
                <StatusPill status={unit.status} />
                {ingested && <Pill tone="green">新接入</Pill>}
                {cited && <Pill tone="blue">最近问答引用</Pill>}
                {conflict && <Pill tone="amber">触发冲突预警</Pill>}
              </div>
              <p className="mt-1.5 text-[12.5px] leading-[19px] text-ink-2">{unit.claim_text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                <span>{projectName(unit.scope)}</span>
                <span>负责人 {ownerNameOf(unit.scope)}</span>
                <span>{unit.updated_at.slice(0, 10)}</span>
                <span className="font-mono text-[10.5px] text-dim">{unit.topic_key}</span>
                {unit.relations.map((relation, index) => (
                  <Pill key={`${relation.type}_${relation.target_unit_id}_${index}`} tone={relation.type === 'CONFLICTS_WITH' ? 'amber' : 'neutral'}>
                    {relationLabel(relation.type)} · {unitTitle(relation.target_unit_id)}
                  </Pill>
                ))}
              </div>

              {expanded && (
                <div className="mt-2.5 cursor-default border-t border-line pt-2.5" onClick={(event) => event.stopPropagation()}>
                  {detailLoading && (
                    <div className="flex items-center gap-1.5 py-2 text-[12px] text-muted">
                      <Spinner size={12} />
                      正在读取来源快照…
                    </div>
                  )}
                  {detail?.unit.unit_id === unit.unit_id && (
                    <>
                      <div className="text-[11.5px] font-medium text-ink-2">不可变来源快照</div>
                      <ul className="mt-1.5 flex flex-col gap-1.5">
                        {detail.unit.source_refs.map((ref) => (
                          <li key={`${ref.doc_id}_${ref.doc_version}_${ref.locator}`} className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11.5px] text-ink-2">
                                {ref.doc_id} · v{ref.doc_version}
                              </span>
                              <Pill tone="neutral">{ref.channel}</Pill>
                              <span className="font-mono text-[10.5px] text-dim">{ref.locator}</span>
                              <button
                                type="button"
                                onClick={() => void previewDocument(ref.doc_id, ref.doc_version)}
                                className="ml-auto inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-accent transition-colors hover:bg-accent-soft"
                              >
                                {docLoading === ref.doc_id ? <Spinner size={10} /> : <FileText size={11} strokeWidth={1.75} />}
                                查看原文
                              </button>
                            </div>
                            <p className="mt-1 text-[12px] leading-[18px] text-ink-2">{ref.excerpt}</p>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
                        <span>版本谱系</span>
                        {detail.lineage.supersedes.length === 0 && detail.lineage.superseded_by.length === 0 && (
                          <span>无替代关系</span>
                        )}
                        {detail.lineage.supersedes.map((id) => (
                          <span key={id}>被替代：{unitTitle(id)}</span>
                        ))}
                        {detail.lineage.superseded_by.map((id) => (
                          <span key={id}>被新版替代：{unitTitle(id)}</span>
                        ))}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {owned && unit.status === 'pending_confirmation' && (
                          <>
                            <Button
                              size="sm"
                              variant="primary"
                              busy={busyAction === `approve:${approvalRef(unit)}`}
                              onClick={() => void approve(approvalRef(unit))}
                            >
                              <Check size={12} strokeWidth={1.75} />
                              批准生效
                            </Button>
                            <Button
                              size="sm"
                              busy={busyAction === `reject:${approvalRef(unit)}`}
                              onClick={() => void reject(approvalRef(unit), unit.scope)}
                            >
                              <X size={12} strokeWidth={1.75} />
                              驳回
                            </Button>
                          </>
                        )}
                        {owned && unit.status === 'effective' && unit.relations.some((relation) => relation.type === 'SUPERSEDES') && (
                          <Button
                            size="sm"
                            variant="danger"
                            busy={busyAction === `rollback:${unit.unit_id}`}
                            onClick={() => void rollback(unit.unit_id)}
                          >
                            <RotateCcw size={12} strokeWidth={1.75} />
                            一键回退
                          </Button>
                        )}
                        {!owned && <span className="text-[11.5px] text-muted">仅 {ownerNameOf(unit.scope)} 可执行审批与回退。</span>}
                      </div>
                    </>
                  )}
                  {doc && (
                    <div className="mt-2 rounded-lg border border-line bg-canvas p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11.5px] font-medium text-ink">{doc.title}</span>
                        <button
                          type="button"
                          onClick={() => setDoc(null)}
                          className="text-[11px] text-muted hover:text-ink"
                        >
                          收起原文
                        </button>
                      </div>
                      <div className="mt-0.5 font-mono text-[10.5px] text-dim">
                        {doc.docId} · 发布 {doc.publishedAt.slice(0, 10)}
                      </div>
                      <pre className="mt-1.5 max-h-[220px] overflow-auto whitespace-pre-wrap font-sans text-[11.5px] leading-[17px] text-ink-2">
                        {doc.content}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>

      {filtered.length === 0 && (
        <EmptyState title="当前筛选下没有规则">
          换一个作用域或状态筛选；受限项目的正文不会出现在这里。
        </EmptyState>
      )}

      <SectionHint>
        点击任意规则展开不可变来源快照与版本谱系；审批与回退只对对应作用域负责人开放。
      </SectionHint>

      {ingestOpen && (
        <IngestDocumentModal
          onClose={() => setIngestOpen(false)}
          onIngested={(result) => {
            const first = result.units[0];
            if (first) {
              setScopeTab(first.scope);
              setStatusFilter('all');
              setSearch('');
            }
          }}
        />
      )}
    </div>
  );
}
