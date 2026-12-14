const storagePrefix = "orbitbot:ai-chats:";
const maxMessages = 20;

function newThread() {
  return { id: crypto.randomUUID(), messages: [] };
}

export function createAiChatHistory(showToast) {
  const sessions = new Map();

  function read(key) {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!Array.isArray(value?.threads) || value.threads.some((thread) => typeof thread?.id !== "string"
        || !Array.isArray(thread.messages) || thread.messages.some((message) =>
          typeof message?.role !== "string" || typeof message.content !== "string"))) {
      throw new Error("Saved chats are unreadable.");
    }
    return value;
  }

  function write(key, state) {
    window.localStorage.setItem(key, JSON.stringify(state));
  }

  function reportStorageError() {
    showToast("OrbitBot could not update the chats saved on this device.");
  }

  function current(workspaceId, documentId) {
    const key = workspaceId && documentId ? `${storagePrefix}${workspaceId}:${documentId}` : null;
    if (sessions.has(key)) return sessions.get(key);
    let saved;
    if (key) {
      try {
        saved = read(key);
      } catch {
        reportStorageError();
      }
    }
    const threads = saved?.threads ?? [];
    const thread = threads.find(({ id }) => id === saved?.activeId) ?? threads[0] ?? newThread();
    if (!threads.includes(thread)) threads.push(thread);
    const session = { key, threads, thread, saving: Boolean(saved), storedIds: new Set(saved?.threads.map(({ id }) => id)) };
    sessions.set(key, session);
    return session;
  }

  function updateSaved(session, change) {
    if (!session.saving) return;
    try {
      const saved = read(session.key);
      if (!saved) {
        session.saving = false;
        return;
      }
      change(saved);
      write(session.key, saved);
    } catch {
      reportStorageError();
    }
  }

  function serializableMessage({ id, role, content, details }) {
    if (!details) return { id, role, content };
    const { sources, limitedContext, sectionsUsed, earlierVersion, followUp, referenceNames } = details;
    return { id, role, content, details: { sources, limitedContext, sectionsUsed, earlierVersion, followUp, referenceNames } };
  }

  function select(session, id) {
    const existing = session.threads.find((thread) => thread.id === id);
    if (id && !existing) return;
    const thread = existing ?? newThread();
    session.threads = session.threads.filter((entry) => entry.messages.length || entry === thread);
    if (!existing) session.threads.push(thread);
    session.thread = thread;
    if (existing) updateSaved(session, (saved) => { saved.activeId = id; });
  }

  return {
    current,
    select,
    append(session, entry) {
      const message = { ...entry, id: crypto.randomUUID() };
      const { thread } = session;
      thread.messages = [...thread.messages, message].slice(-maxMessages);
      updateSaved(session, (saved) => {
        const previous = saved.threads.find(({ id }) => id === thread.id);
        if (!previous && session.storedIds.has(thread.id)) return;
        const messages = [...(previous?.messages ?? []), serializableMessage(message)].slice(-maxMessages);
        if (previous) previous.messages = messages;
        else saved.threads.push({ id: thread.id, messages });
        session.storedIds.add(thread.id);
        saved.activeId = thread.id;
      });
    },
    remove(session) {
      const { id } = session.thread;
      session.threads = session.threads.filter((thread) => thread.id !== id);
      select(session, session.threads[0]?.id);
      updateSaved(session, (saved) => {
        saved.threads = saved.threads.filter((thread) => thread.id !== id);
        saved.activeId = session.thread.id;
      });
    },
    setSaving(session, enabled) {
      if (!session.key) return;
      try {
        if (enabled) {
          const threads = session.threads.filter((thread) => thread.messages.length).map((thread) => ({
            id: thread.id,
            messages: thread.messages.map(serializableMessage),
          }));
          write(session.key, {
            activeId: session.thread.id,
            threads,
          });
          session.storedIds = new Set(threads.map(({ id }) => id));
        } else {
          window.localStorage.removeItem(session.key);
          session.storedIds.clear();
        }
        session.saving = enabled;
      } catch {
        reportStorageError();
      }
    },
  };
}
