/**
 * Removes characters a reader can't see but an AI would read: Unicode's whole
 * "default ignorable" set. That covers zero-width characters, bidi controls, soft
 * hyphens, the byte-order mark, variation selectors, Hangul fillers and Unicode "tag"
 * characters (U+E0000-E007F), which can smuggle hidden instructions into normal text.
 */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

export function removeInvisible(s: string): string {
  return s.replace(INVISIBLE, '');
}

/** Collapses runs of spaces and tabs (not newlines) and trims. */
export function tidySpaces(s: string): string {
  return s.replace(/[ \t\f\v ]+/g, ' ').replace(/ *\n */g, '\n').trim();
}

/** "infor-\nmation" -> "information". Only joins at a line break before a lowercase letter. */
export function joinHyphenatedBreaks(s: string): string {
  return s.replace(/(\p{L})-[ \t]*\r?\n[ \t]*(\p{Ll})/gu, '$1$2');
}

/** HTML comments are invisible when Markdown is rendered, so they are dropped. */
export function removeHtmlComments(s: string): string {
  return s.replace(/<!--[\s\S]*?(-->|$)/g, '');
}

/** One-line clean-up for text that came from Docling (already in reading order). */
export function cleanInline(s: string): string {
  return removeInvisible(s).replace(/\s+/g, ' ').trim();
}

/**
 * Text compared without case, spacing or invisible-character differences (used to match
 * hidden strings, which pdfjs and Word report with invisible characters still in them).
 */
export function squash(s: string): string {
  return removeInvisible(s).replace(/\s+/g, ' ').trim().toLowerCase();
}
