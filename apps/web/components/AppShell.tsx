'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  errorMessage,
  type AssistantMessage,
  type Chat,
  type Document,
  type Message,
  type SendMessageBody,
  type User,
} from '@/lib/api';
import type { SourceTarget } from './Answer';
import { ChatView, type Pending, type SendFailure } from './ChatView';
import { DocumentList, docStatus } from './DocumentList';
import { SourcePanel } from './SourcePanel';
import { Button, Icon, LogoMark, MenuButton, Modal, Spinner } from './ui';

const ACCEPT = '.pdf,.docx,.txt,.md,.csv';
const ALLOWED_EXT = ['pdf', 'docx', 'txt', 'md', 'csv'];
const MAX_BYTES = 25 * 1024 * 1024;
const POLL_MS = 3000;
const SUMMARISE_TEXT = 'Summarise this document';

type Toast = { id: number; text: string; tone: 'error' | 'info' };
type Confirm =
  | { kind: 'delete-doc'; doc: Document }
  | { kind: 'delete-chat'; chat: Chat }
  | { kind: 'delete-account' }
  | null;
type VersionQuestion = {
  file: File;
  matches: { id: string; name: string }[];
  resolve: (answer: { versionOf: string } | 'separate' | 'cancel') => void;
};

export function AppShell() {
  const [user, setUser] = useState<User | null>(null);

  // Documents
  const [documents, setDocuments] = useState<Document[]>([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [uploading, setUploading] = useState<{ key: string; name: string; versionOf: string | null }[]>([]);
  const [busyDocIds, setBusyDocIds] = useState<Set<string>>(new Set());
  const [versionQuestion, setVersionQuestion] = useState<VersionQuestion | null>(null);

  // Chats
  const [chats, setChats] = useState<Chat[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatLoadError, setChatLoadError] = useState<string | null>(null);
  const [draftDocIds, setDraftDocIds] = useState<string[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failure, setFailure] = useState<SendFailure | null>(null);

  // UI
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [source, setSource] = useState<SourceTarget | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dragging, setDragging] = useState(false);
  const narrow = useNarrow();

  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<string | null>(null); // document id for "Upload new version"
  const activeChatRef = useRef<string | null>(null);
  activeChatRef.current = activeChatId;
  const toastId = useRef(0);

  const toast = useCallback((text: string, tone: Toast['tone'] = 'error') => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 8000 : 5000);
  }, []);

  // ---------- Loading ----------

  const loadDocuments = useCallback(async () => {
    try {
      const { documents } = await api.listDocuments();
      setDocuments(documents);
      setDocsLoaded(true);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) setDocsLoaded(true);
    }
  }, []);

  const loadChats = useCallback(async () => {
    try {
      const { chats } = await api.listChats();
      setChats(chats);
    } catch {
      // The list stays as it was; the next action reloads it.
    }
  }, []);

  const openChat = useCallback(async (chatId: string | null, opts: { keepSource?: boolean } = {}) => {
    setActiveChatId(chatId);
    activeChatRef.current = chatId;
    setFailure((f) => (f && f.chatId === chatId ? f : null));
    if (!opts.keepSource) setSource(null);
    setDrawerOpen(false);
    setChatLoadError(null);
    if (!chatId) {
      setChat(null);
      setMessages([]);
      setDraftDocIds(null);
      return;
    }
    setChatLoading(true);
    try {
      const data = await api.getChat(chatId);
      if (activeChatRef.current !== chatId) return;
      setChat(data.chat);
      setMessages(data.messages);
    } catch (e) {
      if (activeChatRef.current !== chatId) return;
      setChatLoadError(errorMessage(e));
    } finally {
      if (activeChatRef.current === chatId) setChatLoading(false);
    }
  }, []);

  // Reload the open chat without the loading state (after a delete blanks answers).
  const refreshOpenChat = useCallback(async () => {
    const id = activeChatRef.current;
    if (!id) return;
    try {
      const data = await api.getChat(id);
      if (activeChatRef.current !== id) return;
      setChat(data.chat);
      setMessages(data.messages);
    } catch {
      /* keep what is shown */
    }
  }, []);

  useEffect(() => {
    api
      .me()
      .then(({ user }) => {
        setUser(user);
        void loadDocuments();
        void loadChats();
      })
      .catch(() => {
        /* 401 already redirects to /login */
      });
  }, [loadDocuments, loadChats]);

  // Poll every 3 s while anything is being read.
  const anyProcessing = documents.some((d) => d.latest.status === 'queued' || d.latest.status === 'processing');
  useEffect(() => {
    if (!anyProcessing) return;
    const t = setInterval(() => void loadDocuments(), POLL_MS);
    return () => clearInterval(t);
  }, [anyProcessing, loadDocuments]);

  // ---------- Uploads ----------

  function checkFile(file: File): string | null {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!ALLOWED_EXT.includes(ext)) return `“${file.name}” can't be uploaded. Use PDF, DOCX, TXT, MD or CSV files.`;
    if (file.size > MAX_BYTES) return `“${file.name}” is larger than 25 MB.`;
    if (file.size === 0) return `“${file.name}” is empty.`;
    return null;
  }

  function askIfNewVersion(file: File, matches: { id: string; name: string }[]) {
    return new Promise<{ versionOf: string } | 'separate' | 'cancel'>((resolve) => {
      setVersionQuestion({ file, matches, resolve });
    });
  }

  async function uploadOne(file: File, versionOf: string | null) {
    const key = `${Date.now()}-${Math.random()}`;
    setUploading((u) => [...u, { key, name: file.name, versionOf }]);
    try {
      const { document } = versionOf ? await api.uploadVersion(versionOf, file) : await api.uploadDocument(file);
      setDocuments((docs) => [document, ...docs.filter((d) => d.id !== document.id)]);
      // A new version means the old one is no longer used; reload to get the server's view.
      void loadDocuments();
    } catch (e) {
      toast(`“${file.name}”: ${errorMessage(e)}`);
    } finally {
      setUploading((u) => u.filter((x) => x.key !== key));
    }
  }

  async function startUploads(files: File[], versionOf: string | null) {
    if (!files.length) return;
    if (versionOf) {
      const file = files[0];
      const problem = checkFile(file);
      if (problem) return toast(problem);
      await uploadOne(file, versionOf);
      return;
    }
    for (const file of files) {
      const problem = checkFile(file);
      if (problem) {
        toast(problem);
        continue;
      }
      let matches: { id: string; name: string }[] = [];
      try {
        matches = (await api.similarDocuments(file.name)).matches;
      } catch {
        matches = [];
      }
      if (matches.length) {
        const answer = await askIfNewVersion(file, matches);
        setVersionQuestion(null);
        if (answer === 'cancel') continue;
        void uploadOne(file, answer === 'separate' ? null : answer.versionOf);
      } else {
        void uploadOne(file, null);
      }
    }
  }

  function pickFiles(versionOf: string | null) {
    uploadTarget.current = versionOf;
    if (fileInput.current) {
      fileInput.current.multiple = versionOf == null;
      fileInput.current.value = '';
      fileInput.current.click();
    }
  }

  // Drag and drop anywhere in the app.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      void startUploadsRef.current(files, null);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);
  const startUploadsRef = useRef(startUploads);
  startUploadsRef.current = startUploads;

  // ---------- Document actions ----------

  function markBusy(id: string, on: boolean) {
    setBusyDocIds((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  }

  async function rollback(doc: Document) {
    markBusy(doc.id, true);
    try {
      const { document } = await api.rollback(doc.id);
      setDocuments((docs) => docs.map((d) => (d.id === document.id ? document : d)));
      toast(`“${doc.name}” is back to version ${document.live?.versionNo ?? document.latest.versionNo}.`, 'info');
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      markBusy(doc.id, false);
    }
  }

  async function deleteDocument(doc: Document) {
    markBusy(doc.id, true);
    try {
      await api.deleteDocument(doc.id);
      setDocuments((docs) => docs.filter((d) => d.id !== doc.id));
      toast(`“${doc.name}” was deleted.`, 'info');
      void refreshOpenChat();
      void loadChats();
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      markBusy(doc.id, false);
    }
  }

  // ---------- Asking ----------

  const busy = pending != null;

  async function send(body: SendMessageBody, opts: { newChatDocIds?: string[] | null } = {}) {
    if (pending) return;
    setFailure(null);
    let chatId = opts.newChatDocIds !== undefined ? null : activeChatRef.current;
    setPending({ chatId, text: body.text, stage: null, userSaved: false });

    const fail = (message: string, userSaved: boolean) => {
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
          void send(body, failedChat ? {} : opts);
        },
      });
    };

    // A new chat is created on the first question (or by "Summarise").
    if (!chatId) {
      try {
        const docIds = opts.newChatDocIds !== undefined ? opts.newChatDocIds : draftDocIds;
        const { chat: created } = await api.createChat(docIds);
        chatId = created.id;
        setChats((c) => [created, ...c.filter((x) => x.id !== created.id)]);
        setChat(created);
        setMessages([]);
        setActiveChatId(created.id);
        activeChatRef.current = created.id;
        setPending({ chatId, text: body.text, stage: null, userSaved: false });
      } catch (e) {
        fail(errorMessage(e), false);
        return;
      }
    }

    const id = chatId;
    let userSaved = false;
    try {
      await api.sendMessage(id, body, (ev) => {
        const here = activeChatRef.current === id;
        if (ev.type === 'user_message') {
          userSaved = true;
          if (here) setMessages((m) => [...m, ev.message]);
          setPending((p) => (p ? { ...p, userSaved: true } : p));
        } else if (ev.type === 'stage') {
          setPending((p) => (p ? { ...p, stage: ev.stage } : p));
        } else if (ev.type === 'done') {
          if (here) setMessages((m) => [...m, ev.message]);
          setPending(null);
        } else if (ev.type === 'error') {
          fail(ev.error?.message || 'Something went wrong while answering.', userSaved);
        }
      });
    } catch (e) {
      fail(errorMessage(e), userSaved);
    } finally {
      setPending((p) => (p && p.chatId === id ? null : p));
      void loadChats(); // the title comes from the first question
      if (activeChatRef.current === id) {
        api
          .getChat(id)
          .then((d) => {
            if (activeChatRef.current === id) setChat(d.chat);
          })
          .catch(() => {});
      }
    }
  }

  function ask(text: string) {
    void send({ text, mode: 'ask' });
  }

  function retryMessage(assistant: AssistantMessage) {
    const i = messages.findIndex((m) => m.id === assistant.id);
    const prev = i > 0 ? messages[i - 1] : null;
    if (!prev || prev.role !== 'user') return;
    const scoped = chat?.documentIds;
    // A failed "Summarise" is retried as a summary of the same document.
    if (prev.content.text === SUMMARISE_TEXT && scoped && scoped.length === 1) {
      void send({ text: SUMMARISE_TEXT, mode: 'summarise', documentId: scoped[0] });
    } else {
      void send({ text: prev.content.text, mode: 'ask' });
    }
  }

  async function summarise(doc: Document) {
    if (pending) {
      toast('Please wait for the current answer to finish.', 'info');
      return;
    }
    setSource(null);
    setDrawerOpen(false);
    setChatLoadError(null);
    setChatLoading(false);
    setActiveChatId(null);
    activeChatRef.current = null;
    setChat(null);
    setMessages([]);
    await send({ text: SUMMARISE_TEXT, mode: 'summarise', documentId: doc.id }, { newChatDocIds: [doc.id] });
  }

  async function changeChatDocs(ids: string[] | null) {
    if (!chat) {
      setDraftDocIds(ids);
      return;
    }
    const before = chat;
    setChat({ ...chat, documentIds: ids });
    try {
      const { chat: updated } = await api.updateChat(chat.id, { documentIds: ids });
      if (activeChatRef.current === updated.id) setChat(updated);
    } catch (e) {
      if (activeChatRef.current === before.id) setChat(before);
      toast(errorMessage(e));
    }
  }

  // ---------- Confirmations ----------

  async function runConfirm() {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      if (confirm.kind === 'delete-doc') {
        const doc = confirm.doc;
        setConfirm(null);
        await deleteDocument(doc);
      } else if (confirm.kind === 'delete-chat') {
        await api.deleteChat(confirm.chat.id);
        setChats((c) => c.filter((x) => x.id !== confirm.chat.id));
        if (activeChatRef.current === confirm.chat.id) void openChat(null);
        setConfirm(null);
      } else if (confirm.kind === 'delete-account') {
        await api.deleteAccount();
        window.location.assign('/signup');
        return;
      }
    } catch (e) {
      toast(errorMessage(e));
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

  const selectedDocIds = chat ? chat.documentIds : draftDocIds;
  const processingCount = documents.filter((d) => docStatus(d) === 'processing').length;

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-4 pt-4 pb-3">
        <LogoMark />
        <span className="flex-1 text-sm font-semibold tracking-tight text-stone-900">Ask your documents</span>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close menu"
          className="flex h-8 w-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-200/70 md:hidden"
        >
          <Icon.Close className="h-4 w-4" />
        </button>
      </div>

      <div className="px-3">
        <Button variant="secondary" className="w-full justify-start" onClick={() => void openChat(null)} disabled={busy}>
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
                      onClick={() => void openChat(c.id)}
                      aria-current={active ? 'page' : undefined}
                      className={`block w-full truncate rounded-lg py-1.5 pr-9 pl-2 text-left text-sm ${
                        active ? 'bg-white font-medium text-stone-900 shadow-xs ring-1 ring-stone-200' : 'text-stone-700 hover:bg-stone-200/50'
                      }`}
                    >
                      {c.title?.trim() || 'New chat'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirm({ kind: 'delete-chat', chat: c })}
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
              onClick={() => pickFiles(null)}
              className="flex w-full flex-col items-center gap-1 rounded-lg border border-dashed border-stone-300 bg-white/60 px-3 py-3 text-center hover:border-accent-500 hover:bg-white"
            >
              <span className="flex items-center gap-1.5 text-sm font-medium text-accent-800">
                <Icon.Upload className="h-4 w-4" /> Upload documents
              </span>
              <span className="text-[11px] text-stone-500">Or drop files here · PDF, DOCX, TXT, MD, CSV · max 25 MB</span>
            </button>
          </div>
          {!docsLoaded ? (
            <p className="flex items-center gap-2 px-2 py-2 text-sm text-stone-500">
              <Spinner className="h-3.5 w-3.5" /> Loading…
            </p>
          ) : documents.length === 0 && uploading.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-stone-500">No documents yet.</p>
          ) : (
            <DocumentList
              documents={documents}
              uploading={uploading}
              busyIds={busyDocIds}
              onNewVersion={(d) => pickFiles(d.id)}
              onSummarise={(d) => void summarise(d)}
              onDelete={(d) => setConfirm({ kind: 'delete-doc', doc: d })}
              onRollback={(d) => void rollback(d)}
            />
          )}
        </section>
      </div>

      <div className="flex items-center gap-2 border-t border-stone-200 px-3 py-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-stone-200 text-xs font-semibold text-stone-700 uppercase" aria-hidden="true">
          {user.email.slice(0, 1)}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm text-stone-700" title={user.email}>
          {user.email}
        </span>
        <MenuButton
          label="Account"
          align="right"
          up
          items={[
            { label: 'Sign out', onSelect: () => void signOut() },
            { label: 'Delete account…', onSelect: () => setConfirm({ kind: 'delete-account' }), danger: true },
          ]}
        >
          <Icon.More className="h-4 w-4" />
        </MenuButton>
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          void startUploads(files, uploadTarget.current);
        }}
      />

      {/* Sidebar: static from md up, a drawer below. */}
      <div
        className={`fixed inset-0 z-30 bg-stone-900/30 transition-opacity md:hidden ${drawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        onClick={() => setDrawerOpen(false)}
        aria-hidden="true"
      />
      <nav
        aria-label="Documents and chats"
        className={`fixed inset-y-0 left-0 z-30 w-[19rem] max-w-[88vw] border-r border-stone-200 bg-stone-50 transition-transform md:static md:z-auto md:w-72 md:max-w-none md:translate-x-0 ${
          drawerOpen ? 'translate-x-0 shadow-xl' : '-translate-x-full'
        }`}
        // Keep the closed drawer out of the tab order on phones.
        inert={!drawerOpen && narrow ? true : undefined}
      >
        {sidebar}
      </nav>

      <main className="flex min-w-0 flex-1">
        <ChatView
          chat={chat}
          messages={messages}
          loading={chatLoading}
          loadError={chatLoadError}
          documents={documents}
          documentsLoaded={docsLoaded}
          selectedDocIds={selectedDocIds}
          onChangeDocs={(ids) => void changeChatDocs(ids)}
          pending={pending && pending.chatId === activeChatId ? pending : null}
          failure={failure && failure.chatId === activeChatId ? failure : null}
          busy={busy}
          onAsk={ask}
          onRetryMessage={retryMessage}
          onOpenSource={setSource}
          activeChunkId={source?.chunkId ?? null}
          onOpenDrawer={() => setDrawerOpen(true)}
          onUploadClick={() => pickFiles(null)}
        />
        {source && <SourcePanel target={source} onClose={() => setSource(null)} />}
      </main>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-accent-700/10 p-6 backdrop-blur-[1px]">
          <div className="rounded-2xl border-2 border-dashed border-accent-600 bg-white/95 px-8 py-6 text-center shadow-lg">
            <Icon.Upload className="mx-auto h-7 w-7 text-accent-700" />
            <p className="mt-2 text-sm font-medium text-stone-900">Drop to upload</p>
            <p className="mt-0.5 text-xs text-stone-500">PDF, DOCX, TXT, MD or CSV · up to 25 MB</p>
          </div>
        </div>
      )}

      <Modal
        open={versionQuestion != null}
        wide
        onClose={() => versionQuestion?.resolve('cancel')}
        title={
          versionQuestion
            ? versionQuestion.matches.length === 1
              ? `Is this a new version of “${versionQuestion.matches[0].name}”?`
              : 'Is this a new version of an existing document?'
            : ''
        }
        footer={
          versionQuestion && (
            <>
              <Button onClick={() => versionQuestion.resolve('cancel')} variant="ghost">
                Cancel
              </Button>
              <Button onClick={() => versionQuestion.resolve('separate')}>No, it&apos;s a separate document</Button>
              {versionQuestion.matches.length === 1 && (
                <Button
                  variant="primary"
                  onClick={() => versionQuestion.resolve({ versionOf: versionQuestion.matches[0].id })}
                >
                  Yes, replace it with this version
                </Button>
              )}
            </>
          )
        }
      >
        {versionQuestion && (
          <>
            <p className="break-words">
              You&apos;re uploading “{versionQuestion.file.name}”.{' '}
              {versionQuestion.matches.length === 1
                ? 'If it replaces the existing document, the old version stops being used for answers straight away.'
                : 'It looks like one of these. If it replaces one, the old version stops being used for answers straight away.'}
            </p>
            {versionQuestion.matches.length > 1 && (
              <ul className="mt-3 space-y-1.5">
                {versionQuestion.matches.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => versionQuestion.resolve({ versionOf: m.id })}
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

      <Modal
        open={confirm != null}
        onClose={() => !confirmBusy && setConfirm(null)}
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
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={confirmBusy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void runConfirm()} disabled={confirmBusy}>
              {confirmBusy && <Spinner className="h-3.5 w-3.5" />}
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

      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-4" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto flex max-w-md items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm shadow-lg ${
              t.tone === 'error' ? 'bg-red-800 text-white' : 'bg-stone-800 text-white'
            }`}
          >
            <span className="min-w-0 flex-1 break-words">{t.text}</span>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
              className="-mr-1 flex h-5 w-5 items-center justify-center rounded text-white/70 hover:text-white"
            >
              <Icon.Close className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** True below the md breakpoint, where the sidebar is a drawer. */
function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const update = () => setNarrow(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  return narrow;
}
