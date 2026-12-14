import { Decoration, DecorationSet, Plugin, PluginKey } from "./vendor/editor.js?v=34";

const reviewKey = new PluginKey("aiInlineReview");

export function mapAiRange({ from, to }, transaction) {
  const start = transaction.mapping.mapResult(from, 1);
  const end = transaction.mapping.mapResult(to, from === to ? 1 : -1);
  if (start.deleted || end.deleted || end.pos < start.pos) return null;
  if (from === to && !transaction.before.resolve(from).parent.eq(transaction.doc.resolve(start.pos).parent)) return null;
  if (!transaction.before.slice(from, to).eq(transaction.doc.slice(start.pos, end.pos))) return null;
  return { from: start.pos, to: end.pos };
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
  if (change.words) {
    replacement.replaceChildren();
    replacement.classList.add("ai-difference");
    for (const { type, value } of change.words) {
      if (type === "same") replacement.append(value);
      if (type === "ins") {
        const addition = document.createElement("ins");
        addition.textContent = value;
        replacement.append(addition);
      }
    }
  } else if (change.kind === "structure" && change.replacement) {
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
  const empty = { changes: [], progress: null, undo: null, source: null, decorations: DecorationSet.empty };
  editor.registerPlugin(new Plugin({
    key: reviewKey,
    state: {
      init: () => empty,
      apply(transaction, state) {
        const update = transaction.getMeta(reviewKey);
        if (!update && !transaction.docChanged && !(state.source && transaction.selectionSet)) return state;
        let { changes, progress, undo: undoNotice, source } = state;
        if (transaction.docChanged) {
          if (changes.length) {
            changes = changes.flatMap((change) => {
              const range = mapAiRange(change.range, transaction);
              return range ? [{ ...change, range }] : [];
            });
          }
          progress = null;
          undoNotice = null;
        }
        if (transaction.docChanged || transaction.selectionSet) source = null;
        if (update?.resolved) changes = changes.filter((change) => !update.resolved.has(change.id));
        ({ changes, progress, undo: undoNotice, source } = { changes, progress, undo: undoNotice, source, ...update });

        const decorations = [];
        if (source) decorations.push(Decoration.node(source.from, source.to, { class: "ai-cited-block" }));
        for (const change of changes) {
          const { from, to } = change.range;
          if (change.commentOnly) {
            decorations.push(Decoration.inline(from, to, { class: "ai-pinned", title: change.summary }));
            continue;
          }
          if (change.words) {
            let pos = from;
            for (const { type, value } of change.words) {
              if (type === "ins") continue;
              if (type === "del") decorations.push(Decoration.inline(pos, pos + value.length, { class: "ai-inline-original" }));
              pos += value.length;
            }
          } else if (from < to) {
            decorations.push(Decoration.inline(from, to, { class: "ai-inline-original" }));
          }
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
        return { changes, progress, undo: undoNotice, source, decorations: DecorationSet.create(transaction.doc, decorations) };
      },
    },
    props: {
      decorations: (state) => reviewKey.getState(state).decorations,
    },
  }));

  return {
    current: () => reviewKey.getState(editor.state),
    resolved: (transaction) => transaction.getMeta(reviewKey)?.resolved,
    update(transaction, values) {
      return transaction.setMeta(reviewKey, values);
    },
  };
}
