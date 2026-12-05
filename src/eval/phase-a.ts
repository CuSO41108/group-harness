import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Storage, sourceFiles } from '../core/storage.js';
import { ChatProvider, EmbeddingProvider, providerConfig } from '../core/providers.js';
import { createRuntime, type Runtime } from '../core/runtime.js';
import { judgeConfigFromEnv } from './graders/model-grader.js';
import { AuditedTransport } from './audited-transport.js';
import { runEval, createEvaluationRuntime, type EvalOptions } from './runner.js';
import { runClosedLoopDemo } from './closed-loop-demo.js';
export type PreparationFailure = { at: string; doc_id: string; message: string };
/** Re-enter the existing resumable adapter unchanged; never choose results by grades or answer content. */
export async function prepareWithRecovery<T>(start: () => Promise<T>, failedDocument: () => string | undefined, failures: PreparationFailure[], changed: () => void) {
  for (let attempt = 0; attempt < 45; attempt++) {
    try { return await start(); }
    catch (error) {
      const doc_id = failedDocument();
      failures.push({ at: new Date().toISOString(), doc_id: doc_id ?? 'unknown', message: String(error) }); changed();
      if (!doc_id || failures.filter(f => f.doc_id === doc_id).length >= 3) throw error;
    }
  }
  throw new Error('preparation recovery budget exhausted');
}

