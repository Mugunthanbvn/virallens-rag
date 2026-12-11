'use client';

import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage, type AssistantMessage, type Document, type Message, type SendMessageBody } from '@/lib/api';
import { FILE_LIMITS_TEXT } from '@/lib/files';
import { keys, type ChatData, type ChatsData } from '@/lib/queries';
import { useDocumentActions } from '@/hooks/useDocumentActions';
import { useFileDrop } from '@/hooks/useFileDrop';
import { useUploads } from '@/hooks/useUploads';
import type { SourceTarget } from './Answer';
import { ChatView, type Pending, type SendFailure } from './ChatView';
import { ConfirmDialog, VersionDialog, type Confirm } from './Dialogs';
import { DocumentPanel, type DocumentTarget } from './DocumentPanel';
import { Sidebar } from './Sidebar';
import { SourcePanel } from './SourcePanel';
import { Icon, Spinner } from './ui';

const POLL_MS = 3000;
const SUMMARISE_TEXT = 'Summarise this document';

// The side panel: one passage, or a whole document.
type Panel = { kind: 'source'; target: SourceTarget } | { kind: 'document'; target: DocumentTarget } | null;
// Where a question goes: an open chat, or a new chat over these documents (null means all).
type SendTarget = { chatId: string } | { newChatDocIds: string[] | null };

const isProcessing = (d: Document) => d.latest.status === 'queued' || d.latest.status === 'processing';

/** Adds a streamed message to a cached chat, once. */
function addMessage(qc: QueryClient, chatId: string, message: Message) {
  qc.setQueryData<ChatData>(keys.chat(chatId), (d) =>
    d && !d.messages.some((m) => m.id === message.id) ? { ...d, messages: [...d.messages, message] } : d,
  );
}

