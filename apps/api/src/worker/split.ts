import type { Block, TableRow } from './blocks.js';

/**
 * Splits blocks into pieces of about 350 tokens (~1400 characters), following the
 * document's own structure: headings, then paragraphs, then sentences.
 *
 * - `label` is "Document name > Heading > Subheading" (or "Document name > Page N" when
 *   there is no heading). It is stored apart from `body`; quotes are checked against body.
 * - Table bodies are the header line then one line per row, cells joined with " | ".
 *   Large tables are split by rows with the header line repeated; a row is never split.
 */

export type Piece = {
  label: string;
  body: string;
  kind: 'text' | 'table';
  pageStart: number | null;
  pageEnd: number | null;
};

export const TARGET_CHARS = 1400;
const MAX_UNIT_CHARS = 1800; // a paragraph up to this size stays whole
const SMALL_TABLE_CHARS = 2100; // tables up to this size stay whole

type Unit = { text: string; pageStart: number | null; pageEnd: number | null };

const minPage = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.min(a, b));
const maxPage = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.max(a, b));

export function tableLine(cells: string[]): string {
  return cells.map((c) => c.replace(/\s+/g, ' ').trim()).join(' | ');
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?]["')\]]?)\s+(?=["'(\[]?[\p{Lu}\p{N}])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Cuts text that is too long into pieces at sentence ends, overlapping by one sentence. */
function splitLong(text: string): string[] {
  const sentences: string[] = [];
  for (const s of splitSentences(text)) {
    if (s.length <= TARGET_CHARS) {
      sentences.push(s);
      continue;
    }
    // A single huge "sentence" (no punctuation): cut at word boundaries.
    let rest = s;
    while (rest.length > TARGET_CHARS) {
      let cut = rest.lastIndexOf(' ', TARGET_CHARS);
      if (cut <= 0) cut = TARGET_CHARS;
      sentences.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) sentences.push(rest);
  }
  const out: string[] = [];
  let current: string[] = [];
  let size = 0;
  for (const s of sentences) {
    if (current.length && size + s.length + 1 > TARGET_CHARS) {
      out.push(current.join(' '));
      const last = current[current.length - 1];
      // One-sentence overlap, unless that sentence is itself most of a piece.
      current = last.length < TARGET_CHARS / 2 ? [last] : [];
      size = current.reduce((n, x) => n + x.length + 1, 0);
    }
    current.push(s);
    size += s.length + 1;
  }
  if (current.length) out.push(current.join(' '));
  return out;
}

function tablePieces(header: string[] | null, rows: TableRow[], fallbackPage: number | null) {
  const head = header ? tableLine(header) : null;
  const lines = rows.map((r) => ({ line: tableLine(r.cells), page: r.page ?? fallbackPage }));
  const total = (head?.length ?? 0) + lines.reduce((n, l) => n + l.line.length + 1, 0);
  const groups: (typeof lines)[] = [];
  if (total <= SMALL_TABLE_CHARS) {
    groups.push(lines);
  } else {
    let current: typeof lines = [];
    let size = head?.length ?? 0;
    for (const l of lines) {
      if (current.length && size + l.line.length + 1 > TARGET_CHARS) {
        groups.push(current);
        current = [];
        size = head?.length ?? 0;
      }
      current.push(l); // never split inside a row, even a very wide one
      size += l.line.length + 1;
    }
    if (current.length) groups.push(current);
  }
  if (!groups.length || (groups.length === 1 && !groups[0].length)) {
    return head ? [{ body: head, pageStart: fallbackPage, pageEnd: fallbackPage }] : [];
  }
  return groups.map((g) => ({
    body: [head, ...g.map((l) => l.line)].filter((x) => x != null).join('\n'),
    pageStart: g.reduce<number | null>((p, l) => minPage(p, l.page), null) ?? fallbackPage,
    pageEnd: g.reduce<number | null>((p, l) => maxPage(p, l.page), null) ?? fallbackPage,
  }));
}

export function splitBlocks(docName: string, blocks: Block[]): Piece[] {
  const pieces: Piece[] = [];
  const headings: { level: number; text: string }[] = [];
  let units: Unit[] = [];

  const label = (pageStart: number | null) => {
    const path = headings.slice(-3).map((h) => (h.text.length > 120 ? `${h.text.slice(0, 117)}...` : h.text));
    if (path.length) return [docName, ...path].join(' > ');
    return pageStart != null ? `${docName} > Page ${pageStart}` : docName;
  };

  const flush = () => {
    let current: Unit | null = null;
    const emit = (u: Unit) => {
      pieces.push({ label: label(u.pageStart), body: u.text, kind: 'text', pageStart: u.pageStart, pageEnd: u.pageEnd });
    };
    for (const u of units) {
      if (u.text.length > MAX_UNIT_CHARS) {
        if (current) emit(current);
        current = null;
        for (const part of splitLong(u.text)) emit({ ...u, text: part });
        continue;
      }
      if (current && current.text.length + 2 + u.text.length <= TARGET_CHARS) {
        current = {
          text: `${current.text}\n\n${u.text}`,
          pageStart: minPage(current.pageStart, u.pageStart),
          pageEnd: maxPage(current.pageEnd, u.pageEnd),
        };
      } else {
        if (current) emit(current);
        current = { ...u };
      }
    }
    if (current) emit(current);
    units = [];
  };

  for (const b of blocks) {
    if (b.type === 'heading') {
      flush();
      while (headings.length && headings[headings.length - 1].level >= b.level) headings.pop();
      headings.push({ level: b.level, text: b.text });
    } else if (b.type === 'table') {
      flush();
      for (const p of tablePieces(b.header, b.rows, b.page)) {
        pieces.push({ label: label(p.pageStart), body: p.body, kind: 'table', pageStart: p.pageStart, pageEnd: p.pageEnd });
      }
    } else {
      const text = b.listItem ? `- ${b.text}` : b.text;
      const prev = units[units.length - 1];
      // Lists stay with the line that introduces them (or the item before them).
      const joins = prev && (b.listItem || /:\s*$/.test(prev.text)) && prev.text.length + text.length + 1 <= MAX_UNIT_CHARS;
      if (prev && joins) {
        prev.text += `\n${text}`;
        prev.pageStart = minPage(prev.pageStart, b.page);
        prev.pageEnd = maxPage(prev.pageEnd, b.page);
      } else {
        units.push({ text, pageStart: b.page, pageEnd: b.page });
      }
    }
  }
  flush();
  return pieces.filter((p) => p.body.trim() !== '');
}
