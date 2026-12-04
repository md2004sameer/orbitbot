import { AllSelection, closeHistory, TextSelection } from "./vendor/editor.js?v=34";
import { createAiInlineReview } from "./ai-inline-review.js?v=34";

const selectionInstructions = {
  improve: "Improve the clarity and flow of the selected text while preserving its meaning and tone.",
  shorten: "Shorten the selected text while preserving its main points.",
};

function rangeText(doc, { from, to }) {
  return doc.textBetween(from, to, "\n", (node) => node.type.name === "hardBreak" ? "\n" : "\ufffc");
}

function isTextRange(doc, { from, to }) {
  const start = doc.resolve(from);
  return start.parent.isTextblock && start.sameParent(doc.resolve(to));
}

function overlaps(first, second) {
  return first.from === second.from || (first.from < second.to && second.from < first.to);
}

function markdownInline(schema, value) {
  const content = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*]+\*|_[^_]+_|!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/gu;
  let cursor = 0;
  let match;
  while ((match = pattern.exec(value)) !== null) {
    if (match.index > cursor) content.push(schema.text(value.slice(cursor, match.index)));
    const token = match[0];
    if (token.startsWith("![") && match[3]) {
      content.push(schema.node("image", { src: match[3], alt: match[2], title: null }));
    } else if (match[4]) {
      content.push(schema.text(match[4], [schema.marks.link.create({
        href: match[5],
        target: "_blank",
        rel: "noopener noreferrer nofollow",
        class: null,
      })]));
    } else if (token.startsWith("**") || token.startsWith("__")) {
      content.push(schema.text(token.slice(2, -2), [schema.marks.bold.create()]));
    } else if (token.startsWith("`")) {
      content.push(schema.text(token.slice(1, -1), [schema.marks.code.create()]));
    } else {
      content.push(schema.text(token.slice(1, -1), [schema.marks.italic.create()]));
    }
    cursor = pattern.lastIndex;
  }
  if (cursor < value.length) content.push(schema.text(value.slice(cursor)));
  return content.filter((node) => node.isText ? node.text.length > 0 : node.type.name === "image");
}

function markdownNodeAttributes(node) {
  const attributes = {};
  if (node.type === "heading" && Number.isInteger(node.attrs?.level)) {
    attributes.level = node.attrs.level;
  } else if (node.type === "taskItem" && typeof node.attrs?.checked === "boolean") {
    attributes.checked = node.attrs.checked;
  } else if (node.type === "orderedList" && Number.isInteger(node.attrs?.start)) {
    attributes.start = node.attrs.start;
  } else if (node.type === "codeBlock" && typeof node.attrs?.language === "string") {
    attributes.language = node.attrs.language.slice(0, 40);
  } else if (node.type === "details" && typeof node.attrs?.open === "boolean") {
    attributes.open = node.attrs.open;
  } else if (node.type === "image" && typeof node.attrs?.alt === "string") {
    attributes.alt = node.attrs.alt.slice(0, 60);
  }
  return attributes;
}

function summarizeStructure(node, budget) {
  if (budget.remaining <= 0) return null;
  budget.remaining -= 1;
  if (node.type === "text") {
    const marks = [...new Set((node.marks || []).map((mark) => mark.type))];
    const text = node.text.slice(0, 90);
    return {
      type: "text",
      text,
      ...(marks.length ? { marks } : {}),
      ...(node.text.length > text.length ? { truncated: true } : {}),
    };
  }

  const summary = { type: node.type };
  const attrs = markdownNodeAttributes(node);
  if (Object.keys(attrs).length) summary.attrs = attrs;
  if (node.content?.length) {
    summary.content = [];
    for (const child of node.content) {
      const childSummary = summarizeStructure(child, budget);
      if (childSummary) summary.content.push(childSummary);
      if (budget.remaining <= 0) {
        summary.truncated = true;
        break;
      }
    }
  }
  return summary;
}

function editorStructure(doc, range) {
  const budget = { remaining: 100 };
  const document = summarizeStructure(doc.toJSON(), budget);
  const selectionPath = (position) => {
    const $position = doc.resolve(position);
    return Array.from({ length: $position.depth + 1 }, (_, depth) => {
      const node = $position.node(depth);
      return { type: node.type.name, attrs: markdownNodeAttributes(node.toJSON()) };
    });
  };
  const structure = {
    document,
    selection: range ? {
      from: selectionPath(range.from),
      to: selectionPath(range.to),
    } : null,
  };
  return JSON.stringify(structure);
}

