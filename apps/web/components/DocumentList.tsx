'use client';

import type { Document, Notice } from '@/lib/api';
import { Icon, MenuButton, Spinner } from './ui';

export type DocStatus = 'processing' | 'ready' | 'failed';

export function docStatus(d: Document): DocStatus {
  const s = d.latest.status;
  if (s === 'queued' || s === 'processing') return 'processing';
  if (s === 'failed') return 'failed';
  return d.live ? 'ready' : 'processing';
}

export function StatusBadge({ status }: { status: DocStatus }) {
  const styles = {
    processing: 'bg-sky-50 text-sky-800 ring-sky-200',
    ready: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
    failed: 'bg-red-50 text-red-800 ring-red-200',
  }[status];
  const label = { processing: 'Processing', ready: 'Ready', failed: 'Failed' }[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium ring-1 ${styles}`}>
      {status === 'processing' && <Spinner className="h-2.5 w-2.5" />}
      {label}
    </span>
  );
}

type Props = {
  documents: Document[];
  uploading: { key: string; name: string; versionOf: string | null }[];
  busyIds: Set<string>;
  onNewVersion: (d: Document) => void;
  onView: (d: Document) => void;
  onSummarise: (d: Document) => void;
  onDelete: (d: Document) => void;
  onRollback: (d: Document) => void;
};

export function DocumentList({ documents, uploading, busyIds, onNewVersion, onView, onSummarise, onDelete, onRollback }: Props) {
  const newUploads = uploading.filter((u) => !u.versionOf);
  return (
    <ul className="space-y-1">
      {newUploads.map((u) => (
        <li key={u.key} className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-stone-600">
          <Spinner className="h-4 w-4 text-stone-400" />
          <span className="min-w-0 flex-1 truncate">{u.name}</span>
          <span className="text-xs text-stone-500">Uploading…</span>
        </li>
      ))}
      {documents.map((d) => (
        <DocumentRow
          key={d.id}
          doc={d}
          busy={busyIds.has(d.id) || uploading.some((u) => u.versionOf === d.id)}
          onNewVersion={onNewVersion}
          onView={onView}
          onSummarise={onSummarise}
          onDelete={onDelete}
          onRollback={onRollback}
        />
      ))}
    </ul>
  );
}

function DocumentRow({
  doc,
  busy,
  onNewVersion,
  onView,
  onSummarise,
  onDelete,
  onRollback,
}: {
  doc: Document;
  busy: boolean;
} & Pick<Props, 'onNewVersion' | 'onView' | 'onSummarise' | 'onDelete' | 'onRollback'>) {
  const status = docStatus(doc);
  const notices: Notice[] = doc.live?.notices ?? [];
  const pendingNewVersion = status === 'processing' && doc.latest.versionNo > 1;
  const notReady = status !== 'ready';
  const notReadyReason = 'Available once the document is ready';

  return (
    <li className="group rounded-lg px-2 py-2 hover:bg-stone-100/80">
      <div className="flex items-start gap-2">
        <Icon.File className="mt-0.5 h-4 w-4 text-stone-400" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-stone-800" title={doc.name}>
            {doc.name}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <StatusBadge status={status} />
            <span className="text-[11px] text-stone-500 tabular-nums">v{doc.latest.versionNo}</span>
            {doc.live?.pageCount != null && (
              <span className="text-[11px] text-stone-500">
                · {doc.live.pageCount} {doc.live.pageCount === 1 ? 'page' : 'pages'}
              </span>
            )}
          </div>
        </div>
        <MenuButton
          label={`Actions for ${doc.name}`}
          items={[
            { label: 'View', onSelect: () => onView(doc), disabled: notReady, reason: notReadyReason },
            { label: 'Upload new version', onSelect: () => onNewVersion(doc), disabled: busy },
            { label: 'Summarise', onSelect: () => onSummarise(doc), disabled: notReady, reason: notReadyReason },
            { label: 'Delete', onSelect: () => onDelete(doc), danger: true, disabled: busy },
          ]}
          buttonClassName="h-7 w-7 -mr-1 text-stone-400 hover:bg-stone-200/80 hover:text-stone-800"
        >
          {busy ? <Spinner className="h-3.5 w-3.5" /> : <Icon.More className="h-4 w-4" />}
        </MenuButton>
      </div>

      {pendingNewVersion && (
        <p className="mt-1.5 ml-6 text-xs text-stone-500">
          Reading version {doc.latest.versionNo}. This document isn&apos;t used for answers until it&apos;s ready.
        </p>
      )}

      {status === 'failed' && (
        <div className="mt-1.5 ml-6 space-y-1.5">
          <p className="text-xs leading-5 break-words text-red-800">
            {doc.latest.error || "This file couldn't be read."}
            {doc.latest.versionNo > 1 && " It isn't used for answers until you choose what to do."}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {doc.canRollback && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onRollback(doc)}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-50"
              >
                Go back to previous version
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => onNewVersion(doc)}
              className="rounded-md border border-stone-300 bg-white px-2 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-50"
            >
              Upload again
            </button>
          </div>
        </div>
      )}

      {status === 'ready' && notices.length > 0 && (
        <ul className="mt-1.5 ml-6 space-y-1">
          {notices.map((n, i) => (
            <li key={i} className="flex items-start gap-1.5 text-xs leading-5 text-amber-800">
              <Icon.Warning className="mt-0.5 h-3.5 w-3.5 text-amber-600" />
              <span className="min-w-0 break-words">{n.message || noticeFallback(n)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function noticeFallback(n: Notice): string {
  const pages = n.pages.length ? ` (${n.pages.length === 1 ? 'page' : 'pages'} ${n.pages.join(', ')})` : '';
  switch (n.kind) {
    case 'hidden_text':
      return `Hidden text was found and left out${pages}.`;
    case 'ocr_unclear':
      return `Some scanned pages were hard to read${pages}.`;
    case 'chart_not_read':
      return `Charts were not read${pages}.`;
    case 'partial':
      return 'Only part of this document was read.';
  }
}
