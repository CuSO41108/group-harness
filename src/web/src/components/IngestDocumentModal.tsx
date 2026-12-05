import { FileUp, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { ApiFailure, friendlyError, isAbortError } from '../api/client';
import { displayTitle } from '../data/topicLabels';
import { useApp } from '../store/app';
import type {
  DocumentIngestInput,
  DocumentIngestResult,
  IngestChannel,
  Project,
} from '../types/api';
import { Button, Pill, StatusPill, channelLabel, cx } from './ui';

interface ChannelOption {
  value: IngestChannel;
  label: string;
  lifecycle: string;
  ownerOnly: boolean;
}

const OWNER_CHANNELS: ChannelOption[] = [
  { value: 'prd', label: 'PRD 正式规范', lifecycle: '生效中', ownerOnly: true },
  { value: 'project_plan', label: '项目方案', lifecycle: '生效中', ownerOnly: true },
  { value: 'meeting_notes', label: '会议纪要', lifecycle: '生效中', ownerOnly: true },
  { value: 'im_chat', label: '群聊记录', lifecycle: '待确认', ownerOnly: false },
];

const HISTORY_CHANNEL: ChannelOption = {
  value: 'history_archive',
  label: '历史归档',
  lifecycle: '已归档',
  ownerOnly: true,
};

const RELATION_LABEL: Record<string, string> = {
  OVERRIDES: '覆写',
  CONFLICTS_WITH: '冲突',
  SUPERSEDES: '替代',
};

function lifecycleTone(channel: IngestChannel): 'green' | 'amber' | 'neutral' {
  if (channel === 'im_chat') return 'amber';
  if (channel === 'history_archive') return 'neutral';
  return 'green';
}

function defaultChannel(scope: string, ownsScope: boolean): IngestChannel {
  if (scope === 'history_archive') return 'history_archive';
  return ownsScope ? 'meeting_notes' : 'im_chat';
}

function ingestErrorMessage(error: unknown): string {
  if (error instanceof ApiFailure) {
    if (error.status === 403)
      return '当前角色无权以该渠道向此作用域接入知识。群聊渠道对成员开放；正式文档需项目负责人发布。';
    if (error.status === 400)
      return '接入参数不符合契约：请检查作用域、渠道、标题或正文（历史归档需匹配渠道）。';
    if (error.status === 409) return '相同 doc_id 的文档已接入完成，请更换标题或内容后再试。';
    if (error.status === 404) return '后端尚未提供文档接入接口，请等待服务更新后重试。';
    return friendlyError(error);
  }
  return friendlyError(error);
}

export function IngestDocumentModal({
  onClose,
  onIngested,
}: {
  onClose: () => void;
  onIngested?: (result: DocumentIngestResult) => void;
}) {
  const { me, health, ingestDocument, openTrace } = useApp();
  const archive = me?.readable_projects.find((project) => project.project_id === 'history_archive') ??
    me?.owned_projects.find((project) => project.project_id === 'history_archive');
  const canWriteArchive = me?.user.role === 'owner' && archive?.owner_id === me.user.user_id;
  const ownedScopes = useMemo(() => {
    const scopes = new Set((me?.owned_projects ?? [])
      .filter((project) => project.project_id !== 'history_archive').map((project) => project.project_id));
    if (canWriteArchive) scopes.add('history_archive');
    return scopes;
  }, [me, canWriteArchive]);
  const scopes = useMemo<Project[]>(() => {
    const base = (me?.readable_projects ?? []).filter(
      (project) => project.accessible && project.project_id !== 'history_archive',
    );
    if (canWriteArchive && archive) base.push(archive);
    return base;
  }, [me, archive, canWriteArchive]);

  const initialScope = scopes[0]?.project_id ?? 'global';
  const [scope, setScope] = useState(initialScope);
  const [channel, setChannel] = useState<IngestChannel>(
    defaultChannel(initialScope, ownedScopes.has(initialScope)),
  );
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<DocumentIngestResult | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const submitAbort = useRef<AbortController | null>(null);

  const ownsScope = ownedScopes.has(scope);
  const historyScope = scope === 'history_archive';
  const effectiveChannel: IngestChannel = historyScope
    ? 'history_archive'
    : !ownsScope
      ? 'im_chat'
      : channel === 'history_archive'
        ? 'meeting_notes'
        : channel;
  const channelOptions = historyScope ? [HISTORY_CHANNEL] : OWNER_CHANNELS;
  const selectedChannel =
    channelOptions.find((option) => option.value === effectiveChannel) ?? channelOptions[0]!;

  useEffect(() => {
    if (channel !== effectiveChannel) setChannel(effectiveChannel);
  }, [channel, effectiveChannel]);

  const requestClose = useCallback(() => {
    submitAbort.current?.abort();
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  useEffect(
    () => () => {
      submitAbort.current?.abort();
    },
    [],
  );

  const chooseScope = (nextScope: string) => {
    setScope(nextScope);
    setChannel(defaultChannel(nextScope, ownedScopes.has(nextScope)));
    setError(null);
    setNotice(null);
    setResult(null);
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const clipped = text.slice(0, 8000);
      setContent(clipped);
      if (!title.trim()) {
        setTitle(file.name.replace(/\.[^.]+$/, '') || file.name);
      }
      setNotice(text.length > 8000 ? '文件内容超过 8000 字，已截断到上限。' : null);
      setError(null);
    } catch {
      setError('无法读取该文件，请改为直接粘贴正文。');
    }
  };

  const applyConflictPreset = () => {
    setError(null);
    setNotice(null);
    setResult(null);
    if (!ownsScope) setChannel('im_chat');
    if (scope === 'proj_feed_opt') {
      if (ownsScope && effectiveChannel !== 'im_chat') {
        setTitle('信息流灰度熔断阈值评审纪要');
        setContent('信息流灰度熔断阈值调整为次日留存跌幅 > 0.5% 自动熔断。');
      } else {
        setTitle('信息流灰度熔断阈值调整');
        setContent('信息流灰度熔断阈值从 0.3% 调整为 0.5%，尚未确认。');
      }
    } else if (scope === 'proj_double12' && ownsScope) {
      setTitle('素材审核时效示例');
      setContent(
        effectiveChannel === 'im_chat'
          ? '示例规则：素材审核 SLA 为 6 小时，尚未确认。'
          : '素材审核 SLA 为 6 小时。',
      );
    } else if (scope === 'global' && ownsScope) {
      setTitle('通用素材审核时效补充');
      setContent(
        effectiveChannel === 'im_chat'
          ? '常规素材审核 SLA 为 4 小时，尚未确认。'
          : '常规素材审核 SLA 为 24 小时。',
      );
    } else if (scope === 'history_archive') {
      setTitle('历史归档素材审核时效');
      setContent('历史归档：常规素材审核时效为 6 小时。');
    } else {
      setTitle('素材审核时效变更示例');
      setContent('当前作用域的素材审核时效调整为 4 小时，尚未确认。');
    }
  };

  const applyNewRulePreset = () => {
    setError(null);
    setNotice(null);
    setResult(null);
    if (!ownsScope) setChannel('im_chat');
    setTitle('新增素材复审补充规范');
    setContent(
      '## 新增素材复审补充规范\n当投放素材触发二审申诉时，复审响应 SLA 为 4 小时，由值班审核同学在工单内闭环确认。',
    );
  };

  const submit = async () => {
    if (submitting || result) return;
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!scope) {
      setError('请选择所属作用域。');
      return;
    }
    if (!trimmedTitle) {
      setError('请填写文档标题。');
      return;
    }
    if (!trimmedContent) {
      setError('请填写正文内容。');
      return;
    }
    if (trimmedContent.length > 8000) {
      setError('正文超过 8000 字，请精简后再接入。');
      return;
    }
    const payload: DocumentIngestInput = {
      scope,
      channel: effectiveChannel,
      title: trimmedTitle,
      content: trimmedContent,
    };
    if (effectiveChannel === 'im_chat') {
      payload.group_name = '知识资产接入';
      payload.sender = me?.user.name ?? '演示成员';
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    const controller = new AbortController();
    submitAbort.current = controller;
    try {
      const outcome = await ingestDocument(payload, controller.signal);
      if (!outcome) return;
      setResult(outcome);
      onIngested?.(outcome);
    } catch (submitError) {
      if (isAbortError(submitError)) return;
      setError(ingestErrorMessage(submitError));
    } finally {
      if (submitAbort.current === controller) submitAbort.current = null;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-[rgba(20,20,20,0.16)] p-4"
      onClick={requestClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ingest-document-title"
        className="flex max-h-[90vh] w-full max-w-[580px] flex-col overflow-hidden rounded-[14px] border border-line-strong bg-surface shadow-[0_16px_48px_rgba(20,20,20,0.14)]"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="ingest-document-title" className="text-[14px] font-semibold text-ink">
              接入新知识
            </h2>
            <p className="mt-0.5 text-[11.5px] text-muted">
              先落不可变文档快照，再由代码按渠道锁定生命周期。
            </p>
          </div>
          {result && <Pill tone="green">接入完成</Pill>}
          <button
            type="button"
            onClick={requestClose}
            aria-label="关闭接入新知识"
            className="grid size-7 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </header>

        {result ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
              <div className="rounded-lg border border-success/20 bg-success-soft/40 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[12.5px] font-medium text-ink">{result.document.title}</span>
                  <StatusPill status={result.document.status} />
                  <Pill tone="neutral">{channelLabel[result.document.channel] ?? result.document.channel}</Pill>
                  <span className="ml-auto font-mono text-[10.5px] text-dim">
                    {result.document.doc_id} · v{result.document.doc_version}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-muted">
                  已写入不可变快照 · 发布 {result.document.published_at.slice(0, 10)}
                </p>
              </div>

              {result.units.length > 0 ? (
                <div className="mt-3 flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-ink-2">
                      本次抽取出的新规则
                    </span>
                    <span className="text-[10.5px] text-dim">已在知识资产中高亮</span>
                  </div>
                  {result.units.map((unit) => (
                    <article key={unit.unit_id} className="rounded-lg border border-line bg-canvas px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12.5px] font-medium text-ink">{displayTitle(unit)}</span>
                        <Pill tone="neutral" mono>
                          v{unit.version}
                        </Pill>
                        <StatusPill status={unit.status} />
                      </div>
                      <p className="mt-1 text-[12px] leading-[18px] text-ink-2">{unit.claim_text}</p>
                      {unit.relations.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {unit.relations.map((relation, index) => (
                            <Pill
                              key={`${relation.type}_${relation.target_unit_id}_${index}`}
                              tone={relation.type === 'CONFLICTS_WITH' ? 'amber' : 'neutral'}
                            >
                              {RELATION_LABEL[relation.type] ?? relation.type}
                            </Pill>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <div className="mt-3 rounded-lg border border-dashed border-line-strong bg-canvas px-3 py-3 text-[12px] leading-[18px] text-ink-2">
                  文档不可变快照已入库，但当前未抽取出新规则（若处于离线替身模式，请切在线模型测试自由新规抽取）。
                </div>
              )}
            </div>
            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
              <Button onClick={requestClose}>关闭</Button>
              <Button
                variant="primary"
                onClick={() => {
                  requestClose();
                  void openTrace(result.trace_id);
                }}
              >
                查看入库轨迹
              </Button>
            </footer>
          </>
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11.5px] font-medium text-muted">所属作用域</span>
                  <select
                    className="field"
                    value={scope}
                    onChange={(event) => chooseScope(event.target.value)}
                    disabled={submitting}
                  >
                    {scopes.map((project) => (
                      <option key={project.project_id} value={project.project_id}>
                        {project.project_name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-muted">
                    来源渠道
                    <Pill tone={lifecycleTone(effectiveChannel)}>{selectedChannel.lifecycle}</Pill>
                  </span>
                  <select
                    className="field"
                    value={effectiveChannel}
                    onChange={(event) => setChannel(event.target.value as IngestChannel)}
                    disabled={submitting || historyScope}
                  >
                    {channelOptions.map((option) => (
                      <option
                        key={option.value}
                        value={option.value}
                        disabled={option.ownerOnly && !ownsScope}
                      >
                        {option.label}
                        {option.ownerOnly && !ownsScope ? ' · 仅负责人' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {!ownsScope && (
                <p className="mt-2 rounded-lg border border-warning/20 bg-warning-soft/40 px-2.5 py-2 text-[11.5px] leading-[17px] text-warning-text">
                  当前角色非该作用域负责人，仅可接入群聊待确认信号；正式文档需由项目负责人发布（后端同步强校验 RBAC）。
                </p>
              )}

              <label className="mt-3 flex flex-col gap-1">
                <span className="text-[11.5px] font-medium text-muted">
                  文档标题 <span className="text-danger-text">*</span>
                </span>
                <input
                  className="field"
                  value={title}
                  maxLength={256}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="例如：新增素材复审补充规范"
                  disabled={submitting}
                  autoFocus
                />
              </label>

              <label className="mt-3 flex flex-col gap-1">
                <span className="flex items-center justify-between text-[11.5px] font-medium text-muted">
                  <span>
                    正文内容 <span className="text-danger-text">*</span>
                  </span>
                  <span className="font-mono text-[10.5px] text-dim">{content.length} / 8000</span>
                </span>
                <textarea
                  className="field"
                  rows={6}
                  value={content}
                  maxLength={8000}
                  onChange={(event) => {
                    setContent(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="粘贴或导入 .md / .txt 规则正文，建议一段一条规则。"
                  disabled={submitting}
                />
              </label>

              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept=".md,.txt,text/markdown,text/plain"
                  className="hidden"
                  onChange={(event) => void importFile(event)}
                  disabled={submitting}
                />
                <Button size="sm" onClick={() => fileRef.current?.click()} disabled={submitting}>
                  <FileUp size={12} strokeWidth={1.75} />
                  导入 .md / .txt
                </Button>
                <span className="mx-1 text-[10.5px] text-dim">一键填入示例</span>
                <Button size="sm" onClick={applyConflictPreset} disabled={submitting}>
                  示例 ① · 规则变更
                </Button>
                <Button size="sm" onClick={applyNewRulePreset} disabled={submitting}>
                  示例 ② · 新规则 Markdown
                </Button>
              </div>

              {notice && (
                <p className="mt-2 rounded-lg border border-line bg-canvas px-2.5 py-2 text-[11.5px] text-muted">
                  {notice}
                </p>
              )}
              {health?.offline && (
                <p className="mt-2 rounded-lg border border-line bg-canvas px-2.5 py-2 text-[11.5px] leading-[17px] text-muted">
                  {health.mode === 'standalone'
                    ? '静态体验版在浏览器内提取规则。建议使用 Markdown，每行写一条完整规则。'
                    : '当前为离线替身模式，仅识别内置演示词条；接入任意全新业务文本请切换至在线真实模型。'}
                </p>
              )}
              {error && (
                <p className="mt-2 rounded-lg border border-danger/20 bg-danger-soft px-2.5 py-2 text-[11.5px] leading-[17px] text-danger-text">
                  {error}
                </p>
              )}
            </div>
            <footer className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
              <span className={cx('flex-1 text-[10.5px] leading-[15px] text-dim')}>
                正式渠道由负责人发布即生效；群聊信号固定为待确认。
              </span>
              <Button onClick={requestClose} disabled={submitting}>
                取消
              </Button>
              <Button variant="primary" onClick={() => void submit()} busy={submitting}>
                接入知识
              </Button>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
