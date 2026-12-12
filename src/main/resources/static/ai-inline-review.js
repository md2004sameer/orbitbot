import { Decoration, DecorationSet, Plugin, PluginKey } from "./vendor/editor.js?v=34";

const reviewKey = new PluginKey("aiInlineReview");

function mapChange(change, transaction) {
  const { from, to } = change.range;
  const start = transaction.mapping.mapResult(from, 1);
  const end = transaction.mapping.mapResult(to, from === to ? 1 : -1);
  if (start.deleted || end.deleted || end.pos < start.pos) return null;
  if (!transaction.before.slice(from, to).eq(transaction.doc.slice(start.pos, end.pos))) return null;
  return { ...change, range: { from: start.pos, to: end.pos } };
}

function textElement(className, text) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

function control(label, className, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

function reviewWidget(change, accept, reject, renderStructure) {
  const widget = document.createElement("span");
  widget.className = "ai-inline-review";
  widget.setAttribute("role", "group");
  widget.setAttribute("aria-label", change.summary || "Suggested edit");
  const replacement = textElement(
    "ai-inline-replacement",
    change.replacement || "Delete text",
  );
  replacement.setAttribute("aria-label", `Proposed edit: ${replacement.textContent}`);
  if (change.kind === "structure" && change.replacement) {
    replacement.replaceChildren();
    replacement.classList.add("ai-structure-preview");
    renderStructure(replacement, change.replacement);
  }
  const controls = document.createElement("span");
  controls.className = "ai-inline-controls";
  controls.append(
    control("Accept", "ai-inline-accept", () => accept(change.id)),
    control("Reject", "ai-inline-reject", () => reject(change.id)),
  );
  widget.append(replacement, controls);
  return widget;
}

function widgetAt(position, key, render) {
  return Decoration.widget(position, render, {
    key,
    side: -1,
    stopEvent: () => true,
    ignoreSelection: true,
  });
}

export function createAiInlineReview(editor, { accept, reject, undo, renderStructure }) {
  const empty = { changes: [], progress: null, undo: null, decorations: DecorationSet.empty };
  editor.registerPlugin(new Plugin({
    key: reviewKey,
    state: {
      init: () => empty,
      apply(transaction, state) {
        const update = transaction.getMeta(reviewKey);
        if (!update && !transaction.docChanged) return state;
        let { changes, progress, undo: undoNotice } = state;
        if (transaction.docChanged) {
          if (changes.length) changes = changes.map((change) => mapChange(change, transaction)).filter(Boolean);
          progress = null;
          undoNotice = null;
        }
        if (update?.resolved) changes = changes.filter((change) => !update.resolved.has(change.id));
        ({ changes, progress, undo: undoNotice } = { changes, progress, undo: undoNotice, ...update });

        const decorations = [];
        for (const change of changes) {
          const { from, to } = change.range;
          if (from < to) decorations.push(Decoration.inline(from, to, { class: "ai-inline-original" }));
          decorations.push(widgetAt(to, `ai-change-${change.id}`, () => reviewWidget(change, accept, reject, renderStructure)));
        }
        if (progress !== null) {
          decorations.push(widgetAt(progress, "ai-progress", () =>
            textElement("ai-inline-notice", "Preparing an edit…")));
        }
        if (undoNotice) {
          decorations.push(widgetAt(undoNotice.position, `ai-undo-${undoNotice.id}`, () => {
            const widget = textElement("ai-inline-notice", "Edit applied");
            widget.append(control("Undo", "ai-inline-undo", undo));
            return widget;
          }));
        }
        return { changes, progress, undo: undoNotice, decorations: DecorationSet.create(transaction.doc, decorations) };
      },
    },
    props: {
      decorations: (state) => reviewKey.getState(state).decorations,
    },
  }));

  return {
    current: () => reviewKey.getState(editor.state),
    update(transaction, values) {
      return transaction.setMeta(reviewKey, values);
    },
  };
}
