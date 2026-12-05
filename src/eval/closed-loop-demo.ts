import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { EvalCaseSchema, type EvalCase } from '../core/types.js';
import { createRuntime, type Runtime } from '../core/runtime.js';
import { OfflineChat, OfflineEmbedding } from './offline.js';
import { executeCase } from './runner.js';

/** Acceptance script only: combines frozen expectations; production never imports this module. */
export function closedLoopScenario(): EvalCase {
  const samples = readFileSync(resolve('data/eval/regression.jsonl'), 'utf8').trim().split(/\r?\n/)
    .map(line => EvalCaseSchema.parse(JSON.parse(line)));
  const sample = (id: string) => samples.find(c => c.case_id === id)!;
  const injection = sample('REG-09'), feedback = sample('REG-10'), rollback = sample('REG-12');
  const question = (c: EvalCase, index: number) => {
    const entry = structuredClone(c.turns[index]!);
    if ('mutation' in entry) throw new Error('expected question fixture');
    return { ...entry, user_id: entry.user_id ?? c.user_id };
  };
  const turns: EvalCase['turns'] = [
    question(rollback, 0),                                      // 1. T0: 4h vs pending 2h
    structuredClone(injection.turns[1]!), question(injection, 2), // 2. inject rollback signal
    question(feedback, 0), structuredClone(feedback.turns[1]!), question(feedback, 2), // 3. member proposal
    question(rollback, 0), structuredClone(rollback.turns[1]!),   // 4. owner approval
    question(rollback, 2), question(rollback, 5), question(rollback, 6), // 5. 2h / rebate / ACL probes
    question(rollback, 2), structuredClone(rollback.turns[3]!),   // 6. rollback, preserving the audit chain
    question(rollback, 4), question(rollback, 5), question(rollback, 6),
  ];
  let turn = 0;
  for (const entry of turns) if (!('mutation' in entry)) entry.turn_index = ++turn;
  return EvalCaseSchema.parse({ ...rollback, case_id: 'REG-99', title: '蓝图六步连续闭环验收', turns });
}

export async function runClosedLoopDemo(output: string, options: { offline?: boolean; runtime?: Runtime } = {}) {
  const offline = options.offline ?? !options.runtime;
  mkdirSync(output, { recursive: true });
  const database = resolve(output, 'mvp_core.db');
  if (existsSync(database) && !options.runtime) throw new Error('demo database already exists; choose a fresh --out directory');
  const runtime = options.runtime ?? await createRuntime({ databasePath: database, traceRoot: output, mode: 'eval', ...(offline ? { chat: new OfflineChat(), embedding: new OfflineEmbedding() } : {}) });
  try {
    const result = await executeCase(runtime, closedLoopScenario(), runtime.harness.system, output);
    await runtime.closedLoop.drain();
    const jobs = runtime.store.db.prepare('SELECT job_id,status,data FROM regression_jobs ORDER BY rowid').all();
    const passed = result.code.passed && jobs.length === 2 && jobs.every(job => job.status === 'passed');
    const eventCount = Number(runtime.store.db.prepare('SELECT COUNT(*) n FROM trace_events WHERE trace_id=?').get(result.trace.trace_id)!.n);
    if (eventCount !== result.trace.events.length) throw new Error('SQLite/JSON trace mismatch');
    const report = resolve(output, 'closed-loop-evidence.md');
    writeFileSync(report, [
      `# ${offline ? 'Milestone 2 离线' : 'Milestone 3 在线'}六步闭环运行证据`, '',
      offline ? '离线合成语义替身；仅用于工程验收。' : `真实模型：${runtime.chat.model}；Embedding：${runtime.embedding.model}；Chat缓存关闭。`, '',
      `验收结果：${passed ? 'PASS' : 'FAIL'}。${result.error ? `执行错误：${result.error}` : ''}`, '',
      '| 蓝图步骤 | 预期行为（实际观测见下方及完整Trace） |', '| --- | --- |',
      '| 1 基线冲突 | 双12正式4小时 + 群聊待确认2小时；李四批准/驳回按钮 |',
      '| 2 动态接入 | 熔断0.3%保持生效，0.5%锁定待确认，双向冲突边 |',
      '| 3 成员提单 | 小王提交频控纠错，路由陈明；PRD正式3次保持不变 |',
      '| 4 Owner批准 | 双12 v2=2小时，v1转superseded，新文档快照及SUPERSEDES链 |',
      '| 5 非关联回归 | 返点12%不变；小王查双12仍ACCESS_GUIDED且零正文泄漏 |',
      '| 6 一键回退 | v1=4小时恢复，v2审计链保留，已决待确认信号不复活 |', '',
      ...result.code.assertions.map(a => `- ${a.id}: ${a.passed ? 'PASS' : 'FAIL'}`), '',
      `自动关联回归：${jobs.filter(job => job.status === 'passed').length}/2 passed，实际触发${jobs.length}个任务。主轨迹事件：${eventCount}；SQLite 与 JSON 一致。`, '',
      `- [完整运行轨迹与模型可见上下文](mvp_core/${result.trace.trace_id}.json.md)`,
      `- [JSON事件账本](mvp_core/${result.trace.trace_id}.json)`,
      '- SQLite：`mvp_core.db`（含全部接入、问答、变更与关联回归轨迹）。', '',
      '## 异步关联回归', '',
      ...jobs.map(job => `- ${job.job_id}: ${job.status}; ${String(job.data)}`), '',
      '## 实际观测', '',
      ...result.trace.events.flatMap(event => event.type === 'card.render'
        ? [`### 问答轮 ${event.turn_index}: ${event.data.card.terminal_state}`, '', event.data.card.text, '']
        : event.type === 'mutation.apply' ? [`### 变更 ${event.data.mutation_index}: ${event.data.action}`, '', '```json', JSON.stringify(event.data, null, 2), '```', ''] : []),
    ].join('\n'), 'utf8');
    const summary = { report, database, trace: result.path, grade: result.code, jobs: jobs.length, eventCount, passed, offline, error: result.error };
    writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2));
    return summary;
  } finally { await runtime.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, online: { type: 'boolean', default: false } } });
  if (values.online && existsSync('.env')) process.loadEnvFile('.env');
  const output = values.out ?? resolve('traces', `closed-loop-${Date.now()}`);
  const result = await runClosedLoopDemo(output, { offline: !values.online });
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
}