function parseMarkdown(schema, markdown) {
  const value = markdown.replace(/\r\n?/gu, "\n").trim();
  const hasBlocks = /^(#{1,3}\s|[-*]\s+\[[ xX]\]\s|[-*+]\s+|>\s|\d+[.)]\s+|```|<details|\|.+\|)/mu.test(value);

  const blocks = [];
  const lines = value.split("\n");
  let index = 0;
  const paragraph = () => {
    const paragraphLines = [];
    while (index < lines.length && lines[index].trim()
      && !/^(#{1,3}\s|[-*]\s+\[[ xX]\]\s|[-*+]\s+|\d+[.)]\s+|>\s|```|\|.+\|)/u.test(lines[index])) {
      paragraphLines.push(lines[index].trim());
      index += 1;
    }
    if (paragraphLines.length) blocks.push(schema.node("paragraph", null, markdownInline(schema, paragraphLines.join(" "))));
  };

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }

    let heading = /^(#{1,3})\s+(.+)$/u.exec(line);
    if (heading) {
      blocks.push(schema.node("heading", { level: heading[1].length }, markdownInline(schema, heading[2])));
      index += 1;
      continue;
    }

    if (line.startsWith("```")) {
      const language = line.slice(3).trim() || null;
      index += 1;
      const code = [];
      while (index < lines.length && !lines[index].startsWith("```")) code.push(lines[index++]);
      if (index < lines.length) index += 1;
      blocks.push(schema.node("codeBlock", { language }, code.length ? [schema.text(code.join("\n"))] : null));
      continue;
    }

    const task = /^[-*]\s+\[([ xX])\]\s+(.+)$/u.exec(line);
    if (task) {
      const items = [];
      while (index < lines.length) {
        const item = /^[-*]\s+\[([ xX])\]\s+(.+)$/u.exec(lines[index]);
        if (!item) break;
        items.push(schema.node("taskItem", { checked: item[1].toLowerCase() === "x" },
          [schema.node("paragraph", null, markdownInline(schema, item[2]))]));
        index += 1;
      }
      blocks.push(schema.node("taskList", null, items));
      continue;
    }

    const unordered = /^[-*+]\s+(.+)$/u.exec(line);
    if (unordered) {
      const items = [];
      while (index < lines.length) {
        const item = /^[-*+]\s+(.+)$/u.exec(lines[index]);
        if (!item) break;
        items.push(schema.node("listItem", null,
          [schema.node("paragraph", null, markdownInline(schema, item[1]))]));
        index += 1;
      }
      blocks.push(schema.node("bulletList", null, items));
      continue;
    }

    const ordered = /^\d+[.)]\s+(.+)$/u.exec(line);
    if (ordered) {
      const items = [];
      let start = 1;
      if (/^(\d+)/u.test(line)) start = Number.parseInt(line.match(/^(\d+)/u)[1], 10);
      while (index < lines.length) {
        const item = /^\d+[.)]\s+(.+)$/u.exec(lines[index]);
        if (!item) break;
        items.push(schema.node("listItem", null,
          [schema.node("paragraph", null, markdownInline(schema, item[1]))]));
        index += 1;
      }
      blocks.push(schema.node("orderedList", { start, type: null, tight: true }, items));
      continue;
    }

    if (line.startsWith("> ")) {
      const quote = [];
      while (index < lines.length && /^>\s?/u.test(lines[index])) {
        quote.push(lines[index].replace(/^>\s?/u, ""));
        index += 1;
      }
      if (/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/iu.test(quote[0] || "")) {
        const label = quote.shift().replace(/^\[!|\]$/gu, "");
        blocks.push(schema.node("callout", null,
          [schema.node("paragraph", null, markdownInline(schema, `${label}: ${quote.join(" ")}`.trim()))]));
      } else {
        blocks.push(schema.node("blockquote", null,
          [schema.node("paragraph", null, markdownInline(schema, quote.join(" ")))]));
      }
      continue;
    }

    if (/^\|.+\|$/u.test(line)) {
      const rows = [];
      while (index < lines.length && /^\|.+\|$/u.test(lines[index])) {
        const divider = /^\|[\s:-]+\|(?:[\s:-]+\|)*$/u.test(lines[index]);
        if (!divider) {
          const cells = lines[index].split("|").slice(1, -1).map((cell) => cell.trim());
          const header = rows.length === 0;
          rows.push(schema.node("tableRow", null, cells.map((cell) =>
            schema.node(header ? "tableHeader" : "tableCell", null,
              [schema.node("paragraph", null, markdownInline(schema, cell))]))));
        }
        index += 1;
      }
      if (rows.length) blocks.push(schema.node("table", null, rows));
      continue;
    }

    paragraph();
  }

  const nodes = blocks.map((node) => schema.nodeFromJSON(node.toJSON()));
  schema.topNodeType.create(null, nodes).check();
  return { nodes, hasBlocks };
}

