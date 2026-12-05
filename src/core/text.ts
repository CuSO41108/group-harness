export const normalizeTerm = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();

const normalizeExcerpt = (text: string) => text.normalize('NFKC').replace(/[。]/gu, '.')
  .replace(/[“”]/gu, '"').replace(/[‘’]/gu, "'").replace(/\s+/gu, '');
/** Match formatting variations, then retain the actual immutable source span. Numbers/operators remain significant. */
export function sourceExcerpt(source: string, excerpt: string): string | undefined {
  const needle = normalizeExcerpt(excerpt);
  if (!needle) return undefined;
  const offsets: { start: number; end: number }[] = [];
  let normalized = '';
  for (const part of new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(source)) {
    const value = normalizeExcerpt(part.segment);
    normalized += value;
    for (let i = 0; i < value.length; i++) offsets.push({ start: part.index, end: part.index + part.segment.length });
  }
  const index = normalized.indexOf(needle);
  return index < 0 ? undefined : source.slice(offsets[index]!.start, offsets[index + needle.length - 1]!.end);
}
