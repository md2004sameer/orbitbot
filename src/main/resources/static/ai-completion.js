import { closeHistory, Decoration, DecorationSet, Plugin, PluginKey } from "./vendor/editor.js?v=34";

export function createCompletion({ editor, getDocument, enabled, prepareAiRequest, request, usage, showToast }) {
  const key = new PluginKey("aiCompletion");
  let timer;
  let controller;
  let pauseUntil = 0;

  function cancel() {
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    if (key.getState(editor.state)) editor.view.dispatch(editor.state.tr.setMeta(key, null));
  }

  function setUsage(data) {
    if (!Number.isInteger(data.remainingCompletions)) return;
    const remaining = data.remainingCompletions;
    if (!remaining) pauseUntil = Date.parse(data.resetsAt) || Date.now() + 60000;
    document.querySelector("#ai-completion-usage").textContent = remaining
      + " autocomplete requests left today. Resets at 00:00 UTC.";
  }

  function active() {
    const { empty, $from } = editor.state.selection;
    return enabled() && editor.isFocused && !editor.view.composing && empty
      && $from.depth === 1 && $from.parent.type.name === "paragraph"
      && $from.parentOffset === $from.parent.content.size;
  }

  async function suggest() {
    if (!active() || Date.now() < pauseUntil) return;
    const { doc, selection } = editor.state;
    const text = selection.$from.parent.textContent.slice(-800);
    const id = getDocument()?.id;
    if (!id || text.trim().length < 18 || /(^|\s)@bot\b|^\//iu.test(text)) return;
    controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && active() && getDocument()?.id === id
      && doc === editor.state.doc && selection.eq(editor.state.selection);
    try {
      if (!await prepareAiRequest() || !current() || getDocument().pendingSync) return;
      const revision = getDocument().revision;
      pauseUntil = Date.now() + 15000;
      const data = await request("/api/documents/" + encodeURIComponent(id) + "/ai", {
        method: "POST", signal, timeoutMs: 10000,
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          instruction: "Continue the passage.", scope: "selected", intent: "autocomplete",
          selectedText: text, revision, includeConversation: false, includeDocumentContext: false,
        }),
      });
      if (!current() || data.revision !== revision || revision !== getDocument().revision) return;
      if (data.usage) usage(data.usage);
      const answer = data.answer?.trim();
      if (!answer || answer.length > 240 || /[\r\n]/u.test(answer) || data.intentMismatch
          || answer.startsWith(text.trim())) return;
      const space = /[\s(“—]$/u.test(text) || /^[.,!?;:)]/u.test(answer) ? "" : " ";
      editor.view.dispatch(editor.state.tr.setMeta(key, { at: selection.from, text: space + answer }));
    } catch (error) {
      if (signal.aborted) return;
      pauseUntil = Date.now() + 60000;
      showToast(error.status === 429 ? error.message : "Autocomplete paused. Try again in a minute.");
    }
  }

  editor.registerPlugin(new Plugin({
    key,
    state: {
      init: () => null,
      apply(tr, value) {
        if (tr.docChanged || tr.selectionSet) return null;
        return tr.getMeta(key) === undefined ? value : tr.getMeta(key);
      },
    },
    props: {
      decorations(state) {
        const suggestion = key.getState(state);
        if (!suggestion) return null;
        return DecorationSet.create(state.doc, [Decoration.widget(suggestion.at, () => {
          const span = document.createElement("span");
          span.className = "ai-ghost";
          span.textContent = suggestion.text;
          span.title = "Tab to accept · Esc to dismiss";
          return span;
        }, { side: 1, ignoreSelection: true })]);
      },
    },
  }));
  editor.view.dom.addEventListener("keydown", (event) => {
    const suggestion = key.getState(editor.state);
    if (event.key === "Escape") {
      cancel();
      if (!suggestion) return;
    } else if (event.key === "Tab" && suggestion && !event.shiftKey && !event.ctrlKey
        && !event.altKey && !event.metaKey && !event.isComposing && active()) {
      editor.view.dispatch(closeHistory(editor.state.tr).insertText(suggestion.text).setMeta(key, "accepted").scrollIntoView());
      editor.view.dispatch(closeHistory(editor.state.tr));
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  editor.on("blur", cancel);
  editor.on("transaction", ({ transaction }) => {
    if (!transaction.docChanged && !transaction.selectionSet) return;
    cancel();
    if (transaction.docChanged && active() && transaction.getMeta("uiEvent") !== "paste"
        && transaction.getMeta(key) !== "accepted") timer = setTimeout(suggest, 1350);
  });
  return { cancel, setUsage };
}
