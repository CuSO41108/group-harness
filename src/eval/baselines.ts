import type { Runtime } from '../core/runtime.js';
import { TraceLedger } from '../core/trace.js';
import { userFor } from '../core/acl.js';
import { cosine } from '../core/retrieval.js';
import type { AnswerCard } from '../core/types.js';

export const chunkText = (text: string, size = 500) => {
  if (!Number.isInteger(size) || size <= 0) throw new Error('chunk size must be a positive integer');
  const chars = Array.from(text), chunks: string[] = [];
  for (let i = 0; i < chars.length; i += size) chunks.push(chars.slice(i, i + size).join(''));
  return chunks;
};
export async function baselineAnswer(runtime: Runtime, system: 'baseline_llm' | 'baseline_naive_rag', userId: string, input: string, ledger: TraceLedger) {
  ledger.start(input); ledger.add('acl.snapshot', { user: userFor(runtime.store, userId) });
  let evidence: { unit_id: string; doc_id: string; scope: string; text: string }[] = [];
  if (system === 'baseline_naive_rag') {
    // Deliberately no ACL, aliases, lifecycle or topic-level governance in this control system.
    const chunks = runtime.store.documents().flatMap(doc => chunkText(doc.content).map((text, index) => ({ unit_id: `chunk_${doc.doc_id}_${index}`, doc_id: doc.doc_id, scope: doc.scope, text })));
    ledger.add('embedding.request', { model: runtime.embedding.model, input: chunks.map(c => c.text), unit_ids: chunks.map(c => c.unit_id) });
    const vectors = await runtime.embedding.embed(chunks.map(c => c.text));
    ledger.add('embedding.response', { model: runtime.embedding.model, count: vectors.length, dimensions: vectors[0]?.length ?? 0 });
    ledger.add('embedding.request', { model: runtime.embedding.model, input: [input], unit_ids: [] });
    const query = (await runtime.embedding.embed([input]))[0]!;
    ledger.add('embedding.response', { model: runtime.embedding.model, count: 1, dimensions: query.length });
    evidence = chunks.map((chunk, i) => ({ chunk, score: cosine(query, vectors[i]!) })).sort((a,b) => b.score-a.score || a.chunk.unit_id.localeCompare(b.chunk.unit_id)).slice(0,5).map(x => x.chunk);
  }
  ledger.add('retrieval.stage1', { query: input, allowed_unit_ids: evidence.map(e => e.unit_id), evidence, filtered_count: 0 });
  const text = await ledger.baseline(runtime.chat, { query: input, context: evidence.map(e => `[${e.doc_id}] ${e.text}`) }, evidence, runtime.mode);
  const card: AnswerCard = { terminal_state: 'ANSWER_DIRECT', text, citations: [], action_buttons: [] };
  ledger.add('state.transition', { terminal_state: 'ANSWER_DIRECT', reason: 'unorchestrated baseline output', clarify_count: 0 }); ledger.add('card.render', { card });
  return { card, snapshot: runtime.store.snapshot() };
}
