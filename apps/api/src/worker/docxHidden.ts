import { inflateRawSync } from 'node:zlib';
import { DOMParser, type Element, type Node } from '@xmldom/xmldom';
import type { PageScan } from './hiddenText.js';

/**
 * Finds text a reader can't see in a Word file, so it never reaches the AI. Docling
 * returns hidden Word text as normal text, and because it really is in the document,
 * the quote check alone can't stop an AI from quoting it.
 *
 * A .docx is a zip of XML parts. They are parsed as XML with namespaces, so attribute
 * order, prefixes, spacing and empty-element forms can't hide a property from us. A run
 * of text (<w:r>) is hidden when its properties say:
 * - <w:vanish/> or <w:specVanish/> (Word's "hidden" font setting), unless switched off;
 * - a white or near-white colour (or the theme's background colour), unless the run or
 *   its table cell has a non-white background (white text on a dark table header is
 *   legitimate);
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

/** WordprocessingML namespaces: transitional (what Word writes) and strict. */
const W_NS = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);

const isW = (n: Node | null, name: string): n is Element =>
  !!n && n.nodeType === 1 && (n as Element).localName === name && W_NS.has((n as Element).namespaceURI ?? '');

/** The first child element <w:name> of `el`. */
function child(el: Element | null | undefined, name: string): Element | undefined {
  for (let n = el?.firstChild ?? null; n; n = n.nextSibling) if (isW(n, name)) return n;
  return undefined;
}

/** The w:-namespaced attribute `name` (e.g. w:val), or null. */
const attr = (el: Element | undefined, name: string): string | null =>
  el ? el.getAttributeNS(el.namespaceURI, name) || null : null;

/** The closest ancestor <w:name> of `el`. */
function closest(el: Element, name: string): Element | undefined {
  for (let n = el.parentNode; n; n = n.parentNode) if (isW(n, name)) return n;
  return undefined;
}

function hiddenRuns(xml: string): string[] {
  // Broken XML fails the file (closed, not open). Errors are thrown, never logged: the
  // parser's default would print them, with document text, to the console.
  const parser = new DOMParser({
    locator: false,
    onError: (level) => {
      if (level !== 'warning') throw new Error('invalid Word XML');
    },
  });
  const doc = parser.parseFromString(xml, 'text/xml');
  const out: string[] = [];
  // Hidden runs next to each other in one paragraph are joined, because Docling joins the
  // paragraph's runs into one string and an instruction is often split across runs.
  let para: Element | undefined;
  let current = '';
  const flush = () => {
    if (current) out.push(current);
    current = '';
  };
  const runs = doc.getElementsByTagNameNS('*', 'r');
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (!isW(run, 'r')) continue;
    const p = closest(run, 'p');
    if (p !== para) {
      flush();
      para = p;
    }
    const text = runText(run);
    if (!text) continue;
    if (isHidden(run)) current += text;
    else flush();
  }
  flush();
  return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** The run's own <w:t> text (not text of a text box nested inside it). */
function runText(run: Element): string {
  let text = '';
  for (let n = run.firstChild; n; n = n.nextSibling) if (isW(n, 't')) text += n.textContent ?? '';
  return text;
}

/** A toggle property such as <w:vanish/>: on unless its w:val says off. */
const isOn = (el: Element | undefined) => !!el && !['false', '0', 'off'].includes(attr(el, 'val') ?? 'true');

function isHidden(run: Element): boolean {
  const props = child(run, 'rPr');
  if (!props) return false;
  if (isOn(child(props, 'vanish')) || isOn(child(props, 'specVanish'))) return true;
  const size = attr(child(props, 'sz'), 'val');
  if (size !== null && Number(size) < 6) return true;
  const colour = child(props, 'color');
  const theme = attr(colour, 'themeColor');
  if (!nearWhite(attr(colour, 'val')) && theme !== 'background1' && theme !== 'light1') return false;
  // White text: visible only on a non-white background (the run's, or its table cell's).
  if ((attr(child(props, 'highlight'), 'val') ?? 'none') !== 'none') return false;
  if (darkFill(child(props, 'shd'))) return false;
  const cell = closest(run, 'tc');
  return !darkFill(child(child(cell, 'tcPr'), 'shd'));
}

const darkFill = (shd: Element | undefined) => {
  const fill = attr(shd, 'fill');
  return !!fill && /^[0-9A-Fa-f]{6}$/.test(fill) && !nearWhite(fill);
};

function nearWhite(hex: string | null): boolean {
  if (!hex || !/^[0-9A-Fa-f]{6}$/.test(hex)) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r >= 0xf0 && g >= 0xf0 && b >= 0xf0;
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
