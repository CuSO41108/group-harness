import {
  ChartNoAxesColumnIncreasing,
  Check,
  ChevronUp,
  ClipboardCheck,
  LibraryBig,
  MessageSquareText,
  PlayCircle,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useApp, type Page } from '../store/app';
import { Dot, Pill, cx } from './ui';

const NAV: { page: Page; label: string; icon: typeof MessageSquareText }[] = [
  { page: 'ask', label: '知识问答', icon: MessageSquareText },
  { page: 'approvals', label: '待办审批', icon: ClipboardCheck },
  { page: 'assets', label: '知识资产', icon: LibraryBig },
  { page: 'eval', label: '评测对照', icon: ChartNoAxesColumnIncreasing },
];

function HealthLine() {
  const { health } = useApp();
  if (!health) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11.5px] text-dim">
        <span aria-hidden="true" className="inline-block size-[7px] rounded-full bg-dim" />
        未连接后端
      </span>
    );
  }
  if (health.mode === 'standalone') {
    return (
      <span
        className="inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px] text-muted"
        title="浏览器本地静态体验版，无需后端；完整真实大模型运行请见源码包与实机解说视频"
      >
        <Dot tone="amber" />
        静态体验版
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted">
      <Dot tone={health.offline ? 'amber' : 'green'} />
      {health.offline ? '离线演示模式' : '在线模型服务'}
    </span>
  );
}

export function Sidebar() {
  const { page, setPage, userId, users, proposals, switchPersona, demoTourOpen, toggleDemoTour } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menuOpen]);

  const pending = proposals.proposals.filter((proposal) => proposal.status === 'pending').length + proposals.pending_signals.length;
  const current = users.find((user) => user.user_id === userId) ?? null;

  return (
    <aside className="relative flex w-[216px] shrink-0 flex-col px-2.5 pb-2 pt-3" aria-label="主导航">
      <div className="flex items-center gap-2.5 px-2 pb-5">
        <div className="grid size-6 place-items-center rounded-[7px] bg-cta text-[12px] font-semibold text-white">知</div>
        <div className="min-w-0">
          <div className="truncate text-[13.5px] font-semibold text-ink">团队知识工作台</div>
          <div className="truncate text-[11px] text-muted">多项目知识问答 Agent</div>
        </div>
      </div>

      <nav className="flex flex-col gap-px">
        {NAV.map(({ page: target, label, icon: Icon }) => {
          const active = page === target;
          return (
            <button
              key={target}
              type="button"
              data-nav={target}
              aria-current={active ? 'page' : undefined}
              onClick={() => setPage(target)}
              className={cx(
                'flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors',
                active
                  ? 'border border-line bg-surface font-medium text-ink'
                  : 'border border-transparent text-ink-2 hover:bg-hover hover:text-ink',
              )}
            >
              <Icon size={15} strokeWidth={1.75} className={active ? 'text-accent-text' : 'text-muted'} />
              <span className="flex-1">{label}</span>
              {target === 'approvals' && pending > 0 && (
                <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning-soft px-1.5 text-[11px] font-semibold tabular-nums text-warning-text">
                  {pending}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="mt-auto flex flex-col gap-2 border-t border-line pt-2.5">
        <div ref={menuRef} className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            className="flex w-full items-center gap-2 rounded-lg border border-line bg-surface px-2 py-1.5 text-left transition-colors hover:border-line-strong"
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-[6px] bg-canvas text-[11.5px] font-semibold text-ink-2">
              {current?.name.slice(0, 1) ?? '—'}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-medium text-ink">
                {current?.name ?? '加载中'}
              </span>
              <span className="block truncate text-[11px] text-muted">
                {current ? (current.role === 'owner' ? '负责人' : '成员') : ''}
              </span>
            </span>
            <ChevronUp
              size={13}
              strokeWidth={1.75}
              className={cx('shrink-0 text-dim transition-transform', menuOpen && 'rotate-180')}
            />
          </button>

          {menuOpen && (
            <div
              role="listbox"
              aria-label="切换当前身份"
              className="absolute bottom-[calc(100%+6px)] left-0 z-40 w-[230px] rounded-xl border border-line-strong bg-surface p-1.5 shadow-[0_12px_32px_rgba(20,20,20,0.12)]"
            >
              <div className="px-2 pb-1.5 pt-1 text-[11px] text-muted">切换身份会清空当前会话与已打开的轨迹</div>
              {users.map((user) => {
                const active = user.user_id === userId;
                return (
                  <button
                    key={user.user_id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      setMenuOpen(false);
                      void switchPersona(user.user_id);
                    }}
                    className={cx(
                      'flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                      active ? 'bg-selected' : 'hover:bg-hover',
                    )}
                  >
                    <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-[6px] border border-line bg-canvas text-[11.5px] font-semibold text-ink-2">
                      {user.name.slice(0, 1)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-ink">{user.name}</span>
                        <Pill tone={user.role === 'owner' ? 'green' : 'neutral'}>
                          {user.role === 'owner' ? '负责人' : '成员'}
                        </Pill>
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-[10.5px] text-dim">
                        {user.user_id} · 可见 {user.visible_projects.length} 个项目
                      </span>
                    </span>
                    {active && <Check size={14} strokeWidth={2} className="mt-1 shrink-0 text-accent" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-1">
          <HealthLine />
          <button
            type="button"
            onClick={toggleDemoTour}
            className={cx(
              'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11.5px] transition-colors',
              demoTourOpen ? 'bg-accent-soft text-accent-text' : 'text-muted hover:bg-hover hover:text-ink',
            )}
            aria-pressed={demoTourOpen}
          >
            <PlayCircle size={12} strokeWidth={1.75} />
            演示导览
          </button>
        </div>
      </div>
    </aside>
  );
}
