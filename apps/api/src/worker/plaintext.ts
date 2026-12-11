import type { Block, ParsedDocument } from './blocks.js';
import { joinHyphenatedBreaks, removeHtmlComments, removeInvisible, tidySpaces } from './clean.js';

const LIST_LINE = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;

/** Splits text into paragraphs at blank lines. Hard-wrapped lines are joined; list lines kept. */
function paragraphs(text: string): Block[] {
  const out: Block[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    const lines = para.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    let joined = lines[0];
    for (const line of lines.slice(1)) joined += LIST_LINE.test(line) ? `\n${line}` : ` ${line}`;
    out.push({ type: 'paragraph', text: tidySpaces(joined), page: null });
  }
  return out;
}

function prepare(raw: string): string {
  return joinHyphenatedBreaks(removeInvisible(raw.replace(/^﻿/, '')).replace(/\r\n?/g, '\n'));
}

export function parseTxt(raw: string): ParsedDocument {
  return { blocks: paragraphs(prepare(raw)), notices: [], pageCount: null };
}

const splitMdRow = (line: string) =>
  line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => tidySpaces(c.replace(/\\$/, '')));

/** Markdown: `#` headings, paragraphs, lists and pipe tables. HTML comments are removed. */
export function parseMd(raw: string): ParsedDocument {
  const text = removeHtmlComments(prepare(raw));
  const blocks: Block[] = [];
  const lines = text.split('\n');
  let buffer: string[] = [];
  let inFence = false;
  const flush = () => {
    if (buffer.length) blocks.push(...paragraphs(buffer.join('\n')));
    buffer = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      buffer.push(line);
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      if (h[2]) blocks.push({ type: 'heading', level: h[1].length, text: tidySpaces(h[2]), page: null });
      continue;
    }
    // Pipe table: a row line followed by a |---|---| separator line.
    if (/^\s*\|?.*\|/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      flush();
      const header = splitMdRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push({ cells: splitMdRow(lines[i]), page: null });
        i++;
      }
      i--;
      blocks.push({ type: 'table', header, rows, page: null });
      continue;
    }
    buffer.push(line);
  }
  flush();
  // Strip simple inline emphasis markers so quotes match what a reader sees.
  for (const b of blocks) {
    if (b.type !== 'table') b.text = b.text.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/`([^`]+)`/g, '$1');
  }
  return { blocks, notices: [], pageCount: null };
}

/** RFC 4180 CSV (quoted fields, doubled quotes, newlines inside quotes). */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => tidySpaces(c.replace(/\s+/g, ' ')))).filter((r) => r.some((c) => c !== ''));
}

/** CSV becomes one table: the first row is the header. */
export function parseCsv(raw: string): ParsedDocument {
  const rows = parseCsvRows(prepare(raw));
  if (!rows.length) return { blocks: [], notices: [], pageCount: null };
  const [header, ...data] = rows;
  return {
    blocks: [{ type: 'table', header, rows: data.map((cells) => ({ cells, page: null })), page: null }],
    notices: [],
    pageCount: null,
  };
}
