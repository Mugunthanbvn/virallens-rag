'use client';

import type { Chat, Document, User } from '@/lib/api';
import { FILE_LIMITS_TEXT } from '@/lib/files';
import type { Uploading } from '@/hooks/useUploads';
import { DocumentList, docStatus } from './DocumentList';
import { Button, Icon, LogoMark, MenuButton, Spinner } from './ui';

type DocumentActions = Pick<
  React.ComponentProps<typeof DocumentList>,
  'onNewVersion' | 'onView' | 'onSummarise' | 'onDelete' | 'onRollback'
>;

type Props = DocumentActions & {
  open: boolean;
  onClose: () => void;
  user: User;
  chats: Chat[];
  activeChatId: string | null;
  busy: boolean;
  onNewChat: () => void;
  onOpenChat: (chatId: string) => void;
  onDeleteChat: (chat: Chat) => void;
  documents: Document[];
  documentsLoaded: boolean;
  uploading: Uploading[];
  busyDocIds: Set<string>;
  onUpload: () => void;
  onSignOut: () => void;
  onDeleteAccount: () => void;
};

/** Chats, documents and the account menu. Static from md up, a drawer below. */
export function Sidebar(props: Props) {
  const { open, onClose, user, chats, activeChatId, busy, documents, documentsLoaded, uploading } = props;
  const processingCount = documents.filter((d) => docStatus(d) === 'processing').length;

  return (
    <>
      <div
        className={`fixed inset-0 z-30 bg-stone-900/30 transition-opacity md:hidden ${open ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        onClick={onClose}
        aria-hidden="true"
      />
      {/* The closed drawer is `invisible`, which also takes it out of the tab order on phones. */}
      <nav
        aria-label="Documents and chats"
        className={`fixed inset-y-0 left-0 z-30 w-[19rem] max-w-[88vw] border-r border-stone-200 bg-stone-50 transition-[transform,visibility] md:visible md:static md:z-auto md:w-72 md:max-w-none md:translate-x-0 ${
          open ? 'visible translate-x-0 shadow-xl' : 'invisible -translate-x-full'
        }`}
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center gap-2 px-4 pt-4 pb-3">
            <LogoMark />
            <span className="flex-1 text-sm font-semibold tracking-tight text-stone-900">Ask your documents</span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close menu"
              className="flex h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-200/70 md:hidden"
            >
              <Icon.Close className="h-4 w-4" />
            </button>
          </div>

          <div className="px-3">
            <Button variant="secondary" className="w-full justify-start" onClick={props.onNewChat} disabled={busy}>
              <Icon.Plus className="h-4 w-4" /> New chat
            </Button>
          </div>

          <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-3 pb-3">
            <section aria-labelledby="chats-heading">
              <h2 id="chats-heading" className="px-2 pt-2 pb-1 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                Chats
              </h2>
              {chats.length === 0 ? (
                <p className="px-2 py-1.5 text-sm text-stone-500">No chats yet.</p>
              ) : (
                <ul className="max-h-56 space-y-0.5 overflow-y-auto">
                  {chats.map((c) => {
                    const active = c.id === activeChatId;
                    return (
                      <li key={c.id} className="group relative">
                        <button
                          type="button"
                          onClick={() => props.onOpenChat(c.id)}
                          aria-current={active ? 'page' : undefined}
                          className={`block w-full truncate rounded-lg py-1.5 pr-9 pl-2 text-left text-sm ${
                            active
                              ? 'bg-white font-medium text-stone-900 shadow-xs ring-1 ring-stone-200'
                              : 'text-stone-700 hover:bg-stone-200/50'
                          }`}
                        >
                          {c.title?.trim() || 'New chat'}
                        </button>
                        <button
                          type="button"
                          onClick={() => props.onDeleteChat(c)}
                          aria-label={`Delete chat ${c.title || 'New chat'}`}
                          className="absolute top-1/2 right-1 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-stone-400 opacity-100 hover:bg-stone-200 hover:text-stone-700 focus:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                        >
                          <Icon.Trash className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section aria-labelledby="docs-heading" className="mt-5">
              <div className="flex items-center justify-between px-2 pb-1">
                <h2 id="docs-heading" className="pt-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                  Documents
                </h2>
                {processingCount > 0 && (
                  <span className="pt-2 text-[11px] text-stone-500">{processingCount} processing</span>
                )}
              </div>
              <div className="px-1 pb-2">
                <button
                  type="button"
                  onClick={props.onUpload}
                  className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed border-stone-300 bg-white/60 px-3 py-3 text-center hover:border-accent-500 hover:bg-white"
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium text-accent-800">
                    <Icon.Upload className="h-4 w-4" /> Upload documents
                  </span>
                  <span className="text-[11px] text-stone-500">Or drop files here · {FILE_LIMITS_TEXT}</span>
                </button>
              </div>
              {!documentsLoaded ? (
                <p className="flex items-center gap-2 px-2 py-2 text-sm text-stone-500">
                  <Spinner className="h-3.5 w-3.5" /> Loading…
                </p>
              ) : documents.length === 0 && uploading.length === 0 ? (
                <p className="px-2 py-1.5 text-sm text-stone-500">No documents yet.</p>
              ) : (
                <DocumentList
                  documents={documents}
                  uploading={uploading}
                  busyIds={props.busyDocIds}
                  onNewVersion={props.onNewVersion}
                  onView={props.onView}
                  onSummarise={props.onSummarise}
                  onDelete={props.onDelete}
                  onRollback={props.onRollback}
                />
              )}
            </section>
          </div>

          <div className="flex items-center gap-2 border-t border-stone-200 px-3 py-2.5">
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-stone-200 text-xs font-semibold text-stone-700 uppercase"
              aria-hidden="true"
            >
              {user.email.slice(0, 1)}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-stone-700" title={user.email}>
              {user.email}
            </span>
            <MenuButton
              label="Account"
              side="top"
              items={[
                { label: 'Sign out', onSelect: props.onSignOut },
                { label: 'Delete account…', onSelect: props.onDeleteAccount, danger: true },
              ]}
            >
              <Icon.More className="h-4 w-4" />
            </MenuButton>
          </div>
        </div>
      </nav>
    </>
  );
}
