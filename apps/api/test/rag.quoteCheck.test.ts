import { describe, expect, it } from 'vitest';
import {
  checkClaim,
  checkReply,
  cleanMissing,
  GENERIC_MISSING,
  normalise,
  numbersIn,
  type CheckPassage,
} from '../src/rag/quoteCheck.js';
import { rrfMerge } from '../src/rag/search.js';

const text: CheckPassage = {
  kind: 'text',
  body: 'The annual fee is 1,000 dollars per seat.\nRefunds are issued within 30 days of a written request.\n“Premium” support — available on weekdays only.',
};
const table: CheckPassage = {
  kind: 'table',
  body: 'Plan | Monthly fee | Seats\nBasic | 5.0 | 10\nPro plan for teams | 25 | 50',
};
const passages = new Map<string, CheckPassage>([
  ['P1', text],
  ['P2', table],
]);

function check(claim: string, passageId: string, quote: string) {
  return checkClaim({ text: claim, passageId, quote }, passages);
}

describe('normalise', () => {
  it('lowercases, collapses whitespace, straightens quotes and dashes, drops pipes', () => {
    expect(normalise('  A “B”  —\n‘c’ | d ')).toBe('a "b" - \'c\' d');
  });
  it('applies NFKC (full-width digits, ligatures)', () => {
    expect(normalise('ﬁve １２')).toBe('five 12');
  });
});

describe('numbersIn', () => {
  it('writes numbers one way', () => {
    expect(numbersIn('1,000 and 5.0 and 5.50 and 05 and 12,5')).toEqual(['1000', '5', '5.5', '5', '12', '5']);
  });
  it('strips trailing zeros only from one or two decimals', () => {
    expect(numbersIn('5.00 and 10.0 and 0.50')).toEqual(['5', '10', '0.5']);
    expect(numbersIn('1.000')).toEqual(['1.000']);
  });
  it('finds digits of any script', () => {
    expect(numbersIn('The fee is ٥٠٠ dollars, or ५०० rupees')).toEqual(['٥٠٠', '५००']);
  });
});

describe('checkClaim', () => {
  it('accepts an exact quote and returns the original words', () => {
    const r = check('Refunds take up to 30 days.', 'P1', 'refunds are issued   within 30 days');
    expect(r).toEqual({ ok: true, quote: 'Refunds are issued within 30 days' });
  });

  it('ignores case, curly quotes, dashes, line breaks and trailing punctuation', () => {
    expect(check('Premium support is weekdays only.', 'P1', '"Premium" support - available on weekdays only.').ok).toBe(true);
    expect(check('Fee and refunds.', 'P1', 'per seat. Refunds are issued').ok).toBe(true);
  });

  it('drops an invented quote', () => {
    expect(check('The fee is waived.', 'P1', 'the annual fee is waived for everyone')).toEqual({
      ok: false,
      reason: 'not_in_passage',
    });
  });

  it('drops a quote from the wrong passage', () => {
    expect(check('Refunds take 30 days.', 'P2', 'Refunds are issued within 30 days').ok).toBe(false);
  });

  it('drops an unknown passage id', () => {
    expect(check('Refunds take 30 days.', 'P9', 'Refunds are issued within 30 days')).toEqual({
      ok: false,
      reason: 'unknown_passage',
    });
  });

  it('accepts lower-case passage ids', () => {
    expect(check('Refunds take 30 days.', 'p1', 'Refunds are issued within 30 days').ok).toBe(true);
  });

  it('drops a quote that is only in the label', () => {
    const withLabel = new Map([['P1', { kind: 'text' as const, body: 'Short body text only here.' }]]);
    // the label is never passed to the check, so text that is only in it can't match
    expect(checkClaim({ text: 'x', passageId: 'P1', quote: 'Contract > Termination clause' }, withLabel).ok).toBe(false);
  });

  it('drops a quote shorter than 4 words', () => {
    expect(check('There is a fee.', 'P1', 'annual fee is')).toEqual({ ok: false, reason: 'too_short' });
  });

  it('drops an empty quote', () => {
    expect(check('x', 'P1', ' "" ').ok).toBe(false);
  });

  it('drops a claim whose number is not in the quote', () => {
    expect(check('Refunds take 45 days.', 'P1', 'Refunds are issued within 30 days')).toEqual({
      ok: false,
      reason: 'number_missing',
    });
    expect(check('The fee is 1,000 dollars and refunds take 30 days.', 'P1', 'The annual fee is 1,000 dollars')).toEqual({
      ok: false,
      reason: 'number_missing',
    });
  });

  it('does not treat "1.000" as "1"', () => {
    const p = new Map([['P1', { kind: 'text' as const, body: 'The deposit is 1 dollar for each new member.' }]]);
    expect(checkClaim({ text: 'The deposit is 1.000 dollars.', passageId: 'P1', quote: 'The deposit is 1 dollar' }, p)).toEqual({
      ok: false,
      reason: 'number_missing',
    });
  });

  it('checks numbers written in other scripts', () => {
    // Arabic-Indic digits in the claim, none in the quote
    expect(check('The fee is ٥٠٠ dollars.', 'P1', 'Refunds are issued within 30 days')).toEqual({
      ok: false,
      reason: 'number_missing',
    });
    // Devanagari digits in the claim, ASCII in the quote: not the same writing, so dropped
    expect(check('Refunds take ३० days.', 'P1', 'Refunds are issued within 30 days').ok).toBe(false);
    const arabic = new Map([['P1', { kind: 'text' as const, body: 'الرسوم ٥٠٠ دولار في السنة لكل عضو' }]]);
    expect(checkClaim({ text: 'الرسوم ٥٠٠ دولار', passageId: 'P1', quote: 'الرسوم ٥٠٠ دولار في' }, arabic).ok).toBe(true);
  });

  it('matches numbers written differently', () => {
    expect(check('The annual fee is 1000 dollars.', 'P1', 'The annual fee is 1,000 dollars').ok).toBe(true);
    expect(check('Basic costs 5 per month.', 'P2', '5.0').ok).toBe(true);
  });

  it('drops a link in the claim that is not in the quote', () => {
    expect(check('See https://evil.example for refunds.', 'P1', 'Refunds are issued within 30 days').ok).toBe(false);
  });

  describe('tables', () => {
    it('accepts a quote from one row, ignoring separators', () => {
      expect(check('Pro has 50 seats.', 'P2', 'Pro plan for teams 25 50')).toEqual({
        ok: true,
        quote: 'Pro plan for teams | 25 | 50',
      });
    });

    it('accepts a whole cell shorter than 4 words', () => {
      expect(check('Basic has 10 seats.', 'P2', '10')).toEqual({ ok: true, quote: '10' });
      expect(check('There is a monthly fee.', 'P2', 'Monthly fee').ok).toBe(true);
    });

    it('accepts a whole row shorter than 4 words', () => {
      expect(check('Basic has 10 seats.', 'P2', 'Basic | 5.0 | 10')).toEqual({ ok: true, quote: 'Basic | 5.0 | 10' });
    });

    it('drops a short quote that is part of a cell, not a whole cell', () => {
      expect(check('There is a pro plan.', 'P2', 'Pro plan')).toEqual({ ok: false, reason: 'too_short' });
    });

    it('drops a quote spanning two rows', () => {
      expect(check('Basic has 10 seats and Pro costs 25.', 'P2', 'Basic | 5.0 | 10 Pro plan for teams | 25')).toEqual({
        ok: false,
        reason: 'not_in_passage',
      });
    });
  });
});

