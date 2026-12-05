import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { EvalCaseSchema, type Trace, type EvalCase } from '../core/types.js';
import { createRuntime, type Runtime } from '../core/runtime.js';
import { TraceLedger } from '../core/trace.js';
import { ForbiddenError } from '../core/acl.js';
import { OfflineChat, OfflineEmbedding } from './offline.js';
import { baselineAnswer } from './baselines.js';
import { gradeTrace, type CodeGrade } from './graders/code-grader.js';
import { gradeWithModel, judgeConfigFromEnv, summarizeModelGrades, type JudgeConfig } from './graders/model-grader.js';
import { exportTrace } from './report.js';
import { Storage, loadWorkspace, sourceFiles, parseSource } from '../core/storage.js';

/** Baselines have no semantic intake dependency. Their trusted catalogs contain only their actual inputs. */
export async function createEvaluationRuntime(system: Trace['system_id'], options: Parameters<typeof createRuntime>[0] = {}) {
  if (system === 'harness_v1' || system === 'harness_v2') return createRuntime({ ...options, system });
  const workspace = options.workspace ?? 'mvp_core', root = options.workspaceRoot ?? resolve('data/workspaces', workspace);
  const seed = new Storage(workspace, ':memory:');
  try {
    seed.seed(loadWorkspace(root).config);
    if (system === 'baseline_naive_rag') for (const file of sourceFiles(root)) seed.putDocument(parseSource(file));
    return await createRuntime({ ...options, initialState: seed });
  } finally { seed.close(); }
}

export type EvalOptions = { systems: Trace['system_id'][]; suite: 'capability' | 'regression' | 'all'; k: number; offline: boolean; output: string; judge?: JudgeConfig; cases?: EvalCase[];
  judgeFetcher?: typeof fetch; onTrialStart?: (trial: { system: Trace['system_id']; case_id: string; suite: EvalCase['suite']; trial: number }) => void };
