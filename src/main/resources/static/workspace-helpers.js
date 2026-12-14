export const $ = selector => document.querySelector(selector);

export function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function button(text, onClick, className) {
  const el = node("button", text, className);
  el.type = "button";
  el.addEventListener("click", onClick);
  return el;
}

export function pathFor(entry, byId) {
  const seen = new Set([entry.id]);
  const parents = [];
  for (let parent = byId.get(entry.parentId); parent && !seen.has(parent.id); parent = byId.get(parent.parentId)) {
    parents.unshift(parent.title || "Untitled");
    seen.add(parent.id);
  }
  return parents.join(" / ");
}

export function labelFor(entry, text = "") {
  const title = entry.title?.trim();
  return !title || title === "Untitled" ? text.trim().split("\n")[0].slice(0, 80) || "Untitled" : title;
}

export function relativeTime(value) {
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60000));
  if (!minutes) return "Just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + " hr ago";
  if (minutes < 2880) return "Yesterday";
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function wireDialog(dialog) {
  dialog.querySelector("[data-dismiss]").onclick = () => dialog.close();
  return dialog;
}

export function notePicker(dialog, entries, textFor, open, include = () => true) {
  const input = dialog.querySelector("input");
  const list = dialog.querySelector(".space-results");
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  let index;
  function paint() {
    const query = input.value.trim().toLocaleLowerCase();
    const hits = entries.filter(include).map(entry => {
      const body = textFor(entry);
      const title = labelFor(entry, body);
      const offset = body.toLocaleLowerCase().indexOf(query);
      const rank = title.toLocaleLowerCase().includes(query) ? 0 : offset >= 0 ? 1 : 2;
      return { entry, body, title, offset, rank };
    }).filter(hit => hit.rank < 2).sort((a, b) => a.rank - b.rank || b.entry.updatedAt - a.entry.updatedAt);
    list.replaceChildren();
    index = 0;
    for (const { entry, body, title, offset } of hits) {
      const row = button(null, () => { dialog.close(); open(entry); });
      const start = Math.max(0, offset - 46);
      const preview = node("span", (start ? "…" : "") + body.slice(start, offset > 0 ? offset : start));
      if (offset >= 0 && query) preview.append(node("mark", body.slice(offset, offset + query.length)));
      preview.append(body.slice(Math.max(0, offset) + (offset >= 0 ? query.length : 0), start + 145));
      row.append(node("strong", title), preview, node("small", pathFor(entry, byId) || "Workspace"));
      list.append(row);
    }
    if (!hits.length) list.append(node("p", "No matching documents."));
    else list.firstChild.classList.add("chosen");
  }
  input.value = "";
  input.oninput = paint;
  input.onkeydown = event => {
    const rows = list.querySelectorAll("button");
    if (event.isComposing || !rows.length) return;
    if (event.key === "Enter") rows[index].click();
    if (!["ArrowUp","ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    rows[index].classList.remove("chosen");
    index = (index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    rows[index].classList.add("chosen");
    rows[index].scrollIntoView({ block: "nearest" });
  };
  paint();
  dialog.showModal();
  input.focus();
  dialog.addEventListener("close", () => {
    input.value = "";
    input.oninput = input.onkeydown = null;
    list.replaceChildren();
  }, { once: true });
}
