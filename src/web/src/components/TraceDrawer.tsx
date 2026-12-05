import { ChevronRight, Download, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useApp } from '../store/app';
import type { Trace, TraceEvent } from '../types/api';
import { Button, Pill, Spinner, TerminalPill, cx } from './ui';
import type { TerminalState } from '../types/api';

const eventLabel: Record<string, string> = {
  'turn.start': '回合开始',
  'acl.snapshot': '身份与 ACL 快照',
  'memory.resolve': '会话记忆解析',
  'retrieval.stage1': '权限内检索',
  'retrieval.expand': '查询扩展补检',
  'probe.stage2_metadata': '受限项目元数据探测',
  'state.transition': '状态机决策',
  'acl.desync_error': 'ACL 一致性错误',
  'llm.request': '模型请求',
  'llm.response': '模型输出',
  'embedding.request': '向量化请求',
  'embedding.response': '向量化结果',
  'proposal.reject': '驳回提案',
  'card.render': '卡片渲染',
  'mutation.apply': '写入生效',
  'api.result': '接口结果',
  'turn.end': '回合结束',
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function eventSummary(event: TraceEvent): string {
  const data = event.data;
  switch (event.type) {
    case 'turn.start':
      return asText(data.user_input);
    case 'retrieval.stage1':
      return `${asStrings(data.allowed_unit_ids).length} 条放行 · 过滤 ${asNumber(data.filtered_count)} 条`;
    case 'retrieval.expand':
      return asText(data.query);
    case 'probe.stage2_metadata':
      return `${Array.isArray(data.projects) ? data.projects.length : 0} 个可发现受限项目（仅元数据）`;
    case 'state.transition':
      return `${asText(data.terminal_state)} · 澄清 ${asNumber(data.clarify_count)} 次`;
    case 'llm.request':
      return `${asText(data.model)} · ${asStrings(data.evidence_unit_ids).length} 条证据`;
    case 'llm.response':
      return `${asNumber(data.input_tokens)} → ${asNumber(data.output_tokens)} tokens`;
    case 'embedding.request':
      return `${asStrings(data.input).length} 段文本`;
    case 'embedding.response':
      return `${asNumber(data.count)} 条 · ${asNumber(data.dimensions)} 维`;
    case 'mutation.apply': {
      const action = asText(data.action);
      const before = asRecord(data.before);
      const after = asRecord(data.after);
      if (action === 'ingest_chat') return '接入群聊 · 待确认信号已挂起';
      if (action === 'submit_member_feedback') return '成员纠错 · 生成待确认信号与提案';
      if (action === 'owner_approve_proposal') return `批准 · v${asNumber(after.version)} 生效`;
      if (action === 'owner_rollback_unit') return `回退 · 恢复 v${asNumber(after.version)}`;
      return `${action} · ${asText(before.status)} → ${asText(after.status)}`;
    }
    case 'card.render':
      return asText(asRecord(data.card).terminal_state);
    case 'proposal.reject':
      return `信号 ${asText(data.signal_unit_id)}`;
    case 'api.result':
      return `HTTP ${asNumber(data.http_status)} · 写入 ${data.write_performed ? '是' : '否'}`;
    case 'acl.desync_error':
      return asText(data.reason);
    case 'turn.end':
      return `${Math.round(asNumber(data.duration_ms))} ms`;
    default:
      return '';
  }
}

interface GuardSummary {
  pass: boolean;
  requests: number;
  checked: number;
  violations: number;
  desyncErrors: number;
}

function guardSummary(trace: Trace): GuardSummary {
  const desyncErrors = trace.events.filter((event) => event.type === 'acl.desync_error').length;
  let requests = 0;
  let checked = 0;
  let violations = 0;
  for (const event of trace.events) {
    if (event.type !== 'llm.request') continue;
    requests += 1;
    let stage1: TraceEvent | undefined;
    for (const candidate of trace.events) {
      if (
        candidate.type === 'retrieval.stage1' &&
        candidate.turn_index === event.turn_index &&
        candidate.seq < event.seq
      ) {
        stage1 = candidate;
      }
    }
    if (!stage1) {
      violations += 1;
      continue;
    }
    checked += 1;
    const allowed = new Set(asStrings(stage1.data.allowed_unit_ids));
    const evidence = asStrings(event.data.evidence_unit_ids);
    if (evidence.some((unitId) => !allowed.has(unitId))) violations += 1;
  }
  return { pass: desyncErrors === 0 && violations === 0, requests, checked, violations, desyncErrors };
}

function TraceBody({ trace }: { trace: Trace }) {
  const { projectName } = useApp();
  const guard = guardSummary(trace);
  const snapshot = asRecord(trace.events.find((event) => event.type === 'acl.snapshot')?.data.user);
  const scopes = [...new Set(['global', ...asStrings(snapshot.allowed_projects)])];
  const terminals = trace.events
    .filter((event) => event.type === 'state.transition')
    .map((event) => asText(event.data.terminal_state) as TerminalState);
  const turns = [...new Set(trace.events.map((event) => event.turn_index))].sort((a, b) => a - b);

  return (
    <div className="flex flex-col gap-3">
      <section className="rounded-card border border-line bg-surface p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone={guard.pass ? 'green' : 'red'}>
            {guard.pass ? <ShieldCheck size={11} strokeWidth={2} /> : <ShieldAlert size={11} strokeWidth={2} />}
            ACL Desync Guard · {guard.pass ? 'PASS' : '发现问题'}
          </Pill>
          <Pill mono>{trace.system_id}</Pill>
          <Pill mono>{trace.workspace_id}</Pill>
        </div>
        <p className="mt-2 text-[12px] leading-[18px] text-ink-2">
          {guard.requests === 0
            ? '本轨迹没有模型请求，事件流中也没有 acl.desync_error。'
            : guard.pass
              ? `已核对 ${guard.checked} 次模型请求：待发 evidence_unit_ids 全部在阶段 1 ACL 放行集合内。`
              : `发现 ${guard.violations + guard.desyncErrors} 处一致性问题，请结合步骤 JSON 核对。`}
        </p>
        <dl className="mt-2.5 grid grid-cols-[76px_1fr] gap-x-2 gap-y-1 text-[11.5px]">
          <dt className="text-muted">调用身份</dt>
          <dd className="text-ink">
            {asText(snapshot.name) || '—'}
            <span className="ml-1 font-mono text-[10.5px] text-dim">{asText(snapshot.user_id)}</span>
          </dd>
          <dt className="text-muted">ACL 放行</dt>
          <dd className="flex flex-wrap gap-1">
            {scopes.map((scope) => (
              <span key={scope} className="rounded-[4px] border border-line bg-canvas px-1.5 py-0.5 text-[10.5px] text-ink-2">
                {projectName(scope)}
              </span>
            ))}
          </dd>
          <dt className="text-muted">会话</dt>
          <dd className="truncate font-mono text-[10.5px] text-ink-2">{trace.session_id}</dd>
          <dt className="text-muted">最终状态</dt>
          <dd className="flex flex-wrap gap-1">
            {terminals.length ? (
              terminals.map((state, index) => <TerminalPill key={`${state}_${index}`} state={state} />)
            ) : (
              <span className="text-muted">写入轨迹 · 无问答终态</span>
            )}
          </dd>
        </dl>
      </section>

      {turns.map((turn) => {
        const events = trace.events.filter((event) => event.turn_index === turn);
        return (
          <section key={turn}>
            <div className="mb-1.5 flex items-center justify-between px-0.5">
              <h4 className="text-[11.5px] font-medium text-muted">第 {turn} 轮</h4>
              <span className="font-mono text-[10.5px] text-dim">{events.length} 事件</span>
            </div>
            <div className="flex flex-col gap-1">
              {events.map((event) => {
                const summary = eventSummary(event);
                return (
                  <details key={event.event_id} className="group rounded-lg border border-line bg-surface">
                    <summary className="flex cursor-pointer list-none items-start gap-2 px-2.5 py-1.5">
                      <span className="mt-[2px] w-5 shrink-0 text-right font-mono text-[10px] text-dim">{event.step_index}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="text-[12px] font-medium text-ink">{eventLabel[event.type] ?? event.type}</span>
                          <span className="font-mono text-[10px] text-dim">{event.type}</span>
                        </span>
                        {summary && <span className="mt-0.5 block truncate text-[11.5px] text-muted">{summary}</span>}
                      </span>
                      <ChevronRight
                        size={13}
                        strokeWidth={1.75}
                        className="mt-0.5 shrink-0 text-dim transition-transform group-open:rotate-90"
                      />
                    </summary>
                    <pre className="max-h-[260px] overflow-auto border-t border-line bg-canvas px-3 py-2 font-mono text-[10.5px] leading-[16px] text-ink-2">
                      {JSON.stringify(event.data, null, 2)}
                    </pre>
                  </details>
                );
              })}
            </div>
          </section>
        );
      })}

      <p className="px-0.5 pb-2 text-[11px] leading-[16px] text-dim">
        模型可见即必落盘：轨迹按 Append-Only 事件账本写入，当前视图只读。
      </p>
    </div>
  );
}

export function TraceDrawer() {
  const { trace, closeTrace, exportTrace } = useApp();
  if (!trace.open) return null;
  return (
    <>
      <div
        className="fixed inset-0 z-[45] bg-[rgba(20,20,20,0.08)]"
        onClick={closeTrace}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="执行依据"
        className="drawer-in fixed inset-y-2 right-2 z-50 flex w-[460px] max-w-[94vw] flex-col rounded-[14px] border border-line-strong bg-surface shadow-[0_16px_48px_rgba(20,20,20,0.14)]"
      >
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-semibold text-ink">执行依据</div>
            <div className="truncate font-mono text-[10.5px] text-dim">{trace.id ?? '—'}</div>
          </div>
          {trace.data && (
            <Button size="sm" onClick={() => void exportTrace()}>
              <Download size={12} strokeWidth={1.75} />
              导出 Markdown
            </Button>
          )}
          <button
            type="button"
            onClick={closeTrace}
            aria-label="关闭执行依据"
            className="grid size-7 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {trace.loading && (
            <div className="flex items-center justify-center gap-2 py-12 text-[12.5px] text-muted">
              <Spinner />
              正在读取轨迹…
            </div>
          )}
          {!trace.loading && trace.error && (
            <div className={cx('rounded-card border border-line bg-surface px-3 py-3 text-[12.5px] leading-[19px] text-ink-2')}>
              {trace.error}
            </div>
          )}
          {!trace.loading && trace.data && <TraceBody trace={trace.data} />}
        </div>
      </aside>
    </>
  );
}
