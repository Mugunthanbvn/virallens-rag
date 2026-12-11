import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// Document text and model output are untrusted: they render as plain text only
// (CLAUDE.md rule 5). These rules stop raw HTML from creeping in.
const noRawHtml = 'Render document text and model output as plain text (CLAUDE.md rule 5).';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Sign-out, account deletion and a 401 do a full page load on purpose, so no cached user
      // data survives in memory.
      '@next/next/no-location-assign-relative-destination': 'off',
      'react/no-danger': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: "AssignmentExpression > MemberExpression.left[property.name=/^(innerHTML|outerHTML)$/]",
          message: noRawHtml,
        },
        {
          selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
          message: noRawHtml,
        },
      ],
    },
  },
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts']),
]);
