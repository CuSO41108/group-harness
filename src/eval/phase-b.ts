import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Storage, parseSource, sourceFiles } from '../core/storage.js';
import { ChatProvider, EmbeddingProvider, providerConfig } from '../core/providers.js';
import { createRuntime, type Runtime } from '../core/runtime.js';
import { DocumentMetadataSchema, EvalCaseSchema, KnowledgeUnitSchema, TraceSchema, type EvalCase, type Trace } from '../core/types.js';
import { buildJudgeMessages, gradeWithModel, judgeConfigFromEnv, type JudgeCatalogForTurn } from './graders/model-grader.js';
import { AuditedTransport } from './audited-transport.js';
import { runEval, type TrialResult } from './runner.js';
import { prepareWithRecovery, type PreparationFailure } from './phase-a.js';
import { runClosedLoopDemo } from './closed-loop-demo.js';

const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const write = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
export const systems = ['baseline_llm', 'baseline_naive_rag', 'harness_v1', 'harness_v2'] as const;
export const frozenHashes = () => {
  const workspace = resolve('data/workspaces/mvp_core');
  const paths = [...sourceFiles(workspace), ...readdirSync(workspace, { withFileTypes: true }).filter(file => file.isFile()).map(file => resolve(workspace, file.name)),
    ...['data/eval/capability.jsonl', 'data/eval/regression.jsonl', 'docs/eval/rubric.md', 'src/eval/graders/code-grader.ts'].map(file => resolve(file))];
  return Object.fromEntries(paths.map(file => [relative(process.cwd(), file).replaceAll('\\', '/'), createHash('sha256').update(readFileSync(file)).digest('hex')]));
};

export function sealedCatalog(path: string): JudgeCatalogForTurn {
  const catalogs = read(path) as Record<string, { documents: unknown[]; knowledge_units: unknown[] }>;
  return turn => {
    const snapshot = catalogs[String(turn)];
    if (!snapshot) return undefined;
    return {
      getDocument: (id, version) => snapshot.documents.map(row => DocumentMetadataSchema.parse(row))
        .filter(doc => doc.doc_id === id && (version === undefined || doc.doc_version === version))
        .sort((a, b) => b.doc_version - a.doc_version)[0],
      getUnit: id => snapshot.knowledge_units.map(row => KnowledgeUnitSchema.parse(row)).find(unit => unit.unit_id === id),
    };
  };
}

type SealedTrial = { row: TrialResult; sample: EvalCase; trace: Trace; catalog: JudgeCatalogForTurn };

function loadSealedTrials(root: string, select: (row: TrialResult) => boolean = () => true): SealedTrial[] {
  const cases = ['capability', 'regression'].flatMap(suite => readFileSync(resolve('data/eval', suite + '.jsonl'), 'utf8')
    .trim().split(/\r?\n/).map(line => EvalCaseSchema.parse(JSON.parse(line))));
  const previous = read(resolve(root, 'v1-three-way/summary.json')) as Awaited<ReturnType<typeof runEval>>;
  if (previous.mode !== 'online_independent_sampling' || previous.chat_cache_enabled !== false || !previous.judge_enabled ||
      cases.length !== 34 || previous.results.length !== 102) throw new Error('Incomplete Phase A online evidence');
  return systems.slice(0, 3).flatMap(system => cases.flatMap(sample => {
    const row = previous.results.find(result => result.system === system && result.case_id === sample.case_id && result.trial === 1);
    if (!row?.trace_path) throw new Error('Missing sealed trace for ' + system + ' ' + sample.case_id);
    if (!select(row)) return [];
    const tracePath = resolve(root, 'v1-three-way', 'mvp_core', row.trace_path.split(/[\\/]/).at(-1)!);
    const trace = TraceSchema.parse(read(tracePath));
    if (trace.system_id !== system || trace.workspace_id !== sample.workspace_id) throw new Error('Sealed trace identity mismatch');
    const catalog = sealedCatalog(tracePath + '.catalogs.json');
    buildJudgeMessages(sample, trace, catalog);
    return [{ row, sample, trace, catalog }];
  }));
}

