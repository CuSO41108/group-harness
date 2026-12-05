import { MessageSquareText, ScrollText } from 'lucide-react';
import { useApp } from '../store/app';
import { Button, cx } from './ui';

export function ChatPane() {
  const {
    me,
    presets,
    chat,
    setChatField,
    switchChatScope,
    sendChat,
    fillPresetChat,
    openTrace,
    health,
  } = useApp();
  const scopes = (me?.readable_projects ?? []).filter(
    (project) => project.accessible && project.project_id !== 'history_archive',
  );

  return (
    <section
      className="flex w-[372px] shrink-0 flex-col overflow-hidden border-l border-line bg-surface"
      aria-label="联动群聊"
    >
      <header className="flex h-[50px] shrink-0 items-center gap-2 border-b border-line px-3">
        <MessageSquareText size={14} strokeWidth={1.75} className="text-muted" />
        <span className="text-[12.5px] font-medium text-ink">联动群聊</span>
        <select
          aria-label="接入消息的项目作用域"
          className="field ml-auto !h-7 min-w-0 !w-[200px] !px-2 !text-[11px]"
          value={chat.scope}
          onChange={(event) => switchChatScope(event.target.value)}
        >
          {scopes.map((project) => (
            <option key={project.project_id} value={project.project_id}>
              {project.project_name}
            </option>
          ))}
        </select>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 py-3" aria-live="polite">
        {chat.log.length === 0 && (
          <div className="rounded-lg border border-dashed border-line-strong bg-canvas px-3 py-3">
            <div className="text-[12.5px] font-medium text-ink">这里只显示本次会话发送的消息</div>
            <p className="mt-1 text-[11.5px] leading-[17px] text-muted">
              {health?.mode === 'standalone'
                ? '用下方样例或输入框发送群聊变更。演示引擎会在浏览器内记录快照，并生成待确认信号。'
                : '用下方样例或输入框发送一条真实群聊变更。服务端会先落不可变快照，再由代码锁死「待确认」，不会直接改写正式规则。'}
            </p>
          </div>
        )}
        {chat.log.map((item) => (
          <div key={item.id} className="flex gap-2">
            <div className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-[6px] border border-line bg-canvas text-[11px] font-semibold text-ink-2">
              {item.sender.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="text-[12px] font-medium text-ink">{item.sender}</span>
                <span className="ml-auto font-mono text-[10.5px] text-dim">{item.at}</span>
              </div>
              <div className="mt-1 rounded-lg border border-line bg-canvas px-2.5 py-2 text-[12.5px] leading-[18px] text-ink">
                {item.text}
              </div>
              {item.captured && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-full bg-warning-soft px-2 py-[2px] text-[11px] font-medium text-warning-text">
                    Harness 已捕获 · 待 Owner 确认
                  </span>
                  {item.traceId && (
                    <button
                      type="button"
                      onClick={() => void openTrace(item.traceId!)}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-accent transition-colors hover:bg-accent-soft"
                    >
                      <ScrollText size={11} strokeWidth={1.75} />
                      查看入库轨迹
                    </button>
                  )}
                </div>
              )}
              {item.note && <p className="mt-1 text-[11px] leading-[16px] text-muted">{item.note}</p>}
            </div>
          </div>
        ))}
      </div>

      {chat.notice && (
        <div
          className={cx(
            'border-t border-line px-3 py-2 text-[11.5px] leading-[17px]',
            chat.notice.tone === 'danger' ? 'bg-danger-soft text-danger-text' : 'bg-warning-soft text-warning-text',
          )}
        >
          {chat.notice.text}
        </div>
      )}

      <div className="shrink-0 border-t border-line bg-surface-quiet px-3 py-2.5">
        {presets?.chat && (
          <button
            type="button"
            onClick={() => void fillPresetChat()}
            className="mb-1.5 w-full rounded-lg border border-dashed border-warning/40 bg-warning-soft/40 px-2 py-1.5 text-left text-[11.5px] leading-[16px] text-warning-text transition-colors hover:border-warning"
          >
            填入群聊样例：{presets.chat.sender}「{presets.chat.text}」
          </button>
        )}
        <div className="grid grid-cols-2 gap-1.5">
          <input
            className="field !h-7 !text-[11.5px]"
            value={chat.groupName}
            onChange={(event) => setChatField('groupName', event.target.value)}
            aria-label="群名称"
            placeholder="群名称"
          />
          <input
            className="field !h-7 !text-[11.5px]"
            value={chat.sender}
            onChange={(event) => setChatField('sender', event.target.value)}
            aria-label="发送人"
            placeholder="发送人"
          />
        </div>
        <form
          className="mt-1.5 flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void sendChat();
          }}
        >
          <input
            className="field"
            value={chat.text}
            onChange={(event) => setChatField('text', event.target.value)}
            placeholder={`在 ${chat.groupName} 发送变更消息…`}
            aria-label="群聊消息"
          />
          <Button type="submit" variant="primary" busy={chat.sending} disabled={!chat.text.trim()}>
            发送
          </Button>
        </form>
        <p className="mt-1.5 text-[10.5px] leading-[15px] text-dim">
          {health?.mode === 'standalone'
            ? '群聊接入后生成待确认信号并关联现行规则；只有项目 Owner 能批准。'
            : '接入后由服务端锁死 pending_confirmation 并挂 CONFLICTS_WITH 边；只有项目 Owner 能批准。'}
        </p>
      </div>
    </section>
  );
}
