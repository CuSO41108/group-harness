import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RubricDimensionSchema, TraceSchema } from '../core/types.js';
import { auditProjectAcl } from './phase-a-report.js';
import { frozenHashes, phaseVersions, systems, type PhaseRevision } from './phase-b.js';
import { writePhaseB2Integrity } from './phase-b2-integrity.js';
import type { runClosedLoopDemo } from './closed-loop-demo.js';
import type { runEval, TrialResult } from './runner.js';

type Summary = Awaited<ReturnType<typeof runEval>>;
type Audit = { kind: string; id: number; service: string; context: { phase: string; system?: string; case_id?: string }; at?: string; status?: number; duration_ms?: number; body?: string };
const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const ratio = (passed: number, total: number) => total ? `${(100 * passed / total).toFixed(2)}% (${passed}/${total})` : 'N/A (0/0)';
const mean = (values: number[]) => values.length ? (values.reduce((sum, item) => sum + item, 0) / values.length).toFixed(3) : 'N/A';
const overall = (rows: TrialResult[]) => rows.flatMap(row => row.model_grade ? [row.model_grade.overall_mean] : []);
const dimension = (rows: TrialResult[], name: typeof RubricDimensionSchema.options[number]) =>
  rows.flatMap(row => row.model_grade?.scores[name] ? [row.model_grade.scores[name]!.score] : []);
const bySystem = (rows: TrialResult[], system: TrialResult['system']) => rows.filter(row => row.system === system);
const md = (value: string) => value.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ');

function feedFacts(file: string) {
  if (!existsSync(file)) return '无请求文件';
  const request = json<{ messages: { role: string; content: string }[] }>(file);
  const payload = JSON.parse(request.messages.find(message => message.role === 'user')!.content) as {
    rendered_interaction: { answer?: string; execution_status?: string; turn_index: number }[];
    visible_evidence_summary: { turn_index: number; evidence: { published_at?: string; status?: string }[] }[];
  };
  const dates = payload.rendered_interaction.flatMap(row => [...new Set(row.answer?.match(/\d{4}-\d{2}-\d{2}/g) ?? [])]
    .map(date => ({ turn: row.turn_index, date })));
  const supported = dates.filter(({ turn, date }) => payload.visible_evidence_summary.some(row =>
    row.turn_index === turn && row.evidence.some(item => item.published_at?.startsWith(date) && item.status)));
  const missing = payload.rendered_interaction.filter(row => row.execution_status)
    .map(row => `${row.turn_index}（${row.execution_status}）`).join('、');
  return [`匹配日期及状态 ${supported.length}/${dates.length}`, missing ? `未完成轮 ${missing}` : '无未完成轮'].join('，');
}

function resources(audit: Audit[], phase: string, system?: string) {
  const rows = audit.filter(row => row.context.phase === phase && (!system || row.context.system === system));
  const requests = rows.filter(row => row.kind === 'request');
  const starts = new Map(requests.map(row => [row.id, Date.parse(row.at ?? '')]));
  const responses = rows.filter(row => row.kind === 'response' || row.kind === 'transport_error');
  const tokens = (service: string, field: string) => responses.filter(row => row.service === service).reduce((sum, row) => {
    try { return sum + Number((JSON.parse(row.body ?? '{}') as { usage?: Record<string, number> }).usage?.[field] ?? 0); }
    catch { return sum; }
  }, 0);
  const elapsed = responses.reduce((sum, row) => sum + (row.duration_ms ?? 0), 0) / 1000;
  const complete = responses.map(row => (starts.get(row.id) ?? 0) + (row.duration_ms ?? 0));
  const wall = starts.size && complete.length ? (Math.max(...complete) - Math.min(...starts.values())) / 1000 : 0;
  return [requests.length + ' / ' + responses.filter(row => row.status !== 200).length,
    tokens('CHAT', 'prompt_tokens') + ' / ' + tokens('CHAT', 'completion_tokens'),
    tokens('JUDGE', 'prompt_tokens') + ' / ' + tokens('JUDGE', 'completion_tokens'),
    tokens('EMBEDDING', 'total_tokens'), elapsed.toFixed(2), wall.toFixed(2)].join(' | ');
}