async function rejudgeTrial({ row, sample, trace, catalog }: SealedTrial, output: string,
  judge: ReturnType<typeof judgeConfigFromEnv>, transport: AuditedTransport) {
  transport.context = { phase: 'rejudged-v1', system: row.system, case_id: row.case_id, trial: 1 };
  const { model_grade: _originalGrade, judge_error: _originalError, ...result } = row;
  const calibrated: TrialResult = result;
  const judgeFetch = transport.forService('JUDGE', judge.timeoutMs);
  let attempt = 0;
  try {
    calibrated.model_grade = await gradeWithModel(sample, trace, judge, async (url, init) => {
      const prefix = resolve(output, `${row.system}_${row.case_id}_${++attempt}`);
      writeFileSync(prefix + '_request.json', String(init?.body), { flag: 'wx' });
      const response = await judgeFetch(url, init);
      writeFileSync(prefix + '_response.json', await response.clone().text(), { flag: 'wx' });
      return response;
    }, catalog);
  } catch (error) { calibrated.judge_error = transport.redact(error); }
  appendFileSync(resolve(output, 'progress.jsonl'), JSON.stringify(calibrated) + '\n');
  console.log(JSON.stringify(transport.context));
  return calibrated;
}

export async function recoverUnsentRejudges(root = resolve('traces/milestone3')) {
  const output = resolve(root, 'v2-three-way/rejudged-v1');
  const summary = resolve(output, 'summary.json');
  const preRecovery = resolve(output, 'pre-recovery-summary.json');
  const manifestPath = resolve(root, 'phase-b-manifest.json');
  const manifest = read(manifestPath) as { hashes: Record<string, string>; phases: Record<string, unknown> };
  if (manifest.phases.fatal_error || !manifest.phases['rejudged-v1'] ||
      JSON.stringify(frozenHashes()) !== JSON.stringify(manifest.hashes) || existsSync(preRecovery))
    throw new Error('Invalid manifest for recovery of unsent rejudges');
  const { results } = read(summary) as { results: TrialResult[] };
  const auditRoot = resolve(root, 'phase-b-audit');
  const sent = new Set(readFileSync(resolve(auditRoot, 'api-attempts.jsonl'), 'utf8').trim().split(/\r?\n/).flatMap(line => {
    const item = JSON.parse(line) as { kind: string; context: { phase: string; system?: string; case_id?: string } };
    return item.kind === 'request' && item.context.phase === 'rejudged-v1' ? [item.context.system + ':' + item.context.case_id] : [];
  }));
  const sealed = loadSealedTrials(root);
  if (results.length !== sealed.length) throw new Error('Missing original rejudge results');
  const unsent = results.flatMap((row, index) => {
    const input = sealed[index]!;
    if (input.row.system !== row.system || input.row.case_id !== row.case_id) throw new Error('Rejudge result identity mismatch');
    if (sent.has(row.system + ':' + row.case_id) || existsSync(resolve(output, `${row.system}_${row.case_id}_1_request.json`))) return [];
    if (row.model_grade || !row.judge_error?.includes('"content"') || !row.judge_error.includes('expected string'))
      throw new Error('Unsent rejudge does not match the local metadata parser failure');
    return [{ index, input }];
  });
  if (!unsent.length) throw new Error('No unsent rejudges to recover');
  process.loadEnvFile('.env');
  const judge = judgeConfigFromEnv();
  if (judge.model !== 'qwen4-max') throw new Error('Rejudge model mismatch');
  writeFileSync(preRecovery, readFileSync(summary), { flag: 'wx' });
  const transport = new AuditedTransport(auditRoot, [judge.apiKey]);
  for (const { index, input } of unsent) results[index] = await rejudgeTrial(input, output, judge, transport);
  write(summary, { calibrated: true, results });
  manifest.phases.rejudged_v1_recovery = { pre_dispatch_failures: unsent.length, sent: unsent.length,
    graded: results.filter(row => row.model_grade).length, code_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() };
  write(manifestPath, manifest);
}

