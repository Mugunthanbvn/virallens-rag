'use client';

import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type Chunk } from '@/lib/api';
import { findQuote, pageText, segments, splitBody, type Range } from '@/lib/text';
import type { SourceTarget } from './Answer';
import { Icon, Spinner } from './ui';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ok'; chunk: Chunk };

/**
 * The passage behind a claim. A side panel on wide screens, a full-screen sheet on phones.
 * The quote is highlighted with <mark>; everything is rendered as plain text.
 */
export function SourcePanel({ target, onClose }: { target: SourceTarget; onClose: () => void }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ status: 'loading' });
    api
      .getChunk(target.chunkId, ctrl.signal)
      .then(({ chunk }) => setState({ status: 'ok', chunk }))
      .catch((e) => {
        if ((e as Error)?.name === 'AbortError') return;
        const message =
          e instanceof ApiError && e.status === 404
            ? 'This passage no longer exists. Its document may have been deleted.'
            : e instanceof ApiError
              ? e.message
              : 'The passage could not be loaded.';
        setState({ status: 'error', message });
      });
    return () => ctrl.abort();
  }, [target.chunkId]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [target.chunkId]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const chunk = state.status === 'ok' ? state.chunk : null;
  const range: Range | null = chunk && target.quote ? findQuote(chunk.body, target.quote) : null;

  // Bring the highlight into view once the passage is shown.
  useEffect(() => {
    if (!range) return;
    const mark = bodyRef.current?.querySelector('mark');
    mark?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [range?.start, range?.end, chunk?.id]);

  return (
    <aside
      aria-label="Source passage"
      className="fixed inset-0 z-40 flex flex-col bg-white lg:static lg:z-auto lg:w-[28rem] lg:shrink-0 lg:border-l lg:border-stone-200 xl:w-[32rem]"
    >
      <header className="flex items-start gap-2 border-b border-stone-200 px-4 py-3">
        <button
          type="button"
          onClick={onClose}
          className="-ml-1 flex h-8 items-center gap-1 rounded-md px-1.5 text-sm text-stone-600 hover:bg-stone-100 lg:hidden"
        >
          <Icon.Back className="h-4 w-4" /> Back
        </button>
        <div className="min-w-0 flex-1 lg:pt-0.5">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="truncate text-sm font-semibold text-stone-900 focus:outline-none"
          >
            {chunk ? chunk.documentName : target.title}
            {chunk && chunk.versionNo > 1 && <span className="font-normal text-stone-500"> · v{chunk.versionNo}</span>}
          </h2>
          {chunk && <Breadcrumb chunk={chunk} />}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close source"
          className="hidden h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-800 lg:flex"
        >
          <Icon.Close className="h-4 w-4" />
        </button>
      </header>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        {state.status === 'loading' && (
          <p className="flex items-center gap-2 text-sm text-stone-500">
            <Spinner /> Loading the passage…
          </p>
        )}
        {state.status === 'error' && (
          <p role="alert" className="rounded-lg bg-stone-100 px-3 py-2 text-sm text-stone-700">
            {state.message}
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
      </div>
    </aside>
  );
}

function Breadcrumb({ chunk }: { chunk: Chunk }) {
  const parts = chunk.label
    .split(/\s+(?:›|>|»|\/)\s+/)
    .map((p) => p.trim())
    .filter(Boolean)
    // The document name is already the heading.
    .filter((p, i) => !(i === 0 && p === chunk.documentName));
  const page = pageText(chunk.pageStart, chunk.pageEnd);
  if (page && !parts.some((p) => /\bp(p)?\.?\s*\d/i.test(p) || /\bpage\s*\d/i.test(p))) parts.push(page);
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

function PassageBody({ body, range }: { body: string; range: Range | null }) {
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
