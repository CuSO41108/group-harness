import { resolve } from 'node:path';
import { Storage, loadWorkspace, parseSource, sourceFiles } from './storage.js';
import { ChatProvider, EmbeddingProvider, providerConfig, type ChatModel, type EmbeddingModel, type RunMode } from './providers.js';
import { Retrieval } from './retrieval.js';
import { SourceAdapter } from './ingestion.js';
import { Harness } from './harness.js';
import { ClosedLoop } from './closed-loop.js';
import { WorkspaceIdSchema } from './types.js';
export async function createRuntime(options: { workspace?: string; workspaceRoot?: string; databasePath?: string; traceRoot?: string; mode?: RunMode; chat?: ChatModel; embedding?: EmbeddingModel; env?: NodeJS.ProcessEnv; initialState?: Storage; system?: 'harness_v1' | 'harness_v2' } = {}) {
  const workspace = WorkspaceIdSchema.parse(options.workspace ?? 'mvp_core'), root = options.workspaceRoot ?? resolve('data/workspaces', workspace);
  const { config, aliases } = loadWorkspace(root), store = new Storage(workspace, options.databasePath);
  if (config.workspace_id !== workspace) { store.close(); throw new Error('workspace mismatch'); }
  try {
    if (options.initialState) options.initialState.copyInto(store); else store.seed(config);
    const env = options.env ?? process.env, mode = options.mode ?? 'eval';
    const chat = options.chat ?? new ChatProvider(providerConfig('CHAT', env), store, env.CHAT_CACHE_ENABLED === 'true');
    const embedding = options.embedding ?? new EmbeddingProvider(providerConfig('EMBEDDING', env), store, env.EMBEDDING_CACHE_ENABLED !== 'false', Number(env.EMBEDDING_DIMENSIONS ?? 1024));
    const retrieval = new Retrieval(store, aliases, embedding), adapter = new SourceAdapter(store, retrieval, chat, config, options.traceRoot, mode, options.system);
    if (!options.initialState) {
      const documents = sourceFiles(root).map(parseSource).sort((a,b) => Number(b.scope === 'global')-Number(a.scope === 'global') || Number(a.channel === 'im_chat')-Number(b.channel === 'im_chat') || a.published_at.localeCompare(b.published_at));
      for (const doc of documents) if (!store.ingested(doc.doc_id, doc.doc_version)) await adapter.ingest(doc);
    }
    const harness = new Harness(store, retrieval, chat, options.traceRoot, mode, options.system), closedLoop = new ClosedLoop(store, adapter);
    closedLoop.onRegression = async change => {
      const owner = store.getProject(change.scope)!.owner_id;
      const topic = retrieval.aliases.concepts.find(c => c.topic_key === change.topic_key)?.canonical_name ?? change.title;
      const result = await harness.ask({ userId: owner, sessionId: harness.newSession(owner), input: `${store.getProject(change.scope)!.project_name} ${topic} ${change.claim_text}` });
      result.ledger.seal();
      if (result.card.terminal_state !== 'ANSWER_DIRECT' || !result.card.citations.some(ref => ref.unit_id === change.unit_id)) throw new Error('associated regression did not cite updated effective unit');
      return { topic_key: change.topic_key, trace_id: result.ledger.trace.trace_id, passed: true };
    };
    return { store, chat, embedding, retrieval, adapter, harness, closedLoop, mode, close: async () => { await closedLoop.drain(); store.close(); } };
  } catch (error) { store.close(); throw error; }
}
export type Runtime = Awaited<ReturnType<typeof createRuntime>>;
