'use client';

import * as Popover from '@radix-ui/react-popover';
import { useId, useState } from 'react';
import type { Document } from '@/lib/api';
import { docStatus } from './DocumentList';
import { Icon } from './ui';

/**
 * "Documents in this chat": a checkbox list, all ticked by default.
 * `selected` null means every document (including ones uploaded later).
 */
export function DocumentPicker({
  documents,
  selected,
  onChange,
  disabled,
}: {
  documents: Document[];
  selected: string[] | null;
  onChange: (ids: string[] | null) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();

  const allIds = documents.map((d) => d.id);
  const isTicked = (docId: string) => selected == null || selected.includes(docId);
  const tickedCount = allIds.filter(isTicked).length;
  const allTicked = tickedCount === allIds.length;

  function toggle(docId: string, on: boolean) {
    const current = allIds.filter(isTicked);
    const next = on ? [...current, docId] : current.filter((x) => x !== docId);
    onChange(next.length === allIds.length ? null : next);
  }

  const summary =
    documents.length === 0
      ? 'No documents'
      : allTicked
        ? `All documents (${allIds.length})`
        : tickedCount === 0
          ? 'No documents chosen'
          : `${tickedCount} of ${allIds.length} documents`;

  const shortSummary =
    documents.length === 0 ? 'None' : allTicked ? `All (${allIds.length})` : `${tickedCount} of ${allIds.length}`;

  return (
    // Closed and not openable while an answer is being written.
    <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
      <Popover.Trigger
        disabled={disabled}
        aria-label={`Documents in this chat: ${summary}`}
        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium shadow-xs disabled:cursor-not-allowed disabled:opacity-50 ${
          tickedCount === 0 && documents.length > 0
            ? 'border-amber-300 bg-amber-50 text-amber-900'
            : 'border-stone-300 bg-white text-stone-700 enabled:hover:bg-stone-50'
        }`}
      >
        <Icon.Docs className="h-3.5 w-3.5 text-stone-500" />
        <span className="hidden sm:inline">{summary}</span>
        <span className="sm:hidden">{shortSummary}</span>
        <Icon.ChevronDown className="h-3.5 w-3.5 text-stone-400" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 w-[min(20rem,calc(100vw-2rem))] rounded-lg border border-stone-200 bg-white shadow-lg"
        >
          <fieldset className="p-3">
            <legend className="sr-only">Documents in this chat</legend>
            <p className="text-xs font-semibold text-stone-800" aria-hidden="true">
              Documents in this chat
            </p>
            <p className="mt-0.5 text-xs text-stone-500">Answers only come from ticked documents.</p>
            {documents.length === 0 ? (
              <p className="mt-3 text-sm text-stone-500">Upload a document first.</p>
            ) : (
              <>
                <label className="mt-3 flex items-center gap-2 border-b border-stone-100 pb-2 text-sm font-medium text-stone-800">
                  <input
                    type="checkbox"
                    checked={allTicked}
                    ref={(el) => {
                      if (el) el.indeterminate = !allTicked && tickedCount > 0;
                    }}
                    onChange={(e) => onChange(e.target.checked ? null : [])}
                    className="h-4 w-4 rounded border-stone-300 accent-teal-700"
                  />
                  All documents
                </label>
                <ul className="mt-1 max-h-64 overflow-y-auto">
                  {documents.map((d) => {
                    const st = docStatus(d);
                    return (
                      <li key={d.id}>
                        <label className="flex items-start gap-2 rounded-md py-1.5 text-sm text-stone-800">
                          <input
                            id={`${id}-${d.id}`}
                            type="checkbox"
                            checked={isTicked(d.id)}
                            onChange={(e) => toggle(d.id, e.target.checked)}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-stone-300 accent-teal-700"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate" title={d.name}>
                              {d.name}
                            </span>
                            {st !== 'ready' && (
                              <span className="block text-xs text-stone-500">
                                {st === 'failed' ? "Couldn't be read, so it won't be searched" : 'Still processing, not searched yet'}
                              </span>
                            )}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </fieldset>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