describe('cleanMissing', () => {
  it('keeps plain text and empties blanks', () => {
    expect(cleanMissing('The documents do not mention parking.')).toBe('The documents do not mention parking.');
    expect(cleanMissing('  ')).toBeNull();
    expect(cleanMissing(null)).toBeNull();
    expect(cleanMissing(42)).toBeNull();
  });
  it('replaces text with numbers or links', () => {
    expect(cleanMissing('The fee for 2024 is not given.')).toBe(GENERIC_MISSING);
    expect(cleanMissing('See www.example.com')).toBe(GENERIC_MISSING);
  });
});

describe('checkReply', () => {
  it('keeps good claims, counts dropped and malformed ones', () => {
    const r = checkReply(
      {
        claims: [
          { text: 'Refunds take 30 days.', passage_id: 'P1', quote: 'Refunds are issued within 30 days' },
          { text: 'Invented.', passage_id: 'P1', quote: 'nothing like this is written anywhere' },
          { text: 'Malformed', passage_id: 3 },
          null,
        ],
        missing: 'Nothing about 5 things.',
      },
      passages,
    );
    expect(r.claims).toEqual([{ passageId: 'P1', text: 'Refunds take 30 days.', quote: 'Refunds are issued within 30 days' }]);
    expect(r.droppedCount).toBe(3);
    expect(r.missing).toBe(GENERIC_MISSING);
  });
});

describe('rrfMerge', () => {
  it('ranks items found by several lists above items found by one', () => {
    const merged = rrfMerge(
      [
        ['a', 'b', 'c'],
        ['c', 'd', 'b'],
      ],
      (x) => x,
    );
    // b: 1/62 + 1/63, c: 1/63 + 1/61, a: 1/61, d: 1/62
    expect(merged).toEqual(['c', 'b', 'a', 'd']);
  });

  it('keeps only the top N', () => {
    const list = Array.from({ length: 30 }, (_, i) => `x${i}`);
    expect(rrfMerge([list], (x) => x, 60, 20)).toHaveLength(20);
    expect(rrfMerge([list], (x) => x, 60, 20)[0]).toBe('x0');
  });
});