function markdownTextContent(node) {
  let content = document.createTextNode(node.text);
  for (const mark of node.marks) {
    let wrapper;
    if (mark.type.name === "bold") wrapper = document.createElement("strong");
    else if (mark.type.name === "italic") wrapper = document.createElement("em");
    else if (mark.type.name === "code") wrapper = document.createElement("code");
    else if (mark.type.name === "link") {
      wrapper = document.createElement("a");
      wrapper.href = mark.attrs.href;
      wrapper.target = "_blank";
      wrapper.rel = "noopener noreferrer nofollow";
    }
    if (wrapper) {
      wrapper.append(content);
      content = wrapper;
    }
  }
  return content;
}

function renderMarkdownNode(parent, node) {
  const name = node.type.name;
  if (name === "text") {
    parent.append(markdownTextContent(node));
    return;
  }
  if (name === "image") {
    const image = document.createElement("img");
    image.src = node.attrs.src;
    image.alt = node.attrs.alt || "";
    if (node.attrs.title) image.title = node.attrs.title;
    parent.append(image);
    return;
  }

  const tags = {
    paragraph: "p",
    heading: `h${node.attrs.level}`,
    codeBlock: "pre",
    table: "table",
    tableRow: "tr",
    tableHeader: "th",
    tableCell: "td",
    taskList: "ul",
    taskItem: "li",
    bulletList: "ul",
    orderedList: "ol",
    listItem: "li",
    blockquote: "blockquote",
    callout: "blockquote",
  };
  const tag = tags[name];
  if (!tag) {
    node.forEach((child) => renderMarkdownNode(parent, child));
    return;
  }

  const element = document.createElement(tag);
  if (name === "codeBlock") {
    const code = document.createElement("code");
    code.textContent = node.textContent;
    element.append(code);
  } else if (name === "orderedList" && node.attrs.start > 1) {
    element.start = node.attrs.start;
  } else if (name === "taskList") {
    element.className = "ai-markdown-task-list";
  } else if (name === "callout") {
    element.className = "ai-markdown-callout";
  } else if (name === "taskItem") {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = node.attrs.checked;
    checkbox.disabled = true;
    element.append(checkbox, document.createTextNode(" "));
  }

  node.forEach((child) => renderMarkdownNode(element, child));
  parent.append(element);
}

function replaceText(transaction, { range: { from, to }, replacement }) {
  const parsed = parseMarkdown(transaction.doc.type.schema, replacement);
  if (parsed.hasBlocks && parsed.nodes.length) {
    const { nodes: structured } = parsed;
    const $from = transaction.doc.resolve(from);
    const $to = transaction.doc.resolve(to);
    if ($from.parent.isTextblock && $from.sameParent($to)) {
      const startOffset = $from.parentOffset;
      const endOffset = $to.parentOffset;
      const parent = $from.parent;
      const before = parent.copy(parent.content.cut(0, startOffset));
      const after = parent.copy(parent.content.cut(endOffset));
      const blockStart = $from.before($from.depth);
      const blockEnd = $to.after($to.depth);
      const blocks = [];
      if (before.content.size > 0) blocks.push(before);
      blocks.push(...structured);
      if (after.content.size > 0) blocks.push(after);
      if (blocks.length) transaction.replaceWith(blockStart, blockEnd, blocks);
      return;
    }
    transaction.replaceWith(from, to, structured);
    return;
  }
  const lines = replacement.split("\n");
  const start = transaction.doc.resolve(from);
  const { hardBreak } = transaction.doc.type.schema.nodes;
  if (lines.length === 1 || !start.parent.type.contentMatch.matchType(hardBreak)) {
    transaction.insertText(replacement, from, to);
    return;
  }
  const schema = transaction.doc.type.schema;
  const marks = from === to ? start.marks() : start.marksAcross(transaction.doc.resolve(to));
  const content = [];
  lines.forEach((line, index) => {
    if (index > 0) content.push(hardBreak.create());
    if (line) content.push(schema.text(line, marks));
  });
  transaction.replaceWith(from, to, content);
}

function countTaskItems(nodes) {
  let count = 0;
  for (const node of nodes) {
    node.descendants((child) => {
      if (child.type.name === "taskItem") count += 1;
    });
  }
  return count;
}

function renderMarkdownText(container, value, schema) {
  const { nodes } = parseMarkdown(schema, value);
  for (const node of nodes) renderMarkdownNode(container, node);
}

