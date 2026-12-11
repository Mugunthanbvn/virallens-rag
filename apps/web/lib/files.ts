// Which files can be uploaded. The API enforces the same limits (docs/api.md).

export const ACCEPT = '.pdf,.docx,.txt,.md,.csv';
const ALLOWED_EXTENSIONS = ['pdf', 'docx', 'txt', 'md', 'csv'];
export const MAX_FILE_MB = 25;
const MAX_FILE_BYTES = MAX_FILE_MB * 1024 * 1024;

export const FILE_TYPES_TEXT = 'PDF, DOCX, TXT, MD or CSV';
/** "PDF, DOCX, TXT, MD or CSV · up to 25 MB" */
export const FILE_LIMITS_TEXT = `${FILE_TYPES_TEXT} · up to ${MAX_FILE_MB} MB`;

/** Why this file can't be uploaded, or null if it can. */
export function checkFile(file: File): string | null {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!ALLOWED_EXTENSIONS.includes(ext)) return `“${file.name}” can't be uploaded. Use ${FILE_TYPES_TEXT} files.`;
  if (file.size > MAX_FILE_BYTES) return `“${file.name}” is larger than ${MAX_FILE_MB} MB.`;
  if (file.size === 0) return `“${file.name}” is empty.`;
  return null;
}
