import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { ACCEPT, checkFile } from '@/lib/files';
import { keys, type DocumentsData } from '@/lib/queries';

type Match = { id: string; name: string };
export type VersionAnswer = { versionOf: string } | 'separate' | 'cancel';
export type VersionQuestion = { file: File; matches: Match[]; resolve: (answer: VersionAnswer) => void };
export type Uploading = { key: string; name: string; versionOf: string | null };
type UploadVars = { file: File; versionOf: string | null };

/**
 * Uploads from the file picker or a drop. A file whose name looks like an existing document
 * asks "Is this a new version of …?" first (`versionQuestion`).
 */
export function useUploads() {
  const qc = useQueryClient();
  const [versionQuestion, setVersionQuestion] = useState<VersionQuestion | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<string | null>(null); // document id for "Upload new version"

  const upload = useMutation({
    mutationKey: ['upload'],
    mutationFn: ({ file, versionOf }: UploadVars) =>
      versionOf ? api.uploadVersion(versionOf, file) : api.uploadDocument(file),
    onSuccess: ({ document }) => {
      qc.setQueryData<DocumentsData>(
        keys.documents,
        (d) => d && { documents: [document, ...d.documents.filter((x) => x.id !== document.id)] },
      );
      // A new version means the old one is no longer used; reload to get the server's view.
      void qc.invalidateQueries({ queryKey: keys.documents });
    },
    onError: (e, { file }) => {
      toast.error(`“${file.name}”: ${errorMessage(e)}`);
    },
  });

  const uploading = useMutationState({
    filters: { mutationKey: ['upload'], status: 'pending' },
    select: (m): Uploading => {
      const { file, versionOf } = m.state.variables as UploadVars;
      return { key: String(m.mutationId), name: file.name, versionOf };
    },
  });

  function askIfNewVersion(file: File, matches: Match[]) {
    return new Promise<VersionAnswer>((resolve) => setVersionQuestion({ file, matches, resolve }));
  }

  async function startUploads(files: File[], versionOf: string | null) {
    if (!files.length) return;
    if (versionOf) {
      const problem = checkFile(files[0]);
      if (problem) toast.error(problem);
      else upload.mutate({ file: files[0], versionOf });
      return;
    }
    for (const file of files) {
      const problem = checkFile(file);
      if (problem) {
        toast.error(problem);
        continue;
      }
      let matches: Match[] = [];
      try {
        matches = (await api.similarDocuments(file.name)).matches;
      } catch {
        matches = [];
      }
      if (matches.length) {
        const answer = await askIfNewVersion(file, matches);
        setVersionQuestion(null);
        if (answer === 'cancel') continue;
        upload.mutate({ file, versionOf: answer === 'separate' ? null : answer.versionOf });
      } else {
        upload.mutate({ file, versionOf: null });
      }
    }
  }

  /** Opens the file picker: several new documents, or one new version of `versionOf`. */
  function pickFiles(versionOf: string | null) {
    uploadTarget.current = versionOf;
    if (fileInput.current) {
      fileInput.current.multiple = versionOf == null;
      fileInput.current.value = '';
      fileInput.current.click();
    }
  }

  // Spread onto a hidden <input>.
  const inputProps = {
    ref: fileInput,
    type: 'file',
    accept: ACCEPT,
    className: 'hidden',
    'aria-hidden': true,
    tabIndex: -1,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      void startUploads(Array.from(e.target.files ?? []), uploadTarget.current),
  } as const;

  return { uploading, versionQuestion, startUploads, pickFiles, inputProps };
}
