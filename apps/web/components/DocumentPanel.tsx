'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api, ApiError, type DocumentSection, type DocumentText } from '@/lib/api';
import { keys } from '@/lib/queries';
import { findQuote, isPagePart, labelParts } from '@/lib/text';
import { PassageBody } from './SourcePanel';
import { Icon, SidePanel, Spinner } from './ui';

export type DocumentTarget = {
  documentId: string;
  // Shown while the text loads.
  title: string;
  // Opened from a passage: scroll to it and highlight the quote.
  focusChunkId?: string | null;
  quote?: string | null;
};

/**
 * A whole document, as the app read it: the live version's text in reading order, with
 * headings and page numbers. Everything is rendered as plain text.
 */
export function DocumentPanel({
  target,
  liveVersionId,
  onClose,
}: {
  target: DocumentTarget;
  /** Reload when the live version changes (a new upload, a rollback). */
  liveVersionId: string | null;
  onClose: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const query = useQuery({
    queryKey: keys.documentText(target.documentId, liveVersionId),
    queryFn: ({ signal }) => api.getDocumentText(target.documentId, signal),
  });
  const data = query.data ?? null;

  // Opened from a passage: bring it into view, or go back to the top for a plain "View".
  useEffect(() => {
    const body = bodyRef.current;
    if (!data || !body) return;
    const focused = target.focusChunkId
      ? body.querySelector(`[data-chunk-id="${CSS.escape(target.focusChunkId)}"]`)
      : null;
    if (focused) focused.scrollIntoView({ block: 'center' });
    else body.scrollTop = 0;
  }, [data, target.focusChunkId]);

  const pages = data?.document.pageCount;

  return (
    <SidePanel
      label="Document"
      wide
      title={
        <>
          {data ? data.document.name : target.title}
          {data && data.document.versionNo > 1 && (
            <span className="font-normal text-stone-500"> · v{data.document.versionNo}</span>
          )}
        </>
      }
      subtitle={pages != null && <p className="mt-0.5 text-xs text-stone-500">{pages} {pages === 1 ? 'page' : 'pages'}</p>}
      focusKey={target.documentId}
      onClose={onClose}
      bodyRef={bodyRef}
    >
      {query.isPending && (
        <p className="flex items-center gap-2 text-sm text-stone-500">
          <Spinner /> Loading the document…
        </p>
      )}
      {query.isError && (
        <p role="alert" className="rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
          {loadErrorMessage(query.error)}
        </p>
      )}
      {data && (
        <div className="space-y-4">
          <p className="flex items-start gap-2 rounded-md bg-stone-100 px-3 py-2 text-xs leading-5 text-stone-600">
            <Icon.Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-400" />
            This is the text the app read from your file and uses for answers. Images, charts and hidden text
            aren&apos;t shown.
          </p>
          {data.sections.length === 0 ? (
            <p className="text-sm text-stone-500">No text was found in this document.</p>
          ) : (
            <Sections data={data} focusChunkId={target.focusChunkId ?? null} quote={target.quote ?? null} />
          )}
          {data.partial && (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 ring-1 ring-amber-200/70">
              <Icon.Warning className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
              This document is long, so only its first part is shown here. Answers still use all of it.
            </p>
          )}
        </div>
      )}
    </SidePanel>
  );
}

function loadErrorMessage(e: Error): string {
  if (e instanceof ApiError && e.status === 404) return 'This document no longer exists.';
  if (e instanceof ApiError) return e.message;
  return 'The document could not be loaded.';
}

/** Which sections start a new page or a new heading. */
function layout(data: DocumentText): { section: DocumentSection; page: number | null; heading: string[] | null }[] {
  let lastHeading = '';
  let lastPage = 0;
  return data.sections.map((s) => {
    const parts = labelParts(s.label, data.document.name).filter((p) => !isPagePart(p));
    const heading = parts.join(' › ');
    const showHeading = heading !== '' && heading !== lastHeading;
    lastHeading = heading;
    const showPage = s.pageStart != null && s.pageStart > lastPage;
    if (s.pageStart != null) lastPage = Math.max(lastPage, s.pageEnd ?? s.pageStart);
    return { section: s, page: showPage ? s.pageStart : null, heading: showHeading ? parts : null };
  });
}

function Sections({ data, focusChunkId, quote }: { data: DocumentText; focusChunkId: string | null; quote: string | null }) {
  return (
    <div>
      {layout(data).map(({ section, page, heading }) => (
        <Section
          key={section.chunkId}
          section={section}
          page={page}
          heading={heading}
          focused={section.chunkId === focusChunkId}
          quote={quote}
        />
      ))}
    </div>
  );
}

function Section({
  section,
  page,
  heading,
  focused,
  quote,
}: {
  section: DocumentSection;
  page: number | null;
  heading: string[] | null;
  focused: boolean;
  quote: string | null;
}) {
  const range = focused && quote ? findQuote(section.body, quote) : null;
  return (
    <section data-chunk-id={section.chunkId}>
      {page != null && (
        <div className="my-4 flex items-center gap-2 text-[11px] font-medium tracking-wide text-stone-400 uppercase" aria-label={`Page ${page}`}>
          <span className="h-px flex-1 bg-stone-200" aria-hidden="true" />
          Page {page}
          <span className="h-px flex-1 bg-stone-200" aria-hidden="true" />
        </div>
      )}
      {heading && (
        <div className="mt-5 mb-2">
          {heading.length > 1 && <p className="text-xs break-words text-stone-500">{heading.slice(0, -1).join(' › ')}</p>}
          <h3 className="text-[15px] font-semibold break-words text-stone-900">{heading[heading.length - 1]}</h3>
        </div>
      )}
      <div className={`mb-3 ${focused ? '-mx-2 rounded-lg bg-amber-50/70 px-2 py-1 ring-1 ring-amber-200' : ''}`}>
        <PassageBody body={section.body} range={range} />
      </div>
    </section>
  );
}