export function AppShell() {
  const qc = useQueryClient();
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [draftDocIds, setDraftDocIds] = useState<string[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<SendFailure | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // ---------- Server data ----------

  // A 401 from any call sends the browser to /login.
  const { data: user } = useQuery({ queryKey: keys.me, queryFn: () => api.me().then((r) => r.user) });
  const docsQuery = useQuery({
    queryKey: keys.documents,
    queryFn: () => api.listDocuments(),
    enabled: !!user,
    refetchInterval: (q) => (q.state.data?.documents.some(isProcessing) ? POLL_MS : false),
  });
  const chatsQuery = useQuery({ queryKey: keys.chats, queryFn: () => api.listChats(), enabled: !!user });
  // While an answer streams in, the stream writes this chat's messages; a reload then could lose one.
  const streamingHere = pending != null && pending.chatId === activeChatId;
  const chatQuery = useQuery({
    queryKey: keys.chat(activeChatId),
    queryFn: () => api.getChat(activeChatId!),
    enabled: activeChatId != null && !streamingHere,
  });

  const documents = docsQuery.data?.documents ?? [];
  const chat = chatQuery.data?.chat ?? null;
  const messages = chatQuery.data?.messages ?? [];
  // A failed background reload keeps what is shown.
  const chatLoadError = chatQuery.error && !chatQuery.data ? errorMessage(chatQuery.error) : null;
  const busy = pending != null;

  // ---------- Documents ----------

  const uploads = useUploads();
  const dragging = useFileDrop((files) => void uploads.startUploads(files, null));

  const docActions = useDocumentActions({
    onDeleted: (doc) => setPanel((p) => (p?.kind === 'document' && p.target.documentId === doc.id ? null : p)),
  });

  // ---------- Chats ----------

  function openChat(chatId: string | null) {
    setActiveChatId(chatId);
    setFailure((f) => (f && f.chatId === chatId ? f : null));
    setPanel((p) => (p?.kind === 'source' ? null : p));
    setDrawerOpen(false);
    if (!chatId) setDraftDocIds(null);
  }

  async function send(body: SendMessageBody, target: SendTarget) {
    if (pending) return;
    setFailure(null);
    let chatId = 'chatId' in target ? target.chatId : null;
    let userSaved = false;
    setPending({ chatId, text: body.text, stage: null, userSaved: false });

    const fail = (message: string) => {
      setPending(null);
      const failedChat = chatId;
      setFailure({
        chatId: failedChat,
        text: body.text,
        message,
        userSaved,
        retry: () => {
          setFailure(null);
          // If the chat was never created, create it again with the same documents.
          void send(body, failedChat ? { chatId: failedChat } : target);
        },
      });
    };

    // A new chat is created on the first question (or by "Summarise").
    if (!chatId) {
      try {
        const { chat: created } = await api.createChat('newChatDocIds' in target ? target.newChatDocIds : null);
        chatId = created.id;
        qc.setQueryData<ChatData>(keys.chat(created.id), { chat: created, messages: [] });
        qc.setQueryData<ChatsData>(keys.chats, (d) => d && { chats: [created, ...d.chats] });
        setActiveChatId(created.id);
        setPending({ chatId, text: body.text, stage: null, userSaved: false });
      } catch (e) {
        fail(errorMessage(e));
        return;
      }
    }

    const id = chatId;
    try {
      await api.sendMessage(id, body, (ev) => {
        if (ev.type === 'user_message') {
          userSaved = true;
          addMessage(qc, id, ev.message);
          setPending((p) => (p ? { ...p, userSaved: true } : p));
        } else if (ev.type === 'stage') {
          setPending((p) => (p ? { ...p, stage: ev.stage } : p));
        } else if (ev.type === 'done') {
          addMessage(qc, id, ev.message);
          setPending(null);
        } else if (ev.type === 'error') {
          fail(ev.error?.message || 'Something went wrong while answering.');
        }
      });
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setPending((p) => (p && p.chatId === id ? null : p));
      void qc.invalidateQueries({ queryKey: keys.chats }); // the title comes from the first question
      void qc.invalidateQueries({ queryKey: keys.chat(id) });
    }
  }

  function ask(text: string) {
    void send({ text, mode: 'ask' }, activeChatId ? { chatId: activeChatId } : { newChatDocIds: draftDocIds });
  }

  function retryMessage(assistant: AssistantMessage) {
    if (!chat) return;
    const i = messages.findIndex((m) => m.id === assistant.id);
    const prev = i > 0 ? messages[i - 1] : null;
    if (!prev || prev.role !== 'user') return;
    const scoped = chat.documentIds;
    // A failed "Summarise" is retried as a summary of the same document.
    if (prev.content.text === SUMMARISE_TEXT && scoped && scoped.length === 1) {
      void send({ text: SUMMARISE_TEXT, mode: 'summarise', documentId: scoped[0] }, { chatId: chat.id });
    } else {
      void send({ text: prev.content.text, mode: 'ask' }, { chatId: chat.id });
    }
  }

  function summarise(doc: Document) {
    if (pending) {
      toast('Please wait for the current answer to finish.');
      return;
    }
    setPanel((p) => (p?.kind === 'source' ? null : p));
    setDrawerOpen(false);
    setActiveChatId(null);
    void send({ text: SUMMARISE_TEXT, mode: 'summarise', documentId: doc.id }, { newChatDocIds: [doc.id] });
  }

  async function changeChatDocs(ids: string[] | null) {
    if (!chat) {
      setDraftDocIds(ids);
      return;
    }
    const key = keys.chat(chat.id);
    const before = chat;
    qc.setQueryData<ChatData>(key, (d) => d && { ...d, chat: { ...d.chat, documentIds: ids } });
    try {
      const { chat: updated } = await api.updateChat(chat.id, { documentIds: ids });
      qc.setQueryData<ChatData>(key, (d) => d && { ...d, chat: updated });
    } catch (e) {
      qc.setQueryData<ChatData>(key, (d) => d && { ...d, chat: before });
      toast.error(errorMessage(e));
    }
  }

  // ---------- Confirmations ----------

  async function runConfirm() {
    if (!confirm) return;
    if (confirm.kind === 'delete-doc') {
      docActions.remove(confirm.doc);
      setConfirm(null);
      return;
    }
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'delete-chat') {
        const id = confirm.chat.id;
        await api.deleteChat(id);
        qc.setQueryData<ChatsData>(keys.chats, (d) => d && { chats: d.chats.filter((x) => x.id !== id) });
        if (activeChatId === id) openChat(null);
        qc.removeQueries({ queryKey: keys.chat(id) });
        setConfirm(null);
      } else {
        await api.deleteAccount();
        window.location.assign('/signup');
        return;
      }
    } catch (e) {
      toast.error(errorMessage(e));
      setConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  }

  async function signOut() {
    try {
      await api.logout();
    } finally {
      window.location.assign('/login');
    }
  }

  // ---------- Render ----------

  if (!user) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-stone-500">
        <Spinner className="mr-2 h-4 w-4" /> Loading…
      </div>
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden">
      <input {...uploads.inputProps} />

      <Sidebar
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        user={user}
        chats={chatsQuery.data?.chats ?? []}
        activeChatId={activeChatId}
        busy={busy}
        onNewChat={() => openChat(null)}
        onOpenChat={openChat}
        onDeleteChat={(c) => setConfirm({ kind: 'delete-chat', chat: c })}
        documents={documents}
        documentsLoaded={!docsQuery.isPending}
        uploading={uploads.uploading}
        busyDocIds={docActions.busyIds}
        onUpload={() => uploads.pickFiles(null)}
        onNewVersion={(d) => uploads.pickFiles(d.id)}
        onView={(d) => {
          setDrawerOpen(false);
          setPanel({ kind: 'document', target: { documentId: d.id, title: d.name } });
        }}
        onSummarise={summarise}
        onDelete={(d) => setConfirm({ kind: 'delete-doc', doc: d })}
        onRollback={(d) => docActions.rollback(d)}
        onSignOut={() => void signOut()}
        onDeleteAccount={() => setConfirm({ kind: 'delete-account' })}
      />

      <main className="flex min-w-0 flex-1">
        <ChatView
          chat={chat}
          messages={messages}
          loading={chatQuery.isLoading}
          loadError={chatLoadError}
          documents={documents}
          documentsLoaded={!docsQuery.isPending}
          selectedDocIds={chat ? chat.documentIds : draftDocIds}
          onChangeDocs={(ids) => void changeChatDocs(ids)}
          pending={streamingHere ? pending : null}
          failure={failure && failure.chatId === activeChatId ? failure : null}
          busy={busy}
          onAsk={ask}
          onRetryMessage={retryMessage}
          onOpenSource={(target) => setPanel({ kind: 'source', target })}
          activeChunkId={panel?.kind === 'source' ? panel.target.chunkId : null}
          onOpenDrawer={() => setDrawerOpen(true)}
          onUploadClick={() => uploads.pickFiles(null)}
        />
        {panel?.kind === 'source' && (
          <SourcePanel
            target={panel.target}
            onClose={() => setPanel(null)}
            onShowInDocument={(chunk, quote) =>
              setPanel({
                kind: 'document',
                target: { documentId: chunk.documentId, title: chunk.documentName, focusChunkId: chunk.id, quote },
              })
            }
          />
        )}
        {panel?.kind === 'document' && (
          <DocumentPanel
            target={panel.target}
            liveVersionId={documents.find((d) => d.id === panel.target.documentId)?.live?.id ?? null}
            onClose={() => setPanel(null)}
          />
        )}
      </main>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-accent-700/10 p-6 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-accent-600 bg-white/95 px-8 py-6 text-center shadow-lg">
            <Icon.Upload className="mx-auto h-7 w-7 text-accent-700" />
            <p className="mt-2 text-sm font-medium text-stone-900">Drop to upload</p>
            <p className="mt-0.5 text-xs text-stone-500">{FILE_LIMITS_TEXT}</p>
          </div>
        </div>
      )}

      <VersionDialog question={uploads.versionQuestion} />
      <ConfirmDialog
        confirm={confirm}
        busy={confirmBusy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
      />
    </div>
  );
}
