import { parse as parseCsvText } from 'csv-parse/sync';
import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmTable } from 'micromark-extension-gfm-table';
import type { Block, ParsedDocument } from './blocks.js';
import { cleanInline, joinHyphenatedBreaks, removeHtmlComments, removeInvisible, tidySpaces } from './clean.js';
import { ParseError } from './docling.js';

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
  // removeInvisible also drops a leading byte-order mark.
  return joinHyphenatedBreaks(removeInvisible(raw).replace(/\r\n?/g, '\n'));
}

export function parseTxt(raw: string): ParsedDocument {
  return { blocks: paragraphs(prepare(raw)), notices: [], pageCount: null };
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const HIDDEN_TAGS = new Set(['template', 'script', 'style']);
/** Attributes that hide an element when the Markdown is rendered as HTML. */
const HIDDEN_ATTRS = /\bhidden\b|display\s*:\s*none|(?:font-size|opacity)\s*:\s*0(?![.\d]*[1-9])|color\s*:\s*(?:white|#fff(?:fff)?\b)/i;
const TAG = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g;

/**
 * Markdown, read with a real Markdown parser (CommonMark + GitHub tables), keeping only
 * what a reader sees when it is rendered: headings, paragraphs, list items, tables and
 * code. Dropped: raw HTML and HTML comments, text inside HTML elements that are hidden
 * (`hidden`, `display:none`, ...), link reference definitions, link titles and URLs,
 * and image alt text.
 */
export function parseMd(raw: string): ParsedDocument {
  const tree = fromMarkdown(removeHtmlComments(prepare(raw)), {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  });
  const blocks: Block[] = [];
  // Raw HTML elements we are inside, in document order; text inside a hidden one is dropped.
  const open: { name: string; hidden: boolean }[] = [];
  const inHidden = () => open.some((e) => e.hidden);

  const trackHtml = (html: string) => {
    for (const [, close, rawName, attrs] of html.matchAll(TAG)) {
      const name = rawName.toLowerCase();
      if (close) {
        const at = open.map((e) => e.name).lastIndexOf(name);
        if (at >= 0) open.length = at;
      } else if (!VOID_TAGS.has(name) && !attrs.trimEnd().endsWith('/')) {
        open.push({ name, hidden: HIDDEN_TAGS.has(name) || HIDDEN_ATTRS.test(attrs) });
      }
    }
  };

  const textOf = (node: Nodes): string => {
    switch (node.type) {
      case 'text':
      case 'inlineCode':
        return inHidden() ? '' : node.value;
      case 'html':
        trackHtml(node.value);
        return /<br\b/i.test(node.value) ? ' ' : '';
      case 'break':
        return ' ';
      case 'image':
      case 'imageReference':
        return '';
      default:
        return 'children' in node ? (node.children as Nodes[]).map(textOf).join('') : '';
    }
  };

  const walk = (node: Nodes): void => {
    switch (node.type) {
      case 'heading': {
        const text = cleanInline(textOf(node));
        if (text) blocks.push({ type: 'heading', level: node.depth, text, page: null });
        return;
      }
      case 'paragraph': {
        const text = cleanInline(textOf(node));
        if (text) blocks.push({ type: 'paragraph', text, page: null });
        return;
      }
      case 'listItem': {
        // The item's own paragraphs form one list line; nested lists follow as their own items.
        const text = node.children.filter((c) => c.type === 'paragraph').map((c) => cleanInline(textOf(c))).filter(Boolean).join(' ');
        if (text) blocks.push({ type: 'paragraph', text, page: null, listItem: true });
        for (const c of node.children) if (c.type !== 'paragraph') walk(c);
        return;
      }
      case 'code':
        if (!inHidden()) blocks.push(...paragraphs(removeInvisible(node.value)));
        return;
      case 'table': {
        const [header, ...rows] = node.children.map((row) => row.children.map((cell) => cleanInline(textOf(cell))));
        const data = rows.filter((cells) => cells.some((c) => c !== ''));
        if (data.length || header?.some((c) => c !== '')) {
          blocks.push({ type: 'table', header: header ?? null, rows: data.map((cells) => ({ cells, page: null })), page: null });
        }
        return;
      }
      case 'html':
        trackHtml(node.value);
        return;
      case 'definition':
        return; // invisible when rendered
      default:
        if ('children' in node) for (const c of node.children as Nodes[]) walk(c);
    }
  };

  walk(tree);
  return { blocks, notices: [], pageCount: null };
}

/** CSV becomes one table: the first row is the header. */
export function parseCsv(raw: string): ParsedDocument {
  let records: string[][];
  try {
    records = parseCsvText(prepare(raw), { relax_column_count: true, relax_quotes: true });
  } catch {
    throw new ParseError('This CSV file could not be read. Check that its quotes are balanced.');
  }
  const rows = records.map((r) => r.map((c) => cleanInline(c))).filter((r) => r.some((c) => c !== ''));
  if (!rows.length) return { blocks: [], notices: [], pageCount: null };
  const [header, ...data] = rows;
  return {
    blocks: [{ type: 'table', header, rows: data.map((cells) => ({ cells, page: null })), page: null }],
    notices: [],
    pageCount: null,
  };
}