export const phaseVersions = {
  b: { phasePrefix: 'phase-b', version: 'v2' },
  b2: { phasePrefix: 'phase-b2', version: 'v2.1' },
  b3: { phasePrefix: 'phase-b3', version: 'v2.2' },
} as const;
export type PhaseRevision = keyof typeof phaseVersions;

export function protectedEvidenceHashes(root: string) {
  const walk = (path: string): string[] => readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const child = resolve(path, entry.name);
    return entry.isDirectory() ? walk(child) : entry.isFile() ? [child] : [];
  });
  const files = readdirSync(root, { withFileTypes: true })
    .filter(entry => /^(?:v1-|phase-a-|v2(?:\.1)?-|phase-b(?:2)?-)/u.test(entry.name))
    .flatMap(entry => entry.isDirectory() ? walk(resolve(root, entry.name)) : entry.isFile() ? [resolve(root, entry.name)] : []);
  return Object.fromEntries(files.sort().map(file => [relative(root, file).replaceAll('\\', '/'),
    createHash('sha256').update(readFileSync(file)).digest('hex')]));
}

export async function runPhaseB(root = resolve('traces/milestone3'), revision: PhaseRevision = 'b') {
  const { phasePrefix, version } = phaseVersions[revision];
  const path = resolve(root, phasePrefix + '-manifest.json');
  const runRoot = resolve(root, phasePrefix + '-audit');
  const output = resolve(root, version + '-three-way');
  const rejudged = resolve(output, revision === 'b2' ? 'rejudge-recovery' : 'rejudged-v1');
  const cachePath = resolve(root, 'embedding-cache.db');
  if ([path, runRoot, output, resolve(root, version + '-regression-k3'), resolve(root, version + '-closed-loop')].some(existsSync))
    throw new Error('Phase B evidence already exists');
  if (!existsSync(cachePath)) throw new Error('Phase A embedding cache is missing');
  const hashes = frozenHashes();
  const prior = read(resolve(root, 'phase-a-manifest.json')) as { hashes: Record<string, string> };
  for (const [file, hash] of Object.entries(prior.hashes)) {
    if (hashes[relative(process.cwd(), resolve(file)).replaceAll('\\', '/')] !== hash) throw new Error('Frozen input differs from Phase A: ' + file);
  }
  const sealed = revision === 'b3' ? [] : revision === 'b2' ? loadSealedTrials(root, row => {
    return row.system === 'baseline_naive_rag' && row.case_id === 'REG-12';
  }) : loadSealedTrials(root);
  if (revision === 'b2') {
    const priorB = read(resolve(root, 'phase-b-manifest.json')) as { hashes: typeof hashes };
    const existing = read(resolve(root, 'v2-three-way/rejudged-v1/summary.json')) as { calibrated: boolean; results: TrialResult[] };
    const missing = existing.results.filter(row => !row.model_grade);
    if (JSON.stringify(hashes) !== JSON.stringify(priorB.hashes) || !existing.calibrated || existing.results.length !== 102 ||
        missing.length !== 1 || missing[0]?.system !== sealed[0]?.row.system || missing[0]?.case_id !== sealed[0]?.row.case_id ||
        !missing[0]?.judge_error?.includes('TimeoutError')) throw new Error('Unexpected sealed Phase B coverage or frozen inputs');
  }
  if (revision === 'b3') {
    const previous = read(resolve(root, 'phase-b2-manifest.json')) as { hashes: typeof hashes };
    if (JSON.stringify(hashes) !== JSON.stringify(previous.hashes)) throw new Error('Frozen inputs differ from Phase B.2');
  }
  process.loadEnvFile('.env');
  const env: NodeJS.ProcessEnv = { ...process.env, CHAT_CACHE_ENABLED: 'false', EMBEDDING_CACHE_ENABLED: 'true' };
  if (revision !== 'b') env.JUDGE_TIMEOUT_MS = '120000';
  const chatConfig = providerConfig('CHAT', env), embeddingConfig = providerConfig('EMBEDDING', env), judge = judgeConfigFromEnv(env);
  if (chatConfig.model !== 'deepseek-flash' || embeddingConfig.model !== 'text-embedding-v4' || judge.model !== 'qwen4-max') throw new Error('Phase B model mismatch');
  const transport = new AuditedTransport(runRoot, [chatConfig.apiKey, embeddingConfig.apiKey, judge.apiKey]);
  const cache = new Storage('mvp_core', cachePath);
  const chat = new ChatProvider(chatConfig, undefined, false, transport.forService('CHAT', chatConfig.timeoutMs));
  const embedding = new EmbeddingProvider(embeddingConfig, cache, true, Number(env.EMBEDDING_DIMENSIONS ?? 1024), transport.forService('EMBEDDING', embeddingConfig.timeoutMs));
  const judgeFetch = transport.forService('JUDGE', judge.timeoutMs);
  const failures: PreparationFailure[] = [];
  const manifest = { started_at: new Date().toISOString(), code_commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    models: { chat: chat.model, embedding: embedding.model, judge: judge.model }, chat_cache_enabled: false, embedding_cache_enabled: true,
    concurrency: 1, min_request_interval_ms: 1000, judge_timeout_ms: judge.timeoutMs, hashes,
    ...(revision === 'b3' ? { protected_evidence_hashes: protectedEvidenceHashes(root) } : {}),
    preparation_failures: failures, phases: {} as Record<string, unknown> };
  const persist = () => writeFileSync(path, transport.redact(JSON.stringify(manifest, null, 2)));
  let prepared: Runtime | undefined;
  const create = (databasePath: string, traceRoot: string, initialState?: Storage, mode: 'eval' | 'pass' = 'eval') =>
    createRuntime({ databasePath, traceRoot, ...(initialState ? { initialState } : {}), chat, embedding, mode, env, system: 'harness_v2' });
  try {
    mkdirSync(output, { recursive: true });
    const database = resolve(output, 'prepared.db');
    persist();
    prepared = await prepareWithRecovery(() => {
      transport.context = { phase: 'prepare_initial_kb', preparation_attempt: failures.length + 1 };
      return create(database, output);
    }, () => {
      if (!existsSync(database)) return undefined;
      const store = new Storage('mvp_core', database);
      try { return store.db.prepare("SELECT doc_id FROM ingestions WHERE status='failed' ORDER BY rowid DESC LIMIT 1").get()?.doc_id as string | undefined; }
      finally { store.close(); }
    }, failures, persist);
    const store = prepared.store;
    const ingestions = store.db.prepare('SELECT doc_id,status FROM ingestions ORDER BY doc_id').all();
    const units = store.units(store.projects().map(project => project.project_id), true);
    const archiveDocs = sourceFiles(resolve('data/workspaces/mvp_core')).map(parseSource).filter(doc => doc.channel === 'history_archive');
    const history = archiveDocs.map(doc => ({ doc_id: doc.doc_id, units: units.filter(unit => unit.status === 'deprecated' && unit.source_refs.some(ref => ref.doc_id === doc.doc_id)).map(unit => unit.unit_id) }));
    const linkedPending = units.filter(unit => unit.status === 'pending_confirmation').map(unit => ({ unit_id: unit.unit_id, scope: unit.scope, topic_key: unit.topic_key,
      targets: unit.relations.filter(edge => edge.type === 'CONFLICTS_WITH' && units.some(peer => peer.unit_id === edge.target_unit_id &&
        peer.scope === unit.scope && peer.topic_key === unit.topic_key && peer.status === 'effective' &&
        peer.relations.some(reverse => reverse.type === 'CONFLICTS_WITH' && reverse.target_unit_id === unit.unit_id))).map(edge => edge.target_unit_id) }));
    manifest.phases.preparation = { ingestions, units: units.length, history, linked_pending: linkedPending };
    persist();
    if (ingestions.length !== 15 || ingestions.some(row => row.status !== 'complete') || history.length !== 2 || history.some(doc => !doc.units.length) ||
        !linkedPending.some(row => row.scope === 'proj_double12' && row.topic_key === 'review_sla' && row.targets.length))
      throw new Error('Initial knowledge base failed Phase B evidence checks');
    if (revision === 'b3') {
      const invalid = units.flatMap(unit => unit.relations.filter(edge => edge.type === 'OVERRIDES' &&
        (unit.scope === 'global' || unit.scope === 'history_archive' || store.getUnit(edge.target_unit_id)?.scope !== 'global')));
      const frequencyIds = ['ku_feed_freq_minutes_v1', 'ku_feed_freq_prd_v1'];
      const conflicts = frequencyIds.every((id, index) => store.getUnit(id)?.relations
        .some(edge => edge.type === 'CONFLICTS_WITH' && edge.target_unit_id === frequencyIds[1 - index]));
      manifest.phases.relation_validation = { invalid_overrides: invalid, frequency_ids: frequencyIds, bidirectional_conflict: conflicts };
      persist();
      if (invalid.length || !conflicts) throw new Error('Initial knowledge base failed Phase B.3 relation validation');
    }
    for (const [phase, suite, k] of [[version + '-three-way', 'all', 1], [version + '-regression-k3', 'regression', 3]] as const) {
      const directory = resolve(root, phase);
      mkdirSync(resolve(directory, 'databases'), { recursive: true });
      const summary = await runEval({ systems: ['harness_v2'], suite, k, offline: false, output: directory,
        ...(k === 1 ? { judge, judgeFetcher: judgeFetch } : {}),
        onTrialStart: trial => {
          transport.context = { phase, ...trial };
          console.log(JSON.stringify({ phase, ...trial }));
        },
      }, trial => create(resolve(directory, 'databases', `${trial.case_id}_${trial.trial}.db`), directory, store, k > 1 ? 'pass' : 'eval'));
      manifest.phases[phase] = { groups: summary.groups, completed_at: new Date().toISOString() };
      persist();
    }
    const closedDir = resolve(root, version + '-closed-loop');
    mkdirSync(closedDir, { recursive: true });
    transport.context = { phase: version + '-closed-loop', system: 'harness_v2' };
    const closed = await runClosedLoopDemo(closedDir, { offline: false, runtime: await create(resolve(closedDir, 'mvp_core.db'), closedDir, store) });
    manifest.phases[version + '-closed-loop'] = closed;
    persist();
    if (revision !== 'b3') {
      mkdirSync(rejudged, { recursive: true });
      const results: TrialResult[] = [];
      for (const input of sealed) results.push(await rejudgeTrial(input, rejudged, judge, transport));
      write(resolve(rejudged, 'summary.json'), { calibrated: true, results });
      manifest.phases[revision === 'b2' ? 'rejudge-recovery' : 'rejudged-v1'] = { attempts: results.length, graded: results.filter(row => row.model_grade).length };
    } else if (JSON.stringify(protectedEvidenceHashes(root)) !== JSON.stringify(manifest.protected_evidence_hashes)) {
      throw new Error('Protected historical evidence changed during Phase B.3');
    }
    if (JSON.stringify(frozenHashes()) !== JSON.stringify(hashes)) throw new Error('Frozen inputs changed during Phase B');
    persist();
  } catch (error) {
    manifest.phases.fatal_error = transport.redact(error);
    persist();
    throw new Error(transport.redact(error));
  } finally {
    await prepared?.close();
    cache.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.includes('--recover-unsent-rejudges')) await recoverUnsentRejudges();
  else if (process.argv.includes('--iteration-3')) await runPhaseB(undefined, 'b3');
  else if (process.argv.includes('--iteration-2')) await runPhaseB(undefined, 'b2');
  else await runPhaseB();
}
