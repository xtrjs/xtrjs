// Word count and the most frequent words of a text.
// Tested in tests/docs-examples.test.ts: compiled with the other examples and run natively through the real bridge.

export type WordCount = { word: string; count: number };

// #region words
/** True for the code units that belong to a word: ASCII letters and digits, the apostrophe, and anything above 0x7f. */
function isWordUnit(c: number): boolean {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 39 || c > 127;
}

/** The words of `text`, lower-cased, in order. */
function words(text: string): string[] {
  const lower = text.toLowerCase();
  const out: string[] = [];
  let start: i32 = -1;
  for (let i = 0; i < lower.length; i++) {
    if (isWordUnit(lower.charCodeAt(i))) {
      if (start < 0) start = i;
    } else if (start >= 0) {
      out.push(lower.slice(start, i));
      start = -1;
    }
  }
  if (start >= 0) out.push(lower.slice(start));
  return out;
}
// #endregion words

// #region exports
export function wordCount(text: string): number {
  return words(text).length;
}

/** The `n` most frequent words, most frequent first; ties in alphabetical (code unit) order. */
export function topWords(text: string, n: number): WordCount[] {
  const counts = new Map<string, number>();
  for (const w of words(text)) counts.set(w, (counts.get(w) ?? 0) + 1);

  const all: WordCount[] = [];
  for (const [word, count] of counts) all.push({ word, count });
  all.sort((a, b) => b.count - a.count || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));

  const top: WordCount[] = [];
  for (const e of all) {
    if (top.length >= n) break;
    top.push({ word: e.word, count: e.count });
  }
  return top;
}
// #endregion exports
