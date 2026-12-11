import { closePdf, openPdf, pdfjs } from '../lib/pdf.js';

/**
 * Finds text a reader can't see in a PDF, so it never reaches the AI (prompt injection
 * often hides instructions this way). Docling doesn't report text colour, so we replay
 * each page's drawing operators with pdfjs and track the state that decides visibility.
 *
 * Hidden when any of:
 * - invisible (render mode 3 or 7, a transparent fill, or fill opacity near 0), unless
 *   it is the OCR text layer of a scanned page: a full-page image and almost no visible
 *   text. That layer is invisible on purpose and must be kept, but a page that also
 *   shows real text is not a scan, so invisible text there is hidden;
 * - fill colour white or near-white, unless drawn over a filled non-white shape or an
 *   image (white text on a dark table header is legitimate);
 * - effective font size under 3 points;
 * - drawn outside the page box.
 */

export type PageScan = {
  page: number;
  hidden: string[]; // the hidden strings, one per text-showing operation
  visibleChars: number; // non-space characters of text we keep (native text layer)
  hasImage: boolean;
  fullPageImage: boolean;
};

type Matrix = [number, number, number, number, number, number];
type Box = { x0: number; y0: number; x1: number; y1: number };

const OPS = pdfjs.OPS;
const FILL_OPS = new Set<number>([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const IMAGE_OPS = new Set<number>([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat, OPS.paintSolidColorImageMask]);

function mul(m: Matrix, n: Matrix): Matrix {
  // m then n (row-vector convention used by PDF: p' = p * m * n)
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function apply(m: Matrix, x: number, y: number): [number, number] {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

function boxOf(m: Matrix, x0: number, y0: number, x1: number, y1: number): Box {
  const pts = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

function asMatrix(args: unknown[]): Matrix {
  const a = (Array.isArray(args[0]) || ArrayBuffer.isView(args[0]) ? args[0] : args) as ArrayLike<number>;
  return [a[0], a[1], a[2], a[3], a[4], a[5]].map(Number) as Matrix;
}

/** Fill colours: pdfjs turns every gray, RGB, CMYK and colour-space fill into setFillRGBColor
 * with a '#rrggbb' string. Patterns stay null ("not white"). */
const isNearWhite = (fill: string | null) =>
  !!fill && /^#[0-9a-f]{6}$/i.test(fill) && [1, 3, 5].every((i) => parseInt(fill.slice(i, i + 2), 16) / 255 >= 0.92);

/** A scanned page's OCR layer: invisible text is kept only when other visible text is below this. */
const OCR_PAGE_MAX_VISIBLE_CHARS = 100;

type Glyph = { unicode?: string; width?: number; isSpace?: boolean } | number | null;

type GState = { ctm: Matrix; fill: string | null; fillAlpha: number; renderMode: number; fontSize: number; charSpacing: number; wordSpacing: number; hScale: number; rise: number; leading: number };

type TextRun = { text: string; x: number; y: number; size: number; invisible: boolean; nearWhite: boolean };

export async function scanPdf(bytes: Buffer): Promise<PageScan[]> {
  const doc = await openPdf(bytes);
  const result: PageScan[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const [vx0, vy0, vx1, vy1] = page.view;
      const pageArea = (vx1 - vx0) * (vy1 - vy0);
      const ops = await page.getOperatorList();

      let gs: GState = { ctm: [1, 0, 0, 1, 0, 0], fill: '#000000', fillAlpha: 1, renderMode: 0, fontSize: 0, charSpacing: 0, wordSpacing: 0, hScale: 1, rise: 0, leading: 0 };
      const stack: GState[] = [];
      let tm: Matrix = [1, 0, 0, 1, 0, 0];
      let tlm: Matrix = [1, 0, 0, 1, 0, 0];
      const filled: Box[] = []; // non-white shapes and images
      const runs: TextRun[] = [];
      let hasImage = false;
      let fullPageImage = false;
      let lastPathBox: Box | null = null;

      const moveLine = (tx: number, ty: number) => {
        tlm = mul([1, 0, 0, 1, tx, ty], tlm);
        tm = tlm;
      };
      const show = (glyphs: Glyph[]) => {
        const m = mul([gs.hScale, 0, 0, 1, 0, gs.rise], mul(tm, gs.ctm));
        const [x, y] = apply(m, 0, 0);
        const size = Math.abs(gs.fontSize) * Math.hypot(m[2], m[3]);
        let text = '';
        let advance = 0;
        for (const g of glyphs) {
          if (typeof g === 'number') {
            advance -= (g / 1000) * gs.fontSize;
          } else if (g) {
            text += g.unicode ?? '';
            advance += ((g.width ?? 0) / 1000) * gs.fontSize + gs.charSpacing + (g.isSpace ? gs.wordSpacing : 0);
          }
        }
        const invisible = gs.renderMode === 3 || gs.renderMode === 7 || gs.fill === 'transparent' || gs.fillAlpha < 0.1;
        runs.push({ text, x, y, size, invisible, nearWhite: isNearWhite(gs.fill) });
        tm = mul([1, 0, 0, 1, advance * gs.hScale, 0], tm);
      };

      for (let i = 0; i < ops.fnArray.length; i++) {
        const fn = ops.fnArray[i];
        const args = (ops.argsArray[i] ?? []) as unknown[];
        switch (fn) {
          case OPS.save:
            stack.push({ ...gs });
            break;
          case OPS.restore:
            gs = stack.pop() ?? gs;
            break;
          case OPS.transform:
            gs.ctm = mul(asMatrix(args), gs.ctm);
            break;
          case OPS.paintFormXObjectBegin:
            stack.push({ ...gs });
            if (args[0]) gs.ctm = mul(asMatrix([args[0]]), gs.ctm);
            break;
          case OPS.paintFormXObjectEnd:
            gs = stack.pop() ?? gs;
            break;
          case OPS.setFillRGBColor:
            gs.fill = typeof args[0] === 'string' ? args[0] : null;
            break;
          case OPS.setFillColorN:
            gs.fill = null; // a pattern: not white
            break;
          case OPS.setFillTransparent:
            gs.fill = 'transparent';
            break;
          case OPS.setGState:
            // Graphics-state dictionaries can set fill opacity and the font size too.
            for (const [key, value] of (args[0] ?? []) as [string, unknown][]) {
              if (key === 'ca') gs.fillAlpha = Number(value);
              else if (key === 'Font' && Array.isArray(value)) gs.fontSize = Number(value[1]);
            }
            break;
          case OPS.setTextRenderingMode:
            gs.renderMode = Number(args[0]);
            break;
          case OPS.setFont:
            gs.fontSize = Number(args[1]);
            break;
          case OPS.setCharSpacing:
            gs.charSpacing = Number(args[0]);
            break;
          case OPS.setWordSpacing:
            gs.wordSpacing = Number(args[0]);
            break;
          case OPS.setHScale:
            gs.hScale = Number(args[0]) / 100;
            break;
          case OPS.setTextRise:
            gs.rise = Number(args[0]);
            break;
          case OPS.setLeading:
            gs.leading = Number(args[0]);
            break;
          case OPS.beginText:
            tm = [1, 0, 0, 1, 0, 0];
            tlm = [1, 0, 0, 1, 0, 0];
            break;
          case OPS.setTextMatrix:
            tm = tlm = asMatrix(args);
            break;
          case OPS.moveText:
            moveLine(Number(args[0]), Number(args[1]));
            break;
          case OPS.setLeadingMoveText:
            gs.leading = -Number(args[1]);
            moveLine(Number(args[0]), Number(args[1]));
            break;
          case OPS.nextLine:
            moveLine(0, -gs.leading);
            break;
          case OPS.showText:
          case OPS.showSpacedText:
            show(args[0] as Glyph[]);
            break;
          case OPS.nextLineShowText:
            moveLine(0, -gs.leading);
            show(args[0] as Glyph[]);
            break;
          case OPS.nextLineSetSpacingShowText:
            gs.wordSpacing = Number(args[0]);
            gs.charSpacing = Number(args[1]);
            moveLine(0, -gs.leading);
            show(args[2] as Glyph[]);
            break;
          case OPS.constructPath: {
            // pdfjs 5+: [paintOp, pathData, minMax]; minMax is in user space.
            const minMax = args[2] as ArrayLike<number> | null;
            lastPathBox = minMax && minMax.length >= 4 ? boxOf(gs.ctm, minMax[0], minMax[1], minMax[2], minMax[3]) : null;
            if (FILL_OPS.has(Number(args[0])) && lastPathBox && !isNearWhite(gs.fill)) filled.push(lastPathBox);
            break;
          }
          default:
            if (FILL_OPS.has(fn)) {
              if (lastPathBox && !isNearWhite(gs.fill)) filled.push(lastPathBox);
            } else if (IMAGE_OPS.has(fn)) {
              const box = boxOf(gs.ctm, 0, 0, 1, 1);
              hasImage = true;
              filled.push(box);
              const area = (Math.min(box.x1, vx1) - Math.max(box.x0, vx0)) * (Math.min(box.y1, vy1) - Math.max(box.y0, vy0));
              if (area >= 0.8 * pageArea) fullPageImage = true;
            }
        }
      }

      // First everything hidden for reasons other than invisibility, then decide whether the
      // invisible text is a scan's OCR layer (full-page image, almost no visible text).
      const judged = runs
        .map((r) => {
          const chars = r.text.replace(/\s/g, '').length;
          const offPage = r.x < vx0 - 1 || r.x > vx1 + 1 || r.y < vy0 - 1 || r.y > vy1 + 1;
          const tiny = r.size < 3;
          const onBackground = filled.some((b) => r.x >= b.x0 - 1 && r.x <= b.x1 + 1 && r.y >= b.y0 - 1 && r.y <= b.y1 + 1);
          const whiteOnWhite = r.nearWhite && !r.invisible && !onBackground;
          return { r, chars, hidden: offPage || tiny || whiteOnWhite };
        })
        .filter((j) => j.chars > 0);
      const shownChars = judged.reduce((n, j) => n + (j.hidden || j.r.invisible ? 0 : j.chars), 0);
      const ocrLayer = fullPageImage && shownChars < OCR_PAGE_MAX_VISIBLE_CHARS;
      const hidden: string[] = [];
      let visibleChars = 0;
      for (const j of judged) {
        if (j.hidden || (j.r.invisible && !ocrLayer)) hidden.push(j.r.text);
        else visibleChars += j.chars;
      }
      result.push({ page: p, hidden, visibleChars, hasImage, fullPageImage });
      page.cleanup();
    }
  } finally {
    await closePdf(doc);
  }
  return result;
}
