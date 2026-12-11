'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api, ApiError, type Chunk } from '@/lib/api';
import { keys } from '@/lib/queries';
import { findQuote, isPagePart, labelParts, pageText, segments, splitBody, type Range } from '@/lib/text';
import type { SourceTarget } from './Answer';
import { Icon, SidePanel, Spinner } from './ui';

/**
 * The passage behind a claim. A side panel on wide screens, a full-screen sheet on phones.
 * The quote is highlighted with <mark>; everything is rendered as plain text.
 */
export function SourcePanel({
  target,
  onClose,
  onShowInDocument,
}: {
  target: SourceTarget;
  onClose: () => void;
  /** Opens the whole document at this passage. Offered only for the live version. */
  onShowInDocument?: (chunk: Chunk, quote: string | null) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const query = useQuery({
    queryKey: keys.chunk(target.chunkId),
    queryFn: ({ signal }) => api.getChunk(target.chunkId, signal).then((r) => r.chunk),
  });

  const chunk = query.data ?? null;
  const range: Range | null = chunk && target.quote ? findQuote(chunk.body, target.quote) : null;
  const markKey = chunk && range ? `${chunk.id}:${range.start}-${range.end}` : null;

  // Bring the highlight into view once the passage is shown.
  useEffect(() => {
    if (!markKey) return;
    const mark = bodyRef.current?.querySelector('mark');
    mark?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [markKey]);

  return (
    <SidePanel
      label="Source passage"
      title={
        <>
          {chunk ? chunk.documentName : target.title}
          {chunk && chunk.versionNo > 1 && <span className="font-normal text-stone-500"> · v{chunk.versionNo}</span>}
        </>
      }
      subtitle={chunk && <Breadcrumb chunk={chunk} />}
      focusKey={target.chunkId}
      onClose={onClose}
      bodyRef={bodyRef}
    >
      {query.isPending && (
        <p className="flex items-center gap-2 text-sm text-stone-500">
          <Spinner /> Loading the passage…
        </p>
      )}
      {query.isError && (
        <p role="alert" className="rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
          {loadErrorMessage(query.error)}
        </p>
      )}
      {chunk && (
        <div className="space-y-4">
          {!chunk.isLive && (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 ring-1 ring-amber-200/70">
              <Icon.Warning className="mt-0.5 h-3.5 w-3.5 text-amber-600" />
              This passage is from an older version (v{chunk.versionNo}) that is no longer used for answers.
            </p>
          )}
          <PassageBody body={chunk.body} range={range} />
          {chunk.isLive && onShowInDocument && (
            <button
              type="button"
              onClick={() => onShowInDocument(chunk, target.quote)}
              className="flex items-center gap-1.5 rounded-md text-sm font-medium text-accent-800 hover:text-accent-700 hover:underline"
            >
              <Icon.File className="h-4 w-4" /> Show in document
            </button>
          )}
          {target.quote && !range && (
            <div className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
              <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">Quoted words</p>
              <p className="mt-1 text-sm break-words text-stone-700 italic">“{target.quote}”</p>
              <p className="mt-1 text-xs text-stone-500">
                The quote was checked against this passage, but it couldn&apos;t be highlighted here.
              </p>
            </div>
          )}
        </div>
      )}
    </SidePanel>
  );
}

function loadErrorMessage(e: Error): string {
  if (e instanceof ApiError && e.status === 404) return 'This passage no longer exists. Its document may have been deleted.';
  if (e instanceof ApiError) return e.message;
  return 'The passage could not be loaded.';
}

function Breadcrumb({ chunk }: { chunk: Chunk }) {
  // The document name is already the heading.
  const parts = labelParts(chunk.label, chunk.documentName);
  const page = pageText(chunk.pageStart, chunk.pageEnd);
  if (page && !parts.some(isPagePart)) parts.push(page);
  if (!parts.length) return null;
  return (
    <nav aria-label="Where this passage is" className="mt-0.5">
      <ol className="flex flex-wrap items-center gap-x-1 text-xs text-stone-500">
        {parts.map((p, i) => (
          <li key={i} className="flex min-w-0 items-center gap-1">
            {i > 0 && <span aria-hidden="true">›</span>}
            <span className="break-words">{p}</span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function Highlighted({ text, offset, range }: { text: string; offset: number; range: Range | null }) {
  return (
    <>
      {segments(text, offset, range).map((s, i) => (s.mark ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
    </>
  );
}

export function PassageBody({ body, range }: { body: string; range: Range | null }) {
  const blocks = splitBody(body);
  return (
    <div className="space-y-3 text-[15px] leading-7 text-stone-800">
      {blocks.map((b, i) =>
        b.kind === 'text' ? (
          <p key={i} className="break-words whitespace-pre-wrap">
            <Highlighted text={b.text} offset={b.start} range={range} />
          </p>
        ) : (
          <div key={i} className="overflow-x-auto rounded-lg border border-stone-200">
            <table className="min-w-full text-left text-sm">
              <tbody>
                {b.rows.map((row, r) => (
                  <tr key={r} className={r === 0 ? 'bg-stone-50 font-medium' : 'border-t border-stone-200'}>
                    {row.map((cell, c) => {
                      const Cell = r === 0 ? 'th' : 'td';
                      return (
                        <Cell key={c} scope={r === 0 ? 'col' : undefined} className="px-3 py-1.5 align-top">
                          <Highlighted text={cell.text} offset={cell.start} range={range} />
                        </Cell>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  );
}
