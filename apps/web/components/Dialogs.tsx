'use client';

import type { Chat, Document } from '@/lib/api';
import type { VersionQuestion } from '@/hooks/useUploads';
import { Button, Icon, Modal, Spinner } from './ui';

export type Confirm =
  | { kind: 'delete-doc'; doc: Document }
  | { kind: 'delete-chat'; chat: Chat }
  | { kind: 'delete-account' }
  | null;

/** "Is this a new version of …?" while uploading a file whose name matches a document. */
export function VersionDialog({ question }: { question: VersionQuestion | null }) {
  const one = question?.matches.length === 1 ? question.matches[0] : null;
  return (
    <Modal
      open={question != null}
      wide
      onClose={() => question?.resolve('cancel')}
      title={
        question
          ? one
            ? `Is this a new version of “${one.name}”?`
            : 'Is this a new version of an existing document?'
          : ''
      }
      footer={
        question && (
          <>
            <Button onClick={() => question.resolve('cancel')} variant="ghost">
              Cancel
            </Button>
            <Button onClick={() => question.resolve('separate')}>No, it&apos;s a separate document</Button>
            {one && (
              <Button variant="primary" onClick={() => question.resolve({ versionOf: one.id })}>
                Yes, replace it with this version
              </Button>
            )}
          </>
        )
      }
    >
      {question && (
        <>
          <p className="break-words">
            You&apos;re uploading “{question.file.name}”.{' '}
            {one
              ? 'If it replaces the existing document, the old version stops being used for answers straight away.'
              : 'It looks like one of these. If it replaces one, the old version stops being used for answers straight away.'}
          </p>
          {!one && (
            <ul className="mt-3 space-y-1.5">
              {question.matches.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => question.resolve({ versionOf: m.id })}
                    className="flex w-full items-center gap-2 rounded-lg border border-stone-200 px-3 py-2 text-left text-sm hover:border-accent-500 hover:bg-accent-50"
                  >
                    <Icon.File className="h-4 w-4 text-stone-400" />
                    <span className="min-w-0 flex-1 truncate">Yes, a new version of “{m.name}”</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}

/** Asks before deleting a document, a chat or the account. */
export function ConfirmDialog({
  confirm,
  busy,
  onCancel,
  onConfirm,
}: {
  confirm: Confirm;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={confirm != null}
      onClose={() => !busy && onCancel()}
      title={
        confirm?.kind === 'delete-doc'
          ? `Delete “${confirm.doc.name}”?`
          : confirm?.kind === 'delete-chat'
            ? 'Delete this chat?'
            : confirm?.kind === 'delete-account'
              ? 'Delete your account?'
              : ''
      }
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={busy}>
            {busy && <Spinner className="h-3.5 w-3.5" />}
            {confirm?.kind === 'delete-account' ? 'Delete everything' : 'Delete permanently'}
          </Button>
        </>
      }
    >
      {confirm?.kind === 'delete-doc' && (
        <p>
          The file, its text and any past answers that used it will be removed permanently. This can&apos;t be undone.
          {confirm.doc.latest.versionNo > 1 && ' All of its versions are removed.'}
        </p>
      )}
      {confirm?.kind === 'delete-chat' && (
        <p>The questions and answers in “{confirm.chat.title || 'New chat'}” will be removed permanently.</p>
      )}
      {confirm?.kind === 'delete-account' && (
        <p>
          Your account, every document, every chat and every answer will be removed permanently. This can&apos;t be
          undone.
        </p>
      )}
    </Modal>
  );
}
