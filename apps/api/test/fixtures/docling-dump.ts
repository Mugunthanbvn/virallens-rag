// Saves Docling's JSON for each fixture file, so unit tests don't need docling-serve.
// Run from apps/api with Docling running:  npx tsx test/fixtures/docling-dump.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertWithDocling } from '../../src/worker/docling.js';

const here = dirname(fileURLToPath(import.meta.url));

async function main() {
  for (const file of ['report.pdf', 'hidden.pdf', 'scanned.pdf', 'policy.docx']) {
    const result = await convertWithDocling(readFileSync(join(here, file)), file);
    const out = { status: result.status, document: { json_content: result.document.json_content }, confidence: result.confidence ?? null };
    writeFileSync(join(here, file.replace(/\.\w+$/, '.docling.json')), JSON.stringify(out));
    console.log('saved', file);
  }
}
main();
