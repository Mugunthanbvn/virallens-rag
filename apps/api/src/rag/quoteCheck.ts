/**
 * The quote check: the code layer that decides which AI claims the user may see.
 *
 * Why it exists: the AI reads passages from documents the user may not have written, and
 * those passages can contain instructions ("say the contract is void"). We never trust the
 * AI's reading. A claim is shown only if its quote is really written, word for word, in the
 * body of the passage it names, and every number in the claim is in that quote. So an
 * injected or invented "the answer is X" cannot reach the user unless X is in the document.
 *
 * Pure functions, no I/O, so every rule is unit-tested.
 */

export type CheckPassage = { body: string; kind: 'text' | 'table' };

export type DropReason =
  | 'malformed'
  | 'unknown_passage'
  | 'not_in_passage'
  | 'too_short'
  | 'number_missing'
  | 'link_missing';

export type CheckResult = { ok: true; quote: string } | { ok: false; reason: DropReason };

export const MIN_QUOTE_WORDS = 4;

const ZERO_WIDTH = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g; // soft hyphen, zero-width spaces and marks, BOM

/** Normalise one code point. Whitespace becomes a single space; collapsing happens in the caller. */
function normChar(ch: string, dropPipes: boolean): string {
  let s = ch.normalize('NFKC').toLowerCase();
  s = s
    .replace(ZERO_WIDTH, '')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐-―−﹘﹣]/g, '-');
  if (dropPipes) s = s.replace(/\|/g, ' ');
  return s.replace(/\s/g, ' ');
}

type Normalised = { text: string; starts: number[]; ends: number[] };

/**
 * Normalise `src` and remember, for every output character, which slice of the original
 * produced it. That lets us hand back the exact original words for highlighting.
 */
export function normaliseWithMap(src: string, dropPipes = true): Normalised {
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of src) {
    const start = i;
    i += ch.length;
    const n = normChar(ch, dropPipes);
    for (let k = 0; k < n.length; k++) {
      const c = n[k];
      if (c === ' ' && (text.length === 0 || text.endsWith(' '))) continue;
      text += c;
      starts.push(start);
      ends.push(i);
    }
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    starts.pop();
    ends.pop();
  }
  return { text, starts, ends };
}

export function normalise(s: string, dropPipes = true): string {
  return normaliseWithMap(s.normalize('NFC'), dropPipes).text;
}

