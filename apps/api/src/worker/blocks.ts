/** The parser-neutral structure every file type is turned into before splitting. */

export type Notice = {
  kind: 'hidden_text' | 'ocr_unclear' | 'chart_not_read' | 'partial';
  pages: number[];
  message: string;
};

export type TableRow = { cells: string[]; page: number | null };

export type Block =
  | { type: 'heading'; level: number; text: string; page: number | null }
  | { type: 'paragraph'; text: string; page: number | null; listItem?: boolean }
  | { type: 'table'; header: string[] | null; rows: TableRow[]; page: number | null };

export type ParsedDocument = {
  blocks: Block[];
  notices: Notice[];
  pageCount: number | null;
};

function pageList(pages: number[]): string {
  const p = [...new Set(pages)].sort((a, b) => a - b);
  if (p.length === 1) return `page ${p[0]}`;
  return `pages ${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}`;
}

export function notice(kind: Notice['kind'], pages: number[], extra = ''): Notice {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const where = sorted.length ? pageList(sorted) : 'this file';
  const messages: Record<Notice['kind'], string> = {
    hidden_text: `Hidden text was found ${sorted.length ? `on ${where}` : 'in this file'} (for example white, tiny, invisible or off-page text). It was left out, so answers never use it.`,
    ocr_unclear: `The scanned text on ${where} could not be read clearly. Answers may miss or misread it.`,
    chart_not_read: `${where[0].toUpperCase()}${where.slice(1)} has a chart or image that was not read.`,
    partial: `Some parts of this file could not be read.`,
  };
  return { kind, pages: sorted, message: messages[kind] + extra };
}