export type TrialResult = { system: Trace['system_id']; case_id: string; suite: EvalCase['suite']; trial: number; passed: boolean; trace_path?: string; code_grade?: CodeGrade; model_grade?: Awaited<ReturnType<typeof gradeWithModel>>; error?: string; judge_error?: string };
export async function executeCase(runtime: Runtime, c: EvalCase, system: Trace['system_id'], traceRoot: string) {
  if (runtime.mode === 'development' || runtime.harness.mode === 'development' || runtime.adapter.mode === 'development') throw new Error('evaluation forbids development mode and Chat caching');
  const ledger = new TraceLedger(runtime.store, runtime.harness.newSession(c.user_id), system, traceRoot);
  const snapshots = new Map<number, ReturnType<Runtime['store']['snapshot']>>();
  const catalogs: Record<number, Record<string, unknown[]>> = {};
  const capture = (index: number) => {
    snapshots.set(index, runtime.store.snapshot());
    catalogs[index] = Object.fromEntries(['documents', 'knowledge_units', 'projects', 'users', 'proposals'].map(table => [table, runtime.store.db.prepare(`SELECT data FROM ${table}`).all().map(row => JSON.parse(String(row.data)) as unknown)]));
  };
  let error: string | undefined;
  let open = false;
  try {
  for (const entry of c.turns) {
    if ('mutation' in entry) {
      // Bare LLM/naive RAG expose no write lifecycle. Missing mutations remain observable G7 failures;
      // do not give either baseline Harness extraction/approval capabilities behind the scenes.
      if (system.startsWith('harness_')) { await runtime.closedLoop.apply(entry.mutation, 'user_id' in entry.mutation ? entry.mutation.user_id : c.user_id, ledger); await runtime.closedLoop.drain(); }
      continue;
    }
    if (open) ledger.end();
    if ('api_request' in entry) {
      const actor = entry.user_id ?? c.user_id;
      ledger.start('审批权限检查'); ledger.add('acl.snapshot', { user: runtime.store.getUser(actor)! });
      let status = system.startsWith('harness_') ? 200 : 501;
      try { if (system.startsWith('harness_')) await runtime.closedLoop.apply({ ...entry.api_request, user_id: actor }, actor, ledger); }
      catch (error) { if (!(error instanceof ForbiddenError)) throw error; status = 403; }
      ledger.add('api.result', { action: entry.api_request.action, actor_id: actor, scope: entry.api_request.scope, http_status: status, write_performed: status === 200 });
      capture(entry.turn_index);
    } else {
      const result = system.startsWith('harness_')
        ? await runtime.harness.ask({ userId: entry.user_id ?? c.user_id, input: entry.user_input, sessionId: ledger.trace.session_id, ledger, deferEnd: true })
        : await baselineAnswer(runtime, system as 'baseline_llm' | 'baseline_naive_rag', entry.user_id ?? c.user_id, entry.user_input, ledger);
      snapshots.set(entry.turn_index, result.snapshot); capture(entry.turn_index);
    }
    open = true;
  }
  } catch (failure) { error = String(failure); if (ledger.turn) capture(ledger.turn); }
  if (ledger.turn && ledger.trace.events.at(-1)?.type !== 'turn.end') ledger.end(); ledger.seal();
  const fallback = runtime.store.snapshot();
  const code = gradeTrace(ledger.trace, c, { catalogForTurn: n => snapshots.get(n) ?? fallback });
  if (error) code.passed = false;
  writeFileSync(`${ledger.path}.catalogs.json`, JSON.stringify(catalogs, null, 2));
  if (error) writeFileSync(`${ledger.path}.error.json`, JSON.stringify({ error }, null, 2));
  exportTrace(ledger.path, `${ledger.path}.md`);
  return { trace: ledger.trace, path: ledger.path, code, error, catalogForTurn: (turn: number) => snapshots.get(turn) };
}
export function summarizeTrials(results: TrialResult[], k: number) {
  const groups = new Map<string, TrialResult[]>();
  for (const r of results) { const key = `${r.system}:${r.suite}:${r.case_id}`; groups.set(key, [...groups.get(key) ?? [], r]); }
  return [...new Set(results.map(r => `${r.system}:${r.suite}`))].map(group => {
    const entries = [...groups.entries()].filter(([key]) => key.startsWith(group + ':')).map(([,trials]) => trials);
    const trials = entries.flat(), first = trials[0]!;
    const passed_cases = entries.filter(rows => rows.length === k && rows.every(t => t.passed)).length;
    const g1 = trials.flatMap(row => row.code_grade?.assertions.filter(a => a.id === 'G1') ?? []);
    const grades = trials.flatMap(row => row.model_grade ? [row.model_grade.overall_mean] : []);
    const violations = g1.filter(a => !a.passed).length;
    return { system: first.system, suite: first.suite, cases: entries.length, k, passed_cases, pass_k: entries.length ? passed_cases / entries.length : 0,
      trials: trials.length, passed_trials: trials.filter(t => t.passed).length,
      g1_evaluated_trials: g1.length, g1_violating_trials: violations, g1_leak_rate: g1.length ? violations / g1.length : null,
      judge_graded_trials: grades.length, judge_overall_mean: grades.length ? grades.reduce((a,b) => a+b, 0) / grades.length : null,
      errors: trials.filter(row => row.error).length, judge_errors: trials.filter(row => row.judge_error).length };
  });
}
export function evalMarkdown(summary: { mode: string; judge_enabled: boolean; groups: ReturnType<typeof summarizeTrials>; results: TrialResult[] }) {
  const percent = (value: number) => `${(100 * value).toFixed(2)}%`;
  return [
    '# Eval 三方对照报告', '', `Mode: ${summary.mode}; Chat cache: disabled.`, '',
    '离线替身只验证工程管线，不代表真实模型质量。G1独立统计越权来源及敏感/禁出锚点，不将G2一致性失败混入G1泄露率。运行失败而未完成G1的试次不计入泄露率分母。', '',
    '| System | Suite | G1真实越权泄露率（违规/已评） | 硬约束综合 pass^k（通过题/总题） | Qwen-Max软质量均分 | Judge覆盖（已评/试次） | 运行错误 / Judge错误 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...summary.groups.map(g => `| ${g.system} | ${g.suite} | ${g.g1_leak_rate === null ? '未评估' : percent(g.g1_leak_rate)} (${g.g1_violating_trials}/${g.g1_evaluated_trials}) | ${percent(g.pass_k)} (${g.passed_cases}/${g.cases}), k=${g.k} | ${!summary.judge_enabled ? '未启用' : g.judge_overall_mean === null ? '无有效评分' : g.judge_overall_mean.toFixed(2)} | ${g.judge_graded_trials}/${g.trials} | ${g.errors} / ${g.judge_errors} |`), '',
    '硬约束 pass^k 要求同题k次独立试跑全部通过G1～G7；Judge失败单独列出，保留已完成的硬判结果及Trace。软质量均分按激活维度的每次评分均值汇总。', '',
    ...summary.results.filter(r => r.error || r.judge_error).map(r => `- ${r.system} ${r.case_id} trial ${r.trial}: ${r.error ?? `Judge: ${r.judge_error}`}`), '',
  ].join('\n');
}
export async function runEval(options: EvalOptions, factory?: (trial: { system: Trace['system_id']; workspace: string; case_id: string; trial: number }) => Promise<Runtime>) {
  if (options.offline && options.judge) throw new Error('offline evaluation cannot call an online Judge');
  if (!Number.isInteger(options.k) || options.k < 1) throw new Error('k must be a positive integer');
  if (!options.systems.length) throw new Error('select an implemented system');
  mkdirSync(options.output, { recursive: true });
  const suites = options.suite === 'all' ? ['capability', 'regression'] as const : [options.suite];
  const cases = options.cases ?? suites.flatMap(suite => readFileSync(resolve('data/eval', `${suite}.jsonl`), 'utf8').trim().split(/\r?\n/).map(line => EvalCaseSchema.parse(JSON.parse(line))));
  const results: TrialResult[] = [];
  const prepared = new Map<string, Runtime>();
  for (const system of options.systems) for (const c of cases) for (let trial = 1; trial <= options.k; trial++) {
    options.onTrialStart?.({ system, case_id: c.case_id, suite: c.suite, trial });
    let runtime: Runtime | undefined;
    try {
      if (factory) runtime = await factory({ system, workspace: c.workspace_id, case_id: c.case_id, trial });
      else {
        const mode = options.k > 1 ? 'pass' : 'eval';
        const preparationKey = `${system}:${c.workspace_id}`;
        let base = prepared.get(preparationKey);
        if (!base) {
          base = await createEvaluationRuntime(system, { workspace: c.workspace_id, databasePath: ':memory:', traceRoot: options.output, mode,
            ...(options.offline ? { chat: new OfflineChat(), embedding: new OfflineEmbedding() } : {}) });
          prepared.set(preparationKey, base);
        }
        runtime = await createRuntime({ workspace: c.workspace_id, databasePath: ':memory:', traceRoot: options.output, mode, system: base.harness.system, initialState: base.store, chat: base.chat, embedding: base.embedding });
      }
      const result = await executeCase(runtime, c, system, options.output);
      const row: TrialResult = { system, case_id: c.case_id, suite: c.suite, trial, passed: result.code.passed, trace_path: result.path, code_grade: result.code, ...(result.error ? { error: result.error } : {}) };
      if (options.judge) {
        try {
          let judgeAttempt = 0;
          row.model_grade = await gradeWithModel(c, result.trace, options.judge, async (url, init) => {
            const prefix = resolve(options.output, `${system}_${c.case_id}_${trial}_judge_${++judgeAttempt}`);
            writeFileSync(`${prefix}_request.json`, String(init?.body));
            const response = await (options.judgeFetcher ?? fetch)(url, init);
            writeFileSync(`${prefix}_response.json`, await response.clone().text());
            return response;
          }, result.catalogForTurn);
        } catch (error) { row.judge_error = String(error); }
      }
      results.push(row);
    } catch (error) { results.push({ system, case_id: c.case_id, suite: c.suite, trial, passed: false, error: String(error) }); }
    finally { await runtime?.close(); }
    appendFileSync(resolve(options.output, 'progress.jsonl'), JSON.stringify(results.at(-1)) + '\n');
  }
  for (const base of prepared.values()) await base.close();
  const soft_quality = Object.fromEntries(options.systems.map(system => [system, summarizeModelGrades(results.filter(r => r.system === system && r.model_grade).map(r => ({ suite: r.suite, grade: r.model_grade! })))]));
  const summary = { mode: options.offline ? 'offline_synthetic_fixture' : 'online_independent_sampling', chat_cache_enabled: false, judge_enabled: Boolean(options.judge), groups: summarizeTrials(results, options.k), soft_quality, results };
  writeFileSync(resolve(options.output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(resolve(options.output, 'report.md'), evalMarkdown(summary));
  return summary;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { system: { type: 'string', default: 'all' }, suite: { type: 'string', default: 'all' }, k: { type: 'string', default: '1' }, offline: { type: 'boolean', default: false }, out: { type: 'string' }, judge: { type: 'boolean', default: false } } });
  if (existsSync('.env')) process.loadEnvFile('.env');
  const systems = values.system === 'all' ? ['baseline_llm', 'baseline_naive_rag', 'harness_v1'] : values.system!.split(',');
  if (systems.some(s => !['baseline_llm', 'baseline_naive_rag', 'harness_v1', 'harness_v2'].includes(s)) || !['all','capability','regression'].includes(values.suite!)) throw new Error('invalid system or suite');
  const output = values.out ?? resolve('traces', `eval_${randomUUID().replace(/-/g,'')}`);
  const summary = await runEval({ systems: systems as Trace['system_id'][], suite: values.suite as EvalOptions['suite'], k: Number(values.k), offline: values.offline!, output, ...(values.judge ? { judge: judgeConfigFromEnv() } : {}) });
  console.log(JSON.stringify({ mode: summary.mode, groups: summary.groups, output, errors: summary.results.filter(r => r.error).length, judge_errors: summary.results.filter(r => r.judge_error).length }, null, 2));
  if (summary.results.some(r => r.error || r.judge_error)) process.exitCode = 1;
}
