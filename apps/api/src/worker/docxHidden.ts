import { inflateRawSync } from 'node:zlib';
import type { PageScan } from './hiddenText.js';

/**
 * Finds text a reader can't see in a Word file, so it never reaches the AI. Docling
 * returns hidden Word text as normal text, and because it really is in the document,
 * the quote check alone can't stop an AI from quoting it.
 *
 * A .docx is a zip of XML parts. A run of text (<w:r>) is hidden when its properties say:
 * - <w:vanish/> or <w:specVanish/> (Word's "hidden" font setting);
 * - a white or near-white colour, unless the run or its table cell has a non-white
 *   background (white text on a dark table header is legitimate);
 * - a size under 3 points (<w:sz w:val> is in half-points, so under 6).
 *
 * Not covered: hiding through a named character style. Returns one scan with page 0,
 * meaning "anywhere in the file", for removeHiddenText().
 */
export function scanDocx(bytes: Buffer): PageScan[] {
  const parts = readZipParts(bytes, (name) =>
    /^word\/(document|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(name),
  );
  const hidden: string[] = [];
  for (const xml of parts.values()) hidden.push(...hiddenRuns(xml));
  return [{ page: 0, hidden, visibleChars: 0, hasImage: false, fullPageImage: false }];
}

function hiddenRuns(xml: string): string[] {
  const out: string[] = [];
  // Hidden runs next to each other in one paragraph are joined, because Docling joins the
  // paragraph's runs into one string and an instruction is often split across runs.
  for (const para of xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []) {
    let current = '';
    for (const run of para.match(/<w:r[ >][\s\S]*?<\/w:r>/g) ?? []) {
      const text = runText(run);
      if (!text) continue;
      if (isHidden(run, xml, xml.indexOf(para))) {
        current += text;
      } else if (current) {
        out.push(current);
        current = '';
      }
    }
    if (current) out.push(current);
  }
  return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

function runText(run: string): string {
  return [...run.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => decodeXml(m[1])).join('');
}

function isHidden(run: string, xml: string, paraAt: number): boolean {
  const props = run.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] ?? '';
  if (/<w:(spec)?[vV]anish(\s*\/>|\s+w:val="(true|1|on)"\s*\/>)/.test(props)) return true;
  const size = props.match(/<w:sz\s+w:val="(\d+)"/);
  if (size && Number(size[1]) < 6) return true;
  const colour = props.match(/<w:color\s+w:val="([0-9A-Fa-f]{6})"/)?.[1];
  if (colour && nearWhite(colour)) {
    const runFill = props.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/)?.[1];
    const highlighted = /<w:highlight\s+w:val="(?!none)/.test(props);
    if (highlighted || (runFill && !nearWhite(runFill))) return false;
    const cellFill = enclosingCellFill(xml, paraAt);
    if (cellFill && !nearWhite(cellFill)) return false;
    return true;
  }
  return false;
}

/** The background fill of the table cell containing position `at`, if any. */
function enclosingCellFill(xml: string, at: number): string | undefined {
  const open = Math.max(xml.lastIndexOf('<w:tc>', at), xml.lastIndexOf('<w:tc ', at));
  const close = xml.lastIndexOf('</w:tc>', at);
  if (open < 0 || open < close) return undefined;
  const cellProps = xml.slice(open, at).match(/<w:tcPr>([\s\S]*?)<\/w:tcPr>/)?.[1] ?? '';
  return cellProps.match(/<w:shd\b[^>]*w:fill="([0-9A-Fa-f]{6})"/)?.[1];
}

function nearWhite(hex: string): boolean {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r >= 0xf0 && g >= 0xf0 && b >= 0xf0;
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

/** Minimal zip reader (central directory, stored or deflated entries). No extra package. */
export function readZipParts(buf: Buffer, want: (name: string) => boolean): Map<string, string> {
  const out = new Map<string, string>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + compSize);
    // Cap the unzipped size so a zip bomb can't exhaust memory.
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: 50 * 1024 * 1024 }) : null;
    if (data) out.set(name, data.toString('utf8'));
  }
  return out;
}
