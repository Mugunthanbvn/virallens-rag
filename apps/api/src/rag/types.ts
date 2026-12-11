// Shapes shared by the answer pipeline and the chats routes. They follow docs/api.md exactly.

export type Claim = {
  text: string;
  quote: string;
  chunkId: string;
  documentId: string;
  documentName: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
};

export type Closest = { chunkId: string; documentName: string; pageStart: number | null; snippet: string };

export type NotSearched = { documentId: string; name: string; reason: 'processing' | 'failed' };

export type AnswerContent = {
  status: 'answered' | 'not_found' | 'error' | 'removed';
  claims: Claim[];
  droppedCount: number;
  missing: string | null;
  closest: Closest[];
  notSearched: NotSearched[];
  partialRead: boolean;
  basedOnOlderVersion: boolean;
  errorMessage: string | null;
};

export type Stage = 'planning' | 'searching' | 'answering' | 'checking' | 'saving';

/** A chunk as loaded for search or summary: everything needed to show it to the AI and to cite it. */
export type Passage = {
  chunkId: string;
  documentId: string;
  versionId: string;
  documentName: string;
  versionNo: number;
  label: string;
  body: string;
  kind: 'text' | 'table';
  pageStart: number | null;
  pageEnd: number | null;
};

export function emptyAnswer(status: AnswerContent['status']): AnswerContent {
  return {
    status,
    claims: [],
    droppedCount: 0,
    missing: null,
    closest: [],
    notSearched: [],
    partialRead: false,
    basedOnOlderVersion: false,
    errorMessage: null,
  };
}
