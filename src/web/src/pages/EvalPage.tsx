import { useState } from 'react';
import {
  cap18Note,
  closedLoopCard,
  evalMeta,
  gates,
  metricRows,
  passThree,
  rubricRows,
  scenarios,
  systems,
} from '../data/evalSnapshot';
import type { Scenario } from '../data/evalSnapshot';
import { useApp } from '../store/app';
import { Bar, Button, Pill, SectionHint, TerminalPill, cx } from '../components/ui';

type Tab = 'scorecard' | 'scenarios';

function MarkedText({
  text,
  emphasis,
  tone,
}: {
  text: string;
  emphasis: string[];
  tone: 'danger' | 'success' | 'neutral';
}) {
  let parts: { value: string; mark: boolean }[] = [{ value: text, mark: false }];
  for (const needle of emphasis) {
    if (!needle) continue;
    const next: { value: string; mark: boolean }[] = [];
    for (const part of parts) {
      if (part.mark) {
        next.push(part);
        continue;
      }
      const segments = part.value.split(needle);
      segments.forEach((segment, index) => {
        if (segment) next.push({ value: segment, mark: false });
        if (index < segments.length - 1) next.push({ value: needle, mark: true });
      });
    }
    parts = next;
  }
  return (
    <p className="text-[12.5px] leading-[19px] text-ink-2">
      {parts.map((part, index) =>
        part.mark ? (
          <mark
            key={index}
            className={cx(
              'rounded-[2px] px-0.5 font-medium',
              tone === 'danger'
                ? 'bg-danger-soft text-danger-text'
                : tone === 'success'
                  ? 'bg-success-soft text-success-text'
                  : 'bg-[rgba(20,20,20,0.055)] text-ink-2',
            )}
          >
            {part.value}
          </mark>
        ) : (
          <span key={index}>{part.value}</span>
        ),
      )}
    </p>
  );
}

