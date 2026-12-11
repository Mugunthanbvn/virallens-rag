import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, errorMessage, type Document } from '@/lib/api';
import { documentVersionChanged, forgetDocument, keys, type DocumentsData } from '@/lib/queries';

/** "Go back to previous version" and "Delete" for a document, and which documents are busy. */
export function useDocumentActions({ onDeleted }: { onDeleted: (doc: Document) => void }) {
  const qc = useQueryClient();

  const rollback = useMutation({
    mutationKey: ['document-action'],
    mutationFn: (doc: Document) => api.rollback(doc.id),
    onSuccess: ({ document }, doc) => {
      qc.setQueryData<DocumentsData>(
        keys.documents,
        (d) => d && { documents: d.documents.map((x) => (x.id === document.id ? document : x)) },
      );
      documentVersionChanged(qc, doc.id);
      toast(`“${doc.name}” is back to version ${document.live?.versionNo ?? document.latest.versionNo}.`);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
    },
  });

  const remove = useMutation({
    mutationKey: ['document-action'],
    mutationFn: (doc: Document) => api.deleteDocument(doc.id),
    onSuccess: (_, doc) => {
      forgetDocument(qc, doc.id);
      onDeleted(doc);
      toast(`“${doc.name}” was deleted.`);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
    },
  });

  const busyIds = new Set(
    useMutationState({
      filters: { mutationKey: ['document-action'], status: 'pending' },
      select: (m) => (m.state.variables as Document).id,
    }),
  );

  return { rollback: rollback.mutate, remove: remove.mutate, busyIds };
}