export function createAiAssistant({
  elements,
  editor,
  documentStorage,
  getActiveDocument,
  prepareAiRequest = async () => true,
  showToast,
}) {
  const panel = elements.aiAssistantPanel;
  const messages = elements.aiAssistantMessages;
  const proposals = elements.aiAssistantProposals;
  const input = elements.aiAssistantInput;
  const context = elements.aiAssistantContext;
  const button = elements.aiAssistantButton;
  const closeButton = elements.aiAssistantClose;
  const form = elements.aiAssistantForm;
  const submit = elements.aiAssistantSubmit;
  const status = elements.aiAssistantStatus;
  const checklistAction = panel.querySelector("#ai-checklist-action");
  const usageStatus = panel.querySelector("#ai-assistant-usage");
  const welcome = elements.aiAssistantWelcome;
  const messageHistory = new Map();
  const editStatus = document.querySelector("#ai-edit-status");
  const quickButtons = elements.toolbar.querySelectorAll("[data-ai-edit], [data-ai-tone]");
  const tone = elements.toolbar.querySelector("[data-ai-tone]");

  let scope = "document";
  let scopeText = "";
  let selectionRange = null;
  let scopeDocument = null;
  let contextDocumentId = activeDocumentId();
  let requestPending = false;
  let requestGeneration = 0;
  let nextChangeId = 0;
  let botCommandTimer = null;
  let usageGeneration = 0;
  let usageResetTimer;

  const review = createAiInlineReview(editor, {
    accept: (id) => acceptChanges([id], true),
    reject: (id) => rejectChanges([id], true),
    undo: undoEdit,
  });
  let panelChanges = review.current().changes;
  editor.on("transaction", () => {
    const changes = review.current().changes;
    if (panelChanges !== changes) paintProposals();
  });

  function updateReview(values) {
    editor.view.dispatch(review.update(editor.state.tr, values));
  }

  function setRequestPending(pending) {
    requestPending = pending;
    submit.disabled = pending;
    submit.textContent = pending ? "…" : "↑";
    for (const control of quickButtons) control.disabled = pending;
  }

  function getDocument() {
    return getActiveDocument() || null;
  }

  function activeDocumentId() {
    return getDocument()?.id || null;
  }

  function currentHistory() {
    const id = activeDocumentId();
    if (!id) return [];
    if (!messageHistory.has(id)) messageHistory.set(id, []);
    return messageHistory.get(id);
  }

  function renderHistory() {
    messages.replaceChildren();
    const history = currentHistory();
    welcome.hidden = history.length > 0;
    for (const entry of history) appendMessage(entry.role, entry.content, false);
    messages.scrollTop = messages.scrollHeight;
    paintProposals();
  }

  function setScope(nextScope, text = "", range = null) {
    scope = nextScope;
    scopeText = text;
    selectionRange = range;
    scopeDocument = editor.state.doc;
    context.textContent = scope === "selected"
      ? "Using selected text"
      : scope === "section"
        ? "Using the current paragraph"
        : scope === "cursor"
          ? "Writing at the cursor"
        : "Using this document";
    checklistAction.hidden = scope !== "selected" || !range || range.from >= range.to;
  }

  function open(nextScope = "document", text = "", range = null, instruction = "") {
    if (!activeDocumentId()) return;
    contextDocumentId = activeDocumentId();
    setScope(nextScope, text, range);
    renderHistory();
    panel.hidden = false;
    refreshUsage();
    button.setAttribute("aria-expanded", "true");
    if (instruction) input.value = instruction;
    window.requestAnimationFrame(() => input.focus());
  }

  function close() {
    panel.hidden = true;
    usageGeneration += 1;
    window.clearTimeout(usageResetTimer);
    usageStatus.textContent = "Loading AI usage…";
    button.setAttribute("aria-expanded", "false");
  }

  function renderUsage(usage) {
    window.clearTimeout(usageResetTimer);
    if (panel.hidden) return;
    usageStatus.textContent = `${usage.remainingRequests} of ${usage.dailyRequestLimit} daily AI requests remaining · Resets at 00:00 UTC`;
    const timeToReset = Date.parse(usage.resetsAt) - Date.now();
    if (timeToReset > 0) {
      usageResetTimer = window.setTimeout(refreshUsage, timeToReset + 250);
    }
  }

  async function refreshUsage() {
    const generation = ++usageGeneration;
    try {
      const usage = await documentStorage.request("/api/ai/usage");
      if (generation === usageGeneration) renderUsage(usage);
    } catch {
      if (generation === usageGeneration) usageStatus.textContent = "AI usage is temporarily unavailable.";
    }
  }

  function appendMessage(role, text, save = true) {
    const message = document.createElement("article");
    message.className = `ai-message ai-message-${role}`;
    message.setAttribute("aria-label", role === "user" ? "You" : "OrbitBot AI");
    if (role === "assistant") {
      const body = document.createElement("div");
      body.className = "ai-message-body";
      renderMarkdownText(body, text, editor.state.doc.type.schema);
      message.append(body);
    } else {
      const body = document.createElement("p");
      body.className = "ai-message-body";
      body.textContent = text;
      message.append(body);
    }
    messages.append(message);
    if (save) {
      const history = currentHistory();
      history.push({ role, content: text });
      if (history.length > 20) history.splice(0, history.length - 20);
    }
    messages.scrollTop = messages.scrollHeight;
    welcome.hidden = true;
  }

  function updateStatus(text, working = false) {
    status.textContent = text;
    panel.classList.toggle("is-working", working);
  }

  function exactRangeFor(change, requestScope, requestSelection) {
    const { doc } = editor.state;
    const { anchor } = change;
    if (requestScope === "cursor") {
      return !anchor && requestSelection && isTextRange(doc, requestSelection) ? requestSelection : null;
    }
    if (!anchor || anchor.includes("\ufffc")) return null;
    if (requestSelection && isTextRange(doc, requestSelection) && rangeText(doc, requestSelection) === anchor) {
      return requestSelection;
    }

    const matches = [];
    const { from, to } = requestSelection || { from: 0, to: doc.content.size };
    doc.nodesBetween(from, to, (node, position) => {
      if (!node.isTextblock) return;
      const blockStart = Math.max(from, position + 1);
      const blockEnd = Math.min(to, position + 1 + node.content.size);
      if (blockStart >= blockEnd) return false;
      const text = rangeText(doc, { from: blockStart, to: blockEnd });
      for (let index = text.indexOf(anchor); index !== -1; index = text.indexOf(anchor, index + 1)) {
        matches.push({ from: blockStart + index, to: blockStart + index + anchor.length });
      }
      return false;
    });
    return matches.length === 1 ? matches[0] : null;
  }

  function renderProposals(changes, requestScope, requestSelection) {
    const proposed = [];
    for (const change of changes) {
      const replacement = change.replacement.replace(/\r\n?/gu, "\n");
      if (change.anchor === replacement || replacement.includes("\ufffc")) continue;
      const parsed = parseMarkdown(editor.state.doc.type.schema, replacement);
      const range = exactRangeFor(change, requestScope, requestSelection);
      if (!range || proposed.some((entry) => overlaps(entry.range, range))) continue;
      const kind = parsed.hasBlocks || change.kind === "structure" ? "structure" : "content";
      proposed.push({ ...change, kind, replacement, range, id: ++nextChangeId });
    }
    if (proposed.length) {
      const remaining = review.current().changes.filter((entry) =>
        proposed.every((change) => !overlaps(entry.range, change.range)));
      updateReview({ changes: [...remaining, ...proposed], progress: null });
    }
    return proposed.length;
  }

  function paintProposals() {
    proposals.replaceChildren();
    const reviewable = panelChanges = review.current().changes;
    if (!reviewable.length) return;
    const heading = document.createElement("div");
    heading.className = "ai-review-heading";
    const headingCopy = document.createElement("div");
    const label = document.createElement("span");
    label.className = "ai-review-eyebrow";
    label.textContent = "PROPOSED EDIT";
    const title = document.createElement("strong");
    title.textContent = reviewable.length === 1 ? "Review this change" : `Review ${reviewable.length} changes`;
    headingCopy.append(label, title);
    const allActions = document.createElement("div");
    allActions.className = "ai-review-all";
    const acceptAll = document.createElement("button");
    acceptAll.type = "button";
    acceptAll.textContent = "Accept all";
    acceptAll.addEventListener("click", acceptAllChanges);
    const rejectAll = document.createElement("button");
    rejectAll.type = "button";
    rejectAll.textContent = "Reject all";
    rejectAll.addEventListener("click", () => rejectChanges(reviewable.map((change) => change.id)));
    allActions.append(acceptAll, rejectAll);
    heading.append(headingCopy, allActions);
    proposals.append(heading);

    for (const change of reviewable) {
      const card = document.createElement("article");
      card.className = "ai-review-card";
      const summary = document.createElement("p");
      summary.className = "ai-review-summary";
      summary.textContent = change.summary || "Suggested edit";
      const kind = document.createElement("span");
      kind.className = "ai-review-kind";
      kind.textContent = change.kind === "structure" ? "Structural formatting" : "Content edit";
      const removed = document.createElement("div");
      removed.className = "ai-review-removed";
      removed.textContent = change.anchor || "Add at selection";
      const inserted = document.createElement("div");
      inserted.className = "ai-review-inserted";
      inserted.textContent = change.replacement || "Remove this text";
      const controls = document.createElement("div");
      controls.className = "ai-review-controls";
      const accept = document.createElement("button");
      accept.type = "button";
      accept.textContent = "Accept";
      accept.addEventListener("click", () => acceptChanges([change.id]));
      const reject = document.createElement("button");
      reject.type = "button";
      reject.textContent = "Reject";
      reject.addEventListener("click", () => rejectChanges([change.id]));
      controls.append(accept, reject);
      card.append(kind, summary, removed, inserted, controls);
      proposals.append(card);
    }
    messages.scrollTop = messages.scrollHeight;
  }

  function rejectChanges(ids, inline = false) {
    if (contextDocumentId !== activeDocumentId()) return;
    updateReview({ resolved: new Set(ids) });
    editStatus.textContent = ids.length === 1 ? "Edit rejected." : "Edits rejected.";
    if (inline) editor.view.focus();
  }

  function acceptChanges(ids, inline = false) {
    if (contextDocumentId !== activeDocumentId()) return;
    const changes = review.current().changes.filter((change) => ids.includes(change.id))
      .sort((first, second) => second.range.from - first.range.from);
    if (!changes.length) return;

    const { state } = editor;
    if (changes.some((change) => rangeText(state.doc, change.range) !== change.anchor)) {
      updateReview({ resolved: new Set(ids) });
      showToast("The suggested text has changed. Select it and request a new edit.");
      return;
    }

    const transaction = closeHistory(state.tr);
    try {
      for (const change of changes) replaceText(transaction, change);
      transaction.doc.check();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      showToast("This structured edit doesn't fit the editor. No changes were applied.");
      return;
    }
    const taskCount = changes.reduce((total, change) =>
      total + countTaskItems(parseMarkdown(state.doc.type.schema, change.replacement).nodes), 0);
    const position = transaction.mapping.map(changes.at(-1).range.to, 1);
    if (inline) transaction.setSelection(TextSelection.near(transaction.doc.resolve(position))).scrollIntoView();
    editor.view.dispatch(review.update(transaction, {
      resolved: new Set(ids),
      undo: { position, id: ++nextChangeId },
    }));
    editor.view.dispatch(closeHistory(editor.state.tr));
    const feedback = taskCount
      ? `Converted ${taskCount} ${taskCount === 1 ? "item" : "items"} into a checklist.`
      : "Edit applied.";
    editStatus.textContent = `${feedback} Undo is available in the document.`;
    if (inline) editor.view.focus();
    else appendMessage("assistant", `${feedback} Use Undo in the document to revert it.`);
  }

  function convertSelectionToChecklist() {
    if (contextDocumentId !== activeDocumentId()) return;
    const range = selectionRange;
    const originalDoc = scopeDocument;
    const currentSelection = editor.state.selection;
    if (scope !== "selected" || !range || !originalDoc?.eq(editor.state.doc)
        || currentSelection.from !== range.from || currentSelection.to !== range.to) {
      showToast("Select the paragraphs you want to turn into a checklist.");
      return;
    }

    let itemCount = 0;
    let supported = true;
    originalDoc.nodesBetween(range.from, range.to, (node, position) => {
      if (!node.isTextblock) return;
      itemCount += 1;
      const $position = originalDoc.resolve(position + 1);
      const parent = $position.node($position.depth - 1);
      if (node.type.name !== "paragraph" || parent.type.name !== "doc") supported = false;
    });
    if (!supported || itemCount === 0) {
      showToast("Select one or more plain-text paragraphs to make a checklist.");
      return;
    }

    const changed = editor.chain().focus()
      .command(({ tr }) => {
        tr.setSelection(currentSelection);
        return true;
      })
      .toggleTaskList()
      .run();
    if (!changed) {
      showToast("Couldn't convert the selection into a checklist.");
      return;
    }

    const feedback = `Converted ${itemCount} ${itemCount === 1 ? "item" : "items"} into a checklist.`;
    editStatus.textContent = feedback;
    setScope("document");
    showToast(feedback);
  }

  function acceptAllChanges() {
    acceptChanges(review.current().changes.map((change) => change.id));
  }

  function undoEdit() {
    if (contextDocumentId !== activeDocumentId() || !review.current().undo) return;
    if (editor.commands.undo()) editStatus.textContent = "Edit undone.";
    editor.view.focus();
  }

  function captureSelection() {
    const { doc, selection } = editor.state;
    if (selection.empty || !(selection instanceof TextSelection || selection instanceof AllSelection)) return null;
    const range = { from: selection.from, to: selection.to };
    const text = rangeText(doc, range);
    if (!text.replace(/\ufffc/gu, "").trim()) return null;
    return { scope: "selected", text, range, doc };
  }

  async function submitInstruction(instruction, target, inline = false) {
    const activeDocument = getDocument();
    if (!activeDocument || !instruction.trim() || requestPending) return;
    const { scope: requestScope, text: requestText, range: requestSelection } = target;
    const requestDocumentId = activeDocument.id;
    const startingDoc = editor.state.doc;
    const reportError = (message) => {
      if (inline) {
        editStatus.textContent = "";
        showToast(message);
      } else {
        appendMessage("assistant", message);
        updateStatus("Something went wrong");
        panel.classList.add("has-error");
      }
    };
    if ((requestSelection && !startingDoc.eq(target.doc)) || requestText.length > 10000) {
      reportError(requestText.length > 10000
        ? "Select up to 10,000 characters for an AI edit."
        : "The text changed. Select it and request a new edit.");
      return;
    }
    const generation = ++requestGeneration;
    const conversation = inline ? [] : currentHistory().slice(-8).map(({ role, content }) =>
      ({ role, content: content.slice(0, 4000) }));
    if (inline) {
      const end = startingDoc.resolve(requestSelection.to);
      const cursor = TextSelection.between(end, end, -1);
      editor.view.dispatch(review.update(editor.state.tr.setSelection(cursor), { progress: cursor.from }));
      editor.view.focus();
      editStatus.textContent = "Preparing an edit.";
    } else {
      appendMessage("user", instruction);
      input.value = "";
    }
    setRequestPending(true);
    panel.classList.remove("has-error");
    updateStatus("Saving your writing…", true);
    try {
      const saved = await prepareAiRequest();
      if (generation !== requestGeneration || activeDocumentId() !== requestDocumentId) return;
      const currentDocument = getDocument();
      if (!saved || currentDocument.pendingSync) {
        throw new Error("Sync your latest writing before asking AI.");
      }
      if (!editor.state.doc.eq(startingDoc)) {
        throw new Error("The text changed. Select it and request a new edit.");
      }
      updateStatus("Thinking…", true);
      const data = await documentStorage.request(
        `/api/documents/${encodeURIComponent(requestDocumentId)}/ai`,
        {
          method: "POST",
          timeoutMs: 70000,
          headers: window.crypto.randomUUID ? { "Idempotency-Key": window.crypto.randomUUID() } : {},
          body: JSON.stringify({
            instruction,
            selectedText: ["document", "cursor"].includes(requestScope) ? null : requestText,
            structure: editorStructure(startingDoc, requestSelection),
            scope: requestScope,
            revision: currentDocument.revision,
            conversation,
          }),
        },
      );
      if (generation !== requestGeneration || activeDocumentId() !== requestDocumentId) return;
      if (data.usage) {
        usageGeneration += 1;
        renderUsage(data.usage);
      }
      if (!editor.state.doc.eq(startingDoc)) {
        throw new Error("The text changed. Select it and request a new edit.");
      }
      if (!inline) appendMessage("assistant", data.answer || "I couldn't generate a response.");
      const count = renderProposals(data.changes || [], requestScope, requestSelection);
      if (count) {
        editStatus.textContent = count === 1 ? "One edit ready for review." : `${count} edits ready for review.`;
      } else if (inline) {
        editStatus.textContent = "";
        showToast("No edit was suggested for this selection.");
      } else if (data.changes?.length) {
        appendMessage("assistant", "Please select the text you want to edit and ask again.");
      }
    } catch (error) {
      if (generation !== requestGeneration || activeDocumentId() !== requestDocumentId) return;
      if (!panel.hidden) refreshUsage();
      reportError(error.status === 409 && !error.code
        ? "The document changed. Select the text and request a new edit."
        : error.message || "I couldn't reach the assistant. Please try again.");
    } finally {
      if (generation === requestGeneration) {
        setRequestPending(false);
        if (review.current().progress !== null) updateReview({ progress: null });
        if (!panel.classList.contains("has-error")) updateStatus("Ready");
      }
    }
  }

  function submitFromInput() {
    void submitInstruction(input.value, { scope, text: scopeText, range: selectionRange, doc: scopeDocument });
  }

  function runSelectionEdit(instruction) {
    const target = captureSelection();
    if (!target) {
      showToast("Select the text you want to edit.");
      return;
    }
    void submitInstruction(instruction, target, true);
  }

  for (const button of elements.toolbar.querySelectorAll("[data-ai-edit]")) {
    button.addEventListener("click", () => runSelectionEdit(selectionInstructions[button.dataset.aiEdit]));
  }
  checklistAction.addEventListener("click", convertSelectionToChecklist);
  tone.addEventListener("change", () => {
    const value = tone.value;
    tone.value = "";
    if (value) runSelectionEdit(`Rewrite the selected text in a ${value} tone while preserving its meaning.`);
  });

  closeButton.addEventListener("click", close);
  button.addEventListener("click", () => panel.hidden ? open() : close());
  elements.aiAssistantPanel.querySelectorAll("[data-ai-action]").forEach((action) => {
    action.addEventListener("click", () => {
      if (action.dataset.aiScope === "cursor") {
        const { from } = editor.state.selection;
        if (!isTextRange(editor.state.doc, { from, to: from })) {
          showToast("Place the cursor inside a text block first.");
          return;
        }
        setScope("cursor", "", { from, to: from });
      }
      input.value = action.dataset.aiAction;
      input.focus();
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
    if (event.altKey && (event.code === "KeyA" || event.key.toLowerCase() === "a") && activeDocumentId()) {
      event.preventDefault();
      const selection = editor.isFocused && captureSelection();
      if (selection && panel.hidden) open(selection.scope, selection.text, selection.range);
      else panel.hidden ? open() : close();
    } else if (event.key === "Escape" && !panel.hidden) {
      close();
      event.preventDefault();
    }
  });

  editor.on("update", () => {
    if (!editor.isFocused || !editor.state.selection.empty || review.current().undo) {
      window.clearTimeout(botCommandTimer);
      return;
    }
    const selection = editor.state.selection;
    const parent = selection.$from.parent;
    if (!["paragraph", "heading"].includes(parent.type.name)) {
      window.clearTimeout(botCommandTimer);
      return;
    }
    const text = parent.textBetween(0, selection.$from.parentOffset, "\n", "\ufffc");
    const match = /(^|\s)@bot\s+([^\n]*)$/u.exec(text);
    window.clearTimeout(botCommandTimer);
    if (!match) return;

    botCommandTimer = window.setTimeout(() => {
      if (!editor.isFocused || !editor.state.selection.empty) return;
      const currentSelection = editor.state.selection;
      const currentText = currentSelection.$from.parent.textBetween(
        0, currentSelection.$from.parentOffset, "\n", "\ufffc",
      );
      const currentMatch = /(^|\s)@bot\s+([^\n]*)$/u.exec(currentText);
      if (!currentMatch) return;
      const commandRange = {
        from: currentSelection.$from.start() + currentMatch.index + currentMatch[1].length,
        to: currentSelection.from,
      };
      const paragraph = currentText.slice(0, currentMatch.index);
      const paragraphContext = paragraph.trim();
      const paragraphStart = currentSelection.$from.start();
      editor.chain().deleteRange(commandRange).run();
      if (paragraphContext) {
        open("section", paragraphContext, {
          from: paragraphStart + paragraph.length - paragraph.trimStart().length,
          to: paragraphStart + paragraph.trimEnd().length,
        }, currentMatch[2]);
      } else {
        const cursor = editor.state.selection.from;
        open("cursor", "", { from: cursor, to: cursor }, currentMatch[2]);
      }
    }, 350);
  });

  elements.toolbar?.querySelector("[data-ai-ask]")?.addEventListener("click", (event) => {
    event.preventDefault();
    const selection = captureSelection();
    if (selection) open(selection.scope, selection.text, selection.range);
    else open();
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitFromInput();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submitFromInput();
    }
  });

  function setDocumentContext(documentId, documentReplaced) {
    if (contextDocumentId === documentId && !documentReplaced) return;
    requestGeneration += 1;
    window.clearTimeout(botCommandTimer);
    contextDocumentId = documentId;
    if (!panel.hidden && documentId) refreshUsage();
    if (!documentReplaced) updateReview({ changes: [], progress: null, undo: null });
    setRequestPending(false);
    editStatus.textContent = "";
    panel.classList.remove("is-working", "has-error");
    input.value = "";
    setScope("document");
    renderHistory();
    panel.classList.remove("has-error");
    updateStatus("Ready");
    if (!documentId) close();
  }

  return { open, close, setDocumentContext };
}
