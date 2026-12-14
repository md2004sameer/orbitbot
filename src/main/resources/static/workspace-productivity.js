import { Editor, createDocument } from "./vendor/editor.js?v=34";
import { createEditorExtensions } from "./editor-extensions.js?v=60";
import { editorContentFromStored, escapeHtml } from "./document-content.js?v=31";
import { $, button, labelFor, notePicker, wireDialog } from "./workspace-helpers.js?v=60";
import { createTaskBoard } from "./workspace-tasks.js?v=60";

export function createProductivity(tools) {
  const { getDocuments, getActiveId, getWorkspaceId, getEditor, controller, textFor, showToast } = tools;
  const editor = getEditor();
  const name = entry => labelFor(entry, textFor(entry));
  const others = () => getDocuments().filter(entry => entry.id !== getActiveId());
  const picker = wireDialog($("#note-picker"));
  const capture = wireDialog($("#quick-capture"));
  const form = capture.querySelector("form");
  const split = $("#split-page");
  const links = $("#backlinks");
  const suggestions = $("#link-suggestions");
  let workspace, active, secondary, secondId, secondContent;

  function read(entry) {
    if (entry.contentJson?.type === "doc") {
      try {
        return createDocument(entry.contentJson, editor.schema, {}, { errorOnInvalidContent: true });
      } catch { /* Older notes can be loaded from their HTML copy. */ }
    }
    return createDocument(editorContentFromStored(entry.content), editor.schema);
  }
  function makeEditor(doc, options = {}) {
    return new Editor({ element: document.createElement("div"), extensions: createEditorExtensions(),
      content: doc.toJSON(), ...options });
  }
  const tasks = createTaskBoard(tools, read, makeEditor);

  function openCapture() {
    capture.querySelector("[role=alert]").textContent = "";
    capture.showModal();
    capture.querySelector("textarea").focus();
  }
  document.querySelectorAll("[data-capture]").forEach(el => { el.onclick = openCapture; });
  document.addEventListener("keydown", event => {
    if (!event.altKey || event.code !== "KeyN" || event.ctrlKey || event.metaKey || event.isComposing
        || $("dialog[open]") || !$("#workspace-loading").hidden || !$("#workspace-error").hidden) return;
    event.preventDefault();
    openCapture();
  });
  form.onsubmit = async event => {
    event.preventDefault();
    const body = form.querySelector("textarea").value.trim();
    if (!body) return;
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    const created = await controller.createDocument({
      title: form.querySelector("input").value.trim() || "Untitled",
      content: "<p>" + escapeHtml(body).replaceAll("\n", "<br>") + "</p>",
    }, false);
    submit.disabled = false;
    if (!created) {
      form.querySelector("[role=alert]").textContent = "Couldn’t save. Your idea is still here. Try again.";
      return;
    }
    form.reset();
    capture.close();
    showToast("Saved “" + name(created) + "” to your workspace.");
  };

  function pick(title, entries, action) {
    $("#picker-heading").textContent = title;
    notePicker(picker, entries, textFor, action);
  }
  function closeSplit() {
    if (!secondary) return;
    secondary.destroy();
    secondary = null;
    secondId = null;
    secondContent = null;
    split.hidden = true;
    split.querySelector("h2").textContent = "";
    $("#split-content").replaceChildren();
  }
  function openSplit(entry) {
    if (entry.id === getActiveId()) return;
    closeSplit();
    secondId = entry.id;
    secondContent = entry.content;
    split.hidden = false;
    secondary = makeEditor(read(entry), {
      element: $("#split-content"),
      editorProps: { attributes: { "aria-label": "Second document content" } },
      onUpdate: ({ editor, transaction }) => {
        if (transaction.getMeta("initializeBlockIds")) return;
        const target = getDocuments().find(doc => doc.id === secondId);
        if (!target) return;
        secondContent = editor.getHTML();
        controller.recordEdit(target, editor);
      },
    });
    secondary.view.dom.addEventListener("click", followLink, true);
    render();
    secondary.commands.focus();
  }
  $("#split-open").onclick = () => pick("Open alongside this note", others(), openSplit);
  $("#close-split").onclick = () => { void controller.saveDocument(secondId); closeSplit(); };
  for (const el of split.querySelectorAll("[data-command]")) {
    el.onclick = () => secondary.chain().focus()[el.dataset.command]().run();
  }

  function followLink(event) {
    const href = event.target.closest('a[href^="#note-"]')?.getAttribute("href");
    if (!href) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const id = href.slice(6);
    if (!getDocuments().some(entry => entry.id === id)) return showToast("This note is unavailable.");
    if (id !== getActiveId()) void controller.openDocument(id);
  }
  editor.view.dom.addEventListener("click", followLink, true);

  function insertLink(entry, range) {
    suggestions.hidden = true;
    editor.chain().focus().insertContentAt(range, {
      type: "text", text: name(entry), marks: [{ type: "link", attrs: { href: "#note-" + entry.id, target: "_self" } }],
    }).unsetMark("link").run();
  }
  $("#link-note").onclick = () => {
    const { from, to } = editor.state.selection;
    pick("Link to a note", others(), entry => insertLink(entry, { from, to }));
  };
  function suggest() {
    suggestions.hidden = true;
    const { $from, empty } = editor.state.selection;
    if (!empty || !editor.isFocused || editor.isActive("codeBlock") || editor.isActive("code")) return;
    const prefix = $from.parent.textBetween(0, $from.parentOffset, "\n", "\uFFFC");
    const match = prefix.match(/\[\[([^\[\]\n]{0,160})(\]{0,2})$/u);
    if (!match) return;
    const query = match[1].toLocaleLowerCase();
    const range = { from: $from.pos - match[0].length, to: $from.pos };
    const matches = others().filter(entry => name(entry).toLocaleLowerCase().includes(query));
    if (match[2] === "]]") {
      const exact = matches.filter(entry => name(entry).toLocaleLowerCase() === query);
      if (exact.length === 1) return insertLink(exact[0], range);
    }
    if (!matches.length) return;
    suggestions.replaceChildren(...matches.slice(0, 5).map(entry => button(name(entry), () => insertLink(entry, range))));
    suggestions.firstChild.classList.add("chosen");
    suggestions.hidden = false;
    const { left, top, bottom } = editor.view.coordsAtPos($from.pos);
    suggestions.style.left = Math.max(8, Math.min(left, innerWidth - suggestions.offsetWidth - 8)) + "px";
    suggestions.style.top = Math.max(6, bottom + suggestions.offsetHeight + 10 > innerHeight
      ? top - suggestions.offsetHeight - 6 : bottom + 6) + "px";
  }
  editor.on("update", () => queueMicrotask(suggest));
  editor.on("selectionUpdate", () => { suggestions.hidden = true; });
  editor.on("blur", () => { suggestions.hidden = true; });
  suggestions.onmousedown = event => event.preventDefault();
  editor.view.dom.addEventListener("keydown", event => {
    if (suggestions.hidden || event.isComposing || !["Enter","Escape","ArrowDown","ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const chosen = suggestions.querySelector(".chosen");
    if (event.key === "Enter") return chosen.click();
    if (event.key === "Escape") { suggestions.hidden = true; return; }
    const next = event.key === "ArrowDown" ? chosen.nextSibling || suggestions.firstChild : chosen.previousSibling || suggestions.lastChild;
    chosen.classList.remove("chosen");
    next.classList.add("chosen");
    next.scrollIntoView({ block: "nearest" });
  }, true);

  function render() {
    if (workspace !== getWorkspaceId()) {
      workspace = getWorkspaceId();
      closeSplit();
      tasks.reset();
      capture.close();
      form.reset();
      picker.close();
      picker.querySelector(".space-results").replaceChildren();
    }
    if (active !== getActiveId()) {
      active = getActiveId();
      suggestions.hidden = true;
      picker.close();
    }
    if (secondary) {
      const entry = getDocuments().find(doc => doc.id === secondId);
      if (!active || !entry || active === secondId || entry.content !== secondContent) closeSplit();
      else {
        split.querySelector("h2").textContent = name(entry);
        split.querySelector("small").textContent = entry.pendingSync ? "Pending sync" : "Saved";
      }
    }
    if (!active) return;
    const incoming = others().filter(entry => entry.content?.includes('href="#note-' + active + '"'));
    links.hidden = !incoming.length;
    links.textContent = "Backlinks · " + incoming.length;
    links.onclick = () => pick("Notes linking here", incoming, entry => controller.openDocument(entry.id));
  }
  return { render };
}
