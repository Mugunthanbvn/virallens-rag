import { splitSentences } from '../worker/split.js';

export type Section = {
  chunkId: string;
  label: string;
  kind: 'text' | 'table';
  body: string;
  pageStart: number | null;
  pageEnd: number | null;
};

const sameParagraph = (a: Section, b: Section) =>
  a.kind === 'text' && b.kind === 'text' && a.label === b.label && a.pageStart === b.pageStart && a.pageEnd === b.pageEnd;

/**
 * For reading a whole document. A long paragraph is stored as pieces that each start with
 * the last sentence of the piece before (see splitLong in worker/split.ts). Drop that repeat.
 */
export function removeOverlaps(sections: Section[]): Section[] {
  return sections.map((s, i) => {
    const prev = sections[i - 1];
    if (!prev || !sameParagraph(prev, s)) return s;
    const repeated = splitSentences(prev.body).at(-1);
    if (!repeated || !s.body.startsWith(`${repeated} `)) return s;
    return { ...s, body: s.body.slice(repeated.length + 1) };
  });
}
