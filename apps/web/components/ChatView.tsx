'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { AssistantMessage, Chat, Document, Message, Stage } from '@/lib/api';
import { FILE_LIMITS_TEXT } from '@/lib/files';
import { Answer, type SourceTarget } from './Answer';
import { DocumentPicker } from './DocumentPicker';
import { Button, Icon, Spinner } from './ui';

export const MAX_QUESTION = 2000;

export type Pending = { chatId: string | null; text: string; stage: Stage | null; userSaved: boolean };
export type SendFailure = { chatId: string | null; text: string; message: string; userSaved: boolean; retry: () => void };

type Props = {
  chat: Chat | null;
  messages: Message[];
  loading: boolean;
  loadError: string | null;
  documents: Document[];
  documentsLoaded: boolean;
  selectedDocIds: string[] | null;
  onChangeDocs: (ids: string[] | null) => void;
  pending: Pending | null;
  failure: SendFailure | null;
  busy: boolean;
  onAsk: (text: string) => void;
  onRetryMessage: (assistant: AssistantMessage) => void;
  onOpenSource: (t: SourceTarget) => void;
  activeChunkId: string | null;
  onOpenDrawer: () => void;
  onUploadClick: () => void;
};

export function ChatView(props: Props) {
  const {
    chat,
    messages,
    loading,
    loadError,
    documents,
    documentsLoaded,
    selectedDocIds,
    onChangeDocs,
    pending,
    failure,
    busy,
    onAsk,
    onRetryMessage,
    onOpenSource,
    activeChunkId,
    onOpenDrawer,
    onUploadClick,
  } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const noDocuments = documentsLoaded && documents.length === 0;
  const tickedNone =
    documents.length > 0 && selectedDocIds != null && !documents.some((d) => selectedDocIds.includes(d.id));

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [messages.length, pending?.stage, pending?.userSaved, failure, chat?.id]);

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-white md:rounded-none" aria-label="Chat">
      <header className="flex min-h-[3.25rem] items-center gap-2 border-b border-stone-200 px-3 py-2 sm:px-5">
        <button
          type="button"
          onClick={onOpenDrawer}
          aria-label="Open documents and chats"
          className="flex h-9 w-9 items-center justify-center rounded-md text-stone-600 hover:bg-stone-100 md:hidden"
        >
          <Icon.Menu className="h-5 w-5" />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-900">
          {chat?.title?.trim() || 'New chat'}
        </h1>
        {!noDocuments && (
          <DocumentPicker documents={documents} selected={selectedDocIds} onChange={onChangeDocs} disabled={busy} />
        )}
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
          {loading ? (
            <p className="flex items-center gap-2 text-sm text-stone-500">
              <Spinner /> Loading chat…
            </p>
          ) : loadError ? (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {loadError}
            </p>
          ) : noDocuments && messages.length === 0 ? (
            <EmptyNoDocuments onUploadClick={onUploadClick} />
          ) : messages.length === 0 && !pending && !failure ? (
            <EmptyChat />
          ) : (
            <ol className="space-y-6" aria-live="polite">
              {messages.map((m, i) => (
                <li key={m.id}>
                  {m.role === 'user' ? (
                    <UserBubble text={m.content.text} />
                  ) : (
                    <AssistantCard>
                      <Answer
                        content={m.content}
                        onOpenSource={onOpenSource}
                        activeChunkId={activeChunkId}
                        onRetry={i > 0 && messages[i - 1].role === 'user' ? () => onRetryMessage(m) : undefined}
                        retryDisabled={busy}
                      />
                    </AssistantCard>
                  )}
                </li>
              ))}
              {pending && (
                <li>
                  {!pending.userSaved && <UserBubble text={pending.text} />}
                  <div className={pending.userSaved ? '' : 'mt-6'}>
                    <AssistantCard>
                      <Progress stage={pending.stage} />
                    </AssistantCard>
                  </div>
                </li>
              )}
              {failure && !pending && (
                <li>
                  {!failure.userSaved && <UserBubble text={failure.text} />}
                  <div className={failure.userSaved ? '' : 'mt-6'}>
                    <AssistantCard>
                      <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3">
                        <p className="text-sm text-red-900">{failure.message}</p>
                        <button
                          type="button"
                          onClick={failure.retry}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-800 hover:bg-red-100"
                        >
                          <Icon.Retry className="h-3.5 w-3.5" /> Try again
                        </button>
                      </div>
                    </AssistantCard>
                  </div>
                </li>
              )}
            </ol>
          )}
        </div>
      </div>

      <Composer
        disabled={busy || noDocuments || loading || !!loadError}
        blockedReason={
          noDocuments
            ? 'Upload a document to ask questions.'
            : tickedNone
              ? 'Tick at least one document in “Documents in this chat” to ask a question.'
              : null
        }
        onAsk={onAsk}
        busy={busy}
      />
    </section>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] rounded-2xl rounded-br-md bg-stone-100 px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap text-stone-900">
        {text}
      </p>
    </div>
  );
}

function AssistantCard({ children }: { children: React.ReactNode }) {
  return <div className="min-w-0">{children}</div>;
}

const STAGES: { key: Stage; label: string }[] = [
  { key: 'planning', label: 'Planning' },
  { key: 'searching', label: 'Searching your documents' },
  { key: 'answering', label: 'Writing the answer' },
  { key: 'checking', label: 'Checking every quote' },
  { key: 'saving', label: 'Saving' },
];

