import { notice, type Block, type Notice, type ParsedDocument, type TableRow } from './blocks.js';
import { cleanInline, removeInvisible, squash } from './clean.js';
import type { DoclingDoc, DoclingNode, DoclingResult, DoclingTable, DoclingText } from './docling.js';
import type { PageScan } from './hiddenText.js';

/** Docling labels we drop: repeated page furniture is noise for search and quotes. */
const SKIP_LABELS = new Set(['page_header', 'page_footer']);
const HEADING_LABELS = new Set(['title', 'section_header']);

const pageOf = (n: DoclingNode): number | null => n.prov?.[0]?.page_no ?? null;

function resolve(doc: DoclingDoc, ref: string): DoclingNode | undefined {
  const m = /^#\/(texts|tables|groups|pictures)\/(\d+)$/.exec(ref);
  if (!m) return undefined;
  return (doc[m[1] as 'texts' | 'tables' | 'groups' | 'pictures'] as DoclingNode[])[Number(m[2])];
}

function tableRows(t: DoclingTable): { header: string[] | null; rows: TableRow[] } {
  const page = pageOf(t);
  const grid = t.data.grid ?? [];
  const cellsOf = (row: (typeof grid)[number]) => row.map((c) => cleanInline(c.text ?? ''));
  // Leading rows where every cell is a column header form the header (joined if several).
  let headerCount = 0;
  while (headerCount < grid.length && grid[headerCount].length && grid[headerCount].every((c) => c.column_header)) {
    headerCount++;
  }
  let header: string[] | null = null;
  if (headerCount > 0) {
    const width = grid[0].length;
    header = Array.from({ length: width }, (_, col) => {
      const parts: string[] = [];
      for (let r = 0; r < headerCount; r++) {
        const text = cleanInline(grid[r][col]?.text ?? '');
        if (text && parts[parts.length - 1] !== text) parts.push(text);
      }
      return parts.join(' ');
    });
  }
  const rows = grid
    .slice(headerCount)
    .map((row) => ({ cells: cellsOf(row), page }))
    .filter((r) => r.cells.some((c) => c !== ''));
  return { header, rows };
}

/** Turns Docling's JSON into blocks, plus notices for unread charts and unclear OCR. */
export function doclingToBlocks(result: DoclingResult, scans: PageScan[] | null): ParsedDocument {
  const doc = result.document.json_content!;
  const blocks: Block[] = [];
  const chartPages: number[] = [];
  const textCharsByPage = new Map<number, number>();
  const pageCount = Object.keys(doc.pages ?? {}).length || null;
  const seen = new Set<string>();

  const addChars = (page: number | null, text: string) => {
    if (page != null) textCharsByPage.set(page, (textCharsByPage.get(page) ?? 0) + text.replace(/\s/g, '').length);
  };

  const pageArea = (page: number) => {
    const size = doc.pages?.[String(page)]?.size;
    return size ? size.width * size.height : 0;
  };

  const visit = (node: DoclingNode | undefined) => {
    if (!node || seen.has(node.self_ref)) return;
    seen.add(node.self_ref);
    if (node.content_layer && node.content_layer !== 'body') return; // furniture, background
    if (SKIP_LABELS.has(node.label)) return;

    const kind = node.self_ref.split('/')[1];
    if (kind === 'texts') {
      const t = node as DoclingText;
      const text = cleanInline(t.text ?? '');
      if (text) {
        addChars(pageOf(t), text);
        if (HEADING_LABELS.has(t.label)) {
          blocks.push({ type: 'heading', level: t.label === 'title' ? 0 : (t.level ?? 1), text, page: pageOf(t) });
        } else {
          blocks.push({ type: 'paragraph', text, page: pageOf(t), listItem: t.label === 'list_item' });
        }
      }
    } else if (kind === 'tables') {
      const t = node as DoclingTable;
      for (const c of t.captions ?? []) visit(resolve(doc, c.$ref));
      const { header, rows } = tableRows(t);
      for (const r of rows) addChars(r.page, r.cells.join(''));
      const prev = blocks[blocks.length - 1];
      const page = pageOf(t);
      const width = header?.length ?? rows[0]?.cells.length ?? 0;
      const prevWidth = prev?.type === 'table' ? (prev.header?.length ?? prev.rows[0]?.cells.length ?? 0) : -1;
      const prevLastPage = prev?.type === 'table' ? (prev.rows[prev.rows.length - 1]?.page ?? prev.page) : null;
      const continues =
        prev?.type === 'table' &&
        width === prevWidth &&
        page != null &&
        prevLastPage != null &&
        page === prevLastPage + 1 &&
        (!header || (prev.header != null && header.join('|') === prev.header.join('|')));
      if (continues && prev?.type === 'table') {
        // Same columns on the next page: one table. Its header carries over; the first
        // row on the new page stays data.
        prev.rows.push(...rows);
      } else if (rows.length || header) {
        blocks.push({ type: 'table', header, rows, page });
      }
    } else if (kind === 'pictures') {
      const page = pageOf(node);
      const box = node.prov?.[0]?.bbox;
      const area = box ? Math.abs((box.r - box.l) * (box.t - box.b)) : 0;
      const childTexts = (node.children ?? [])
        .map((c) => resolve(doc, c.$ref))
        .filter((c): c is DoclingText => !!c && c.self_ref.startsWith('#/texts/'));
      const hasHeading = childTexts.some((c) => HEADING_LABELS.has(c.label));
      const childChars = childTexts.reduce((n, c) => n + (c.text ?? '').length, 0);
      // Small pictures are logos and icons; a picture with a heading inside is a layout quirk.
      if (page != null && !hasHeading && childChars < 200 && area >= 0.05 * pageArea(page)) chartPages.push(page);
    }
    for (const c of node.children ?? []) visit(resolve(doc, c.$ref));
  };

  visit(doc.body);

  const notices: Notice[] = [];
  if (scans) removeHiddenText(blocks, scans, notices);
  if (chartPages.length) notices.push(notice('chart_not_read', chartPages));

  // Pages read by OCR with a low score, or image pages where OCR found almost nothing.
  const unclear = new Set<number>();
  for (const [page, conf] of Object.entries(result.confidence?.pages ?? {})) {
    if (conf?.ocr_score != null && conf.ocr_score < 0.6) unclear.add(Number(page));
  }
  for (const s of scans ?? []) {
    const chars = textCharsByPage.get(s.page) ?? 0;
    if (s.hasImage && s.visibleChars < 20 && chars < 40 && !chartPages.includes(s.page)) unclear.add(s.page);
  }
  if (unclear.size) notices.push(notice('ocr_unclear', [...unclear]));
  if (result.status === 'partial_success') notices.push(notice('partial', []));

  return { blocks: blocks.filter(nonEmpty), notices, pageCount };
}

