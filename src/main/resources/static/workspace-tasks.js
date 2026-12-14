import { $, node, button, labelFor, wireDialog } from "./workspace-helpers.js?v=60";

function dayKey() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

export function createTaskBoard({ getDocuments, getEditor, controller, textFor }, read, makeEditor) {
  const dialog = wireDialog($("#task-board"));
  const list = $("#task-list");
  const filters = $("#task-board .space-row");
  const status = $("#task-board [role=status]");
  let filter = "Open";

  function collect() {
    const tasks = [];
    for (const entry of getDocuments()) {
      if (!entry.content?.includes("taskItem") && !entry.contentJson) continue;
      const doc = read(entry);
      doc.descendants((item, pos) => {
        if (item.type.name !== "taskItem") return;
        const title = item.firstChild?.textContent || "Unnamed task";
        tasks.push({ entry, pos, title, ...item.attrs, doc, source: entry.content });
      });
    }
    const priorities = ["High", "Medium", "Low", null];
    return tasks.sort((a,b) => (a.dueDate || "z").localeCompare(b.dueDate || "z")
      || priorities.indexOf(a.priority) - priorities.indexOf(b.priority));
  }

  function current(task) {
    if (getDocuments().includes(task.entry) && task.source === task.entry.content) return true;
    render();
    status.textContent = "The source changed. Check the refreshed list and try again.";
    return false;
  }

  function change(task, patch) {
    if (!current(task)) return;
    const editor = makeEditor(task.doc);
    try {
      const item = editor.state.doc.nodeAt(task.pos);
      if (item?.type.name !== "taskItem") return;
      editor.view.dispatch(editor.state.tr.setNodeMarkup(task.pos, undefined, { ...item.attrs, ...patch }));
      controller.recordEdit(task.entry, editor);
      void controller.saveDocument(task.entry.id);
    } finally {
      editor.destroy();
    }
    render();
  }

  async function jump(task) {
    if (!current(task)) return;
    dialog.close();
    if (await controller.openDocument(task.entry.id)) {
      getEditor().chain().setTextSelection(task.pos + 2).focus().scrollIntoView().run();
    }
  }

  function rowFor(task, today) {
    const row = node("div", null, "task-row");
    const check = node("input");
    check.type = "checkbox";
    check.checked = task.checked;
    check.setAttribute("aria-label", (task.checked ? "Reopen " : "Complete ") + task.title);
    check.onchange = () => change(task, { checked: check.checked });
    const source = button(null, () => jump(task));
    source.append(node("strong", task.title), node("small", labelFor(task.entry, textFor(task.entry))));
    const date = node("input");
    date.type = "date";
    date.setAttribute("aria-label", "Due date for " + task.title);
    date.value = task.dueDate || "";
    date.onchange = () => change(task, { dueDate: date.value || null });
    if (!task.checked && task.dueDate && task.dueDate < today) row.classList.add("overdue");
    const priority = node("select");
    priority.setAttribute("aria-label", "Priority for " + task.title);
    priority.append(new Option("No priority", ""));
    for (const level of ["High", "Medium", "Low"]) priority.append(new Option(level, level));
    priority.value = task.priority || "";
    priority.onchange = () => change(task, { priority: priority.value || null });
    row.append(check, source, date, priority);
    return row;
  }

  function render() {
    const today = dayKey();
    const all = collect();
    const tasks = all.filter(task => {
      if (task.checked) return filter === "Done";
      if (filter === "Today") return task.dueDate === today;
      if (filter === "Overdue") return task.dueDate && task.dueDate < today;
      if (filter === "Upcoming") return task.dueDate > today;
      return filter === "Open";
    });
    for (const el of filters.children) el.setAttribute("aria-pressed", String(el.textContent === filter));
    status.textContent = all.length ? tasks.length + " of " + all.length + " tasks · Select a task to open its note."
      : "Add a checklist to a note to see its tasks here.";
    list.replaceChildren(...tasks.map(task => rowFor(task, today)));
  }
  for (const label of ["Open", "Today", "Overdue", "Upcoming", "Done"]) {
    filters.append(button(label, () => { filter = label; render(); }));
  }
  $("#my-tasks").onclick = () => { filter = "Open"; render(); dialog.showModal(); };
  return { reset() { dialog.close(); list.replaceChildren(); } };
}
