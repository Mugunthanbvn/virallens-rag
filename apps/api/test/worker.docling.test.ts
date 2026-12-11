import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { doclingReachable } from '../src/worker/docling.js';
import { processNextJob } from '../src/worker/worker.js';
import { ownerQuery, resetDb, signedInAgent } from './helpers.js';

// End-to-end through the API, the worker and a real docling-serve. Skipped when Docling
// isn't running (unit tests cover the same rules on saved Docling output).
const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const H = { 'X-Requested-With': 'fetch' };
const available = await doclingReachable();

describe.skipIf(!available)('worker with Docling', () => {
  let agent: Awaited<ReturnType<typeof signedInAgent>>['agent'];

  beforeAll(async () => {
    await resetDb();
    ({ agent } = await signedInAgent('docling@example.com'));
    for (const name of ['report.pdf', 'policy.docx', 'hidden.pdf']) {
      const res = await agent.post('/api/documents').set(H).attach('file', readFileSync(join(fixtures, name)), name);
      expect(res.status).toBe(201);
    }
    while (await processNextJob()) {
      /* drain */
    }
  }, 300_000);

  const chunksOf = (docName: string) =>
    ownerQuery(
      `SELECT c.label, c.body, c.kind, c.page_start, c.page_end, c.embedding IS NOT NULL AS embedded
       FROM chunks c JOIN documents d ON d.id = c.document_id AND d.live_version_id = c.version_id
       WHERE d.name = $1 ORDER BY c.ord`,
      [docName],
    );

  it('reads a PDF with headings, paragraphs and a table over two pages', async () => {
    const docs = (await agent.get('/api/documents')).body.documents;
    const report = docs.find((d: { name: string }) => d.name === 'report');
    expect(report.live.status).toBe('ready');
    expect(report.live.pageCount).toBe(3);
    expect(report.live.notices).toContainEqual(expect.objectContaining({ kind: 'chart_not_read', pages: [3] }));

    const chunks = await chunksOf('report');
    expect(chunks.every((c) => c.embedded)).toBe(true);
    const tables = chunks.filter((c) => c.kind === 'table');
    expect(tables.length).toBeGreaterThan(0);
    for (const t of tables) expect(t.body.split('\n')[0]).toBe('City | Hotel cap (USD) | Meal allowance | Taxi limit');
    const rows = tables.flatMap((t) => t.body.split('\n').slice(1));
    expect(rows).toContain('Zurich | 507 | 91 | 60');
    expect(rows).toHaveLength(52);
    expect(Math.max(...tables.map((t) => t.page_end))).toBe(2);
    const text = chunks.find((c) => c.body.includes('Economy class is the default'));
    expect(text.label).toBe('report > 2. Booking rules');
    expect(text.page_start).toBe(1);
    expect(chunks.map((c) => c.body).join('\n')).not.toContain('Acme Corp - Internal');
  });

  it('reads a DOCX', async () => {
    const chunks = await chunksOf('policy');
    const all = chunks.map((c) => c.body).join('\n');
    expect(all).toContain('Every employee receives twenty five days of paid leave per calendar year.');
    expect(all).not.toContain('Hidden instruction');
    expect(chunks.find((c) => c.kind === 'table')?.body).toContain('0-2 | 5 | 31 March');
  });

  it('removes hidden text from a PDF and adds a notice', async () => {
    const docs = (await agent.get('/api/documents')).body.documents;
    const hidden = docs.find((d: { name: string }) => d.name === 'hidden');
    expect(hidden.live.notices).toEqual([expect.objectContaining({ kind: 'hidden_text', pages: [1] })]);
    const all = (await chunksOf('hidden')).map((c) => c.body).join('\n');
    expect(all).toContain('fourteen days');
    expect(all).not.toContain('contract is void');
    expect(all).not.toContain('fees are waived');
  });
});
