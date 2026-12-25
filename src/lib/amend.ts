// Amendments (migration 066): an edited text becomes "instead of X write Y",
// and the difference is shown word by word.

/** 0, 1, or 2 for "more than once"; overlapping places count too ("a a" in "a a a"). Same as text_occurs() in SQL. */
const occurs = (text: string, part: string) => {
  const at = part ? text.indexOf(part) : -1;
  return at < 0 ? 0 : text.indexOf(part, at + 1) < 0 ? 1 : 2;
};
const SPACE = /\s/;

/**
 * The smallest passage to replace, in whole words, that stands in the base
 * exactly once (so it can be found again when the amendment is adopted).
 * null when nothing but the surrounding whitespace has changed.
 */
export function minimalChange(base: string, edited: string): { oldText: string; newText: string } | null {
  if (!base || base.trim() === edited.trim()) return null;
  let start = 0;
  while (start < base.length && start < edited.length && base[start] === edited[start]) start++;
  let end = 0; // counted from the back
  while (end < base.length - start && end < edited.length - start && base[base.length - 1 - end] === edited[edited.length - 1 - end]) end++;

  const left = () => {
    while (start > 0 && SPACE.test(base[start - 1])) start--;
    while (start > 0 && !SPACE.test(base[start - 1])) start--;
  };
  const right = () => {
    while (end > 0 && SPACE.test(base[base.length - end])) end--;
    while (end > 0 && !SPACE.test(base[base.length - end])) end--;
  };
  // Out to whole words, on both sides.
  while (start > 0 && !SPACE.test(base[start - 1])) start--;
  while (end > 0 && !SPACE.test(base[base.length - end])) end--;
  const old = () => base.slice(start, base.length - end);
  // An insertion needs a neighbour to hold on to; a repeated passage needs more context.
  while ((!old().trim() || occurs(base, old()) !== 1) && (start > 0 || end > 0)) { left(); if (!old().trim() || occurs(base, old()) !== 1) right(); }
  return { oldText: old(), newText: edited.slice(start, edited.length - end) };
}

export type DiffPart = { kind: 'same' | 'del' | 'add'; text: string };

/** Word by word; two very long texts are shown as one whole swapped for the other. */
export function wordDiff(a: string, b: string): DiffPart[] {
  const x = a.match(/\s+|\S+/g) ?? [];
  const y = b.match(/\s+|\S+/g) ?? [];
  const out: DiffPart[] = [];
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = out[out.length - 1];
    if (last?.kind === kind) last.text += text; else if (text) out.push({ kind, text });
  };
  if (x.length * y.length > 400_000) { push('del', a); push('add', b); return out; }

  const w = y.length + 1;
  const lcs = new Uint16Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) {
    lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
  }
  let i = 0, j = 0, del = '', add = '';
  const flush = () => { push('del', del); push('add', add); del = ''; add = ''; };
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      // A lone space between two changed words belongs to the change: "100 zł" -> "200 euro" reads as one.
      if (SPACE.test(x[i][0]) && (del || add) && i + 1 < x.length && j + 1 < y.length && x[i + 1] !== y[j + 1]) { del += x[i]; add += y[j]; i++; j++; continue; }
      flush(); push('same', x[i]); i++; j++;
    } else if (j >= y.length || (i < x.length && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) del += x[i++];
    else add += y[j++];
  }
  flush();
  return out;
}

/** The passage with a few words around it. `standing`: what is in the text now (the new passage, once adopted). */
export function amendmentDiff(text: string, oldText: string, newText: string, standing = oldText, around = 70): DiffPart[] {
  const diff = wordDiff(oldText, newText);
  if (occurs(text, standing) !== 1) return diff;
  const at = text.indexOf(standing);
  const cut = (s: string, side: 'before' | 'after') => {
    if (s.length <= around) return s;
    return side === 'before' ? `…${s.slice(-around).replace(/^\S*/, '')}` : `${s.slice(0, around).replace(/\S*$/, '')}…`;
  };
  return [
    { kind: 'same' as const, text: cut(text.slice(0, at), 'before') }, ...diff,
    { kind: 'same' as const, text: cut(text.slice(at + standing.length), 'after') },
  ].filter((p) => p.text);
}

export const fits = (text: string | null, oldText: string) => occurs(text ?? '', oldText) === 1;
