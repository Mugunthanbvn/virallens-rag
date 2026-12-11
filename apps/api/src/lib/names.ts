/**
 * Name matching for "Is this a new version of ...?". Names are reduced to their core
 * words: lowercase, no extension, no version-ish tokens (v2, final, copy, (1), dates),
 * no separators. Two names match when equal or very close (edit-distance ratio >= 0.85).
 */

const VERSIONISH = new Set([
  'final', 'finalfinal', 'copy', 'draft', 'new', 'old', 'latest', 'updated', 'update', 'revised',
  'rev', 'version', 'ver', 'v', 'edit', 'edited', 'clean', 'signed', 'scan', 'scanned',
]);

export function stripExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{1,8}$/i, '');
}

export function normaliseName(name: string): string {
  let s = stripExtension(name.normalize('NFKC').toLowerCase());
  s = s
    .replace(/\(\s*\d+\s*\)/g, ' ') // "(1)"
    .replace(/\b\d{4}[-_. ]?\d{1,2}[-_. ]?\d{1,2}\b/g, ' ') // 2026-01-31, 20260131
    .replace(/\b\d{1,2}[-_. ]\d{1,2}[-_. ]\d{2,4}\b/g, ' ') // 31.01.2026
    .replace(/\b(19|20)\d{2}\b/g, ' '); // a bare year
  const words = s
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .filter((w) => !VERSIONISH.has(w))
    .filter((w) => !/^v\d+(\.\d+)*$/.test(w) && !/^(rev|ver|version|r)\d+$/.test(w) && !/^\d{1,2}$/.test(w));
  return words.join(' ');
}

export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

export function namesLookAlike(a: string, b: string): boolean {
  const x = normaliseName(a);
  const y = normaliseName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const ratio = 1 - editDistance(x, y) / Math.max(x.length, y.length);
  return ratio >= 0.85;
}
