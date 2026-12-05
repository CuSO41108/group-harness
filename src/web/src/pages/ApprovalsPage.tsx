import { Check, RefreshCw, RotateCcw, X } from 'lucide-react';
import { displayTitle, topicLabelFor } from '../data/topicLabels';
import { useApp } from '../store/app';
import { Button, EmptyState, Pill, SectionHint, Spinner, StatusPill, cx } from '../components/ui';

function jobTone(status: 'pending' | 'passed' | 'failed'): 'amber' | 'green' | 'red' {
  if (status === 'passed') return 'green';
  if (status === 'failed') return 'red';
  return 'amber';
}

function jobLabel(status: 'pending' | 'passed' | 'failed'): string {
  if (status === 'passed') return '通过';
  if (status === 'failed') return '失败';
  return '评测中';
}

export function ApprovalsPage() {
  const {
    proposals,
    units,
    jobs,
    ready,
    me,
    approve,
    reject,
    rollback,
    busyAction,
    canOwn,
    projectName,
    userName,
    openTrace,
    refreshData,
  } = useApp();
  const ownerNameOf = (scope: string) =>
    me?.readable_projects.find((project) => project.project_id === scope)?.owner_name ?? '项目负责人';

  const pendingProposals = proposals.proposals.filter((proposal) => proposal.status === 'pending');
  const signals = proposals.pending_signals;
  const rollbackCandidates = units.filter(
    (unit) => unit.status === 'effective' && unit.relations.some((relation) => relation.type === 'SUPERSEDES'),
  );
  const recentJobs = jobs.slice(0, 12);
  const totalPending = pendingProposals.length + signals.length;

  if (!ready) {
    return (
      <div className="mx-auto flex w-full max-w-[920px] items-center gap-2 px-6 py-10 text-[12.5px] text-muted">
        <Spinner />
        正在读取待办…
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[920px] flex-col gap-5 px-6 pb-12 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12.5px] text-ink-2">
          待处理 <strong className="font-semibold text-ink">{totalPending}</strong> 项
        </span>
        {signals.length > 0 && <Pill tone="amber">待确认信号 {signals.length}</Pill>}
        {pendingProposals.length > 0 && <Pill tone="blue">成员提案 {pendingProposals.length}</Pill>}
        <span className="ml-auto text-[11.5px] text-dim">每 5 秒静默刷新 · 批准与回退会异步跑回归</span>
        <Button size="sm" onClick={() => void refreshData()}>
          <RefreshCw size={12} strokeWidth={1.75} />
          刷新
        </Button>
      </div>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[12.5px] font-medium text-ink-2">群聊 / 纠错待确认</h2>
          <span className="font-mono text-[10.5px] text-dim">pending_confirmation</span>
        </div>
        {signals.length === 0 && <SectionHint>当前没有待确认信号。</SectionHint>}
        {signals.map((signal) => {
          const owner = ownerNameOf(signal.scope);
          const owned = canOwn(signal.scope);
          const conflictTarget = signal.relations.find((relation) => relation.type === 'CONFLICTS_WITH');
          const conflictUnit = conflictTarget
            ? units.find((unit) => unit.unit_id === conflictTarget.target_unit_id)
            : undefined;
          const targetTitle = conflictUnit ? displayTitle(conflictUnit) : undefined;
          return (
            <article key={signal.unit_id} className="rounded-card border border-line bg-surface px-4 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-ink">{displayTitle(signal)}</span>
                <Pill tone="neutral" mono>
                  v{signal.version}
                </Pill>
                <StatusPill status={signal.status} />
                <span className="ml-auto text-[11.5px] text-muted">{projectName(signal.scope)}</span>
              </div>
              {conflictUnit ? (
                <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-success-text">
                      现行生效 · v{conflictUnit.version}
                    </div>
                    <p className="mt-0.5 text-[12px] leading-[18px] text-ink-2">{conflictUnit.claim_text}</p>
                  </div>
                  <div className="rounded-lg border border-warning/20 bg-warning-soft/40 px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-warning-text">
                      待确认提议 · v{signal.version}
                    </div>
                    <p className="mt-0.5 text-[12px] leading-[18px] text-ink-2">{signal.claim_text}</p>
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 text-[12.5px] leading-[19px] text-ink-2">{signal.claim_text}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                <span>来源 {signal.source_refs[0]?.channel ?? '—'}</span>
                <span className="truncate font-mono text-[10.5px] text-dim">{signal.unit_id}</span>
                {targetTitle && <span>冲突目标：{targetTitle}</span>}
                <span>更新 {signal.updated_at.slice(0, 10)}</span>
              </div>
              {signal.source_refs[0]?.excerpt && (
                <p className="mt-1.5 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-[11.5px] leading-[17px] text-muted">
                  “{signal.source_refs[0].excerpt}”
                </p>
              )}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {owned ? (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      busy={busyAction === `approve:${signal.unit_id}`}
                      onClick={() => void approve(signal.unit_id)}
                    >
                      <Check size={12} strokeWidth={1.75} />
                      批准生效
                    </Button>
                    <Button
                      size="sm"
                      busy={busyAction === `reject:${signal.unit_id}`}
                      onClick={() => void reject(signal.unit_id, signal.scope)}
                    >
                      <X size={12} strokeWidth={1.75} />
                      驳回
                    </Button>
                  </>
                ) : (
                  <span className="text-[11.5px] text-muted">
                    仅负责人 {owner} 可批准；你可以回到知识问答发起确认或纠错。
                  </span>
                )}
              </div>
            </article>
          );
        })}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[12.5px] font-medium text-ink-2">成员纠错提案</h2>
          <span className="font-mono text-[10.5px] text-dim">proposals</span>
        </div>
        {pendingProposals.length === 0 && <SectionHint>当前没有待审提案。</SectionHint>}
        {pendingProposals.map((proposal) => {
          const owned = canOwn(proposal.scope);
          const targetUnit = units.find((unit) => unit.unit_id === proposal.unit_id);
          const targetTitle = targetUnit ? displayTitle(targetUnit) : topicLabelFor(proposal.topic_key);
          return (
            <article key={proposal.proposal_id} className="rounded-card border border-line bg-surface px-4 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-ink">{targetTitle}</span>
                <Pill tone="blue">成员提案</Pill>
                <Pill tone="neutral" mono>
                  {proposal.scope}
                </Pill>
                <span className="ml-auto text-[11.5px] text-muted">{projectName(proposal.scope)}</span>
              </div>
              {targetUnit ? (
                <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-success-text">
                      现行生效 · v{targetUnit.version}
                    </div>
                    <p className="mt-0.5 text-[12px] leading-[18px] text-ink-2">{targetUnit.claim_text}</p>
                  </div>
                  <div className="rounded-lg border border-accent/20 bg-accent-soft/40 px-2.5 py-2">
                    <div className="text-[10.5px] font-medium text-accent-text">成员提议</div>
                    <p className="mt-0.5 text-[12px] leading-[18px] text-ink-2">{proposal.proposed_claim_text}</p>
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 text-[12.5px] leading-[19px] text-ink-2">{proposal.proposed_claim_text}</p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                <span>提议人 {userName(proposal.submitted_by)}</span>
                <span className="truncate font-mono text-[10.5px] text-dim">{proposal.proposal_id}</span>
                <span>{proposal.created_at.slice(0, 10)}</span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {owned ? (
                  <>
                    <Button
                      size="sm"
                      variant="primary"
                      busy={busyAction === `approve:${proposal.proposal_id}`}
                      onClick={() => void approve(proposal.proposal_id)}
                    >
                      <Check size={12} strokeWidth={1.75} />
                      批准采纳
                    </Button>
                    <Button
                      size="sm"
                      busy={busyAction === `reject:${proposal.proposal_id}`}
                      onClick={() => void reject(proposal.proposal_id, proposal.scope)}
                    >
                      <X size={12} strokeWidth={1.75} />
                      驳回草案
                    </Button>
                  </>
                ) : (
                  <span className="text-[11.5px] text-muted">仅 {ownerNameOf(proposal.scope)} 可裁决。</span>
                )}
              </div>
            </article>
          );
        })}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[12.5px] font-medium text-ink-2">可回退条款</h2>
          <span className="font-mono text-[10.5px] text-dim">SUPERSEDES</span>
        </div>
        {rollbackCandidates.length === 0 && <SectionHint>当前没有带版本链的生效条款。</SectionHint>}
        {rollbackCandidates.map((unit) => {
          const previous = unit.relations.find((relation) => relation.type === 'SUPERSEDES');
          const previousTitle = previous
            ? units.find((candidate) => candidate.unit_id === previous.target_unit_id)?.title
            : undefined;
          const owned = canOwn(unit.scope);
          return (
            <article key={unit.unit_id} className="rounded-card border border-line bg-surface px-4 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-medium text-ink">{displayTitle(unit)}</span>
                <Pill tone="neutral" mono>
                  v{unit.version}
                </Pill>
                <StatusPill status={unit.status} />
                <span className="ml-auto text-[11.5px] text-muted">{projectName(unit.scope)}</span>
              </div>
              <p className="mt-1.5 text-[12.5px] leading-[19px] text-ink-2">{unit.claim_text}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
                {previousTitle && <span>回退目标：{previousTitle}</span>}
                <span>更新 {unit.updated_at.slice(0, 10)}</span>
              </div>
              <div className="mt-2.5">
                {owned ? (
                  <Button
                    size="sm"
                    variant="danger"
                    busy={busyAction === `rollback:${unit.unit_id}`}
                    onClick={() => void rollback(unit.unit_id)}
                  >
                    <RotateCcw size={12} strokeWidth={1.75} />
                    一键回退至上一版本
                  </Button>
                ) : (
                  <span className="text-[11.5px] text-muted">仅 {ownerNameOf(unit.scope)} 可回退。</span>
                )}
              </div>
            </article>
          );
        })}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[12.5px] font-medium text-ink-2">回归评测</h2>
          <span className="font-mono text-[10.5px] text-dim">regression_jobs</span>
        </div>
        {recentJobs.length === 0 && <SectionHint>还没有回归任务。批准或回退后会异步创建。</SectionHint>}
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          {recentJobs.map((job, index) => (
            <div
              key={job.job_id}
              className={cx(
                'flex flex-wrap items-center gap-2 px-3.5 py-2.5 text-[12px]',
                index > 0 && 'border-t border-line',
              )}
            >
              <Pill tone={jobTone(job.status)}>
                {job.status === 'pending' && <Spinner size={10} />}
                {jobLabel(job.status)}
              </Pill>
              <span className="text-ink-2">{projectName(job.scope)}</span>
              <span className="font-mono text-[10.5px] text-dim">{job.topic_key}</span>
              <span className="ml-auto font-mono text-[10.5px] text-dim">{job.job_id.slice(0, 18)}</span>
              {job.result?.trace_id ? (
                <button
                  type="button"
                  onClick={() => void openTrace(job.result!.trace_id!)}
                  className="text-[11.5px] text-accent transition-colors hover:underline"
                >
                  查看评测轨迹
                </button>
              ) : (
                <span className="text-[11px] text-dim">无可见轨迹</span>
              )}
            </div>
          ))}
        </div>
      </section>

      {totalPending === 0 && rollbackCandidates.length === 0 && recentJobs.length === 0 && (
        <EmptyState title="当前没有待办">
          群聊接入或成员纠错会产生待确认信号；负责人在这里批准、驳回或回退，普通成员只会看到只读状态。
        </EmptyState>
      )}
    </div>
  );
}
