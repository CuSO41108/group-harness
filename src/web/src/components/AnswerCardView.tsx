import {
  Check,
  Info,
  LockKeyhole,
  MessageSquareWarning,
  RotateCcw,
  ScrollText,
  Send,
  X,
} from 'lucide-react';
import type { ActionButton, ActionKind, AskResult, ResolvedCitation } from '../types/api';
import { useApp, type AskMessage } from '../store/app';
import {
  Button,
  Pill,
  StatusPill,
  TerminalPill,
  authorityLabel,
  cx,
} from './ui';

const actionIcon: Record<ActionKind, typeof Check> = {
  approve: Check,
  reject: X,
  rollback: RotateCcw,
  request_confirmation: Send,
  submit_feedback: MessageSquareWarning,
  request_access: LockKeyhole,
};

const actionVariant: Record<ActionKind, 'primary' | 'secondary' | 'danger'> = {
  approve: 'primary',
  reject: 'secondary',
  rollback: 'danger',
  request_confirmation: 'secondary',
  submit_feedback: 'secondary',
  request_access: 'secondary',
};

function formatDate(value: string): string {
  if (!value) return '';
  return value.length >= 10 ? value.slice(0, 10) : value;
}

function Citations({ items }: { items: ResolvedCitation[] }) {
  const { projectName } = useApp();
  if (!items.length) return null;
  return (
    <details className="mt-2.5 border-t border-line pt-2">
      <summary className="cursor-pointer list-none text-[11.5px] text-muted transition-colors hover:text-ink">
        出处 · {items.length} 条
      </summary>
      <ul className="mt-2 flex flex-col gap-1.5">
        {items.map((citation, index) => (
          <li
            key={`${citation.unit_id}_${citation.doc_id}_${citation.usage}_${index}`}
            className="rounded-lg border border-line bg-canvas px-2.5 py-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[12px] font-medium text-ink">{citation.doc_title}</span>
              <StatusPill status={citation.status} />
              <Pill tone="neutral">{authorityLabel[citation.authority_tier]}</Pill>
              <span className="ml-auto font-mono text-[10.5px] text-dim">
                {citation.doc_id} · v{citation.doc_version}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap gap-x-2 text-[11.5px] text-muted">
              <span>{projectName(citation.scope)}</span>
              <span>{citation.locator}</span>
              <span>发布 {formatDate(citation.published_at)}</span>
            </div>
            <p className="mt-1 text-[12px] leading-[18px] text-ink-2">{citation.excerpt}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AnswerCardView({
  message,
  onClarify,
  onAction,
  busy,
}: {
  message: AskMessage;
  onClarify: (label: string) => void;
  onAction: (button: ActionButton, result: AskResult) => void;
  busy: string | null;
}) {
  const { projectName, openTrace, newSession, asking, health } = useApp();

  if (!message.result) {
    return (
      <div className="rounded-card border border-danger/20 bg-surface px-4 py-3.5">
        <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
          <Info size={14} strokeWidth={1.75} className="text-danger" />
          请求未完成
        </div>
        <p className="mt-1.5 text-[12.5px] leading-[19px] text-ink-2">{message.error}</p>
        <div className="mt-2.5 flex gap-2">
          <Button size="sm" onClick={() => void newSession()}>
            开始新会话
          </Button>
        </div>
      </div>
    );
  }

  const { card, resolved_citations: citations, trace_id: traceId } = message.result;
  const actionButtons = card.action_buttons ?? [];
  const canApprove = actionButtons.some((button) => button.action === 'approve' || button.action === 'rollback');
  const stale = Boolean(message.stale);

  return (
    <article className="rounded-card border border-line bg-surface px-4 py-3.5">
      <header className="flex flex-wrap items-center gap-2">
        <TerminalPill state={card.terminal_state} />
        {card.active_project && (
          <Pill tone="neutral">语境 · {projectName(card.active_project)}</Pill>
        )}
        {stale && <Pill tone="amber">变更前口径</Pill>}
        {card.terminal_state === 'CONFLICT_ALERT' && !canApprove && (
          <span className="text-[11.5px] text-muted">当前身份只能发起确认或纠错</span>
        )}
        <button
          type="button"
          onClick={() => void openTrace(traceId)}
          className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-accent transition-colors hover:bg-accent-soft"
        >
          <ScrollText size={12} strokeWidth={1.75} />
          查看执行依据
        </button>
      </header>

      {card.terminal_state === 'CONFLICT_ALERT' ? (
        <div className="mt-2.5 flex flex-col gap-2">
          <section className="rounded-lg border border-line bg-canvas px-3 py-2.5">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[10.5px] text-success-text">01</span>
              <span className="text-[11.5px] font-medium text-success-text">当前正式生效口径</span>
            </div>
            <p className="mt-1 whitespace-pre-line text-[12.5px] leading-[19px] text-ink-2">
              {card.effective_rule ?? card.text}
            </p>
          </section>
          <section className="rounded-lg border border-warning/20 bg-warning-soft/40 px-3 py-2.5">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[10.5px] text-warning-text">02</span>
              <span className="text-[11.5px] font-medium text-warning-text">冲突 / 待确认变更</span>
            </div>
            <p className="mt-1 whitespace-pre-line text-[12.5px] leading-[19px] text-ink-2">
              {card.conflict_warning ?? '存在未确认的变更信号。'}
            </p>
          </section>
          {actionButtons.length > 0 && (
            <section className="rounded-lg border border-line px-3 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[10.5px] text-muted">03</span>
                <span className="text-[11.5px] font-medium text-ink-2">下一步</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {actionButtons.map((button, index) => {
                  const Icon = actionIcon[button.action];
                  const key = `${button.action}:${button.scope}`;
                  return (
                    <Button
                      key={`${key}_${index}`}
                      size="sm"
                      variant={actionVariant[button.action]}
                      busy={busy === key}
                      disabled={stale}
                      onClick={() => onAction(button, message.result!)}
                    >
                      <Icon size={12} strokeWidth={1.75} />
                      {button.label}
                    </Button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      ) : (
        <p className="mt-2.5 whitespace-pre-line text-[13px] leading-[20px] text-ink">{card.text}</p>
      )}

      {card.terminal_state === 'CLARIFY' && card.clarify_options && card.clarify_options.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {card.clarify_options.map((option, index) => (
            <button
              key={`${option.label}_${index}`}
              type="button"
              disabled={asking || stale}
              onClick={() => onClarify(option.label)}
              className={cx(
                'rounded-full border px-2.5 py-1 text-[12px] transition-colors disabled:opacity-50',
                option.scope === null
                  ? 'border-line bg-canvas text-muted hover:border-line-strong hover:text-ink'
                  : 'border-accent/25 bg-accent-soft text-accent-text hover:border-accent',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}

      {card.fallback && (
        <div className="mt-2.5">
          <div className="grid gap-1.5 sm:grid-cols-2">
            {card.fallback.columns.map((column) => (
              <div key={column.scope} className="rounded-lg border border-line bg-canvas px-2.5 py-2">
                <div className="text-[11px] text-muted">{projectName(column.scope)}</div>
                <p className="mt-1 text-[12px] leading-[18px] text-ink-2">{column.text}</p>
              </div>
            ))}
          </div>
          {card.fallback.omitted_project_count > 0 && (
            <p className="mt-1.5 text-[11.5px] text-muted">
              另有 {card.fallback.omitted_project_count} 个项目未展开，可指定项目名查看。
            </p>
          )}
        </div>
      )}

      {card.terminal_state !== 'CONFLICT_ALERT' && actionButtons.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {actionButtons.map((button, index) => {
            const Icon = actionIcon[button.action];
            const key = `${button.action}:${button.scope}`;
            return (
              <Button
                key={`${key}_${index}`}
                size="sm"
                variant={actionVariant[button.action]}
                busy={busy === key}
                disabled={stale}
                onClick={() => onAction(button, message.result!)}
              >
                <Icon size={12} strokeWidth={1.75} />
                {button.label}
              </Button>
            );
          })}
        </div>
      )}

      {stale && (
        <p className="mt-2 text-[11px] leading-[16px] text-warning-text">
          此回答产生于最近一次知识变更之前，口径可能已变化。用「复问」获取当前口径后再继续。
        </p>
      )}

      <Citations items={citations} />

      <footer className="mt-2.5 flex items-center justify-between border-t border-line pt-2 text-[11px] text-dim">
        <span>引用 {citations.length} 条 · {health?.mode === 'standalone' ? '证据已记录到本次轨迹' : '模型可见即必落盘'}</span>
        <span className="font-mono">{traceId}</span>
      </footer>
    </article>
  );
}
