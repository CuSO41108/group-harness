import { LockKeyhole, PanelRight, Plus, Send, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ActionButton, AskResult } from '../types/api';
import { useApp, type CardDialog } from '../store/app';
import { AnswerCardView } from '../components/AnswerCardView';
import { ChatPane } from '../components/ChatPane';
import { Button, Pill, SectionHint, Spinner, cx } from '../components/ui';

function Modal({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-[rgba(20,20,20,0.16)] p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-[440px] max-w-full rounded-[14px] border border-line-strong bg-surface p-4 shadow-[0_16px_48px_rgba(20,20,20,0.14)]"
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

function FeedbackDialog({
  dialog,
  onClose,
}: {
  dialog: Extract<CardDialog, { type: 'feedback' }>;
  onClose: () => void;
}) {
  const { submitFeedback, busyAction } = useApp();
  const [text, setText] = useState('');
  const busy = busyAction === `feedback:${dialog.unitId}`;
  return (
    <Modal onClose={onClose}>
      <h3 className="text-[14px] font-semibold text-ink">纠错 · {dialog.unitTitle}</h3>
      <p className="mt-1.5 text-[12px] leading-[18px] text-muted">
        纠错会挂到这条生效规则上并生成 Owner 提案，不会直接改写正式口径。
      </p>
      <textarea
        className="field mt-3"
        rows={4}
        value={text}
        autoFocus
        onChange={(event) => setText(event.target.value)}
        placeholder="写清楚新口径与来源，例如：信息流首屏频控昨晚已由陈明拍板改为每小时 2 次。"
      />
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="primary"
          busy={busy}
          disabled={text.trim().length < 2}
          onClick={() => {
            void submitFeedback({
              unitId: dialog.unitId,
              scope: dialog.scope,
              topicKey: dialog.topicKey,
              text: text.trim(),
            }).then((ok) => {
              if (ok) onClose();
            });
          }}
        >
          提交纠错
        </Button>
      </div>
    </Modal>
  );
}

function AccessDialog({
  dialog,
  onClose,
}: {
  dialog: Extract<CardDialog, { type: 'access' }>;
  onClose: () => void;
}) {
  return (
    <Modal onClose={onClose}>
      <div className="flex items-center gap-2">
        <span className="grid size-7 place-items-center rounded-lg bg-danger-soft text-danger-text">
          <LockKeyhole size={14} strokeWidth={1.75} />
        </span>
        <h3 className="text-[14px] font-semibold text-ink">需要 {dialog.scopeName} 访问权限</h3>
      </div>
      <p className="mt-2 text-[12.5px] leading-[19px] text-ink-2">
        这个项目可以被发现，但正文对当前身份不可见。请联系项目负责人
        <strong className="mx-1 font-medium text-ink">{dialog.ownerName}</strong>
        申请加入可见范围。演示环境不办理真实授权。
      </p>
      <div className="mt-1.5 font-mono text-[10.5px] text-dim">{dialog.ownerHint}</div>
      <div className="mt-3 flex justify-end">
        <Button variant="primary" onClick={onClose}>
          知道了
        </Button>
      </div>
    </Modal>
  );
}

export function AskPage() {
  const {
    me,
    session,
    messages,
    asking,
    ask,
    composerSeed,
    setComposerSeed,
    splitOpen,
    presets,
    runCardAction,
    busyAction,
    mutationBanner,
    clearMutationBanner,
    openTrace,
    setActiveProject,
  } = useApp();
  const [draft, setDraft] = useState('');
  const [dialog, setDialog] = useState<CardDialog | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!composerSeed) return;
    setDraft(composerSeed);
    setComposerSeed('');
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [composerSeed, setComposerSeed]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages.length, asking]);

  const selectable = (me?.readable_projects ?? []).filter(
    (project) => project.accessible && project.project_id !== 'history_archive',
  );
  const activeProject = session?.memory.active_project ?? '';
  const prompts = [
    ...new Set([
      ...(presets?.prompts ?? []).map((prompt) => prompt.input),
      ...(me?.user.user_id === 'user_xiaowang'
        ? ['双12大促单日投放预算上限是多少？', '2027 Q1 激励视频底价重构试点方案是什么？']
        : [
            '审核 SLA 是多久？',
            '双12审核 SLA 是多久？',
            '今年双12返点补贴上限是多少？',
            '去年双11大促审核 SLA 是多少？',
          ]),
    ]),
  ].slice(0, 6);

  const handleAction = async (button: ActionButton, result: AskResult) => {
    const outcome = await runCardAction(button, result);
    if (outcome?.dialog) setDialog(outcome.dialog);
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[50px] shrink-0 items-center gap-2 border-b border-line px-4">
          <span className="text-[11.5px] text-muted">会话语境</span>
          <select
            className="field !h-7 w-auto max-w-[210px] !text-[11.5px]"
            aria-label="会话语境"
            value={activeProject}
            onChange={(event) => void setActiveProject(event.target.value || null)}
          >
            <option value="">未锁定 · 每轮实时检索</option>
            {selectable.map((project) => (
              <option key={project.project_id} value={project.project_id}>
                {project.project_name}
              </option>
            ))}
          </select>
          {session && session.memory.clarify_count > 0 && <Pill tone="blue">已澄清 1 次 · 本轮不再追问</Pill>}
          <span className="ml-auto hidden text-[11px] text-dim md:block">实时 ACL · 零权限缓存</span>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 pb-3 pt-4">
          <div
            className={cx(
              'mx-auto flex w-full flex-col gap-3',
              splitOpen ? 'max-w-[640px]' : 'max-w-[760px]',
              messages.length === 0 && !asking && 'min-h-full justify-center pb-10',
            )}
          >
            {messages.length === 0 && !asking && (
              <div className="flex flex-col gap-4 pt-6">
                <div>
                  <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">向团队知识引擎提问</h2>
                  <p className="mt-1.5 max-w-[560px] text-[13px] leading-[20px] text-muted">
                    回答只基于当前身份可见的生效规则。检索到跨项目口径差异时会先追问一次；群聊里的未确认变更新增时会单独预警。
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void ask(prompt)}
                      className="rounded-full border border-line bg-surface px-2.5 py-1 text-[12.5px] text-ink-2 transition-colors hover:border-accent/40 hover:text-accent-text"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
                <div className="rounded-card border border-line bg-surface px-3.5 py-3">
                  <div className="text-[12px] font-medium text-ink">当前身份可见范围</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(me?.readable_projects ?? [])
                      .filter((project) => project.accessible)
                      .map((project) => (
                        <Pill key={project.project_id} tone="neutral">
                          {project.project_name}
                        </Pill>
                      ))}
                  </div>
                  <SectionHint>
                    受限但可发现的项目只会给出负责人指引；绝密项目不参与检索，也不会出现在这里。
                  </SectionHint>
                </div>
              </div>
            )}

            {messages.map((message) =>
              message.role === 'user' ? (
                <div key={message.id} className="flex justify-end">
                  <div className="max-w-[82%] rounded-[12px_12px_3px_12px] bg-cta px-3 py-2 text-[13px] leading-[19px] text-white">
                    {message.text}
                  </div>
                </div>
              ) : (
                <AnswerCardView
                  key={message.id}
                  message={message}
                  onClarify={(label) => void ask(label)}
                  onAction={(button, result) => void handleAction(button, result)}
                  busy={busyAction}
                />
              ),
            )}

            {asking && (
              <div className="flex items-center gap-2 rounded-card border border-line bg-surface px-4 py-3 text-[12.5px] text-muted">
                <Spinner />
                正在检索授权证据、检查状态与冲突边…
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 px-4 pb-4">
          <div className={cx('mx-auto w-full', splitOpen ? 'max-w-[640px]' : 'max-w-[760px]')}>
            {mutationBanner && (
              <div className="mb-2 flex items-start gap-2 rounded-lg border border-success/20 bg-success-soft/40 px-3 py-2">
                <div className="min-w-0 flex-1 text-[12px] leading-[18px] text-ink-2">{mutationBanner.text}</div>
                {mutationBanner.question && (
                  <Button size="sm" onClick={() => void ask(mutationBanner.question)}>
                    复问
                  </Button>
                )}
                {mutationBanner.traceId && (
                  <Button size="sm" onClick={() => void openTrace(mutationBanner.traceId!)}>
                    轨迹
                  </Button>
                )}
                <button
                  type="button"
                  aria-label="关闭变更提示"
                  onClick={clearMutationBanner}
                  className="mt-0.5 grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-ink"
                >
                  <X size={13} strokeWidth={1.75} />
                </button>
              </div>
            )}
            <form
              className="flex items-center gap-2 rounded-[11px] border border-line-strong bg-surface px-2.5 py-2"
              onSubmit={(event) => {
                event.preventDefault();
                const value = draft.trim();
                if (!value) return;
                setDraft('');
                void ask(value);
              }}
            >
              <input
                ref={inputRef}
                className="min-w-0 flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-placeholder"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={
                  me?.user.user_id === 'user_xiaowang'
                    ? '输入业务规则问题，例如：信息流首屏频控上限是多少？'
                    : '输入业务规则问题，例如：双12审核 SLA 是多久？'
                }
                aria-label="提问"
                disabled={asking}
              />
              <Button type="submit" variant="primary" busy={asking} disabled={!draft.trim()}>
                <Send size={12} strokeWidth={1.75} />
                发送
              </Button>
            </form>
            <p className="mt-1.5 px-1 text-[10.5px] leading-[15px] text-dim">
              新会话会清空语境与澄清次数；每一轮都按当前身份重新检索，不复用上一轮答案。
            </p>
          </div>
        </div>
      </div>

      {splitOpen && <ChatPane />}

      {dialog?.type === 'feedback' && <FeedbackDialog dialog={dialog} onClose={() => setDialog(null)} />}
      {dialog?.type === 'access' && <AccessDialog dialog={dialog} onClose={() => setDialog(null)} />}
    </div>
  );
}

export function AskPageActions() {
  const { splitOpen, toggleSplit, newSession } = useApp();
  return (
    <>
      <Button size="sm" onClick={() => void newSession()}>
        <Plus size={13} strokeWidth={1.75} />
        新对话
      </Button>
      <Button
        size="sm"
        onClick={toggleSplit}
        className={cx(splitOpen && 'border-accent/25 bg-accent-soft text-accent-text')}
        aria-pressed={splitOpen}
      >
        <PanelRight size={13} strokeWidth={1.75} />
        分屏群聊
      </Button>
    </>
  );
}