function nonEmpty(b: Block): boolean {
  if (b.type === 'table') return b.rows.length > 0 || !!b.header;
  return b.text.trim() !== '';
}

/**
 * Removes the strings pdfjs found to be hidden from Docling's text on the same page.
 * Matching ignores case and spacing. Pages are flagged either way, so if a string could
 * not be matched (Docling may have split or reworded it) the user still sees a warning.
 */
export function removeHiddenText(blocks: Block[], scans: PageScan[], notices: Notice[]): void {
  const pages: number[] = [];
  let any = false;
  let unmatched = false;
  for (const scan of scans) {
    if (!scan.hidden.length) continue;
    any = true;
    // page 0 = the file has no pages (Word): match hidden strings anywhere.
    const anyPage = scan.page === 0;
    if (!anyPage) pages.push(scan.page);
    for (const hiddenRaw of scan.hidden) {
      const hidden = squash(hiddenRaw);
      if (hidden.length < 3) continue;
      const pattern = looseMatch(hiddenRaw);
      let found = false;
      for (const b of blocks) {
        if (!anyPage && b.page !== scan.page && !(b.type === 'table' && b.rows.some((r) => r.page === scan.page))) continue;
        if (b.type === 'table') {
          const fix = (cells: string[]) => cells.map((c) => {
            const out = removeOnce(c, pattern);
            if (out !== null) found = true;
            return out ?? c;
          });
          if (b.header) b.header = fix(b.header);
          for (const r of b.rows) r.cells = fix(r.cells);
        } else {
          const out = removeOnce(b.text, pattern);
          if (out !== null) {
            b.text = out;
            found = true;
          }
        }
        if (found) break;
      }
      // Not removed: worry only if the start of it is still in the text (Docling drops
      // some hidden text itself, e.g. text placed off the page).
      if (!found) {
        const start = hidden.split(' ').slice(0, 3).join(' ');
        if (start.length >= 8 && blocks.some((b) => b.type !== 'table' && squash(b.text).includes(start))) unmatched = true;
      }
    }
  }
  if (any) {
    notices.push(
      notice('hidden_text', pages, unmatched ? ' Some of it could not be separated from the visible text, so take care with answers from these pages.' : ''),
    );
  }
}

/**
 * A pattern for `hidden` that ignores case and spacing. Built on the original string,
 * not a lowercased copy: lowercasing can change a string's length (e.g. 'İ'), so an
 * index found in a lowercased copy can point at the wrong place in the original.
 */
function looseMatch(hidden: string): RegExp {
  const words = removeInvisible(hidden).trim().split(/\s+/).map(escapeRegExp);
  return new RegExp(words.join('\\s+'), 'iu');
}

const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Removes the first match of `pattern`, or returns null if there is none. */
function removeOnce(text: string, pattern: RegExp): string | null {
  if (!pattern.test(text)) return null;
  return text.replace(pattern, ' ').replace(/\s+/g, ' ').trim();
}
