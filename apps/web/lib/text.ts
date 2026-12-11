// Pure helpers for showing sources. Everything here returns plain strings or ranges;
// nothing is ever turned into HTML.

export function pageText(pageStart: number | null, pageEnd: number | null): string | null {
  if (pageStart == null) return null;
  if (pageEnd != null && pageEnd !== pageStart) return `pp. ${pageStart}–${pageEnd}`;
  return `p. ${pageStart}`;
}

/** "Contract.pdf, p. 4" or "Contract.pdf (v2), pp. 4–5" */
export function sourceText(
  documentName: string,
  versionNo: number | null,
  pageStart: number | null,
  pageEnd: number | null,
): string {
  let s = documentName;
  if (versionNo != null && versionNo > 1) s += ` (v${versionNo})`;
  const p = pageText(pageStart, pageEnd);
  if (p) s += `, ${p}`;
  return s;
}

/** The parts of a label ("Doc > Heading > Sub"), without the document name itself. */
export function labelParts(label: string, documentName: string): string[] {
  return label
    .split(/\s+(?:›|>|»|\/)\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .filter((p, i) => !(i === 0 && p === documentName));
}

/** True for a label part that only names a page, like "Page 4" or "p. 4". */
export const isPagePart = (p: string) => /\bp(p)?\.?\s*\d/i.test(p) || /\bpage\s*\d/i.test(p);

export type Range = { start: number; end: number };

/**
 * Builds a comparison form of `text`: lower case, table separators removed, every run of
 * whitespace turned into one space, typographic quotes and dashes folded. `map[i]` is the
 * index in `text` of the i-th character of the comparison form.
 */
function normalise(text: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (ch === '|' || /\s/.test(ch)) {
      pendingSpace = norm.length > 0;
      continue;
    }
    if (pendingSpace) {
      norm += ' ';
      map.push(i);
      pendingSpace = false;
    }
    ch = ch.toLowerCase();
    if (ch === '‘' || ch === '’') ch = "'";
    else if (ch === '“' || ch === '”') ch = '"';
    else if (ch === '–' || ch === '—') ch = '-';
    norm += ch;
    map.push(i);
  }
  return { norm, map };
}

/**
 * Finds `quote` inside `body`. The API returns the quote exactly as it appears in the text, so
 * an exact match comes first; ignoring case, whitespace and table separators is the fallback.
 */
export function findQuote(body: string, quote: string): Range | null {
  if (!quote.trim()) return null;
  const exact = body.indexOf(quote);
  if (exact !== -1) return { start: exact, end: exact + quote.length };
  const q = normalise(quote).norm;
  if (!q) return null;
  const { norm, map } = normalise(body);
  const at = norm.indexOf(q);
  if (at === -1) return null;
  const start = map[at];
  const end = map[at + q.length - 1] + 1;
  return { start, end };
}

export type BodyBlock =
  | { kind: 'text'; text: string; start: number }
  | { kind: 'table'; rows: { text: string; start: number }[][] };

const isTableLine = (line: string) => line.includes(' | ');
const isRuleLine = (line: string) => /^[\s|:\-+]+$/.test(line) && line.includes('-');

/**
 * Splits a chunk body into text blocks and tables. Lines with " | " are table rows; runs of
 * them become a table. Each cell keeps its offset in the body so highlights still line up.
 */
export function splitBody(body: string): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  const lines: { text: string; start: number }[] = [];
  let pos = 0;
  for (const line of body.split('\n')) {
    lines.push({ text: line, start: pos });
    pos += line.length + 1;
  }

  let textBuf: { text: string; start: number }[] = [];
  let tableBuf: { text: string; start: number }[][] = [];

  const flushText = () => {
    if (!textBuf.length) return;
    const start = textBuf[0].start;
    const text = textBuf.map((l) => l.text).join('\n');
    if (text.trim()) blocks.push({ kind: 'text', text, start });
    textBuf = [];
  };
  const flushTable = () => {
    if (!tableBuf.length) return;
    blocks.push({ kind: 'table', rows: tableBuf });
    tableBuf = [];
  };

  for (const line of lines) {
    // A markdown rule row ("|---|---|") under a header row belongs to the table.
    if (tableBuf.length && line.text.includes('|') && isRuleLine(line.text)) continue;
    if (isTableLine(line.text)) {
      flushText();
      if (isRuleLine(line.text)) continue;
      tableBuf.push(splitCells(line.text, line.start));
    } else {
      flushTable();
      textBuf.push(line);
    }
  }
  flushText();
  flushTable();
  return blocks;
}

function splitCells(line: string, lineStart: number): { text: string; start: number }[] {
  const cells: { text: string; start: number }[] = [];
  let cellStart = 0;
  for (let i = 0; i <= line.length; i++) {
    if (i === line.length || line[i] === '|') {
      const raw = line.slice(cellStart, i);
      const lead = raw.length - raw.trimStart().length;
      const text = raw.trim();
      cells.push({ text, start: lineStart + cellStart + lead });
      cellStart = i + 1;
    }
  }
  // Drop the empty edge cells produced by "| a | b |"
  if (cells.length > 1 && cells[0].text === '' && line.trimStart().startsWith('|')) cells.shift();
  if (cells.length > 1 && cells[cells.length - 1].text === '' && line.trimEnd().endsWith('|')) cells.pop();
  return cells;
}

/** Splits `text` (which starts at `offset` in the body) into plain and highlighted parts. */
export function segments(text: string, offset: number, range: Range | null): { text: string; mark: boolean }[] {
  if (!range) return [{ text, mark: false }];
  const s = Math.max(range.start - offset, 0);
  const e = Math.min(range.end - offset, text.length);
  if (e <= 0 || s >= text.length || s >= e) return [{ text, mark: false }];
  const out: { text: string; mark: boolean }[] = [];
  if (s > 0) out.push({ text: text.slice(0, s), mark: false });
  out.push({ text: text.slice(s, e), mark: true });
  if (e < text.length) out.push({ text: text.slice(e), mark: false });
  return out;
}