function Progress({ stage }: { stage: Stage | null }) {
  // Before the first stage line arrives, show the first step as under way.
  const current = stage ? STAGES.findIndex((s) => s.key === stage) : 0;
  const label = stage ? STAGES[current].label : 'Sending your question';
  return (
    <div className="rounded-lg border border-stone-200 bg-stone-50/70 px-4 py-3">
      <p className="sr-only" role="status">
        {label}…
      </p>
      <ol className="space-y-1.5" aria-hidden="true">
        {STAGES.map((s, i) => {
          const state = i < current ? 'done' : i === current ? 'active' : 'todo';
          return (
            <li
              key={s.key}
              className={`flex items-center gap-2.5 text-sm ${
                state === 'active' ? 'font-medium text-stone-900' : state === 'done' ? 'text-stone-500' : 'text-stone-400'
              }`}
            >
              <span className="flex h-4 w-4 items-center justify-center">
                {state === 'done' ? (
                  <Icon.Check className="h-4 w-4 text-accent-600" />
                ) : state === 'active' ? (
                  <Spinner className="h-3.5 w-3.5 text-accent-700" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-stone-300" />
                )}
              </span>
              {s.label}
            </li>
          );
        })}
      </ol>
      <p className="mt-2.5 text-xs text-stone-500">Answers appear once every quote has been checked against your documents.</p>
    </div>
  );
}

function EmptyNoDocuments({ onUploadClick }: { onUploadClick: () => void }) {
  return (
    <div className="mx-auto mt-10 max-w-md text-center sm:mt-16">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 text-accent-700">
        <Icon.Upload className="h-6 w-6" />
      </div>
      <h2 className="mt-4 text-lg font-semibold text-stone-900">Upload a document to get started</h2>
      <p className="mt-2 text-sm leading-6 text-stone-600">
        Add a contract, policy, manual or report, then ask questions in plain language. Every answer shows the exact
        words it came from.
      </p>
      <Button variant="primary" className="mt-5" onClick={onUploadClick}>
        <Icon.Upload className="h-4 w-4" /> Upload a document
      </Button>
      <p className="mt-3 text-xs text-stone-500">{FILE_LIMITS_TEXT} · or drop files anywhere</p>
    </div>
  );
}

function EmptyChat() {
  return (
    <div className="mx-auto mt-10 max-w-md text-center sm:mt-16">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-stone-100 text-stone-500">
        <Icon.Chat className="h-6 w-6" />
      </div>
      <h2 className="mt-4 text-lg font-semibold text-stone-900">Ask about your documents</h2>
      <p className="mt-2 text-sm leading-6 text-stone-600">
        Each statement in an answer comes with the exact quote it&apos;s based on. If the answer isn&apos;t in your
        documents, you&apos;ll be told so instead of getting a guess.
      </p>
    </div>
  );
}

function Composer({
  disabled,
  blockedReason,
  onAsk,
  busy,
}: {
  disabled: boolean;
  blockedReason: string | null;
  onAsk: (text: string) => void;
  busy: boolean;
}) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const tooLong = text.length > MAX_QUESTION;
  const canSend = !disabled && !blockedReason && text.trim().length > 0 && !tooLong;

  // Grow with the text, up to a limit.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [text]);

  function submit() {
    if (!canSend) return;
    onAsk(text.trim());
    setText('');
  }

  return (
    <div className="border-t border-stone-200 bg-white px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
      <form
        className="mx-auto max-w-3xl"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label htmlFor={id} className="sr-only">
          Ask a question about your documents
        </label>
        <div className="flex items-end gap-2 rounded-xl border border-stone-300 bg-white p-1.5 pl-3 shadow-xs focus-within:border-accent-600 focus-within:ring-2 focus-within:ring-accent-100">
          <textarea
            id={id}
            ref={ref}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            disabled={disabled && !busy}
            placeholder={blockedReason && disabled ? blockedReason : 'Ask a question…'}
            aria-describedby={`${id}-help`}
            className="max-h-[200px] min-h-[2.25rem] flex-1 resize-none bg-transparent py-1.5 text-base leading-6 text-stone-900 placeholder:text-stone-400 focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed sm:text-[15px]"
          />
          <button
            type="submit"
            disabled={!canSend}
            aria-label="Ask"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent-700 text-white hover:bg-accent-800 disabled:bg-stone-200 disabled:text-stone-400"
          >
            {busy ? <Spinner className="h-4 w-4" /> : <Icon.Send className="h-4 w-4" />}
          </button>
        </div>
        <p id={`${id}-help`} className="mt-1.5 flex justify-between gap-3 text-xs text-stone-500 empty:hidden">
          {blockedReason && !disabled ? (
            <span className="text-amber-800">{blockedReason}</span>
          ) : (
            <span className="hidden sm:inline">Answers come only from your documents, with the quotes to prove it.</span>
          )}
          {text.length > MAX_QUESTION - 200 && (
            <span className={`shrink-0 tabular-nums ${tooLong ? 'font-medium text-red-700' : ''}`}>
              {text.length}/{MAX_QUESTION}
            </span>
          )}
        </p>
      </form>
    </div>
  );
}
