import { $, node, button, labelFor, pathFor, wireDialog } from "./workspace-helpers.js?v=60";

const templates = {
  Blank: "<p></p>",
  Meeting: "<h2>Agenda</h2><p></p><h2>Decisions</h2><p></p><h2>Next steps</h2>" +
    '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Send meeting notes</p></li></ul>',
  Checklist: '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Choose the first step</p></li></ul>',
  Journal: "<h2>What happened today?</h2><p></p><h2>What did I learn?</h2><p></p><h2>Tomorrow</h2><p></p>",
  "Project brief": "<h2>Purpose</h2><p></p><h2>Scope</h2><p></p><h2>Milestones</h2><p></p><h2>Open questions</h2><p></p>",
};

export function createOrganization({ getDocuments, getActiveId, getWorkspaceId, controller, textFor }) {
  const dialog = wireDialog($("#space-create"));
  const strip = $(".page-strip");
  const title = $("#creation-name");
  const parent = $("#creation-parent");
  const choices = $("#template-options");
  const preview = $("#template-preview");
  let tabs = [];
  let workspace;
  let signature;
  let kind, selected;
  const name = entry => labelFor(entry, textFor(entry));

  function choose(template) {
    selected = template;
    for (const el of choices.children) el.setAttribute("aria-pressed", String(el.textContent === template));
    // Only predefined, application-owned fragments are used for this preview.
    preview.innerHTML = templates[template];
    preview.hidden = template === "Blank";
    title.value = template === "Blank" ? "" : template === "Journal" ? new Date().toLocaleDateString() : template;
  }
  for (const template of Object.keys(templates)) choices.append(button(template, () => choose(template)));

  function create(type, parentId = "") {
    kind = type;
    $("#creation-heading").textContent = { project: "New project", folder: "New folder", note: "New from template" }[type];
    choices.hidden = type !== "note";
    choose("Blank");
    parent.parentElement.hidden = type === "project";
    const items = getDocuments();
    const byId = new Map(items.map(entry => [entry.id, entry]));
    parent.replaceChildren(new Option("Workspace", ""));
    for (const entry of items) {
      const path = [pathFor(entry, byId), name(entry)].filter(Boolean).join(" / ");
      parent.append(new Option(path, entry.id));
    }
    parent.value = parentId;
    dialog.querySelector("[role=alert]").textContent = "";
    dialog.showModal();
    title.focus();
  }

  dialog.querySelector("form").onsubmit = async event => {
    event.preventDefault();
    if (!title.value.trim()) return title.focus();
    const submit = dialog.querySelector("[type=submit]");
    submit.disabled = true;
    const created = await controller.createDocument({
      title: title.value.trim(), content: templates[selected], kind, parentId: parent.value || null,
    });
    submit.disabled = false;
    if (created) dialog.close();
    else dialog.querySelector("[role=alert]").textContent = "Unable to create this page. Check your connection and try again.";
  };
  $("#new-project").onclick = () => create("project");
  $("#new-folder").onclick = () => create("folder");
  $("#new-template").onclick = () => create("note");

  async function closeTab(id) {
    const next = tabs.filter(tab => tab !== id);
    if (id === getActiveId()) {
      const target = next[Math.max(0, tabs.indexOf(id) - 1)];
      if (!(await (target ? controller.openDocument(target) : controller.showHome()))) return;
    }
    tabs = next;
    render();
  }

  function render() {
    // Preferences can trigger a render before the library has loaded.
    if (!getWorkspaceId() || !$("#workspace-loading").hidden) return;
    const key = "orbitbot:tabs:" + getWorkspaceId();
    const documents = getDocuments();
    const byId = new Map(documents.map(entry => [entry.id, entry]));
    const active = byId.get(getActiveId());
    if (workspace !== key) {
      workspace = key;
      signature = null;
      tabs = [];
      dialog.close();
      try {
        const stored = JSON.parse(sessionStorage.getItem(key));
        if (Array.isArray(stored)) tabs = [...new Set(stored)];
      } catch {}
    }
    tabs = tabs.filter(id => byId.has(id));
    if (active && !tabs.includes(active.id)) tabs.push(active.id);
    const next = JSON.stringify([active?.id, tabs, documents.map(entry => [entry.id, entry.parentId, entry.title, entry.kind])]);
    if (next === signature) return;
    signature = next;
    try { sessionStorage.setItem(key, JSON.stringify(tabs)); } catch {}
    const groups = documents.filter(entry => ["project", "folder"].includes(entry.kind));
    $("#project-panel").hidden = !groups.length;
    $("#project-panel .space-row").replaceChildren(...groups.map(group => {
      const count = documents.filter(child => child.parentId === group.id).length;
      return button((group.kind === "project" ? "◈ " : "▱ ") + name(group) + " · " + count, () => controller.openDocument(group.id));
    }));
    strip.replaceChildren();
    const tools = $("#page-tools");
    const children = $("#page-children");
    tools.replaceChildren();
    children.replaceChildren();
    children.hidden = true;
    if (!active) return;
    for (const id of tabs) {
      const label = name(byId.get(id));
      const item = node("div");
      const link = button(label, () => { if (id !== getActiveId()) void controller.openDocument(id); });
      link.title = label;
      if (id === active.id) link.setAttribute("aria-current", "page");
      const close = button("×", () => closeTab(id));
      close.setAttribute("aria-label", "Close tab " + label);
      item.append(link, close);
      strip.append(item);
    }
    const add = button("＋", () => create("note", active.kind === "note" ? active.parentId || "" : active.id));
    add.setAttribute("aria-label", "Open a new page");
    strip.append(add);
    requestAnimationFrame(() => {
      const item = strip.querySelector("[aria-current]")?.parentElement;
      if (item) strip.scrollLeft += item.getBoundingClientRect().left - strip.getBoundingClientRect().left - 70;
    });
    const nested = documents.filter(entry => entry.parentId === active.id);
    if (groups.includes(active) || nested.length) {
      tools.append(button("＋ Child note", () => create("note", active.id)), button("＋ Subfolder", () => create("folder", active.id)));
      children.hidden = false;
      const row = node("div", null, "space-row");
      for (const child of nested) row.append(button(name(child), () => controller.openDocument(child.id)));
      children.append(node("h2", nested.length ? "Inside this " + (active.kind === "project" ? "project" : "page") : "No child pages yet"), row);
    }
  }
  return { render };
}
