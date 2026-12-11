'use client';

import type { AnswerContent, Claim } from '@/lib/api';
import { sourceText } from '@/lib/text';
import { Icon } from './ui';

export type SourceTarget = {
  chunkId: string;
  quote: string | null;
  // Shown while the passage loads.
  title: string;
};

type Props = {
  content: AnswerContent;
  onOpenSource: (t: SourceTarget) => void;
  onRetry?: () => void;
  retryDisabled?: boolean;
  activeChunkId?: string | null;
};

/** Renders one checked answer. Every string from the model or a document is plain text. */
export function Answer({ content, onOpenSource, onRetry, retryDisabled, activeChunkId }: Props) {
  if (content.status === 'removed') {
    return (
      <p className="flex items-start gap-2 text-sm text-stone-500 italic">
        <Icon.Trash className="mt-0.5 h-4 w-4" />
        This answer was removed because its source document was deleted.
      </p>
    );
  }

  if (content.status === 'error') {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3">
        <p className="text-sm text-red-900">{content.errorMessage || 'Something went wrong while answering.'}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            disabled={retryDisabled}
            className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100 disabled:opacity-50"
          >
            <Icon.Retry className="h-3.5 w-3.5" /> Try again
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Banners content={content} />
      {content.status === 'answered' ? (
        <Claims claims={content.claims} onOpenSource={onOpenSource} activeChunkId={activeChunkId} />
      ) : (
        <NotFound content={content} onOpenSource={onOpenSource} />
      )}
      {content.droppedCount > 0 && (
        <p className="flex items-start gap-2 text-sm text-stone-600">
          <Icon.Info className="mt-0.5 h-4 w-4 text-stone-400" />
          <span>
            {content.droppedCount === 1
              ? "1 statement was removed because its quote couldn't be found in your documents."
              : `${content.droppedCount} statements were removed because their quotes couldn't be found in your documents.`}
          </span>
        </p>
      )}
      {content.missing && (
        <div className="rounded-lg border border-stone-200 bg-stone-50 px-4 py-3">
          <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">Not found</p>
          <p className="mt-1 text-sm whitespace-pre-line text-stone-700">{content.missing}</p>
        </div>
      )}
    </div>
  );
}

function Banners({ content }: { content: AnswerContent }) {
  const items: { key: string; text: string }[] = [];
  if (content.basedOnOlderVersion) {
    items.push({
      key: 'older',
      text: 'Based on an older version of this document. A newer version has been uploaded since.',
    });
  }
  if (content.notSearched.length > 0) {
    const names = content.notSearched.map((d) => `${d.name} (${d.reason === 'failed' ? 'failed to read' : 'still processing'})`);
    items.push({ key: 'not-searched', text: `Not searched: ${names.join(', ')}` });
  }
  if (content.partialRead) {
    items.push({ key: 'partial', text: 'Only the first part of this document was read.' });
  }
  if (!items.length) return null;
  return (
    <ul className="space-y-1.5">
      {items.map((i) => (
        <li
          key={i.key}
          className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 ring-1 ring-amber-200/70"
        >
          <Icon.Warning className="mt-0.5 h-3.5 w-3.5 text-amber-600" />
          <span className="min-w-0 break-words">{i.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Claims({
  claims,
  onOpenSource,
  activeChunkId,
}: {
  claims: Claim[];
  onOpenSource: (t: SourceTarget) => void;
  activeChunkId?: string | null;
}) {
  // One number per distinct passage, in order of first use.
  const numbers = new Map<string, number>();
  for (const c of claims) if (!numbers.has(c.chunkId)) numbers.set(c.chunkId, numbers.size + 1);

  return (
    <ol className="space-y-5">
      {claims.map((c, i) => {
        const n = numbers.get(c.chunkId)!;
        const where = sourceText(c.documentName, c.versionNo, c.pageStart, c.pageEnd);
        const open = () => onOpenSource({ chunkId: c.chunkId, quote: c.quote, title: where });
        const active = activeChunkId === c.chunkId;
        return (
          <li key={i} className="min-w-0">
            <p className="text-[15px] leading-7 break-words text-stone-900">
              {c.text}
              <button
                type="button"
                onClick={open}
                aria-label={`Source ${n}: ${where}`}
                className={`ml-1.5 inline-flex h-5 min-w-5 -translate-y-px items-center justify-center rounded-full px-1.5 align-middle text-[11px] font-semibold tabular-nums transition-colors ${
                  active
                    ? 'bg-accent-700 text-white'
                    : 'bg-accent-50 text-accent-800 ring-1 ring-accent-200 hover:bg-accent-100'
                }`}
              >
                {n}
              </button>
            </p>
            <button
              type="button"
              onClick={open}
              className={`mt-1.5 block w-full rounded-r-md border-l-2 py-0.5 pr-2 pl-3 text-left text-sm leading-6 transition-colors ${
                active ? 'border-accent-600 bg-accent-50/60' : 'border-stone-300 hover:border-accent-500 hover:bg-stone-100/60'
              }`}
            >
              <span className="break-words text-stone-600 italic">“{c.quote}”</span>
              <span className="mt-0.5 block text-xs text-stone-500 not-italic">— {where}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function NotFound({ content, onOpenSource }: { content: AnswerContent; onOpenSource: (t: SourceTarget) => void }) {
  return (
    <div className="space-y-3">
      <div>
        <p className="text-[15px] leading-7 text-stone-900">I couldn&apos;t find this in the parts of your documents I searched.</p>
        <p className="mt-1 text-sm text-stone-500">
          Search can miss things, so this doesn&apos;t prove the answer isn&apos;t there. Try other words, or untick
          documents that aren&apos;t relevant.
        </p>
      </div>
      {content.closest.length > 0 && (
        <div>
          <p className="text-xs font-semibold tracking-wide text-stone-500 uppercase">Closest passages</p>
          <ul className="mt-2 space-y-2">
            {content.closest.map((c) => {
              const where = sourceText(c.documentName, null, c.pageStart, null);
              return (
                <li key={c.chunkId}>
                  <button
                    type="button"
                    onClick={() => onOpenSource({ chunkId: c.chunkId, quote: null, title: where })}
                    className="block w-full rounded-lg border border-stone-200 bg-white px-3 py-2 text-left hover:border-stone-300 hover:bg-stone-50"
                  >
                    <span className="block text-xs font-medium text-stone-500">{where}</span>
                    <span className="mt-0.5 line-clamp-3 block text-sm break-words text-stone-700">{c.snippet}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