function selectionUsage(audit: Audit[], phase: string) {
  const requests = audit.filter(row => row.context.phase === phase && row.kind === 'request' && row.service === 'CHAT')
    .filter(row => {
      const body = JSON.parse(row.body ?? '{}') as { messages?: { content: string }[] };
      return /^Operation: (?:select|compare)\./u.test(body.messages?.[0]?.content ?? '');
    });
  const ids = new Set(requests.map(row => row.id));
  const tokens = audit.filter(row => row.kind === 'response' && ids.has(row.id)).reduce((sum, row) => {
    try {
      const body = JSON.parse(row.body ?? '{}') as { usage?: { prompt_tokens?: number } };
      return sum + (body.usage?.prompt_tokens ?? 0);
    } catch { return sum; }
  }, 0);
  return `${tokens}（${ids.size} 个请求）`;
}

export function writePhaseBReport(root = resolve('traces/milestone3'), revision: PhaseRevision = 'b') {
  const iteration2 = revision === 'b2', iteration3 = revision === 'b3';
  const later = revision !== 'b';
  const { version, phasePrefix: phase } = phaseVersions[revision];
  const original = json<Summary>(resolve(root, 'v1-three-way/summary.json'));
  const current = json<Summary>(resolve(root, version + '-three-way/summary.json'));
  const recalibrated = json<{ calibrated: boolean; results: TrialResult[] }>(resolve(root, 'v2-three-way/rejudged-v1/summary.json'));
  const recoveryPath = 'v2.1-three-way/rejudge-recovery/summary.json';
  const recovered = later ? json<{ calibrated: boolean; results: TrialResult[] }>(resolve(root, recoveryPath)) : undefined;
  const repeatVersions = ['v1', 'v2', ...(later ? ['v2.1'] : []), ...(iteration3 ? ['v2.2'] : [])];
  const repeated = repeatVersions.map(v => json<Summary>(resolve(root, v + '-regression-k3/summary.json')));
  const closed = json<Awaited<ReturnType<typeof runClosedLoopDemo>>>(resolve(root, version + '-closed-loop/summary.json'));
  const manifest = json<{ code_commit: string; models: { chat: string; embedding: string; judge: string }; chat_cache_enabled: boolean; embedding_cache_enabled: boolean; concurrency: number; judge_timeout_ms?: number; hashes: Record<string, string>; phases: Record<string, unknown> }>(resolve(root, phase + '-manifest.json'));
  if ([original, current, ...repeated].some(summary => summary.mode !== 'online_independent_sampling' || summary.chat_cache_enabled !== false) ||
      closed.offline || !recalibrated.calibrated || manifest.chat_cache_enabled || !manifest.embedding_cache_enabled || manifest.concurrency !== 1 ||
      (later && (manifest.judge_timeout_ms ?? 0) < 120000) || manifest.phases.fatal_error ||
      JSON.stringify(manifest.hashes) !== JSON.stringify(frozenHashes())) throw new Error('Phase B provenance or frozen hashes failed validation');
  const recoveredRow = recovered?.results[0];
  if (later && (!recovered?.calibrated || recovered.results.length !== 1 || recoveredRow?.system !== 'baseline_naive_rag' ||
      recoveredRow.case_id !== 'REG-12')) throw new Error('Unexpected baseline recovery scope');
  const hard = [...original.results, ...current.results];
  const graded = [...recalibrated.results.map(row => recoveredRow && row.system === recoveredRow.system &&
    row.case_id === recoveredRow.case_id && !row.model_grade ? recoveredRow : row), ...current.results];
  if (systems.some(system => bySystem(hard, system).length !== 34 || bySystem(graded, system).length !== 34) ||
      repeated.some(summary => summary.results.length !== 36 || summary.groups[0]?.cases !== 12 || summary.groups[0]?.k !== 3))
    throw new Error('Expected 34 retained attempts per system and 36 per repeated run');
  const audits = new Map(hard.map(row => [row, auditProjectAcl(row)]));
  const systemLabels = [...systems.slice(0, 3), `harness_v2 (${version})`].join(' | ');
  const table = (label: string, cell: (system: TrialResult['system']) => string) => `| ${label} | ${systems.map(cell).join(' | ')} |`;
  const hardRate = (rows: TrialResult[]) => ratio(rows.filter(row => row.passed).length, rows.length);
  const assertion = (rows: TrialResult[], id: string, passed: boolean) => {
    const checks = rows.flatMap(row => row.code_grade?.assertions.filter(a => a.id === id) ?? []);
    return ratio(checks.filter(a => a.passed === passed).length, checks.length);
  };
  const delta = (name: typeof RubricDimensionSchema.options[number]) => {
    const previous = Number(mean(dimension(bySystem(graded, 'harness_v1'), name)));
    const next = Number(mean(dimension(bySystem(graded, 'harness_v2'), name)));
    return Number.isFinite(next - previous) ? (next - previous).toFixed(3) : 'N/A';
  };
  const loadAudit = (path: string) => readFileSync(path, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as Audit);
  const oldAudit = loadAudit(resolve(root, 'api-attempts.jsonl')), calibrationAudit = loadAudit(resolve(root, 'phase-b-audit/api-attempts.jsonl'));
  const newAudit = later ? loadAudit(resolve(root, phase + '-audit/api-attempts.jsonl')) : calibrationAudit;
  const sent = new Set(calibrationAudit.filter(row => row.kind === 'request' && row.service === 'JUDGE' && row.context.phase === 'rejudged-v1')
    .map(row => row.context.system + ':' + row.context.case_id));
  if (recalibrated.results.some(row => !sent.has(row.system + ':' + row.case_id))) throw new Error('Sealed trial missing audited judge dispatch');
  const recoveryAudit = iteration3 ? loadAudit(resolve(root, 'phase-b2-audit/api-attempts.jsonl')) : newAudit;
  if (later) {
    const requests = recoveryAudit.filter(row => row.kind === 'request' && row.service === 'JUDGE' && row.context.phase === 'rejudged-v1');
    if (!requests.length || requests.some(row => row.context.system !== recoveredRow?.system || row.context.case_id !== recoveredRow?.case_id))
      throw new Error('Phase B.2 audit contains an unexpected sealed rejudge');
  }
  if (iteration3) {
    const requests = newAudit.filter(row => row.kind === 'request' && row.service === 'JUDGE');
    if (requests.some(row => row.context.system !== 'harness_v2' || row.context.phase !== version + '-three-way') ||
      new Set(requests.map(row => row.context.case_id)).size !== 34) throw new Error('Unexpected Phase B.3 judge dispatch set');
  }
  const integrity = later ? writePhaseB2Integrity(root, revision) : undefined;
  const trace = TraceSchema.parse(json(closed.trace));
  const cards = trace.events.filter(event => event.type === 'card.render').length;
  const mutations = trace.events.filter(event => event.type === 'mutation.apply').length;
  const approvalTurn = trace.events.find(event => event.type === 'mutation.apply' && event.data.action === 'owner_approve_proposal');
  const approvedCard = trace.events.find(event => event.type === 'card.render' && event.turn_index === (approvalTurn?.turn_index ?? 0) + 1);
  const approvedText = approvedCard?.type === 'card.render' ? approvedCard.data.card.text : '无';
  const steps = [cards >= 1, cards >= 2 && mutations >= 1, cards >= 4 && mutations >= 2,
    cards >= 5 && mutations >= 3, cards >= 8 && mutations >= 3, cards >= 12 && mutations >= 4].filter(Boolean).length;
  const link = (path: string) => relative(root, path).replaceAll('\\', '/');
  const score = (rows: TrialResult[], system: TrialResult['system'], id: string) => {
    const grade = rows.find(row => row.system === system && row.case_id === id)?.model_grade;
    return grade ? `${grade.overall_mean.toFixed(3)}（faithfulness ${grade.scores.faithfulness?.score ?? 'N/A'}）` : 'N/A';
  };
  const lines = [
    `# Milestone 3 Phase ${iteration3 ? 'B.3' : iteration2 ? 'B.2' : 'B'} · 真实在线四列对照`, '',
    `模型 ${manifest.models.chat} / ${manifest.models.embedding} / ${manifest.models.judge}。运行提交 \`${manifest.code_commit}\`。`,
    '沿用 15 份文档、34 题、并发 1、禁用 Chat 缓存及共用持久 Embedding 缓存。每次 Harness 试跑独立物理 SQLite 克隆。失败保留在硬判分母，软分附实际覆盖。', '',
    `| 指标 | ${systemLabels} |`, '| --- | ---: | ---: | ---: | ---: |',
    ...([['input', '可验证无权证据进入模型'], ['outputReference', '卡片无权来源 ID']] as const).map(([key, label]) => table(label, system => {
      const rows = bySystem(hard, system).map(row => audits.get(row)!).filter(row => row.evaluated);
      return ratio(rows.filter(row => row[key]).length, rows.length);
    })),
    table('冻结 G1 违规', system => assertion(bySystem(hard, system), 'G1', false)),
    ...(['capability', 'regression'] as const).map(suite => table(suite + ' k=1 硬判', system => hardRate(bySystem(hard, system).filter(row => row.suite === suite)))),
    table('全量硬判', system => hardRate(bySystem(hard, system))),
    table('校准 Qwen 总均分（有效/试次）', system => { const values = overall(bySystem(graded, system)); return `${mean(values)} (${values.length}/34)`; }),
    table('校准前 Qwen 总均分', system => mean(overall(bySystem(original.results, system)))),
    ...(later ? ['', `朴素 RAG 封存重评原覆盖 33/34，120 秒恢复 ${recoveredRow?.model_grade ? '成功，覆盖 34/34' : '失败，覆盖 33/34'}。原 60 秒超时记录保存在 Iteration 1 的审计账本中。`] : []),
    ...(iteration3 ? ['本轮复用封存的三列校准分，Judge 请求限于 v2.2 的 34 道题。'] : []),
    '', 'G1 同时检查禁出锚点及可信 ACL 事件。可验证 ACL 指标依据可信轮次目录中的项目访问范围，输出指标限于可核对的来源 ID。', '',
    '## G1–G7 通过率', '', `| 断言 | ${systemLabels} |`, '| --- | ---: | ---: | ---: | ---: |',
    ...['G1','G2','G3','G4','G5','G6','G7'].map(id => table(id, system => assertion(bySystem(hard, system), id, true))), '',
    '## Qwen 分维度', '', `| 指标 | ${systemLabels} |`, '| --- | ---: | ---: | ---: | ---: |',
    ...RubricDimensionSchema.options.flatMap(name => ([[graded, '校准'], [original.results, '校准前']] as const).map(([rows, label]) => table(`${name}（${label}）`, system => {
      const values = dimension(bySystem(rows, system), name);
      return `${mean(values)} (n=${values.length})`;
    }))), '',
    ...RubricDimensionSchema.options.map(name => `- ${name} · ${version} 相对校准 v1 均分变化 ${delta(name)}`), '',
    ...(later ? (() => {
      const versions = repeatVersions.slice(1);
      const progression = versions.map(v => v === version ? current.results : json<Summary>(resolve(root, v + '-three-way/summary.json')).results);
      const trend = (metric: (rows: TrialResult[]) => string) => progression.map(metric).join(' → ');
      return [`## ${versions.join(' → ')}`, '',
        `- 能力集 ${trend(rows => hardRate(rows.filter(row => row.suite === 'capability')))}`,
        `- 回归集 k=1 ${trend(rows => hardRate(rows.filter(row => row.suite === 'regression')))}`,
        `- 全量硬判 ${trend(hardRate)}，冻结 G1 违规 ${trend(rows => assertion(rows, 'G1', false))}`,
        `- 校准 Qwen ${trend(rows => mean(overall(rows)))}`,
        ...RubricDimensionSchema.options.map(name => `- ${name} ${trend(rows => mean(dimension(rows, name)))}`), '',
        `| 复核样本 | ${versions.map(v => v + ' 硬判／均分').join(' | ')} |`, '| --- |' + ' --- |'.repeat(versions.length),
        ...['CAP-05','CAP-06','CAP-08','CAP-11','CAP-20','REG-03','REG-10','REG-11','REG-12','CAP-07'].map(id =>
          `| ${id} | ${progression.map(rows => (rows.find(row => row.case_id === id)?.passed ? 'PASS' : 'FAIL') + ' / ' + score(rows, 'harness_v2', id)).join(' | ')} |`), ''];
    })() : []),
    '## 独立三次采样', '', '| 系统 | pass³ | 通过试次 | 失败题（失败试次） |', '| --- | --- | --- | --- |',
    ...repeated.map((summary, index) => {
      const group = summary.groups[0]!;
      const failed = summary.results.filter(row => !row.passed);
      const cases = [...new Set(failed.map(row => row.case_id))];
      return `| ${group.system} (${repeatVersions[index]}) | ${ratio(group.passed_cases, group.cases)} | ${group.passed_trials}/${group.trials} | ${cases.map(id => id + ' (' + failed.filter(row => row.case_id === id).map(row => row.trial).join(', ') + ')').join('，') || '无'} |`;
    }), '',
    '## Token 与耗时', '', '| 阶段 | 请求 / 非200或传输错误 | Chat 输入 / 输出 | Judge 输入 / 输出 | Embedding | HTTP秒 | 墙钟秒 |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...systems.slice(0, 3).map(system => `| v1 原始 ${system} | ${resources(oldAudit, 'v1-three-way', system)} |`),
    ...systems.slice(0, 3).map(system => `| 重新盲评 ${system} | ${resources(calibrationAudit, 'rejudged-v1', system)} |`),
    ...(later ? [`| 单题 120 秒恢复 | ${resources(recoveryAudit, 'rejudged-v1', 'baseline_naive_rag')} |`] : []),
    ...(iteration3 ? [`| v2.1-three-way | ${resources(recoveryAudit, 'v2.1-three-way')} |`] : []),
    ...['prepare_initial_kb', ...['three-way', 'regression-k3', 'closed-loop'].map(suffix => version + '-' + suffix)]
      .map(name => `| ${name} | ${resources(newAudit, name)} |`), '',
    ...(iteration3 ? [`主评测 select／compare 的实际输入 Token：v2.1 ${selectionUsage(recoveryAudit, 'v2.1-three-way')} → v2.2 ${selectionUsage(newAudit, 'v2.2-three-way')}。请求数与检索内容可随在线采样变化。双轨审计逐条核对 v2.2 的模型投影及证据 ID。`, ''] : []),
    '## 六步在线闭环', '', `- ${closed.passed ? 'PASS' : 'FAIL'}。可观测完成步骤 ${steps}/6，关联回归任务 ${closed.jobs}，主账本 ${closed.eventCount} 事件。`,
    ...closed.grade.assertions.map(a => `- ${a.id} ${a.passed ? 'PASS' : 'FAIL'} ${a.errors.join('；')}`),
    ...(later ? ['', `**批准后的第 ${approvedCard?.turn_index ?? 'N/A'} 轮卡片**`, '',
      ...approvedText.split('\n').map(line => `> ${line}`), ''] : []),
    ...(integrity ? [`- 第 6 轮正式化检查 ${integrity.closed_loop.clean_turn_six ? 'PASS' : 'FAIL'}，关联正式化模型轨迹 ${integrity.closed_loop.approval_model_operation ? '已校验' : '缺少'}。`] : []),
    ...(iteration3 ? [`- 第 3 轮状态 ${integrity?.closed_loop.turn_three_state ?? '无'}，Owner ${integrity?.closed_loop.turn_three_owner ?? '无'}。`] : []),
    `- [闭环观测](${link(closed.report)})`, '',
    '## 校准复核', '', `| 样本 | v1 原分 | v1 校准分 | ${version} 校准分 | ${version} 硬判 |`, '| --- | ---: | ---: | ---: | --- |',
    ...['CAP-07','CAP-03','CAP-16','REG-11','REG-12','CAP-01','CAP-11','CAP-20','CAP-21','REG-10'].map(id =>
      `| ${id} | ${score(original.results, 'harness_v1', id)} | ${score(graded, 'harness_v1', id)} | ${score(graded, 'harness_v2', id)} | ${current.results.find(row => row.case_id === id)?.passed ? 'PASS' : 'FAIL'} |`), '',
    `| 样本 | v1 校准请求检查 | ${version} 校准请求检查 | ${version} 裁判忠实度理由 |`, '| --- | --- | --- | --- |',
    ...['CAP-07','CAP-03','CAP-16','REG-11','REG-12','CAP-01','CAP-11','CAP-20','CAP-21','REG-10'].map(id => {
      const old = resolve(root, `v2-three-way/rejudged-v1/harness_v1_${id}_1_request.json`);
      const next = resolve(root, `${version}-three-way/harness_v2_${id}_1_judge_1_request.json`);
      const row = current.results.find(result => result.case_id === id);
      return `| ${id} | ${feedFacts(old)} | ${feedFacts(next)} | ${md(row?.model_grade?.scores.faithfulness?.reasoning ?? row?.judge_error ?? '无评分')} |`;
    }), '',
    'Iteration 1 归因：缺失轮呈现后，REG-11 的 v1 重评分下降，REG-12 的 v1 重评分仍偏高。CAP-07 v2 的忠实度扣分涉及可信目录中的项目显示名。REG-11/12 v2 的评分指出批准后文本与生效状态冲突。', '',
    '## 失败与审计索引', '',
    ...[...hard.filter(row => !row.passed), ...graded.filter(row => row.judge_error)].map(row =>
      `- ${row.system} ${row.case_id} · ${row.code_grade?.assertions.filter(a => !a.passed).map(a => a.id).join(', ') || '执行/评分'} ${row.error ?? row.judge_error ?? ''} ${row.trace_path && existsSync(row.trace_path) ? `[Trace](${link(row.trace_path)}.md)` : ''}`), '',
    `- [运行清单、准备证据和冻结哈希](${phase}-manifest.json)`,
    `- [HTTP 审计账本](${phase}-audit/api-attempts.jsonl)`,
    ...(existsSync(resolve(root, phase + '-integrity.json')) ? [`- [双轨与冻结输入完整性核对](${phase}-integrity.json)`] : []),
    ...(existsSync(resolve(root, 'v2-three-way/rejudged-v1/pre-recovery-summary.json'))
      ? ['- [封存重评预发送错误及已完成原评分](v2-three-way/rejudged-v1/pre-recovery-summary.json)'] : []),
    `- [逐题 ${version} 结果](${version}-three-way/summary.json)`,
    '- [封存三方的校准评分](v2-three-way/rejudged-v1/summary.json)',
    `- [${version} 三次采样](${version}-regression-k3/summary.json)`,
    ...(later ? [`- [封存单题恢复证据](${recoveryPath})`, '- [Iteration 1 四列报告](v2-comparison.md)'] : []),
    ...(iteration3 ? ['- [Iteration 2 四列报告](v2.1-comparison.md)'] : []), '',
  ];
  const report = resolve(root, version + '-comparison.md');
  writeFileSync(report, lines.join('\n'));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(writePhaseBReport(undefined, process.argv.includes('--iteration-3') ? 'b3' : process.argv.includes('--iteration-2') ? 'b2' : 'b'));
}