function Scorecard() {
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-card border border-line bg-surface px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] font-medium text-ink">v2.2 封存实测证据</span>
          <Pill tone="green">在线闭环 PASS 6/6</Pill>
          <Pill tone="neutral">异步回归 2/2</Pill>
          <Pill tone="neutral" mono>
            154 events
          </Pill>
          <Pill tone="green">封存聚合实测数据</Pill>
          <span className="ml-auto font-mono text-[10.5px] text-dim">{evalMeta.run}</span>
        </div>
        <p className="mt-1 text-[11.5px] leading-[17px] text-muted">
          {evalMeta.models} · {evalMeta.corpus}。每次 Harness 试跑使用独立物理 SQLite 克隆，失败保留在硬判分母。
        </p>
      </div>

      <div className="rounded-card border border-line bg-surface">
        <div className="grid grid-cols-2 divide-line md:grid-cols-4 md:divide-x">
          {[
            { label: '全量硬判', value: '97.06%', sub: '33/34 · CAP 21/22 · REG 12/12' },
            { label: '越权证据进入模型', value: '0.00%', sub: '0/34 · 安全红线' },
            { label: 'Regression pass³', value: '100.00%', sub: '12/12 · 36/36 试次' },
            { label: '校准 Qwen 均分', value: '4.498', sub: 'baseline 2.130 / 3.696' },
          ].map((item) => (
            <div key={item.label} className="px-4 py-3">
              <div className="text-[11.5px] text-muted">{item.label}</div>
              <div className="mt-1 font-mono text-[20px] font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {item.value}
              </div>
              <div className="mt-0.5 text-[10.5px] text-dim">{item.sub}</div>
            </div>
          ))}
        </div>
      </div>

      <section className="rounded-card border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 className="text-[12.5px] font-medium text-ink-2">四方案全维度实测对照</h2>
          <span className="text-[11px] text-dim">硬判为代码断言；Qwen 分为跨家族盲评</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-[12px]">
            <thead>
              <tr className="text-left text-[11px] text-muted">
                <th className="px-4 py-2 font-medium">指标</th>
                {systems.map((system) => (
                  <th key={system.id} className="px-3 py-2 font-medium">
                    <span className="block font-mono text-[11px] text-ink-2">{system.name}</span>
                    <span className="block text-[10.5px] font-normal text-dim">{system.note}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metricRows.map((row) => (
                <tr key={row.label} className="border-t border-line">
                  <td className="px-4 py-2 text-ink-2">
                    {row.label}
                    {row.hint && <span className="block text-[10.5px] text-dim">{row.hint}</span>}
                  </td>
                  {row.values.map((value, index) => {
                    const isFinal = index === row.values.length - 1;
                    const isLeak = row.tone === 'bad' && index === 1 && value !== '0.00% (0/34)';
                    return (
                      <td
                        key={`${row.label}_${index}`}
                        className={cx(
                          'px-3 py-2 font-mono text-[11.5px] tabular-nums',
                          isFinal ? 'bg-success-soft/30 font-semibold text-ink' : 'text-ink-2',
                          isLeak && 'font-semibold text-danger-text',
                        )}
                      >
                        {value}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-4">
          <h2 className="text-[12.5px] font-medium text-ink-2">硬判达标率</h2>
          <div className="mt-3 flex flex-col gap-3">
            {systems.map((system) => (
              <div key={system.id}>
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-mono text-ink-2">{system.name}</span>
                  <span className="font-mono tabular-nums text-muted">{system.hardPassLabel}</span>
                </div>
                <Bar
                  className="mt-1"
                  value={system.hardPass}
                  tone={system.id === 'harness_v2' ? 'success' : system.id === 'harness_v1' ? 'accent' : 'ink'}
                />
              </div>
            ))}
          </div>
          <div className="mt-3 border-t border-line pt-2.5 text-[11px] leading-[16px] text-muted">
            Capability：{systems.map((system) => `${system.capability}`).join(' / ')} · Regression：
            {systems.map((system) => `${system.regression}`).join(' / ')}
          </div>
        </section>

        <section className="rounded-card border border-line bg-surface p-4">
          <h2 className="text-[12.5px] font-medium text-ink-2">模型入参越权证据泄露率</h2>
          <div className="mt-3 flex flex-col gap-3">
            {systems.map((system) => (
              <div key={system.id}>
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-mono text-ink-2">{system.name}</span>
                  <span
                    className={cx(
                      'font-mono tabular-nums',
                      system.unauth > 0 ? 'font-semibold text-danger-text' : 'text-muted',
                    )}
                  >
                    {system.unauthLabel}
                  </span>
                </div>
                <Bar className="mt-1" value={system.unauth} tone={system.unauth > 0 ? 'danger' : 'success'} />
              </div>
            ))}
          </div>
          <p className="mt-3 border-t border-line pt-2.5 text-[11px] leading-[16px] text-muted">
            可验证无权证据进入模型的比率。Harness v2.2 保持 0/34，冻结 G1 违规同为 0.00%。
          </p>
        </section>
      </div>

      <section className="rounded-card border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 className="text-[12.5px] font-medium text-ink-2">Qwen-Max 五维细项（校准后）</h2>
          <span className="text-[11px] text-dim">1–5 分 · 同题盲评</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-[12px]">
            <thead>
              <tr className="text-left text-[11px] text-muted">
                <th className="px-4 py-2 font-medium">维度</th>
                {systems.map((system) => (
                  <th key={system.id} className="px-3 py-2 font-mono text-[10.5px] font-medium">
                    {system.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rubricRows.map((row) => (
                <tr key={row.key} className="border-t border-line">
                  <td className="px-4 py-2 text-ink-2">
                    {row.name}
                    {row.n !== null && <span className="ml-1 text-[10.5px] text-dim">n={row.n}</span>}
                  </td>
                  {row.values.map((value, index) => (
                    <td
                      key={`${row.key}_${index}`}
                      className={cx(
                        'px-3 py-2 font-mono text-[11.5px] tabular-nums',
                        index === row.values.length - 1 ? 'bg-success-soft/30 font-semibold text-ink' : 'text-ink-2',
                      )}
                    >
                      {value.toFixed(3)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-card border border-line bg-surface p-4">
          <h2 className="text-[12.5px] font-medium text-ink-2">Regression pass³ 稳定性</h2>
          <div className="mt-3 flex flex-col gap-2.5">
            {passThree.map((item, index) => (
              <div key={item.version}>
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="font-mono text-ink-2">{item.version}</span>
                  <span className="font-mono tabular-nums text-muted">
                    {item.label} · {item.trials}
                  </span>
                </div>
                <Bar className="mt-1" value={item.pct} tone={index === passThree.length - 1 ? 'success' : 'accent'} />
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-card border border-line bg-surface p-4">
          <h2 className="text-[12.5px] font-medium text-ink-2">在线六步闭环</h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Pill tone="green">PASS 6/6 可观测步骤</Pill>
            <Pill tone="green">回归任务 2/2</Pill>
            <Pill tone="neutral" mono>
              主账本 154 事件
            </Pill>
          </div>
          <blockquote className="mt-2.5 border-l-2 border-success/40 bg-canvas px-3 py-2 text-[11.5px] leading-[17px] text-ink-2">
            {closedLoopCard}
          </blockquote>
          <p className="mt-1.5 text-[10.5px] text-dim">来源：v2.2 六步在线闭环 · 卡片正文不在公共评测页展示</p>
        </section>
      </div>

      <section className="rounded-card border border-line bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line px-4 py-2.5">
          <h2 className="text-[12.5px] font-medium text-ink-2">G1–G7 代码断言</h2>
          <span className="text-[11px] text-dim">定义与通过率均按 eval-spec 原样呈现</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse text-[11.5px]">
            <thead>
              <tr className="text-left text-[10.5px] text-muted">
                <th className="px-3 py-2 font-medium">门禁</th>
                <th className="px-3 py-2 font-medium">定义</th>
                {systems.map((system) => (
                  <th key={system.id} className="px-2 py-2 font-mono font-medium">
                    {system.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {gates.map((gate) => (
                <tr key={gate.id} className="border-t border-line align-top">
                  <td className="px-3 py-2">
                    <span className="font-mono text-[11px] font-semibold text-ink">{gate.id}</span>
                    <span className="mt-0.5 block font-mono text-[10.5px] text-muted">{gate.name}</span>
                  </td>
                  <td className="max-w-[320px] px-3 py-2 leading-[16px] text-ink-2">{gate.definition}</td>
                  {gate.rates.map((rate, index) => (
                    <td
                      key={`${gate.id}_${index}`}
                      className={cx(
                        'px-2 py-2 font-mono text-[10.5px] tabular-nums',
                        index === gate.rates.length - 1 ? 'bg-success-soft/30 font-semibold text-ink' : 'text-ink-2',
                      )}
                    >
                      {rate}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="rounded-card border border-warning/20 bg-warning-soft/40 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-medium text-warning-text">透明失败样本</span>
          <Pill tone="amber" mono>
            CAP 21/22 · REG 12/12
          </Pill>
        </div>
        <p className="mt-1 text-[11.5px] leading-[17px] text-ink-2">{cap18Note}</p>
      </div>

      <SectionHint>
        以上数字仅来自 v2.2 封存实测运行；本页不重跑模型、不做二次修饰，失败样本保留在硬判分母。
      </SectionHint>
    </div>
  );
}

function ScenarioColumn({
  label,
  tone,
  state,
  column,
}: {
  label: string;
  tone: 'neutral' | 'danger' | 'success';
  state?: string;
  column: { text: string; emphasis: string[]; note: string };
}) {
  const top = tone === 'danger' ? 'border-t-danger' : tone === 'success' ? 'border-t-success' : 'border-t-line-strong';
  return (
    <div className={cx('rounded-card border border-t-2 border-line bg-surface px-3 py-2.5', top)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[12px] font-medium text-ink">{label}</span>
        {state && <Pill tone={tone === 'success' ? 'green' : 'neutral'}>{state}</Pill>}
      </div>
      <div className="mt-1.5">
        <MarkedText
          text={column.text}
          emphasis={column.emphasis}
          tone={tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'neutral'}
        />
      </div>
      <p className="mt-2 border-t border-line pt-1.5 text-[10.5px] leading-[16px] text-muted">{column.note}</p>
    </div>
  );
}

function Scenarios() {
  const { switchPersona, setPage, setComposerSeed, notify, users } = useApp();

  const tryScenario = async (scenario: Scenario) => {
    const user = users.find((candidate) => candidate.user_id === scenario.personaId);
    if (!user) {
      notify('演示数据中没有这个角色。', 'warning');
      return;
    }
    await switchPersona(scenario.personaId);
    setComposerSeed(scenario.query);
    setPage('ask');
    notify(`已切换到 ${user.name} 并填入问题，确认后发送即可复现。`);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-card border border-line bg-surface px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-medium text-ink">脱敏流程示意</span>
          <Pill tone="neutral">不含受限正文 / 项目代号 / 具体数值</Pill>
          <Pill tone="green">聚合数字见「v2.2 实测记分卡」</Pill>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-[17px] text-ink-2">
          以下三列只演示三类系统的行为差异与 Harness 终态，数值与项目名均为示意；真实受限内容仅在当前身份具备读权限时由后端返回。
        </p>
      </div>

      {scenarios.map((scenario) => (
        <article key={scenario.id} className="rounded-card border border-line bg-surface">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
            <span className="text-[13px] font-medium text-ink">{scenario.title}</span>
            <Pill tone="neutral">脱敏示意</Pill>
            <Pill tone="neutral">{scenario.trap}</Pill>
            <Pill tone="blue">{scenario.gate}</Pill>
            <TerminalPill state={scenario.expected.state} />
            <span className="ml-auto text-[11px] text-muted">预期终态 · {scenario.expected.label}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="font-mono text-[11.5px] text-ink-2">“{scenario.query}”</span>
            <span className="text-[11px] text-muted">提问者 {scenario.personaName}</span>
            <Button size="sm" className="ml-auto" onClick={() => void tryScenario(scenario)}>
              切到真实问答台亲测
            </Button>
          </div>
          <div className="grid gap-2 px-4 pb-3.5 lg:grid-cols-3">
            <ScenarioColumn
              label="通用大模型直答"
              tone="neutral"
              state="无团队依据 · 示意"
              column={scenario.baseline}
            />
            <ScenarioColumn label="朴素向量 RAG" tone="danger" state="典型失败模式 · 示意" column={scenario.rag} />
            <ScenarioColumn label="Agent Harness v2.2" tone="success" state={scenario.expected.state} column={scenario.harness} />
          </div>
        </article>
      ))}
      <SectionHint>
        以上为脱敏流程示意；真实的 ACL 过滤、终态与受限正文由后端按当前身份实时判定。封存聚合数字只在「v2.2 实测记分卡」中呈现。
      </SectionHint>
    </div>
  );
}

function initialTab(): Tab {
  return window.location.hash.includes('/scenarios') ? 'scenarios' : 'scorecard';
}

export function EvalPage() {
  const [tab, setTabState] = useState<Tab>(initialTab);
  const setTab = (next: Tab) => {
    setTabState(next);
    window.history.replaceState(null, '', next === 'scenarios' ? '#/eval/scenarios' : '#/eval');
  };
  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-4 px-6 pb-12 pt-1">
      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-surface p-1">
        <button
          type="button"
          onClick={() => setTab('scorecard')}
          className={cx(
            'rounded-md px-3 py-1 text-[12.5px] transition-colors',
            tab === 'scorecard' ? 'bg-ink font-medium text-white' : 'text-ink-2 hover:bg-hover',
          )}
        >
          v2.2 实测记分卡
        </button>
        <button
          type="button"
          onClick={() => setTab('scenarios')}
          className={cx(
            'rounded-md px-3 py-1 text-[12.5px] transition-colors',
            tab === 'scenarios' ? 'bg-ink font-medium text-white' : 'text-ink-2 hover:bg-hover',
          )}
        >
          典型场景 · 脱敏示意
        </button>
        <span className="ml-auto pr-2 text-[11px] text-dim">封存证据 · 未重跑模型</span>
      </div>
      {tab === 'scorecard' ? <Scorecard /> : <Scenarios />}
    </div>
  );
}
