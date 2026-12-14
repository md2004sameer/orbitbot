import { $, button, node, labelFor, pathFor, relativeTime, wireDialog } from "./workspace-helpers.js?v=60";

const prompts = {
  "Unfinished work": "List open tasks, deadlines, priorities and blockers by note. Exclude completed items.",
  "This week": "Summarize this week's progress and decisions. Distinguish dated events from undated details.",
  "Related notes": "Find connections and contradictions among these notes. Suggest which passages I should link together.",
  "Weekly report": "Write a weekly report covering progress, decisions, blockers and next steps. Flag anything whose timing is unclear.",
};

function monday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - (date.getDay() + 6) % 7);
  return date;
}

export function createWorkspaceAi({ getDocuments, getWorkspaceId, controller, request, textFor }) {
  const dialog = wireDialog($("#workspace-ai"));
  const form = dialog.querySelector("form");
  const fields = form.querySelector("fieldset");
  const submit = form.querySelector("[type=submit]");
  const stop = $("#stop-workspace-ai");
  const status = form.querySelector("[role=status]");
  const filter = $("#source-search");
  const question = $("#workspace-instruction");
  const answer = $("#workspace-answer");
  const chosen = new Set();
  const name = entry => labelFor(entry, textFor(entry));
  const recent = () => [...getDocuments()].sort((a, b) => b.updatedAt - a.updatedAt);
  let workspace, pending;

  function busy(value) {
    fields.disabled = value;
    stop.hidden = !value;
    submit.hidden = value;
    submit.disabled = !chosen.size || !question.value.trim();
  }
  function clearAnswer() {
    answer.hidden = true;
    $("#answer-body").textContent = "";
    $("#answer-sources").replaceChildren();
    status.textContent = "";
    submit.textContent = "Ask AI";
    busy(false);
  }
  function stopRequest() {
    if (!pending) return;
    pending.abort();
    pending = null;
    busy(false);
    status.textContent = "Stopped. Usage may still count.";
    submit.textContent = "Retry";
  }
  stop.onclick = stopRequest;
  dialog.addEventListener("close", stopRequest);

  function toggle(id) {
    if (chosen.has(id)) chosen.delete(id);
    else if (chosen.size < 4) chosen.add(id);
    clearAnswer();
    paint();
  }
  // Rank locally so even the suggested titles stay on device until selected.
  function recommend(first, entries) {
    const row = $("#suggested-sources");
    row.replaceChildren();
    if (!first || chosen.size >= 4) return;
    const terms = entry => new Set((name(entry) + " " + textFor(entry).slice(0, 900)).toLowerCase()
      .match(/[\p{L}\p{N}]{4,}/gu)?.filter(word => !["this","that","from","with","have","your","will","untitled"].includes(word)));
    const words = terms(first);
    const matches = entries.filter(entry => !chosen.has(entry.id)).map(entry => {
      let score = first.parentId && first.parentId === entry.parentId ? 3 : 0;
      if (entry.content?.includes("#note-" + first.id) || first.content?.includes("#note-" + entry.id)) score += 8;
      for (const word of terms(entry)) if (words.has(word)) score++;
      return { entry, score };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 2);
    if (!matches.length) return;
    row.append(node("small", "Possibly related"));
    for (const { entry } of matches) row.append(button("＋ " + name(entry), () => toggle(entry.id)));
  }
  function paint() {
    const entries = recent();
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    const library = $("#ai-library");
    const query = filter.value.trim().toLocaleLowerCase();
    const rows = [];
    for (const entry of entries) {
      const title = name(entry);
      if (query && !title.toLocaleLowerCase().includes(query) && !textFor(entry).toLocaleLowerCase().includes(query)) continue;
      const row = node("label");
      const box = node("input");
      box.type = "checkbox";
      box.checked = chosen.has(entry.id);
      box.disabled = !box.checked && chosen.size >= 4;
      box.setAttribute("aria-label", title);
      box.onchange = () => {
        toggle(entry.id);
        library.querySelectorAll("input")[rows.indexOf(row)]?.focus({ preventScroll: true });
      };
      row.append(box, node("span", title), node("small", [pathFor(entry, byId), relativeTime(entry.updatedAt)].filter(Boolean).join(" · ")));
      rows.push(row);
    }
    library.replaceChildren(...rows);
    if (!rows.length) library.append(node("p", entries.length ? "No matching notes." : "Create a note to use Workspace AI."));
    const selected = [...chosen].map(id => byId.get(id)).filter(Boolean);
    $("#chosen-sources").replaceChildren(node("small", selected.length + " / 4 selected"),
      ...selected.map((entry, i) => button((i ? "" : "Main · ") + name(entry) + " ×", () => toggle(entry.id))));
    recommend(selected[0], entries);
  }

  filter.oninput = paint;
  filter.onkeydown = event => { if (event.key === "Enter") event.preventDefault(); };
  question.oninput = clearAnswer;
  for (const [title, prompt] of Object.entries(prompts)) {
    $("#workspace-prompts").append(button(title, () => {
      question.value = prompt;
      clearAnswer();
      question.focus();
    }));
  }
  $("#clear-sources").onclick = () => { chosen.clear(); clearAnswer(); paint(); };
  $("#select-week").onclick = () => {
    const week = recent().filter(entry => entry.updatedAt >= monday().getTime());
    chosen.clear();
    week.slice(0, 4).forEach(entry => chosen.add(entry.id));
    filter.value = "";
    clearAnswer();
    paint();
    status.textContent = week.length > 4 ? "Selected the latest 4 of " + week.length + " notes edited since Monday."
      : week.length ? "Selected notes edited since Monday." : "No notes edited since Monday.";
  };
  $("#ask-workspace").onclick = () => {
    form.reset();
    chosen.clear();
    clearAnswer();
    paint();
    dialog.showModal();
    filter.focus();
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (pending || !question.value.trim() || !chosen.size) return;
    const run = new AbortController();
    pending = run;
    clearAnswer();
    busy(true);
    status.textContent = "Checking sources…";
    try {
      const sources = [...chosen].map(id => getDocuments().find(entry => entry.id === id));
      if (sources.some(entry => !entry)) throw Error("A note is no longer available. Reopen Workspace AI.");
      if (sources.some(entry => entry.pendingSync) && !(await controller.syncPendingChanges())) {
        throw Error("Sync your changes before asking about these notes.");
      }
      if (run.signal.aborted || !dialog.open) return;
      const [primary, ...others] = sources;
      const date = day => day.toLocaleDateString("en-CA", { year:"numeric", month:"long", day:"numeric" });
      const instruction = "Use only the selected notes. Attribute claims to note titles and flag missing context. "
        + "An edit date does not prove an event happened that day. Today is " + date(new Date())
        + " and the week started " + date(monday()) + ".\n" + question.value.trim();
      status.textContent = "Reading " + sources.length + (sources.length === 1 ? " note…" : " notes…");
      const result = await request("/api/documents/" + encodeURIComponent(primary.id) + "/ai", {
        method: "POST", signal: run.signal, timeoutMs: 130000,
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          instruction, scope: "document", intent: "reply", revision: primary.revision,
          workspaceReferences: Object.fromEntries(others.map(entry => [entry.id, entry.revision])),
          includeConversation: false,
        }),
      });
      if (run.signal.aborted || !dialog.open) return;
      if (!result.answer?.trim()) throw Error("No answer returned. Try a more specific question.");
      $("#answer-body").textContent = result.answer;
      $("#answer-sources").replaceChildren(...sources.map(entry => button(name(entry), () => {
        dialog.close();
        void controller.openDocument(entry.id);
      })));
      status.textContent = [result.limitedContext ? "Main note excerpted" : "", others.length ? "Additional notes excerpted" : "",
        result.usage?.remainingRequests != null ? result.usage.remainingRequests + " requests left today" : "",
      ].filter(Boolean).join(" · ");
      answer.hidden = false;
      answer.scrollIntoView({ block: "start" });
    } catch (error) {
      if (run.signal.aborted) return;
      status.textContent = error.status === 409 ? "A source changed. Reload the workspace to review the latest version." : error.message || "Couldn’t get an answer.";
      submit.textContent = "Retry";
    } finally {
      if (pending === run) { pending = null; busy(false); }
    }
  };
  $("#copy-workspace-answer").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("#answer-body").textContent);
      status.textContent = "Answer copied.";
    } catch { status.textContent = "Select the answer text to copy it."; }
  };

  function render() {
    if (workspace === getWorkspaceId()) return;
    workspace = getWorkspaceId();
    stopRequest();
    dialog.close();
    form.reset();
    chosen.clear();
    clearAnswer();
    for (const id of ["ai-library", "chosen-sources", "suggested-sources"]) $("#" + id).replaceChildren();
  }
  return { render };
}
