import { Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { AuthorityTier, Channel, LifecycleStatus, TerminalState } from '../types/api';
import { useApp } from '../store/app';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export type Tone = 'neutral' | 'green' | 'amber' | 'red' | 'blue';

const toneClass: Record<Tone, string> = {
  neutral: 'bg-[rgba(20,20,20,0.055)] text-muted',
  green: 'bg-success-soft text-success-text',
  amber: 'bg-warning-soft text-warning-text',
  red: 'bg-danger-soft text-danger-text',
  blue: 'bg-accent-soft text-accent-text',
};

export function Pill({
  tone = 'neutral',
  children,
  className,
  mono = false,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
  mono?: boolean;
}) {
  return (
    <span
      className={cx(
        'inline-flex h-[20px] shrink-0 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium leading-none whitespace-nowrap',
        toneClass[tone],
        mono && 'font-mono text-[11px]',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Dot({ tone = 'green', pulse = false }: { tone?: 'green' | 'amber' | 'red' | 'dim'; pulse?: boolean }) {
  const color =
    tone === 'green' ? 'bg-success' : tone === 'amber' ? 'bg-warning' : tone === 'red' ? 'bg-danger' : 'bg-dim';
  return <span aria-hidden="true" className={cx('inline-block size-[7px] shrink-0 rounded-full', color, pulse && 'animate-pulse')} />;
}

const terminalMap: Record<TerminalState, { tone: Tone; label: string }> = {
  ANSWER_DIRECT: { tone: 'green', label: '已核实依据' },
  CLARIFY: { tone: 'blue', label: '需确认范围' },
  CONFLICT_ALERT: { tone: 'amber', label: '口径冲突待确认' },
  ACCESS_GUIDED: { tone: 'red', label: '权限受限 · 零正文' },
  EVIDENCE_GAP: { tone: 'neutral', label: '暂缺知识依据' },
};

export function TerminalPill({ state }: { state: TerminalState }) {
  const item = terminalMap[state];
  return <Pill tone={item.tone}>{item.label}</Pill>;
}

const statusMap: Record<LifecycleStatus, { tone: Tone; label: string }> = {
  effective: { tone: 'green', label: '生效中' },
  pending_confirmation: { tone: 'amber', label: '待确认' },
  superseded: { tone: 'neutral', label: '已替代' },
  deprecated: { tone: 'neutral', label: '已归档' },
};

export function StatusPill({ status }: { status: LifecycleStatus }) {
  const item = statusMap[status];
  return <Pill tone={item.tone}>{item.label}</Pill>;
}

export const authorityLabel: Record<AuthorityTier, string> = {
  official_spec: '正式规范',
  review_decision: '评审决议',
  chat_informal: '群聊/纠错',
  historical_archive: '历史归档',
};

export const channelLabel: Record<Channel, string> = {
  prd: 'PRD',
  project_plan: '项目方案',
  policy_doc: '规范文档',
  meeting_notes: '会议纪要',
  im_chat: '群聊',
  history_archive: '历史归档',
};

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
type ButtonSize = 'sm' | 'md';

const variantClass: Record<ButtonVariant, string> = {
  primary: 'border-cta bg-cta text-on-cta hover:bg-cta-hover',
  secondary: 'border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink',
  danger: 'border-danger/20 bg-surface text-danger-text hover:bg-danger-soft',
  ghost: 'border-transparent bg-transparent text-muted hover:bg-hover hover:text-ink',
};

const sizeClass: Record<ButtonSize, string> = {
  sm: 'h-7 px-2.5 text-[12px]',
  md: 'h-8 px-3 text-[12.5px]',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  busy = false,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={cx(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border font-medium transition-colors disabled:opacity-45',
        variantClass[variant],
        sizeClass[size],
        className,
      )}
    >
      {busy && <Loader2 size={13} className="animate-spin" />}
      {children}
    </button>
  );
}

export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={cx('animate-spin text-muted', className)} aria-hidden="true" />;
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-card border border-dashed border-line-strong bg-surface/60 px-6 py-10 text-center">
      <div className="text-base font-medium text-ink">{title}</div>
      {children && <div className="max-w-[420px] text-[12.5px] leading-[19px] text-muted">{children}</div>}
      {action}
    </div>
  );
}

export function Bar({
  value,
  max = 100,
  tone = 'accent',
  className,
}: {
  value: number;
  max?: number;
  tone?: 'accent' | 'success' | 'warning' | 'danger' | 'ink';
  className?: string;
}) {
  const width = Math.max(0, Math.min(100, (value / max) * 100));
  const color =
    tone === 'success'
      ? 'bg-success'
      : tone === 'warning'
        ? 'bg-warning'
        : tone === 'danger'
          ? 'bg-danger'
          : tone === 'ink'
            ? 'bg-ink'
            : 'bg-accent';
  return (
    <div className={cx('h-[7px] overflow-hidden rounded-full bg-[rgba(20,20,20,0.06)]', className)}>
      <div className={cx('h-full rounded-full transition-[width] duration-300', color)} style={{ width: `${width}%` }} />
    </div>
  );
}

export function ToastHost() {
  const { toast } = useApp();
  if (!toast) return null;
  const tone =
    toast.tone === 'success'
      ? 'bg-success'
      : toast.tone === 'warning'
        ? 'bg-warning'
        : toast.tone === 'danger'
          ? 'bg-danger'
          : 'bg-cta';
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed top-3 left-1/2 z-[70] w-max max-w-[420px] -translate-x-1/2"
    >
      <div className={cx('rounded-lg px-3.5 py-2 text-[12.5px] font-medium text-white', tone)}>{toast.text}</div>
    </div>
  );
}

export function SectionHint({ children }: { children: ReactNode }) {
  return <p className="text-[12.5px] leading-[19px] text-muted">{children}</p>;
}
