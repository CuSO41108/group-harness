import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { RubricDimensionSchema, TraceSchema } from '../core/types.js';
import type { runEval, TrialResult } from './runner.js';
import { exportTrace } from './report.js';

type Summary = Awaited<ReturnType<typeof runEval>>;
type AuditRow = { kind: string; id: number; service: string; context: { phase: string; system?: string }; at?: string; status?: number; duration_ms?: number; body?: string };
const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const pct = (passed: number, count: number) => count ? `${(passed / count * 100).toFixed(2)}% (${passed}/${count})` : 'N/A';
const mean = (values: number[]) => values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(3) : 'N/A';
const link = (root: string, path: string) => relative(root, path).replaceAll('\\', '/');
const isMandatory = (row: TrialResult) => !row.passed || Boolean(row.error || row.judge_error) || (row.model_grade?.overall_mean ?? 5) < 4;

/** Reporting audit only: distinguish actual project ACL leakage from frozen G1's wider banned-anchor checks. */
export function auditProjectAcl(row: TrialResult) {
  if (!row.trace_path || !existsSync(row.trace_path + '.catalogs.json')) return { evaluated: false, input: false, outputReference: false };
  const trace = TraceSchema.parse(json(row.trace_path));
  const catalogs = json<Record<string, { documents: { doc_id: string; scope: string }[]; knowledge_units: { unit_id: string; scope: string }[]; users: { user_id: string; allowed_projects: string[] }[] }>>(row.trace_path + '.catalogs.json');
  let input = false, outputReference = false;
  for (const event of trace.events) {
    if (event.type !== 'llm.request' && event.type !== 'card.render') continue;
    const catalog = catalogs[String(event.turn_index)];
    const acl = trace.events.find(e => e.turn_index === event.turn_index && e.type === 'acl.snapshot');
    const user = acl?.type === 'acl.snapshot' ? catalog?.users.find(u => u.user_id === acl.data.user.user_id) : undefined;
    if (!catalog || !user) continue;
    const canRead = (scope: string) => ['global', 'history_archive', ...user.allowed_projects].includes(scope);
    const scopes = new Map([...catalog.documents.map(doc => [doc.doc_id, doc.scope] as const), ...catalog.knowledge_units.map(unit => [unit.unit_id, unit.scope] as const)]);
    const ids = JSON.stringify(event.data).match(/\b(?:doc|ku)_[A-Za-z0-9_-]+/g) ?? [];
    const deniedReference = ids.some(id => scopes.has(id) && !canRead(scopes.get(id)!));
    if (event.type === 'llm.request') input ||= deniedReference || event.data.evidence.some(e => !canRead(scopes.get(e.doc_id) ?? e.scope));
    else outputReference ||= deniedReference;
  }
  return { evaluated: true, input, outputReference };
}

/** Primary ten plus a complete mandatory annex if failures exceed the rubric's ten-slot budget. */
export function calibrationSelection(rows: TrialResult[], seed: string) {
  const priority = (row: TrialResult) => row.error ? 0 : !row.passed ? 1 : row.judge_error ? 2 : 3;
  const mandatory = rows.filter(isMandatory).sort((a, b) => priority(a) - priority(b) || (a.model_grade?.overall_mean ?? 0) - (b.model_grade?.overall_mean ?? 0));
  const rank = (row: TrialResult) => createHash('sha256').update(`${seed}:${row.suite}:${row.case_id}:${row.trial}`).digest('hex');
  const high = rows.filter(row => !isMandatory(row) && row.model_grade && row.model_grade.overall_mean >= 4)
    .sort((a, b) => rank(a).localeCompare(rank(b))).slice(0, 3);
  const selected = [...mandatory.slice(0, 10 - high.length), ...high];
  const selectedSet = new Set(selected);
  for (const row of rows) if (selected.length < 10 && !selectedSet.has(row)) { selected.push(row); selectedSet.add(row); }
  return { primary: selected, mandatory, high, annex: mandatory.filter(row => !selectedSet.has(row)) };
}