export async function runPhaseA(root = resolve('traces/milestone3')) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const env: NodeJS.ProcessEnv = { ...process.env, CHAT_CACHE_ENABLED: 'false', EMBEDDING_CACHE_ENABLED: 'true' };
  const chatConfig = providerConfig('CHAT', env), embeddingConfig = providerConfig('EMBEDDING', env), judgeConfig = judgeConfigFromEnv(env);
  const transport = new AuditedTransport(root, [chatConfig.apiKey, embeddingConfig.apiKey, judgeConfig.apiKey]);
  const cache = new Storage('mvp_core', resolve(root, 'embedding-cache.db'));
  const chat = new ChatProvider(chatConfig, undefined, false, transport.forService('CHAT', chatConfig.timeoutMs));
  const embedding = new EmbeddingProvider(embeddingConfig, cache, true, Number(env.EMBEDDING_DIMENSIONS ?? 1024), transport.forService('EMBEDDING', embeddingConfig.timeoutMs));
  const files = [...sourceFiles(resolve('data/workspaces/mvp_core')), 'data/workspaces/mvp_core/aliases.yaml', 'data/workspaces/mvp_core/workspace.json', 'data/eval/capability.jsonl', 'data/eval/regression.jsonl'];
  const hashes = Object.fromEntries(files.map(file => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]));
  const previousPath = resolve(root, 'phase-a-manifest.json');
  const previous = existsSync(previousPath) ? JSON.parse(readFileSync(previousPath, 'utf8')) as { started_at: string; hashes: typeof hashes; phases: Record<string, unknown>; preparation_failures?: PreparationFailure[] } : undefined;
  if (previous && JSON.stringify(previous.hashes) !== JSON.stringify(hashes)) throw new Error('cannot resume: frozen inputs changed');
  if (previous?.phases['v1-three-way']) throw new Error('completed phase evidence must be preserved; this resume entry only recovers preparation');
  if (previous && !existsSync(resolve(root, 'phase-a-manifest-initial-failure.json'))) copyFileSync(previousPath, resolve(root, 'phase-a-manifest-initial-failure.json'));
  const failedDocument = () => {
    const path = resolve(root, 'v1-three-way/prepared.db'); if (!existsSync(path)) return undefined;
    const store = new Storage('mvp_core', path);
    try { return store.db.prepare("SELECT doc_id FROM ingestions WHERE status='failed' ORDER BY rowid DESC LIMIT 1").get()?.doc_id as string | undefined; }
    finally { store.close(); }
  };
  const failures = previous?.preparation_failures ?? [];
  if (previous?.phases.fatal_error && !failures.length) failures.push({ at: previous.started_at, doc_id: failedDocument() ?? 'unknown', message: String((previous.phases.fatal_error as { message: string }).message) });
  const manifest = { started_at: previous?.started_at ?? new Date().toISOString(), code_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    models: { chat: chat.model, embedding: embedding.model, judge: judgeConfig.model }, chat_cache_enabled: false, embedding_cache_enabled: true,
    concurrency: 1, min_request_interval_ms: 1000, hashes, preparation_failures: failures, phases: {} as Record<string, unknown> };
  const persist = () => writeFileSync(resolve(root, 'phase-a-manifest.json'), transport.redact(JSON.stringify(manifest, null, 2)));
  let prepared: Runtime | undefined;
  try {
    const preparation = resolve(root, 'v1-three-way'); mkdirSync(preparation, { recursive: true });
    const preparedPath = resolve(preparation, 'prepared.db');
    if (existsSync(preparedPath) && !previous) throw new Error('unregistered preparation evidence already exists');
    transport.context = { phase: 'prepare_initial_kb' }; persist();
    console.log(JSON.stringify({ event: 'phase_start', phase: 'prepare_initial_kb' }));
    prepared = await prepareWithRecovery(() => {
      transport.context = { phase: 'prepare_initial_kb', preparation_attempt: failures.length + 1 };
      return createRuntime({ databasePath: preparedPath, traceRoot: preparation, chat, embedding, mode: 'eval', env });
    }, failedDocument, failures, () => { persist(); console.log(JSON.stringify({ event: 'preparation_retry', failure: failures.at(-1) })); });
    manifest.phases.preparation = { completed_at: new Date().toISOString(), database: preparedPath, units: prepared.store.units(['global', 'proj_feed_opt', 'proj_double12', 'proj_stealth', 'history_archive'], true).length }; persist();
    for (const [phase, systems, suite, k, judge] of [
      ['v1-three-way', ['baseline_llm', 'baseline_naive_rag', 'harness_v1'], 'all', 1, true],
      ['v1-regression-k3', ['harness_v1'], 'regression', 3, false],
    ] as const) {
      const output = resolve(root, phase); mkdirSync(resolve(output, 'databases'), { recursive: true });
      let database = '';
      const options: EvalOptions = { systems: [...systems], suite, k, offline: false, output,
        ...(judge ? { judge: judgeConfig, judgeFetcher: transport.forService('JUDGE', judgeConfig.timeoutMs) } : {}),
        onTrialStart: trial => {
          transport.context = { phase, system: trial.system, case_id: trial.case_id, trial: trial.trial };
          database = resolve(output, 'databases', `${trial.system}_${trial.case_id}_${trial.trial}.db`);
          console.log(JSON.stringify({ event: 'trial_start', phase, ...trial }));
        } };
      console.log(JSON.stringify({ event: 'phase_start', phase }));
      const summary = await runEval(options, ({ system }) => createEvaluationRuntime(system, { databasePath: database, traceRoot: output,
        ...(system.startsWith('harness_') ? { initialState: prepared!.store } : {}), chat, embedding, env, mode: k > 1 ? 'pass' : 'eval' }));
      manifest.phases[phase] = { completed_at: new Date().toISOString(), groups: summary.groups, errors: summary.results.filter(row => row.error).length }; persist();
      console.log(JSON.stringify({ event: 'phase_complete', phase, groups: summary.groups }));
    }
    const phase = 'v1-closed-loop', output = resolve(root, phase);
    mkdirSync(output, { recursive: true }); transport.context = { phase, system: 'harness_v1' };
    console.log(JSON.stringify({ event: 'phase_start', phase }));
    const runtime = await createRuntime({ databasePath: resolve(output, 'mvp_core.db'), traceRoot: output, initialState: prepared.store, chat, embedding, mode: 'eval', env });
    const closed = await runClosedLoopDemo(output, { offline: false, runtime });
    manifest.phases[phase] = { completed_at: new Date().toISOString(), passed: closed.passed, report: closed.report, grade: closed.grade }; persist();
    console.log(JSON.stringify({ event: 'phase_complete', phase, passed: closed.passed }));
    return manifest;
  } catch (error) {
    manifest.phases.fatal_error = { at: new Date().toISOString(), message: transport.redact(error) }; persist();
    throw new Error(transport.redact(error));
  } finally { await prepared?.close(); cache.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await runPhaseA();
