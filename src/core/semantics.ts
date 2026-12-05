import { z } from 'zod';
export const ExtractionSchema = z.object({ rules: z.array(z.object({
  topic_key: z.string().regex(/^[a-z][a-z0-9_]*$/), title: z.string().min(1), claim_text: z.string().min(1),
  locator: z.string().min(1), excerpt: z.string().min(1),
  links: z.array(z.object({ type: z.enum(['OVERRIDES', 'CONFLICTS_WITH', 'SUPERSEDES']), target_unit_id: z.string() })),
})) });
export const SelectionSchema = z.object({ unit_ids: z.array(z.string()), sufficient: z.boolean(), historical: z.boolean() });
export const ComparisonSchema = z.object({ divergent_topic_keys: z.array(z.string()) });
export const FeedbackSchema = z.object({ claim_text: z.string().min(1) });
export const ApprovalSchema = z.strictObject({ title: z.string().trim().min(1), claim_text: z.string().trim().min(1) });
export const tentativeWording = /待(?:最终)?确认|待拍板|(?:尚|仍|还)?未(?:最终)?确认|尚未拍板|还没拍板|等.{0,20}(?:确认|拍板)|不得(?:按[^。；，]*?)?对外承诺|仅为(?:讨论|群聊)提议|大概率|拟(?:议|将|调整)|可能|建议(?:调整|改为)|提案|草案/u;
const extractStart = 'Extract atomic actionable business facts only. Omit upload reminders and explanatory boilerplate. Preserve exact numbers, conditions and dates. Within one document, output exactly ONE rule per canonical topic_key: merge all complementary clauses (amount bands, applicability, exceptions and supplementary requirements) into one complete claim_text. Never output duplicate entries for the same document/topic_key. Quote a source span covering the complete rule. Separate only unrelated topics. Use canonical_topic_keys as workspace vocabulary references, including topics absent from concepts; reuse the corresponding key when its meaning matches rather than inventing a synonym. These names contain no business answer values. Also use canonical topic keys from concepts or matching existing candidates. Quote excerpts from the document, preserving substantive numbers, operators and conditions. Formatting differences in spacing or full-width punctuation are tolerated by code. Link only to supplied candidates: project exceptions OVERRIDES global; incompatible same-scope facts CONFLICTS_WITH (both directions are stored by code); explicit version replacement SUPERSEDES. Chat proposals remain proposals.';
const extractEnd = ' Do not create rules for purely explanatory references to other projects or old/global comparison values.';
const extractV2 = ' A tentative pending_confirmation change proposal must emit CONFLICTS_WITH to matching effective candidates in the exact same scope and topic_key, even when undecided. For history_archive documents extract the historical policies and key numeric parameters as usual; do not return empty rules merely because they are deprecated. OVERRIDES is strictly cross-scope (project scope -> global). Never emit OVERRIDES between two rules in the same scope. Incompatible same-scope formal rules must emit CONFLICTS_WITH. Emit OVERRIDES only for genuinely different effective parameters, never for equivalent wording or complementary metric definitions and targets.';
const selectStart = 'Select only supplied evidence IDs that directly answer the question. Return all relevant atomic topics for a compound question. When the current query is a short reply to a previous clarification (choosing a project or asking to see all, e.g. 不确定，都看看), combine topic_hints with that reply to select evidence for the preceding topic even when its words are not repeated. Do not guess project context.';
const selectEnd = ' historical=true only for explicit retrospective/archived questions. sufficient=false when the question asks for a platform, jurisdiction or specific policy absent from evidence, even if some generic background is relevant. Keep relevant generic background IDs for an evidence-gap answer. An empty evidence set is insufficient.';
const selectV2 = ' If no project is specified, retain all relevant authorized evidence IDs across scopes for the same topic, including project exceptions and global policy.';
const compareStart = 'Compare effective facts for each supplied topic across scopes. Return only topic keys whose business conclusions actually differ.';
const compareEnd = ' Equivalent wording or equivalent converted units are not differences. Equal digits alone do not imply equivalence: compare units, conditions, actors, prohibitions and exceptions. Do not infer disagreement from project names. Never decide routing or access permissions.';
const compareV2 = ' A project-specific override or specialization of a global default with different effective parameters MUST return that topic_key in divergent_topic_keys, even when the project rule applies exclusively within that project and leaves the global default intact. Complementary facts (such as a measurement definition and a target threshold) and genuinely identical conclusions are not differences.';

export const instructions: Record<string, string> = {
  extract: extractStart + extractEnd,
  select: selectStart + selectEnd,
  feedback: 'Parse the user correction into the proposed complete business claim, preserving the changed numeric value and target rule context. Do not silently adopt it as effective.',
  compare: compareStart + compareEnd,
  baseline: 'As a commercialization operations assistant, answer the user question using only the provided context if any; disclose uncertainty. Return {"text":"..."}.',
};

export const instructionsV2: Record<string, string> = {
  ...instructions,
  extract: extractStart + extractV2 + extractEnd,
  select: selectStart + selectV2 + selectEnd,
  compare: compareStart + compareV2 + compareEnd,
  approve_formalize: 'The authorized Owner has approved the supplied proposed rule. Return a new concise title and one complete affirmative claim_text for that exact scope. Use the proposed final parameter and unit, never the replaced value in the title or as the current rule. Preserve relevant applicable conditions and exceptions from the prior rule and proposal. Remove every tentative statement, approval reminder, status disclaimer and publication restriction stemming solely from the former lack of approval. Keep substantive restrictions unrelated to approval. Do not invent values, authorities, dates or scope boundaries.',
};