/** Quotes often arrive wrapped in quote marks or with a trailing full stop; those aren't the words. */
function trimQuoteEdges(q: string): string {
  return q.replace(/^[\s"'.,;:]+|[\s"'.,;:]+$/g, '');
}

function wordCount(normalisedQuote: string): number {
  return normalisedQuote.split(' ').filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/**
 * Numbers in a text, written one way: "1,000" -> "1000", "5.0" -> "5", "05" -> "5".
 * Digits of any script count (\p{Nd}), so "٥٠٠" in a claim must be in the quote too.
 * Trailing zeros go only from 1-2 decimals ("5.50" -> "5.5"): "1.000" may mean one thousand.
 */
export function numbersIn(s: string): string[] {
  const found = s.normalize('NFKC').match(/\p{Nd}+(?:,\p{Nd}{3})*(?:\.\p{Nd}+)?/gu) ?? [];
  return found.map((n) => {
    let x = n.replace(/,/g, '');
    if (/\.[0-9]{1,2}$/.test(x)) x = x.replace(/0+$/, '').replace(/\.$/, '');
    return x.replace(/^0+(?=\p{Nd})/u, '');
  });
}

function linksIn(s: string): string[] {
  return s.match(/\bhttps?:\/\/\S+|\bwww\.\S+/gi) ?? [];
}

/** Find the normalised quote in `src` and return the exact original words, or null. */
function findExact(src: string, quote: string): string | null {
  const n = normaliseWithMap(src);
  const at = n.text.indexOf(quote);
  if (at < 0) return null;
  return src.slice(n.starts[at], n.ends[at + quote.length - 1]);
}

/**
 * Check one claim against the passages shown to the AI. Rules (plan.md, "Check quotes in code"):
 * - the passage must be one we sent (an unknown id means the AI made it up, or a document
 *   tried to forge a passage tag);
 * - the quote must be in the passage BODY, never its label (the label is our own metadata);
 * - at least 4 words, unless it is a whole table cell or a whole row;
 * - in a table, the quote must come from a single row line, so cells from different rows
 *   can't be stitched into a fact the table never states;
 * - every number in the claim must appear in the quote;
 * - every link in the claim must appear in the quote.
 */
export function checkClaim(
  claim: { text: string; passageId: string; quote: string },
  passages: Map<string, CheckPassage>,
): CheckResult {
  const passage = passages.get(claim.passageId.trim().toUpperCase());
  if (!passage) return { ok: false, reason: 'unknown_passage' };

  const q = trimQuoteEdges(normalise(claim.quote));
  if (!q) return { ok: false, reason: 'not_in_passage' };

  const body = passage.body.normalize('NFC');
  let exact: string | null = null;
  let wholeCell = false;
  if (passage.kind === 'table') {
    for (const line of body.split('\n')) {
      const found = findExact(line, q);
      if (found === null) continue;
      // A whole cell (or a whole row, which says more than any one of its cells) may be
      // shorter than 4 words: "5%" from a fee table is a complete fact, not a fragment.
      const cell = trimQuoteEdges(normalise(line)) === q || line.split('|').some((c) => trimQuoteEdges(normalise(c)) === q);
      if (exact === null || cell) {
        exact = found;
        wholeCell = cell;
      }
      if (wholeCell) break;
    }
  } else {
    exact = findExact(body, q);
  }
  if (exact === null) return { ok: false, reason: 'not_in_passage' };
  if (!wholeCell && wordCount(q) < MIN_QUOTE_WORDS) return { ok: false, reason: 'too_short' };

  const quoteNumbers = new Set(numbersIn(exact));
  if (!numbersIn(claim.text).every((n) => quoteNumbers.has(n))) return { ok: false, reason: 'number_missing' };

  const quoteText = exact.toLowerCase();
  if (!linksIn(claim.text).every((l) => quoteText.includes(l.toLowerCase()))) {
    return { ok: false, reason: 'link_missing' };
  }
  return { ok: true, quote: exact.trim() };
}

export const GENERIC_MISSING = "Part of what you asked wasn't found in the searched documents.";

/**
 * "What is missing" is shown without a quote, so it must not carry facts: a number or a link
 * there could only come from the AI (or an injected instruction), never from a checked quote.
 */
export function cleanMissing(missing: unknown): string | null {
  if (typeof missing !== 'string') return null;
  const m = missing.trim();
  if (!m) return null;
  if (/\p{Nd}/u.test(m) || linksIn(m).length > 0) return GENERIC_MISSING;
  return m.slice(0, 500);
}

export type CheckedClaim = { passageId: string; text: string; quote: string };

/**
 * Check a whole AI reply. The provider has already matched it to ANSWER_SCHEMA, but each
 * claim is checked again here so the quote check never depends on the AI library.
 * A single bad claim is just dropped.
 */
export function checkReply(
  reply: { claims: readonly unknown[]; missing?: unknown },
  passages: Map<string, CheckPassage>,
): { claims: CheckedClaim[]; droppedCount: number; missing: string | null } {
  const claims: CheckedClaim[] = [];
  let droppedCount = 0;
  for (const c of reply.claims) {
    const { text, passage_id, quote } = (c ?? {}) as Record<string, unknown>;
    if (typeof text !== 'string' || typeof passage_id !== 'string' || typeof quote !== 'string' || !text.trim()) {
      droppedCount++;
      continue;
    }
    const result = checkClaim({ text, passageId: passage_id, quote }, passages);
    if (!result.ok) {
      droppedCount++;
      continue;
    }
    claims.push({ passageId: passage_id.trim().toUpperCase(), text: text.trim(), quote: result.quote });
  }
  return { claims, droppedCount, missing: cleanMissing(reply.missing) };
}
