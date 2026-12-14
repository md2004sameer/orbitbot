import { action } from "./ai-composer.js?v=1";
import { Decoration, DecorationSet, Plugin, PluginKey } from "./vendor/editor.js?v=34";

export function createComments({ editor, container, getWorkspaceId, activeDocumentId, showToast, jump }) {
  const plugin = new PluginKey("aiComments");
  let comments = [];
  let storageKey;

  function locate(doc, { blockId, anchor }) {
    const matches = [];
    doc.descendants((node, pos) => {
      if (!node.isTextblock) return;
      if (blockId && node.attrs.blockId !== blockId) return false;
      const text = node.textBetween(0, node.content.size, "\n", "\ufffc");
      const index = text.indexOf(anchor);
      if (index >= 0 && text.indexOf(anchor, index + 1) < 0) {
        matches.push({ from: pos + 1 + index, to: pos + 1 + index + anchor.length });
      }
      return false;
    });
    return matches.length === 1 ? matches[0] : null;
  }

  editor.registerPlugin(new Plugin({
    key: plugin,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, previous) {
        if (!tr.getMeta(plugin) && !tr.docChanged) return previous;
        const decorations = [];
        for (const comment of comments) {
          const range = locate(tr.doc, comment);
          if (range) decorations.push(Decoration.inline(range.from, range.to, {
            class: "ai-pinned", title: comment.text,
          }));
        }
        return DecorationSet.create(tr.doc, decorations);
      },
    },
    props: { decorations: state => plugin.getState(state) },
  }));

  function render() {
    editor.view.dispatch(editor.state.tr.setMeta(plugin, true));
    container.hidden = !comments.length;
    container.replaceChildren();
    if (!comments.length) return;
    const heading = document.createElement("strong");
    heading.textContent = "Pinned comments · This device";
    container.append(heading);
    comments.forEach(comment => {
      const item = document.createElement("article");
      const text = document.createElement("p");
      text.textContent = comment.text;
      const controls = document.createElement("div");
      controls.className = "ai-message-actions";
      controls.append(action("Show passage", () => {
        const range = locate(editor.state.doc, comment);
        if (range) jump(range);
        else showToast("The passage changed or is no longer unique.");
      }), action("Resolve", () => save(comments.filter(entry => entry !== comment))));
      item.append(text, controls);
      container.append(item);
    });
  }

  function save(next) {
    try {
      if (!storageKey) throw new Error();
      if (next.length) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
    } catch {
      showToast("This device could not save your comments.");
      return;
    }
    comments = next;
    render();
  }

  function load() {
    comments = [];
    storageKey = getWorkspaceId() && activeDocumentId()
      ? "orbitbot:ai-comments:" + getWorkspaceId() + ":" + activeDocumentId() : null;
    try {
      const saved = storageKey && JSON.parse(localStorage.getItem(storageKey));
      if (Array.isArray(saved)) comments = saved.filter(entry => typeof entry?.anchor === "string"
        && entry.anchor && typeof entry.text === "string");
    } catch {
      showToast("Pinned comments could not be read.");
    }
    render();
  }

  function pin({ range, anchor, summary, replacement }) {
    const blockId = editor.state.doc.resolve(range.from).parent.attrs.blockId;
    const text = summary + (replacement && replacement !== anchor ? " → " + replacement : "");
    const comment = { anchor, blockId, text };
    if (locate(editor.state.doc, comment)?.from !== range.from) {
      showToast("Choose a unique passage within one paragraph.");
      return;
    }
    if (!comments.some(entry => entry.blockId === blockId && entry.anchor === anchor && entry.text === text)) {
      save([...comments, comment]);
    }
    container.scrollIntoView({ block: "nearest" });
  }
  return { load, pin };
}