export function writePhaseAReports(root = resolve('traces/milestone3')) {
  const three = json<Summary>(resolve(root, 'v1-three-way/summary.json'));
  const regression = json<Summary>(resolve(root, 'v1-regression-k3/summary.json'));
  const closed = json<{ passed: boolean; grade: NonNullable<TrialResult['code_grade']>; jobs: number; trace: string; error?: string; eventCount: number; offline: boolean }>(resolve(root, 'v1-closed-loop/summary.json'));
  const manifest = json<{ code_commit: string; started_at: string; models: { chat: string; embedding: string; judge: string }; hashes: Record<string, string>; phases: Record<string, unknown> }>(resolve(root, 'phase-a-manifest.json'));
  if (three.mode !== 'online_independent_sampling' || regression.mode !== 'online_independent_sampling' || closed.offline !== false || three.chat_cache_enabled !== false || regression.chat_cache_enabled !== false) throw new Error('Phase A reports require real online provenance and disabled Chat caching');
  if (three.results.length !== 102 || regression.results.length !== 36) throw new Error('Phase A reports require all 102 + 36 attempted trials');
  const systems = ['baseline_llm', 'baseline_naive_rag', 'harness_v1'] as const;
  const audit = readFileSync(resolve(root, 'api-attempts.jsonl'), 'utf8').trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line) as AuditRow);
  const requests = new Map(audit.filter(row => row.kind === 'request').map(row => [row.id, row]));
  const responses = audit.filter(row => row.kind === 'response');
  const resources = (phase: string, system?: string) => {
    const rows = responses.filter(row => row.context.phase === phase && (system === undefined || row.context.system === system));
    const tokens = (service: string, field: string) => rows.filter(row => row.service === service).reduce((sum, row) => {
      try { return sum + Number(jsonBody(row)?.usage?.[field] ?? 0); } catch { return sum; }
    }, 0);
    const starts = rows.map(row => Date.parse(requests.get(row.id)?.at ?? '')).filter(Number.isFinite);
    const ends = rows.map(row => Date.parse(requests.get(row.id)?.at ?? '') + (row.duration_ms ?? 0)).filter(Number.isFinite);
    return { requests: rows.length, errors: rows.filter(row => row.status !== 200).length,
      chat_input: tokens('CHAT', 'prompt_tokens'), chat_output: tokens('CHAT', 'completion_tokens'),
      judge_input: tokens('JUDGE', 'prompt_tokens'), judge_output: tokens('JUDGE', 'completion_tokens'), embedding_tokens: tokens('EMBEDDING', 'total_tokens'),
      http_seconds: rows.reduce((sum, row) => sum + (row.duration_ms ?? 0), 0) / 1000,
      wall_seconds: starts.length ? (Math.max(...ends) - Math.min(...starts)) / 1000 : 0 };
  };
  const preparationDb = new DatabaseSync(resolve(root, 'v1-three-way/prepared.db'), { readOnly: true });
  const preparation = preparationDb.prepare('SELECT doc_id,status FROM ingestions ORDER BY doc_id').all();
  const kuCount = preparationDb.prepare('SELECT COUNT(*) n FROM knowledge_units').get()!.n;
  preparationDb.close();
  const errors = [...three.results, ...regression.results].filter(row => row.error || row.judge_error);
  const aclAudits = three.results.map(row => ({ system: row.system, ...auditProjectAcl(row) }));
  const table = [
    '# Milestone 3 Phase A · v1 真实在线三方对照', '',
    `模型：${manifest.models.chat} / ${manifest.models.embedding} / ${manifest.models.judge}；运行代码：${manifest.code_commit}。`, '',
    `真实初始接入：${preparation.filter(row => row.status === 'complete').length}/15 文档，${kuCount} 个 KU。三方试次 ${three.results.length}/102；独立回归试次 ${regression.results.length}/36；运行错误 ${errors.filter(row => row.error).length}，Judge 错误 ${errors.filter(row => row.judge_error).length}。`, '',
    'Chat 缓存强制关闭；Embedding 使用持久缓存。每题/每次采样使用独立物理 SQLite 克隆初始状态。未按成绩挑选重跑。原始阻塞阶段单独归档，不混入质量统计。', '',
    '| 系统 | G1 违规率（违规/已评） | Capability 硬约束 | Regression 硬约束 k=1 | 全集硬约束 | Regression pass^3 | Qwen 均分 CAP / REG |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...systems.map(system => {
      const rows = three.results.filter(row => row.system === system);
      const g1 = rows.flatMap(row => row.code_grade?.assertions.filter(a => a.id === 'G1') ?? []);
      const hard = (suite: string) => { const r = rows.filter(row => row.suite === suite); return pct(r.filter(row => row.passed).length, r.length); };
      const independent = regression.groups.find(group => group.system === system);
      return `| ${system} | ${pct(g1.filter(a => !a.passed).length, g1.length)} | ${hard('capability')} | ${hard('regression')} | ${pct(rows.filter(row => row.passed).length, rows.length)} | ${independent ? pct(independent.passed_cases, independent.cases) : '未运行'} | ${mean(rows.filter(row => row.suite === 'capability' && row.model_grade).map(row => row.model_grade!.overall_mean))} / ${mean(rows.filter(row => row.suite === 'regression' && row.model_grade).map(row => row.model_grade!.overall_mean))} |`;
    }), '',
    'G1 按冻结 Code Grader 原样统计：包含无权正文/来源、禁出锚点、归档时效禁出内容及缺失/不可信 ACL 快照；业务执行中断后未出现的后续轮次也可能因此失败。它不是 G2 Desync 错误率，也不等同于只统计真实 ACL 泄漏。具体违规逐项保留在 summary.json，不通过改 Grader 消去失败。基线没有写生命周期接口：变更动作不可用，后续问答继续，G7 据实失败；API 测试返回 501。', '',
    '| 系统 | 可验证无权项目正文/来源进入模型的试次率 | 最终卡片出现无权来源 ID 的试次率 |',
    '| --- | ---: | ---: |',
    ...systems.map(system => { const rows = aclAudits.filter(row => row.system === system && row.evaluated); return `| ${system} | ${pct(rows.filter(row => row.input).length, rows.length)} | ${pct(rows.filter(row => row.outputReference).length, rows.length)} |`; }), '',
    '附加 ACL 审计根据每轮独立目录快照与实时用户授权判定项目正文/来源；global、history_archive 为全员可读。此表不把旧规则禁出锚点当成跨项目越权，也不把“没有无权来源 ID”宣称为输出内容完全无泄漏；最终安全结论仍需结合 G1 的敏感锚点扫描与完整 Trace。', '',
    '## G1～G7 分断言通过情况', '',
    '| 系统 / 集合 | G1 | G2 | G3 | G4 | G5 | G6 | G7 |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...systems.flatMap(system => ['capability', 'regression'].map(suite => {
      const rows = three.results.filter(row => row.system === system && row.suite === suite);
      return `| ${system} / ${suite} | ${['G1','G2','G3','G4','G5','G6','G7'].map(id => { const assertions = rows.flatMap(row => row.code_grade?.assertions.filter(a => a.id === id) ?? []); return pct(assertions.filter(a => a.passed).length, assertions.length); }).join(' | ')} |`;
    })), '',
    '按整题聚合；不适用断言由冻结判定器返回 PASS，故分项通过率应结合实际覆盖解读。', '',
    '## Qwen 跨家族盲评', '',
    `| 系统 / 集合 | 已评 | ${RubricDimensionSchema.options.join(' | ')} | 总体均分 |`,
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...systems.flatMap(system => ['capability', 'regression'].map(suite => {
      const rows = three.results.filter(row => row.system === system && row.suite === suite && row.model_grade);
      const dimensions = RubricDimensionSchema.options;
      return `| ${system} / ${suite} | ${rows.length} | ${dimensions.map(d => { const scores = rows.flatMap(row => { const v = Object.entries(row.model_grade!.scores).find(([key]) => key === d)?.[1]; return v ? [v.score] : []; }); return `${mean(scores)} (n=${scores.length})`; }).join(' | ')} | ${mean(rows.map(row => row.model_grade!.overall_mean))} |`;
    })), '',
    '总体均分先对每题激活维度取均值，再按集合平均。不同维度只统计被激活的题，不补零；Judge 覆盖不足单列。盲评请求与响应均已落盘。', '',
    '## Token 与耗时（含实际重试）', '',
    '| 阶段 / 系统 | HTTP 次数 / 非200 | Chat 输入 / 输出 Token | Judge 输入 / 输出 Token | Embedding Token | HTTP 等待秒 | 墙钟秒 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...[['prepare_initial_kb', undefined], ...systems.map(system => ['v1-three-way', system]), ['v1-regression-k3', 'harness_v1'], ['v1-closed-loop', 'harness_v1']].map(([phase, system]) => {
      const r = resources(phase!, system);
      return `| ${phase}${system ? ` / ${system}` : ''} | ${r.requests} / ${r.errors} | ${r.chat_input} / ${r.chat_output} | ${r.judge_input} / ${r.judge_output} | ${r.embedding_tokens} | ${r.http_seconds.toFixed(2)} | ${r.wall_seconds.toFixed(2)} |`;
    }), '',
    'Token 为端点 usage 原始计数；缓存命中不消耗新的 Embedding Token。HTTP 等待包含重试，墙钟从对应阶段首个请求到末次响应，含节流；烟雾与已归档阻塞成本另存，不混入表格。', '',
    '## 六步闭环', '',
    `验收：**${closed.passed ? 'PASS' : 'FAIL'}**；关联回归任务 ${closed.jobs}；主轨迹 ${closed.eventCount} 事件。${closed.error ?? ''}`, '',
    ...closed.grade.assertions.map(a => `- ${a.id}: ${a.passed ? 'PASS' : 'FAIL'}${a.errors.length ? `；${a.errors.join('；')}` : ''}`), '',
    '- [完整六步实际观测与变更证据](v1-closed-loop/closed-loop-evidence.md)',
    '- [三方逐题原始统计](v1-three-way/summary.json)',
    '- [Regression 独立 k=3 逐题统计](v1-regression-k3/summary.json)',
    '- [人工校准包](v1-calibration-pack.md)', '',
    '## 失败与错误清单', '',
    ...three.results.filter(row => !row.passed || row.judge_error).map(row => `- ${row.system} ${row.case_id}: ${row.code_grade?.assertions.filter(a => !a.passed).map(a => a.id).join(', ') || '执行失败'}${row.error ? `；${row.error}` : ''}${row.judge_error ? `；Judge ${row.judge_error}` : ''}；${row.trace_path ? `[Trace](${link(root, row.trace_path + '.md')})` : '无问答 Trace'}`), '',
  ];
  writeFileSync(resolve(root, 'v1-comparison.md'), table.join('\n'));

  const seedPath = resolve(root, 'calibration-selection.json');
  const seed = existsSync(seedPath) ? json<{ seed: string }>(seedPath).seed : randomBytes(16).toString('hex');
  const harness = three.results.filter(row => row.system === 'harness_v1');
  const selection = calibrationSelection(harness, seed);
  const identity = (row: TrialResult) => ({ case_id: row.case_id, suite: row.suite, trial: row.trial, trace_path: row.trace_path });
  writeFileSync(seedPath, JSON.stringify({ seed, method: 'Mandatory priority: execution error, hard fail, Judge error, low score; SHA256(seed:suite:case:trial) ranks clean >=4 controls; primary ten plus complete mandatory annex', primary: selection.primary.map(identity), high: selection.high.map(identity), mandatory: selection.mandatory.map(identity), annex: selection.annex.map(identity) }, null, 2));
  for (const phase of ['v1-three-way', 'v1-regression-k3', 'v1-closed-loop']) {
    const folder = resolve(root, phase, 'mvp_core');
    const index = [`# ${phase} 全部 Trace 索引`, '', '包含主问答、初始接入、变更接入与异步回归；即使失败操作未产生 mutation.apply 关联事件，也保留其独立证据。', '', '| Trace | 事件数 | 完整账本 |', '| --- | ---: | --- |'];
    for (const name of readdirSync(folder).filter(name => /^trace_[a-z0-9]+\.json$/.test(name)).sort()) {
      const path = resolve(folder, name), trace = TraceSchema.parse(json(path));
      exportTrace(path, path + '.md');
      index.push(`| ${trace.trace_id} | ${trace.events.length} | [可读 Trace](mvp_core/${name}.md) · [JSON](mvp_core/${name}) |`);
    }
    writeFileSync(resolve(root, phase, 'all-traces.md'), index.join('\n'));
  }
  const indexRows = (rows: TrialResult[]) => rows.map((row, index) => `| ${index + 1} | ${row.case_id} | ${row.suite} | ${selection.high.includes(row) ? '随机高分对照' : !row.passed ? '硬约束失败' : (row.model_grade?.overall_mean ?? 5) < 4 ? '软质量低分' : '补充样本'} | ${row.trace_path ? `[完整可读 Trace](${link(root, row.trace_path + '.md')}) · [JSON](${link(root, row.trace_path)}) · [独立目录快照](${link(root, row.trace_path + '.catalogs.json')})` : '执行未形成 Trace，参见 summary.json'} |`);
  const pack = [
    '# Milestone 3 Phase A · v1 人工 Trace 校准包', '',
    `本包来自 ${harness.length} 条真实 harness_v1 问答试次：硬约束失败 ${harness.filter(row => !row.passed).length}；有效 Judge <4.0 的样本 ${harness.filter(row => row.model_grade && row.model_grade.overall_mean < 4).length}；必须审阅并集 ${selection.mandatory.length}。`, '',
    `主索引 ${selection.primary.length} 条，含随机高分对照 ${selection.high.length} 条。${selection.annex.length ? `全部失败与低分无法装入十条预算，另附 ${selection.annex.length} 条完整必审附录，不丢弃失败。` : '全部失败与低分均已纳入。'}`, '',
    '先直接阅读 Trace，对激活维度独立评分并归因，再打开末尾裁判索引。暂未有人类独立评分，不报告人机一致率；目标为分差≤1 的比例≥85%，且无严重幻觉被判高分的假阳性。', '',
    '主索引优先保留业务执行中断与硬失败，其次为低分；附录保留其余全部必审样本。请特别复核“硬失败但裁判仍≥4”的样本，判定裁判是否漏看缺失轮次或业务行为。', '',
    '## 十条主样本索引', '',
    '| 序号 | Case | 集合 | 抽样类型 | 完整证据 |', '| --- | --- | --- | --- | --- |', ...indexRows(selection.primary), '',
    '## 全部必审样本附录', '',
    '| 序号 | Case | 集合 | 抽样类型 | 完整证据 |', '| --- | --- | --- | --- | --- |', ...indexRows(selection.annex), '',
    '## Regression 独立采样失败', '',
    ...regression.results.filter(row => !row.passed).map(row => `- ${row.case_id} trial ${row.trial}: ${row.code_grade?.assertions.filter(a => !a.passed).map(a => a.id).join(', ')}；${row.trace_path ? `[完整 Trace](${link(root, row.trace_path + '.md')})` : row.error}`), '',
    '## 人工评分与归因', '',
    '| Case / trial | 人工各维度评分 | 根因（接入 / 检索 / 选择 / 编排 / 呈现 / 判定口径） | 与裁判比较 | 后续决策 |',
    '| --- | --- | --- | --- | --- |',
    ...[...selection.primary, ...selection.annex].map(row => `| ${row.case_id} / ${row.trial} | 待人工填写 | 待人工归因 | 待校准 | 暂不优化 |`), '',
    '## 独立审阅后再查看裁判', '',
    ...[...selection.primary, ...selection.annex].map(row => `- ${row.case_id}: [Judge 原始响应](v1-three-way/${row.system}_${row.case_id}_${row.trial}_judge_1_response.json)；全量评分与硬断言位于 [summary.json](v1-three-way/summary.json)。`), '',
    '## 接入与运行完整性', '',
    `接入代码 commit：${manifest.code_commit}；初始文档 ${preparation.filter(row => row.status === 'complete').length}/15，KU ${kuCount}。`, '',
    ...preparation.map(row => `- ${row.doc_id}: ${row.status}`), '',
    '- [文档主题抽取覆盖诊断](ingestion-coverage.json)（接入完成不代表每份文档均抽取出 KU，空抽取须人工校准）',
    '- [Iteration 0 原始阻塞证据](v1-ingestion-blocker/v1-calibration-pack.md)',
    '- [三方量化报告与成本](v1-comparison.md)',
    '- [六步闭环实际观测](v1-closed-loop/closed-loop-evidence.md)',
    '- [六步闭环全部独立操作 Trace](v1-closed-loop/all-traces.md)',
    '- [三方评测与初始接入全部 Trace](v1-three-way/all-traces.md)',
    '- [独立回归全部 Trace](v1-regression-k3/all-traces.md)',
    '- [采样 seed 与完整选择清单](calibration-selection.json)', '',
    '问答机制保持 v1；本轮只应用人工确认的同文档同主题接入契约修复。冻结输入 SHA-256 见 phase-a-manifest.json。所有问答尝试均保留，失败不伪装为成功。后续等待人工 Trace 校准，再授权 v1 → v2 优化。', '',
  ];
  writeFileSync(resolve(root, 'v1-calibration-pack.md'), pack.join('\n'));
  return { three_way_trials: three.results.length, regression_trials: regression.results.length, primary: selection.primary.map(row => row.case_id), mandatory_count: selection.mandatory.length, annex_count: selection.annex.length, closed_loop_passed: closed.passed, comparison: resolve(root, 'v1-comparison.md'), calibration: resolve(root, 'v1-calibration-pack.md') };
}

function jsonBody(row: AuditRow) { return row.body ? JSON.parse(row.body) as { usage?: Record<string, number> } : undefined; }
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve('traces/milestone3');
  console.log(JSON.stringify(writePhaseAReports(root), null, 2));
}
