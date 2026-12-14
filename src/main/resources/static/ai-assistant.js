import { action, createComposer, suggestPrompt } from "./ai-composer.js?v=1";
import { createComments } from "./ai-comments.js?v=1";
import { createCompletion } from "./ai-completion.js?v=1";
import { showDifference, wordDiff } from "./ai-word-diff.js?v=1";
import { AllSelection, closeHistory, TextSelection } from "./vendor/editor.js?v=34";
import { createAiInlineReview, mapAiRange } from "./ai-inline-review.js?v=37";
import { aiOperationRegistry, editorCommands } from "./editor-commands.js?v=32";
import { aiOperationTargetChanged, applyAiOperations, createAiImage, normalizeAiOperation, previewAiOperations } from "./ai-editor-operations.js?v=6";
import { createAiChatHistory } from "./ai-chat-history.js?v=1";

const selectionInstructions = {
  improve: "Improve the clarity and flow of the selected text while preserving its meaning and tone.",
  shorten: "Shorten the selected text while preserving its main points.",
};
const meetingNotesInstruction = [
  "Turn these meeting notes into a Decisions section and an Action items section.",
  "Keep each decision faithful to the notes. List only agreed actions.",
  "Include the owner and deadline for each action when the notes explicitly give them.",
  "Use Markdown task items (- [ ]) for action items. If no decisions or actions are recorded, say so in the relevant section.",
  "Propose a single insert_content edit at document_end with both sections. Keep the original notes.",
].join(" ");
const markdownImage = /^!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)$/iu;
const politeLeadIn = /^(?:(?:can|could|would|will) you\s+)?(?:please[,\s]+)?/iu;
const rewriteInstruction = /^(?:rewrite|rephrase|replace|shorten)\b/iu;
const continueInstruction = /^(?:keep writing\b|carry on writing\b|continue(?:\s+(?:writing|from|after|this|it|the (?:draft|paragraph|story|note))\b|\s*[.!?]?$))/iu;
const replyInstruction = /^(?:reply\b|respond to\b|(?:draft|write|generate)\s+(?:\w+\s+){0,3}(?:reply|response)\b)/iu;
const actionLabels = { reply: "Answer or reply", rewrite: "Rewrite selection", continue: "Continue writing" };

function matchesIntent(intent, action, kind, content, anchor) {
  if (intent === "reply") return false;
  if (intent === "review") return !action && Boolean(anchor);
  if (intent === "rewrite") return action ? action === "replace_text" && kind === "selection" : Boolean(anchor);
  if (intent === "continue") {
    return Boolean(content?.trim()) && (action ? action === "insert_content" && kind === "cursor" : anchor === "");
  }
  return true;
}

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
      content.push(schema.text(token));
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
  if (typeof node.attrs?.blockId === "string") attributes.blockId = node.attrs.blockId;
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
  if (["paragraph", "heading", "blockquote", "callout"].includes(node.type)
      && typeof node.attrs?.textAlign === "string") {
    attributes.textAlign = node.attrs.textAlign;
  }
  if (node.type === "image" && typeof node.attrs?.caption === "string") {
    attributes.caption = node.attrs.caption.slice(0, 120);
  }
  return attributes;
}

function summarizeStructure(node, budget) {
  if (budget.remaining <= 0) return null;
  budget.remaining -= 1;
  if (node.type === "text") {
    const marks = (node.marks || []).map((mark) => {
      const attrs = Object.fromEntries(
        Object.entries(mark.attrs || {}).filter(([key, value]) =>
          ["color", "href", "target"].includes(key) && typeof value === "string")
          .map(([key, value]) => [key, value.slice(0, 300)]),
      );
      return Object.keys(attrs).length ? { type: mark.type, attrs } : { type: mark.type };
    });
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

function editorStructure(doc, range, preferences, revision, selectionOnly = false) {
  const budget = { remaining: 100 };
  const document = summarizeStructure(selectionOnly
    ? { type: "doc", content: doc.slice(range.from, range.to, true).content.toJSON() }
    : doc.toJSON(), budget);
  const selectionPath = (position) => {
    const $position = doc.resolve(position);
    return Array.from({ length: $position.depth + 1 }, (_, depth) => {
      const node = $position.node(depth);
      return { type: node.type.name, attrs: selectionOnly
        ? { blockId: node.attrs.blockId } : markdownNodeAttributes(node.toJSON()) };
    });
  };
  const structure = {
    document,
    revision,
    selection: range ? {
      from: selectionPath(range.from),
      to: selectionPath(range.to),
      range,
      marks: doc.resolve(range.from).marks().map((mark) => mark.type.name),
    } : null,
    cursor: range && range.from === range.to ? {
      position: range.from,
      activeBlockId: doc.resolve(range.from).parent.attrs.blockId ?? null,
      before: doc.textBetween(Math.max(0, range.from - 180), range.from, "\n"),
      after: doc.textBetween(range.to, Math.min(doc.content.size, range.to + 180), "\n"),
    } : null,
    supportedOperations: Object.entries(aiOperationRegistry).map(([action, definition]) => ({
      action, ...definition,
    })),
    insertableBlocks: editorCommands
      .filter((entry) => !entry.dialog && entry.id !== "date" && entry.id !== "dropdown")
      .map(({ id, title }) => ({ id, title })),
    preferences,
  };
  return JSON.stringify(structure);
}

const markdownHeading = /^(#{1,6})[ \t]+(.+)$/u;
const markdownDivider = /^(?:-{3,}|\*{3,}|_{3,})[ \t]*$/u;
const listMarkers = [
  { type: "taskList", pattern: /^[-*+]\s+\[([ xX])\]\s+(.+)$/u },
  { type: "bulletList", pattern: /^[-*+]\s+(.+)$/u },
  { type: "orderedList", pattern: /^(\d{1,9})[.)]\s+(.+)$/u },
];

function tableCells(line = "") {
  const value = line.trim();
  if (!/(?<!\\)\|/u.test(value)) return null;
  return value.replace(/^\|/u, "").replace(/(?<!\\)\|$/u, "")
    .split(/(?<!\\)\|/u).map((cell) => cell.trim().replace(/\\\|/gu, "|"));
}

function startsTable(lines, index) {
  const header = tableCells(lines[index]);
  const separator = tableCells(lines[index + 1]);
  return header && separator?.length === header.length && separator.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

export function parseMarkdown(schema, markdown) {
  const value = markdown.replace(/\r\n?/gu, "\n").trim();

  const blocks = [];
  const lines = value.split("\n");
  let index = 0;
  const startsBlock = (line) => markdownHeading.test(line) || markdownDivider.test(line)
    || markdownImage.test(line) || /^(?:> ?|```)/u.test(line)
    || listMarkers.some(({ pattern }) => pattern.test(line)) || startsTable(lines, index);
  const paragraph = () => {
    const paragraphLines = [];
    while (index < lines.length && lines[index].trim() && !startsBlock(lines[index])) {
      paragraphLines.push(lines[index++]);
    }
    if (!paragraphLines.length) return;
    const text = paragraphLines.map((line, position) => position === paragraphLines.length - 1
      ? line.trim() : / {2,}$/u.test(line) ? line.trim() + "\n" : line.trim() + " ").join("");
    const inline = text.split("\n").flatMap((line, position) =>
      [...(position ? [schema.node("hardBreak")] : []), ...markdownInline(schema, line)]);
    blocks.push(schema.node("paragraph", null, inline));
  };

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const image = markdownImage.exec(line);
    if (image) {
      try {
        blocks.push(createAiImage(schema, { src: image[2], alt: image[1] }));
      } catch {
        blocks.push(schema.node("paragraph", null, schema.text(line)));
      }
      index += 1;
      continue;
    }

    const heading = markdownHeading.exec(line);
    if (heading) {
      const title = heading[2].replace(/[ \t]+#+[ \t]*$/u, "").trim();
      blocks.push(schema.node("heading", { level: Math.min(3, heading[1].length) }, markdownInline(schema, title)));
      index += 1;
      continue;
    }

    if (markdownDivider.test(line)) {
      blocks.push(schema.node("horizontalRule"));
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

    const list = listMarkers.find(({ pattern }) => pattern.test(line));
    if (list) {
      const items = [];
      const isTask = list.type === "taskList";
      const attrs = list.type === "orderedList" ? { start: Number(list.pattern.exec(line)[1]) } : null;
      while (index < lines.length) {
        const marker = listMarkers.find(({ pattern }) => pattern.test(lines[index]));
        if (marker !== list) break;
        const item = list.pattern.exec(lines[index]);
        index += 1;
        const nested = [];
        while (/^(?: {2,}|\t)\S/u.test(lines[index] ?? "")
            || (!lines[index]?.trim() && /^(?: {2,}|\t)\S/u.test(lines[index + 1] ?? ""))) {
          nested.push(lines[index++]);
        }
        const indent = nested.reduce((width, value) =>
          value.trim() ? Math.min(width, value.match(/^\s*/u)[0].length) : width, Infinity);
        const children = [schema.node("paragraph", null, markdownInline(schema, item.at(-1)))];
        if (nested.length) {
          children.push(...parseMarkdown(schema, nested.map((value) => value.slice(indent)).join("\n")).nodes);
        }
        items.push(schema.node(isTask ? "taskItem" : "listItem",
          isTask ? { checked: item[1].toLowerCase() === "x" } : null, children));
      }
      blocks.push(schema.node(list.type, attrs, items));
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

    if (startsTable(lines, index)) {
      const cells = [tableCells(line)];
      index += 2;
      while (index < lines.length && tableCells(lines[index])) {
        cells.push(tableCells(lines[index++]));
      }
      const width = cells[0].length;
      const rows = cells.map((row, rowIndex) => schema.node("tableRow", null,
        Array.from({ length: width }, (_, column) => schema.node(rowIndex ? "tableCell" : "tableHeader",
          null, [schema.node("paragraph", null, markdownInline(schema, column === width - 1
            ? row.slice(column).join(" | ") : row[column] || ""))]))));
      blocks.push(schema.node("table", null, rows));
      continue;
    }

    const previous = index;
    paragraph();
    if (index === previous) {
      blocks.push(schema.node("paragraph", null, markdownInline(schema, line)));
      index += 1;
    }
  }

  if (blocks.length) schema.topNodeType.create(null, blocks).check();
  return { nodes: blocks, hasBlocks: blocks.length > 1 || blocks.some((node) => node.type.name !== "paragraph") };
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
    const link = document.createElement("a");
    link.href = node.attrs.src;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = node.attrs.alt || "Open image";
    parent.append(link);
    return;
  }
  if (name === "hardBreak" || name === "horizontalRule") {
    parent.append(document.createElement(name === "hardBreak" ? "br" : "hr"));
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
  if (["left", "center", "right", "justify"].includes(node.attrs.textAlign)) {
    element.style.textAlign = node.attrs.textAlign;
  }
  if (name === "codeBlock") {
    const code = document.createElement("code");
    code.textContent = node.textContent;
    element.append(code);
    parent.append(element);
    return;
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

function replaceText(transaction, { range: { from, to }, replacement, format = "markdown", continuation = false }) {
  const parsed = format === "markdown" ? parseMarkdown(transaction.doc.type.schema, replacement) : null;
  if (parsed?.hasBlocks && parsed.nodes.length) {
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
      const afterInsertion = blockStart + blocks.reduce((size, node) => size + node.nodeSize, 0);
      if (after.content.size > 0) blocks.push(after);
      if (blocks.length) transaction.replaceWith(blockStart, blockEnd, blocks);
      return afterInsertion;
    }
    transaction.replaceWith(from, to, structured);
    return;
  }
  let start = transaction.doc.resolve(from);
  let end = transaction.doc.resolve(to);
  const inline = parsed?.nodes.length === 1 && parsed.nodes[0].isTextblock ? parsed.nodes[0].content : null;
  let leading = "";
  let trailing = "";
  if (continuation && from === to && start.parent.isTextblock) {
    const inserted = inline ? inline.textBetween(0, inline.size) : replacement;
    const before = start.parent.textBetween(Math.max(0, start.parentOffset - 2), start.parentOffset);
    const after = start.parent.textBetween(start.parentOffset, start.parentOffset + Math.min(2, start.parent.content.size - start.parentOffset));
    if (/[\p{L}\p{N}\p{M}.!?,;:)]$/u.test(before) && /^[\p{L}\p{N}\p{M}]/u.test(inserted)) leading = " ";
    if (/[\p{L}\p{N}\p{M}.!?,;:)]$/u.test(inserted) && /^[\p{L}\p{N}\p{M}]/u.test(after)) trailing = " ";
  }
  const lines = `${leading}${replacement}${trailing}`.split("\n");
  if (inline) {
    const block = start.depth === 0 ? start.nodeAfter : null;
    if (block?.isTextblock && block.nodeSize === to - from) {
      start = transaction.doc.resolve(from + 1);
      end = transaction.doc.resolve(to - 1);
    }
    if (!start.parent.isTextblock || !start.sameParent(end)) {
      transaction.replaceWith(from, to, parsed.nodes);
      return;
    }
    const marks = start.pos === end.pos ? start.marks() : start.marksAcross(end);
    const content = inline.content.map((node) => node.isText && !node.marks.length && marks?.length
      ? node.mark(marks) : node);
    if (leading) content.unshift(transaction.doc.type.schema.text(leading, marks));
    if (trailing) content.push(transaction.doc.type.schema.text(trailing, marks));
    transaction.replaceWith(start.pos, end.pos, content);
    return;
  }
  const { hardBreak } = transaction.doc.type.schema.nodes;
  const schema = transaction.doc.type.schema;
  const marks = from === to ? start.marks() : start.marksAcross(end);
  if (lines.length === 1 || !start.parent.type.contentMatch.matchType(hardBreak)) {
    const text = `${leading}${replacement}${trailing}`;
    if (replacement && start.parent.isTextblock && start.sameParent(end)) {
      transaction.replaceWith(from, to, schema.text(text, marks));
    } else {
      transaction.insertText(text, from, to);
    }
    return;
  }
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
  getDocuments,
  getActiveDocument,
  getWorkspaceId,
  prepareAiRequest = async () => true,
  getDocumentTitle = () => "",
  setDocumentTitle = () => {},
  getAiPreferences = () => null,
  showToast,
}) {
  const panel = elements.aiAssistantPanel;
  const messages = elements.aiAssistantMessages;
  const proposals = elements.aiAssistantProposals;
  const input = elements.aiAssistantInput;
  const context = elements.aiAssistantContext;
  const selectionContext = elements.aiAssistantSelection;
  const selectionQuote = elements.aiAssistantSelectionQuote;
  const button = elements.aiAssistantButton;
  const closeButton = elements.aiAssistantClose;
  const clearSelectionButton = elements.aiAssistantClearSelection;
  const contextPicker = panel.querySelector("#ai-assistant-context-picker");
  const intentPicker = panel.querySelector("#ai-assistant-intent");
  const includeChat = panel.querySelector("#ai-assistant-include-chat");
  const chatPicker = panel.querySelector("#ai-assistant-chats");
  const newChat = panel.querySelector("#ai-assistant-new-chat");
  const deleteChat = panel.querySelector("#ai-assistant-delete-chat");
  const saveChats = panel.querySelector("#ai-assistant-save-chats");
  const form = elements.aiAssistantForm;
  const submit = elements.aiAssistantSubmit;
  const status = elements.aiAssistantStatus;
  const checklistAction = panel.querySelector("#ai-checklist-action");
  const usageStatus = panel.querySelector("#ai-assistant-usage");
  const welcome = elements.aiAssistantWelcome;
  const chatHistory = createAiChatHistory(showToast);
  const editStatus = document.querySelector("#ai-edit-status");
  const quickButtons = elements.toolbar.querySelectorAll("[data-ai-edit], [data-ai-tone]");
  const tone = elements.toolbar.querySelector("[data-ai-tone]");
  const feedback = panel.querySelector("#ai-request-feedback");
  const requestError = panel.querySelector("#ai-request-error");
  const inlineActions = document.querySelector("#ai-inline-request-actions");

  let scope = "document";
  let scopeText = "";
  let selectionRange = null;
  let scopeDocument = null;
  let capturedSelection = null;
  let contextDocumentId = activeDocumentId();
  let contextWorkspaceId = getWorkspaceId();
  let requestPending = false;
  let requestGeneration = 0;
  let activeRequest = null;
  let failedRequest = null;
  let nextChangeId = 0;
  let botCommandTimer = null;
  let usageGeneration = 0;
  let usageResetTimer;
  let pendingOperations = [];
  let reviewRequest = null;
  let staleTextRequest = null;
  let compoundUndo = null;

  const review = createAiInlineReview(editor, {
    accept: (id) => acceptChanges([id], true),
    reject: (id) => rejectChanges([id], true),
    undo: undoEdit,
    renderStructure: (element, text) => renderMarkdownText(element, text, editor.state.schema),
  });
  const thread = panel.querySelector(".ai-assistant-thread");
  const composer = createComposer({ panel, input, getWorkspaceId, getDocuments, activeDocumentId, captureSelection, showToast });
  const completion = createCompletion({
    editor, getDocument, prepareAiRequest, request: documentStorage.request, usage: renderUsage, showToast,
    enabled: () => composer.autocomplete() && panel.hidden && !requestPending
      && !review.current().changes.length && !pendingOperations.length && !review.current().undo,
  });

  function jump(range) {
    close();
    editor.chain().setTextSelection(range).scrollIntoView().focus().run();
  }

  const comments = createComments({
    editor, container: panel.querySelector("#ai-comments"), getWorkspaceId, activeDocumentId, showToast, jump,
  });
  const modes = panel.querySelectorAll(".ai-modes button");
  const modeCopy = {
    auto: ["What would you like to work on?", "Ask a question or suggest an edit. You review changes before applying them."],
    reply: ["Ask about your writing", "Get an answer in chat. Use @ to compare this with another note."],
    edit: ["What should change?", "Describe an edit, then accept or reject each suggestion."],
    review: ["Review your writing", "Press Enter for a full review of the chosen context, or choose a focus below."],
  };
  function showPrompts(mode) {
    const [heading, description] = modeCopy[mode];
    welcome.querySelector("h3").textContent = heading;
    welcome.querySelector("p").textContent = description;
    const specific = welcome.querySelector("#ai-specific-prompts");
    specific.hidden = !["reply", "review"].includes(mode);
    for (const button of welcome.querySelectorAll("button")) {
      const intent = button.dataset.aiIntent || "edit";
      button.hidden = mode !== "auto" && mode !== (intent === "continue" ? "edit" : intent);
    }
  }

  let useIntentOnce = false;
  function setIntent(intent, temporary = false) {
    intentPicker.value = intent;
    useIntentOnce = temporary;
    const mode = ["continue", "rewrite"].includes(intent) ? "edit" : intent;
    for (const button of modes) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    if (intent === "review" && scope === "cursor") return setScope("document");
    intentPicker.parentElement.hidden = !["selected", "section"].includes(scope) && mode !== "edit";
    showPrompts(mode);
    submit.setAttribute("aria-label", intent === "review" ? "Run review" : "Send message");
    submit.title = intent === "review" ? "Run review" : "Send message";
    input.placeholder = ({
      review: "Enter to review, or describe what to check…",
      edit: "Describe the changes you want…",
      reply: "Ask a question about your writing…",
    })[intent] || (scope === "selected" ? "Ask about or reply to this text…" : "Message OrbitBot AI…");
  }
  for (const button of modes) button.onclick = () => {
    setIntent(button.dataset.mode);
    input.focus();
  };
  intentPicker.onchange = () => setIntent(intentPicker.value);
  let panelChanges = review.current().changes;
  editor.on("transaction", ({ transaction, appendedTransactions = [] }) => {
    const contentTransactions = [transaction, ...appendedTransactions].filter((entry) => entry.docChanged);
    const trackedRequests = new Set([
      activeRequest, reviewRequest, failedRequest, staleTextRequest,
      ...panelChanges.map((change) => change.request),
    ]);
    for (const request of trackedRequests) {
      if (!request) continue;
      for (const entry of contentTransactions) {
        if (request.mappedRange) request.mappedRange = mapAiRange(request.mappedRange, entry);
        if (request.refreshRange) {
          const { from, to } = request.refreshRange;
          const start = entry.mapping.map(from, from === to ? 1 : -1);
          request.refreshRange = { from: start, to: Math.max(start, entry.mapping.map(to, 1)) };
        }
      }
    }
    const changes = review.current().changes;
    if (contentTransactions.length && panelChanges !== changes) {
      const resolved = review.resolved(transaction);
      const stale = panelChanges.find((change) => !resolved?.has(change.id)
        && !changes.some(({ id }) => id === change.id));
      if (stale) staleTextRequest = stale.request;
    }
    if ((contentTransactions.length && pendingOperations.length) || panelChanges !== changes) paintProposals();
  });

  editor.on("selectionUpdate", () => {
    if (panel.hidden || !editor.isFocused) return;
    const selection = captureSelection();
    if (!selection) return;
    capturedSelection = selection;
    contextPicker.querySelector('[value="selected"]').disabled = false;
    if (contextPicker.value === "selected") setScope("selected", selection.text, selection.range);
  });

  function updateReview(values) {
    editor.view.dispatch(review.update(editor.state.tr, values));
  }

  function setRequestPending(pending) {
    requestPending = pending;
    submit.disabled = pending;
    submit.textContent = pending ? "…" : "↑";
    for (const control of quickButtons) control.disabled = pending;
    for (const control of [chatPicker, newChat, deleteChat]) control.disabled = pending;
    paintRequestActions();
  }

  function paintRequestActions() {
    for (const [container, inline] of [[feedback, false], [inlineActions, true]]) {
      const canStop = activeRequest?.inline === inline;
      const canRetry = failedRequest?.inline === inline;
      container.querySelector("[data-ai-stop]").hidden = !canStop;
      container.querySelector("[data-ai-retry]").hidden = !canRetry;
      container.hidden = !canStop && !canRetry && (inline || !requestError.textContent);
    }
  }

  function stopRequest() {
    if (!activeRequest) return;
    const stopped = activeRequest;
    requestGeneration += 1;
    stopped.controller.abort();
    activeRequest = null;
    failedRequest = stopped;
    if (stopped.inline) editStatus.textContent = "AI request stopped.";
    else requestError.textContent = "Response stopped.";
    updateReview({ progress: null });
    setRequestPending(false);
    updateStatus("Ready");
    if (!panel.hidden) refreshUsage();
  }

  for (const container of [feedback, inlineActions]) {
    container.querySelector("[data-ai-stop]").addEventListener("click", stopRequest);
    container.querySelector("[data-ai-retry]").addEventListener("click", () => {
      if (!failedRequest) return;
      regenerate(failedRequest);
    });
  }

  function getDocument() {
    return getActiveDocument() || null;
  }

  function activeDocumentId() {
    return getDocument()?.id || null;
  }

  function currentHistory() {
    return currentChats().thread.messages;
  }

  function currentChats() {
    return chatHistory.current(getWorkspaceId(), activeDocumentId());
  }

  function paintChatControls() {
    const session = currentChats();
    chatPicker.replaceChildren();
    for (const thread of session.threads) {
      const option = document.createElement("option");
      option.value = thread.id;
      option.textContent = thread.messages.find(({ role }) => role === "user")?.content.trim().slice(0, 64)
        || "Untitled chat";
      option.selected = thread === session.thread;
      chatPicker.append(option);
    }
    deleteChat.hidden = session.thread.messages.length === 0;
    saveChats.checked = session.saving;
    saveChats.disabled = !session.key;
  }

  function refreshAfterChatChange() {
    composer.reset();
    failedRequest = null;
    reviewRequest = null;
    staleTextRequest = null;
    pendingOperations = [];
    requestError.textContent = "";
    input.value = "";
    includeChat.checked = false;
    setIntent("auto");
    panel.classList.remove("has-error");
    updateStatus("Ready");
    updateReview({ changes: [], progress: null });
    paintRequestActions();
    renderHistory();
    input.focus();
  }

  function renderHistory() {
    const smart = panel.querySelector("#ai-smart-action");
    [smart.textContent, smart.dataset.aiAction, smart.dataset.aiIntent] = suggestPrompt(editor.state.doc, getDocumentTitle());
    showPrompts(panel.querySelector('.ai-modes [aria-pressed="true"]').dataset.mode);
    messages.replaceChildren();
    const history = currentHistory();
    welcome.hidden = history.length > 0;
    for (const entry of history) appendMessage(entry.role, entry.content, false, entry.details);
    paintChatControls();
    thread.scrollTop = history.length ? thread.scrollHeight : 0;
    paintProposals();
  }

  function setScope(nextScope, text = "", range = null, chosenContext = nextScope) {
    scope = nextScope;
    scopeText = text;
    selectionRange = range;
    scopeDocument = editor.state.doc;
    const hasSelectedText = scope === "selected" && Boolean(text);
    selectionContext.hidden = !hasSelectedText;
    contextPicker.value = chosenContext === "cursor" ? "document" : chosenContext;
    contextPicker.querySelector('[value="selected"]').disabled = !capturedSelection;
    if (hasSelectedText) {
      selectionQuote.textContent = text.length > 500 ? `${text.slice(0, 497)}…` : text;
      selectionQuote.title = text;
    } else {
      selectionQuote.textContent = "";
      selectionQuote.removeAttribute("title");
    }
    setIntent(intentPicker.value, useIntentOnce);
    context.textContent = chosenContext === "document" && ["selected", "section"].includes(scope)
      ? "Using this document to help with the excerpt"
      : scope === "selected"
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
    completion.cancel();
    contextDocumentId = activeDocumentId();
    if (instruction || nextScope === "cursor") setIntent("auto");
    capturedSelection = nextScope === "selected" ? { text, range, doc: editor.state.doc } : captureSelection();
    setScope(nextScope, text, range);
    renderHistory();
    panel.hidden = false;
    refreshUsage();
    button.setAttribute("aria-expanded", "true");
    if (instruction) input.value = instruction;
    if (!matchMedia("(max-width: 760px)").matches) window.requestAnimationFrame(() => input.focus());
  }

  function close() {
    composer.stopVoice();
    panel.hidden = true;
    usageGeneration += 1;
    window.clearTimeout(usageResetTimer);
    usageStatus.textContent = "Loading AI usage…";
    button.setAttribute("aria-expanded", "false");
  }

  function renderUsage(usage) {
    completion.setUsage(usage);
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

  function appendMessage(role, text, save = true, details = null) {
    const message = document.createElement("article");
    message.className = `ai-message ai-message-${role}`;
    message.setAttribute("aria-label", role === "user" ? "You" : "OrbitBot AI");
    if (role === "assistant") {
      const body = document.createElement("div");
      body.className = "ai-message-body";
      renderMarkdownText(body, text, editor.state.doc.type.schema);
      message.append(body);
      const actions = document.createElement("div");
      actions.className = "ai-message-actions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy";
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(text);
          showToast("Reply copied.");
        } catch {
          showToast("Select the reply to copy it manually.");
        }
      });
      actions.append(copy);
      if (details?.insertion) {
        const insert = document.createElement("button");
        insert.type = "button";
        insert.textContent = details.insertion.blockId ? "Insert below selection" : "Insert into document";
        insert.addEventListener("click", () => insertReply(text, details.insertion));
        actions.append(insert);
      }
      if (details?.earlierVersion) {
        const version = document.createElement("p");
        version.className = "ai-message-version";
        version.textContent = "Based on an earlier version";
        message.append(version);
      }
      if (details?.limitedContext || details?.sources?.length) {
        const references = document.createElement("div");
        references.className = "ai-message-references";
        if (details.limitedContext) {
          const note = document.createElement("p");
          note.textContent = "Based on excerpts from this document.";
          references.append(note);
          if (details.sectionsUsed?.length) {
            const sections = document.createElement("p");
            sections.textContent = "Sections consulted";
            const names = document.createElement("ul");
            for (const label of details.sectionsUsed) {
              const item = document.createElement("li");
              item.textContent = label;
              names.append(item);
            }
            references.append(sections, names);
          }
        }
        if (details.sources.length) {
          const list = document.createElement("ul");
          list.setAttribute("aria-label", "Source sections");
          for (const source of details.sources) {
            const item = document.createElement("li");
            const link = document.createElement("a");
            link.href = `#${encodeURIComponent(source.blockId || source.id)}`;
            link.textContent = source.label;
            link.addEventListener("click", (event) => {
              event.preventDefault();
              jumpToSource(source);
            });
            item.append(link);
            if (source.quote) {
              const quote = document.createElement("blockquote");
              quote.textContent = source.quote;
              item.append(quote);
            }
            list.append(item);
          }
          references.append(list);
        }
        message.append(references);
      }
      if (details?.referenceNames?.length) {
        const references = document.createElement("small");
        references.className = "ai-message-references";
        references.textContent = "Reference excerpts · " + details.referenceNames.join(" · ");
        message.append(references);
      }
      const selected = details?.retry?.target;
      if (details?.followUp && selected?.scope === "selected" && selected.range
          && selected.doc === editor.state.doc && isTextRange(editor.state.doc, selected.range)) {
        actions.append(action("Pin comment", () => {
          if (selected.doc !== editor.state.doc) return showToast("The selection changed. Ask again to pin a comment.");
          comments.pin({ range: selected.range, anchor: selected.text, summary: text });
        }));
      }
      if (details?.followUp && text.length <= 10000) {
        const followUps = document.createElement("div");
        followUps.className = "ai-message-actions ai-follow-ups";
        for (const [label, instruction] of [
          ["Shorter", "Shorten this answer while preserving its key points."],
          ["Expand", "Expand this answer with useful detail without inventing facts."],
          ["Simplify", "Explain this answer in simpler language."],
        ]) {
          followUps.append(action(label, () => submitInstruction(instruction, {
            scope: "selected", text, intent: "reply", answerOnly: true,
          })));
        }
        message.append(followUps);
      }
      if (details?.retry && details.retry.doc === editor.state.doc) {
        actions.append(action("Try again", () => {
          if (details.retry.doc !== editor.state.doc) return showToast("The document changed. Send a new request.");
          const { instruction, target, conversation } = details.retry;
          void submitInstruction(instruction, target, false, conversation);
        }));
      }
      message.append(actions);
    } else {
      const body = document.createElement("p");
      body.className = "ai-message-body";
      body.textContent = text;
      message.append(body);
    }
    messages.append(message);
    if (save) {
      chatHistory.append(currentChats(), { role, content: text, details });
      paintChatControls();
    }
    thread.scrollTop = thread.scrollHeight;
    welcome.hidden = true;
  }

  function jumpToSource(source) {
    if (source.quote) {
      const matches = [];
      editor.state.doc.descendants((node, position) => {
        if (source.blockId && node.attrs.blockId !== source.blockId) return;
        const inset = node.isTextblock ? 1 : 0;
        if (!source.blockId && !node.isTextblock) return;
        const from = position + inset;
        const to = position + node.nodeSize - inset;
        const text = rangeText(editor.state.doc, { from, to });
        for (let index = text.indexOf(source.quote); index !== -1; index = text.indexOf(source.quote, index + 1)) {
          matches.push({ position, range: node.isTextblock
            ? { from: from + index, to: from + index + source.quote.length }
            : null });
        }
        return false;
      });
      if (matches.length !== 1) {
        showToast("This passage has changed or occurs more than once.");
        return;
      }
      const [{ position, range }] = matches;
      close();
      if (range) editor.commands.setTextSelection(range);
      else updateReview({ source: { from: position, to: position + editor.state.doc.nodeAt(position).nodeSize } });
      editor.view.focus();
      editor.view.nodeDOM(position)?.scrollIntoView({ block: "center" });
      return;
    }
    const byLabel = [];
    let exactPosition = null;
    editor.state.doc.descendants((node, position) => {
      if (node.type.name !== "heading") return;
      if (source.blockId && node.attrs.blockId === source.blockId) exactPosition = position;
      if (node.textContent === source.label) byLabel.push(position);
    });
    const position = exactPosition ?? (byLabel.length === 1 ? byLabel[0] : null);
    const heading = position === null ? null : editor.view.nodeDOM(position);
    if (!(heading instanceof HTMLElement)) {
      showToast("This source heading has changed.");
      return;
    }
    close();
    editor.commands.setTextSelection(position + 1);
    editor.view.focus();
    heading.scrollIntoView({ block: "center" });
  }

  function insertReply(text, insertion) {
    if (activeDocumentId() !== insertion.documentId) return;
    const { doc, tr } = editor.state;
    let from = doc.content.size;
    let to = from;
    if (insertion.blockId) {
      let end = null;
      doc.forEach((node, position) => {
        if (node.attrs.blockId === insertion.blockId) end = position + node.nodeSize;
      });
      if (end === null) {
        showToast("The original selection was removed. You can still copy the reply.");
        return;
      }
      from = to = end;
    } else if (doc.lastChild?.type.name === "paragraph" && !doc.lastChild.content.size) {
      from -= doc.lastChild.nodeSize;
    }
    try {
      const { nodes } = parseMarkdown(doc.type.schema, text);
      if (!nodes.length) return;
      closeHistory(tr).replaceWith(from, to, nodes);
      tr.doc.check();
      const position = tr.mapping.map(from, -1);
      tr.setSelection(TextSelection.near(tr.doc.resolve(position))).scrollIntoView();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      showToast("This reply could not be inserted. You can still copy it.");
      return;
    }
    editor.view.dispatch(tr);
    editor.view.dispatch(closeHistory(editor.state.tr));
    editStatus.textContent = "Reply inserted. Undo is available in the document.";
    focusAcceptedEdit();
  }

  function focusAcceptedEdit() {
    if (!pendingOperations.length && !review.current().changes.length
        && window.matchMedia("(max-width: 760px)").matches) close();
    editor.view.focus();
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
    if (matches.length === 1) return matches[0];
    return requestSelection && rangeText(doc, requestSelection) === anchor ? requestSelection : null;
  }

  function renderProposals(changes, requestScope, requestSelection, request) {
    const reviewing = request.target.intent === "review";
    const proposed = [];
    for (const change of changes) {
      const value = reviewing && !change.replacement?.trim() ? change.anchor : change.replacement;
      const replacement = value.replace(/\r\n?/gu, "\n");
      if ((!reviewing && change.anchor === replacement) || replacement.includes("\ufffc")) continue;
      const parsed = parseMarkdown(editor.state.doc.type.schema, replacement);
      const range = exactRangeFor(change, requestScope, requestSelection);
      if (!range || proposed.some((entry) => overlaps(entry.range, range))) continue;
      const kind = !reviewing && (parsed.hasBlocks || change.kind === "structure") ? "structure" : "content";
      proposed.push({
        ...change, kind, replacement, range, request,
        words: kind === "content" && change.anchor && replacement && isTextRange(editor.state.doc, range)
          ? wordDiff(change.anchor, replacement) : null,
        commentOnly: reviewing && change.anchor === replacement,
        category: reviewing ? change.summary?.match(/^(Grammar|Clarity|Repetition|Inconsistency|Missing detail)/iu)?.[0] || "Review" : null,
        format: reviewing ? "text" : "markdown",
        continuation: request.target.intent === "continue", id: ++nextChangeId,
      });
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
    const operationCount = pendingOperations.length;
    const staleOperations = new Set(pendingOperations
      .filter((operation) => aiOperationTargetChanged(editor.state.doc, operation, getDocumentTitle()))
      .map(({ id }) => id));
    const regenerateRequest = staleOperations.size ? reviewRequest : staleTextRequest;
    if (regenerateRequest) {
      const regenerateButton = document.createElement("button");
      regenerateButton.type = "button";
      regenerateButton.textContent = "Regenerate for current text";
      regenerateButton.disabled = requestPending;
      regenerateButton.addEventListener("click", () => regenerate(regenerateRequest));
      const notice = document.createElement("div");
      notice.className = "ai-review-controls";
      const label = document.createElement("span");
      label.textContent = "The target passage changed.";
      notice.append(label, regenerateButton);
      proposals.append(notice);
    }
    if (!reviewable.length && !operationCount) return;
    const heading = document.createElement("div");
    heading.className = "ai-review-heading";
    const headingCopy = document.createElement("div");
    const label = document.createElement("span");
    label.className = "ai-review-eyebrow";
    label.textContent = "PROPOSED EDIT";
    const title = document.createElement("strong");
    const proposalCount = reviewable.length + operationCount;
    title.textContent = proposalCount === 1 ? "Review this change" : `Review ${proposalCount} changes`;
    headingCopy.append(label, title);
    const allActions = document.createElement("div");
    allActions.className = "ai-review-all";
    const acceptAll = document.createElement("button");
    acceptAll.type = "button";
    acceptAll.textContent = "Accept all";
    acceptAll.disabled = staleOperations.size > 0 || (!operationCount && reviewable.every(change => change.commentOnly));
    acceptAll.addEventListener("click", acceptAllChanges);
    const rejectAll = document.createElement("button");
    rejectAll.type = "button";
    rejectAll.textContent = "Reject all";
    rejectAll.addEventListener("click", () => {
      rejectChanges(reviewable.map((change) => change.id));
      rejectOperations(pendingOperations.map((operation) => operation.id));
    });
    allActions.append(acceptAll, rejectAll);
    heading.append(headingCopy, allActions);
    proposals.append(heading);
    const categories = new Map();
    for (const { category } of reviewable) {
      if (category) categories.set(category, (categories.get(category) || 0) + 1);
    }
    if (categories.size) {
      label.textContent = "REVIEW";
      title.textContent = proposalCount === 1 ? "1 finding" : proposalCount + " findings";
      const counts = document.createElement("div");
      counts.className = "ai-category-counts";
      for (const [name, count] of categories) {
        const tag = document.createElement("span");
        tag.textContent = name + " · " + count;
        counts.append(tag);
      }
      proposals.append(counts);
    }
    let operationPreviews;
    if (operationCount) {
      try {
        operationPreviews = previewAiOperations(editor, pendingOperations, {
          parseMarkdown, replaceText, getDocumentTitle,
        });
      } catch {
        // The existing accept path reports invalid or stale operations.
      }
    }

    for (const change of reviewable) {
      const card = document.createElement("article");
      card.className = "ai-review-card";
      const summary = document.createElement("p");
      summary.className = "ai-review-summary";
      summary.textContent = change.summary || "Suggested edit";
      const kind = document.createElement("span");
      kind.className = "ai-review-kind";
      kind.textContent = change.continuation ? "Continuation" : change.kind === "structure" ? "Structural formatting" : "Content edit";
      const removed = document.createElement("div");
      removed.className = "ai-review-removed";
      removed.textContent = change.anchor || "Add at selection";
      const inserted = document.createElement("div");
      inserted.className = "ai-review-inserted";
      if (change.replacement) {
        inserted.classList.add("ai-structure-preview");
        renderMarkdownText(inserted, change.replacement, editor.state.schema);
      } else {
        inserted.textContent = change.replacement || "Remove this text";
      }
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
      if (change.category) {
        kind.textContent = change.category;
        summary.textContent = summary.textContent.replace(/^(Grammar|Clarity|Repetition|Inconsistency|Missing detail)\s*[-:–—]\s*/iu, "");
      }
      if (change.commentOnly) {
        removed.className = "ai-review-quote";
        inserted.hidden = true;
        accept.hidden = true;
        reject.textContent = "Dismiss";
      } else if (change.anchor && (change.kind === "content" || change.format === "text")) {
        removed.hidden = true;
        showDifference(inserted, change.anchor, change.replacement, change.words);
      }
      controls.append(accept, reject);
      if (change.anchor) {
        controls.append(action("Show passage", () => jump(change.range)));
        if (isTextRange(editor.state.doc, change.range)) {
          controls.append(action("Pin comment", () => comments.pin(change)));
        }
      }
      card.append(kind, summary, removed, inserted, controls);
      proposals.append(card);
    }
    for (const operation of pendingOperations) {
      const card = document.createElement("article");
      card.className = "ai-review-card ai-operation-review-card";
      const summary = document.createElement("p");
      summary.className = "ai-review-summary";
      summary.textContent = operation.summary || aiOperationRegistry[operation.action].title;
      const kind = document.createElement("span");
      kind.className = "ai-review-kind";
      const intent = operation.request.target.intent;
      kind.textContent = intent === "continue" ? "Continuation"
        : intent === "rewrite" ? "Rewrite selection"
          : aiOperationRegistry[operation.action].category === "writing" ? "Content edit" : "Structural formatting";
      const details = document.createElement("div");
      details.className = "ai-review-inserted";
      if (["insert_content", "replace_text"].includes(operation.action) && operation.content && operation.format !== "text") {
        details.classList.add("ai-structure-preview");
        renderMarkdownText(details, operation.content, editor.state.schema);
      } else {
        details.textContent = describeOperation(operation);
      }
      const previewNodes = operationPreviews?.get(operation.id);
      if (previewNodes?.length && aiOperationRegistry[operation.action].category !== "writing") {
        const preview = document.createElement("div");
        preview.className = "ai-structure-preview";
        for (const node of previewNodes) renderMarkdownNode(preview, node);
        details.append(preview);
      }
      if (operation.action === "replace_text") {
        const before = operation.target.kind === "selection"
          ? rangeText(operation.requestDoc, operation.requestSelection) : operation.target.anchor;
        if (before && (operation.format === "text" || !parseMarkdown(editor.state.schema, operation.content).hasBlocks)) {
          showDifference(details, before, operation.content);
        }
      }
      const target = operationTargetPreview(operation);
      if (target) {
        const preview = document.createElement("p");
        preview.className = "ai-review-summary";
        preview.textContent = `Target: ${target}`;
        card.append(kind, summary, preview);
      } else {
        card.append(kind, summary);
      }
      const controls = document.createElement("div");
      controls.className = "ai-review-controls";
      const accept = document.createElement("button");
      accept.type = "button";
      accept.textContent = "Accept";
      accept.addEventListener("click", () => acceptOperations([operation.id]));
      accept.disabled = staleOperations.has(operation.id);
      const reject = document.createElement("button");
      reject.type = "button";
      reject.textContent = "Reject";
      reject.addEventListener("click", () => rejectOperations([operation.id]));
      controls.append(accept, reject);
      card.append(details, controls);
      proposals.append(card);
    }
    if (categories.size) thread.scrollTop += heading.getBoundingClientRect().top - thread.getBoundingClientRect().top - 4;
    else thread.scrollTop = thread.scrollHeight;
  }

  function describeOperation(operation) {
    const { action, attributes, content } = operation;
    if (action === "insert_content" || action === "replace_text") return content || "Update selected content";
    if (action === "set_mark") {
      const formats = Object.keys(attributes).filter((key) => attributes[key]);
      return formats.length ? `Apply ${formats.join(", ")} formatting` : "Update text formatting";
    }
    if (action === "set_heading") return `Change the target to a level ${attributes.level} heading`;
    if (action === "set_task_checked") return `${attributes.checked ? "Check" : "Uncheck"} the target task`;
    if (action === "set_alignment") return `Align the target ${attributes.alignment}`;
    if (action === "insert_block") return `Insert ${attributes.blockType || "a block"}${content ? `: ${content}` : ""}`;
    if (action === "create_table") return `Create a ${attributes.rows || 3} by ${attributes.columns || 3} table`;
    if (action === "update_table_cell") return `Update table cell: ${content || attributes.value || ""}`;
    if (action === "add_table_row") return "Add a row to the target table";
    if (action === "add_table_column") return "Add a column to the target table";
    if (action === "insert_image") return `Insert image: ${attributes.alt || attributes.src || ""}`;
    if (action === "set_image_caption") return `Set image caption: ${attributes.caption || ""}`;
    if (action === "set_document_title") return `Set document title to “${content}”`;
    if (action === "delete_block") return "Delete the target block";
    if (action === "duplicate_block") return "Duplicate the target block";
    if (action === "move_block") return "Move the target block";
    return aiOperationRegistry[action].title;
  }

  function operationTargetPreview(operation) {
    if (operation.target.kind === "cursor") {
      return operation.requestSelection.from === operation.requestSelection.to
        ? "Insert at the original cursor" : "Insert after the selected passage";
    }
    if (operation.target.kind === "selection") {
      return operation.requestSelection
        ? rangeText(operation.requestDoc, operation.requestSelection).trim().slice(0, 160) : "";
    }
    if (!operation.target.blockId) return "";
    let preview = "";
    let destination = "";
    operation.requestDoc.descendants((node) => {
      if (node.attrs.blockId === operation.target.blockId) {
        preview = (node.textContent || node.attrs.alt || node.type.name).trim().slice(0, 160);
      }
      if (node.attrs.blockId === operation.target.beforeBlockId) {
        destination = (node.textContent || node.attrs.alt || node.type.name).trim().slice(0, 80);
      }
    });
    return destination ? `${preview} → ${operation.target.position === "after" ? "after" : "before"} ${destination}` : preview;
  }

  function renderOperationProposals(values, requestSelection, requestDoc, requestScope, requestTitle, request) {
    const proposed = [];
    for (const value of values) {
      const operation = normalizeAiOperation(value, ++nextChangeId);
      if (!operation) return 0;
      proposed.push({ ...operation, requestSelection, requestDoc, requestScope, requestTitle, request });
    }
    if (proposed.length) {
      pendingOperations = proposed;
      if (review.current().changes.length) updateReview({ changes: [] });
      paintProposals();
    }
    return proposed.length;
  }

  function rejectChanges(ids, inline = false) {
    if (contextDocumentId !== activeDocumentId()) return;
    updateReview({ resolved: new Set(ids) });
    editStatus.textContent = ids.length === 1 ? "Edit rejected." : "Edits rejected.";
    if (inline) editor.view.focus();
  }

  function acceptChanges(ids, inline = false) {
    if (contextDocumentId !== activeDocumentId()) return;
    const changes = review.current().changes.filter((change) => !change.commentOnly && ids.includes(change.id))
      .sort((first, second) => second.range.from - first.range.from);
    if (!changes.length) return;

    const { state } = editor;
    if (changes.some((change) => rangeText(state.doc, change.range) !== change.anchor)) {
      updateReview({ resolved: new Set(ids) });
      showToast("The suggested text has changed. Select it and request a new edit.");
      return;
    }

    const transaction = closeHistory(state.tr);
    let continuationPosition;
    try {
      for (const change of changes) continuationPosition = replaceText(transaction, change);
      transaction.doc.check();
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      showToast("This structured edit doesn't fit the editor. No changes were applied.");
      return;
    }
    const taskCount = changes.reduce((total, change) =>
      total + countTaskItems(parseMarkdown(state.doc.type.schema, change.replacement).nodes), 0);
    const position = transaction.mapping.map(changes.at(-1).range.to, 1);
    const start = transaction.mapping.map(changes.at(-1).range.from, -1);
    const continuing = changes.every((change) => change.continuation);
    const caret = transaction.doc.resolve(continuing ? continuationPosition ?? position : inline ? position : start);
    transaction.setSelection(TextSelection.near(caret, continuing ? -1 : 1)).scrollIntoView();
    editor.view.dispatch(review.update(transaction, {
      resolved: new Set(ids),
      undo: { position, id: ++nextChangeId },
    }));
    editor.view.dispatch(closeHistory(editor.state.tr));
    compoundUndo = null;
    const feedback = taskCount
      ? `Converted ${taskCount} ${taskCount === 1 ? "item" : "items"} into a checklist.`
      : "Edit applied.";
    editStatus.textContent = `${feedback} Undo is available in the document.`;
    if (!inline) appendMessage("assistant", `${feedback} Use Undo in the document to revert it.`);
    focusAcceptedEdit();
  }

  function rejectOperations(ids) {
    if (contextDocumentId !== activeDocumentId()) return;
    pendingOperations = pendingOperations.filter((operation) => !ids.includes(operation.id));
    paintProposals();
    if (ids.length) editStatus.textContent = ids.length === 1 ? "Edit rejected." : "Edits rejected.";
  }

  function acceptOperations(ids) {
    if (contextDocumentId !== activeDocumentId()) return;
    const operations = pendingOperations.filter((operation) => ids.includes(operation.id));
    if (!operations.length) return;
    const context = {
      parseMarkdown,
      replaceText,
      setDocumentTitle,
      getDocumentTitle,
    };
    let undo;
    try {
      undo = applyAiOperations(editor, operations, context);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      showToast(`No changes were applied. ${error.message}`);
      paintProposals();
      return;
    }
    compoundUndo = undo;
    pendingOperations = pendingOperations.filter((operation) => !ids.includes(operation.id)).map((operation) => {
      if (operation.requestScope === "document" && ["block", "before_block", "after_block"].includes(operation.target.kind)
          && operation.requestDoc.eq(undo.beforeDoc)) {
        return { ...operation, requestDoc: undo.afterDoc };
      }
      return operation;
    });
    paintProposals();
    const { doc, tr, selection } = editor.state;
    const continuing = operations.every((operation) => operation.request.target.intent === "continue");
    const position = continuing
      ? undo.continuationPosition ?? selection.from
      : undo.beforeDoc.content.findDiffStart(doc.content) ?? selection.from;
    const location = doc.resolve(position);
    tr.setSelection(TextSelection.near(location, continuing ? -1 : 1)).scrollIntoView();
    editor.view.dispatch(review.update(tr, {
      undo: { position: location.depth ? location.after(1) : position, id: ++nextChangeId },
    }));
    const taskCount = operations.reduce((total, operation) =>
      total + countTaskItems(parseMarkdown(editor.state.doc.type.schema, operation.content).nodes), 0);
    const checkedCount = operations.filter((operation) => operation.action === "set_task_checked").length;
    const feedback = taskCount
      ? `Converted ${taskCount} ${taskCount === 1 ? "item" : "items"} into a checklist.`
      : checkedCount
        ? `Updated ${checkedCount} ${checkedCount === 1 ? "checklist item" : "checklist items"}.`
        : operations.length === 1 ? "AI edit applied." : `Applied ${operations.length} AI edits.`;
    editStatus.textContent = `${feedback} Undo is available in the document.`;
    appendMessage("assistant", `${feedback} Use Undo in the document to revert it.`);
    focusAcceptedEdit();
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
    acceptChanges(review.current().changes.filter(change => !change.commentOnly).map(change => change.id));
    acceptOperations(pendingOperations.map((operation) => operation.id));
  }

  function undoEdit() {
    if (contextDocumentId !== activeDocumentId() || !review.current().undo) return;
    if (compoundUndo) {
      if (!editor.state.doc.eq(compoundUndo.afterDoc)) {
        compoundUndo = null;
        showToast("The document changed after the AI edit. It cannot be safely undone as a group.");
        return;
      }
      if (!compoundUndo.beforeDoc.eq(compoundUndo.afterDoc) && !editor.commands.undo()) return;
      if (compoundUndo.titleBefore !== null && compoundUndo.titleAfter !== null
          && getDocumentTitle() === compoundUndo.titleAfter) {
        setDocumentTitle(compoundUndo.titleBefore);
      }
      if (compoundUndo.beforeDoc.eq(compoundUndo.afterDoc)) {
        editor.view.dispatch(review.update(editor.state.tr, { undo: null }));
      }
      compoundUndo = null;
      editStatus.textContent = "AI edit undone.";
      editor.view.focus();
      return;
    }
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

  function captureSection(position) {
    const { doc } = editor.state;
    const headings = [];
    doc.forEach((node, offset) => {
      if (node.type.name === "heading") headings.push({ offset, level: node.attrs.level });
    });
    const heading = headings.findLast((entry) => entry.offset < position);
    const resolved = doc.resolve(position);
    if (!heading && !resolved.parent.isTextblock) return null;
    const next = heading && headings.find((entry) => entry.offset > heading.offset && entry.level <= heading.level);
    const range = heading
      ? { from: heading.offset, to: next?.offset ?? doc.content.size }
      : { from: resolved.start(), to: resolved.end() };
    const text = rangeText(doc, range);
    return text.trim() ? { range, text, doc } : null;
  }

  function regenerate(request) {
    const { instruction, target, inline, conversation, refreshRange } = request;
    const { doc } = editor.state;
    let freshTarget = { ...target, doc };
    if (refreshRange) {
      const text = target.scope === "cursor" ? "" : rangeText(doc, refreshRange);
      if ((target.scope === "cursor" && !isTextRange(doc, refreshRange))
          || (target.scope !== "cursor" && !text.trim())) {
        showToast("Select the new target passage and send the original instruction again.");
        if (!panel.hidden) {
          input.value = instruction;
          input.focus();
        }
        return;
      }
      freshTarget = { ...freshTarget, range: refreshRange, text };
    }
    void submitInstruction(instruction, freshTarget, inline, conversation);
  }

  async function submitInstruction(instruction, target, inline = false, retryConversation = null) {
    const activeDocument = getDocument();
    if (!activeDocument || !instruction.trim() || requestPending) return;
    const { scope: requestScope, text: requestText, range: selectedRange, includeContext = false, intent = "auto" } = target;
    const selectionOnly = ["selected", "section"].includes(requestScope) && !includeContext;
    const requestDocumentId = activeDocument.id;
    const startingDoc = editor.state.doc;
    const startingTitle = getDocumentTitle();
    const canAcceptSuggestedTitle = intent === "auto"
      && (!startingTitle.trim() || startingTitle.trim().toLocaleLowerCase() === "untitled");
    const requestSelection = selectedRange ?? { from: editor.state.selection.head, to: editor.state.selection.head };
    const reportError = (message) => {
      if (inline) {
        editStatus.textContent = message;
        showToast(message);
      } else {
        requestError.textContent = message;
        updateStatus("Something went wrong");
        panel.classList.add("has-error");
      }
      paintRequestActions();
    };
    failedRequest = null;
    requestError.textContent = "";
    if ((selectedRange && !startingDoc.eq(target.doc)) || requestText.length > 10000) {
      reportError(requestText.length > 10000
        ? "This excerpt exceeds 10,000 characters. Select a smaller passage or choose Whole note."
        : "The text changed. Select it and request a new edit.");
      return;
    }
    const generation = ++requestGeneration;
    const conversation = retryConversation ?? (!target.includeChat ? [] : currentHistory().slice(-8)
      .map(({ role, content }) => ({ role, content: content.slice(0, 4000) })));
    const controller = new AbortController();
    const request = {
      controller, instruction, target, inline, conversation, mappedRange: requestSelection, refreshRange: selectedRange,
    };
    completion.cancel();
    activeRequest = request;
    if (inline) {
      const end = startingDoc.resolve(requestSelection.to);
      const cursor = TextSelection.between(end, end, -1);
      editor.view.dispatch(review.update(editor.state.tr.setSelection(cursor), { progress: cursor.from }));
      editor.view.focus();
      editStatus.textContent = "Preparing an edit.";
    } else if (!retryConversation) {
      appendMessage("user", instruction);
      if (!target.answerOnly) {
        input.value = "";
        composer.reset();
        if (useIntentOnce || ["continue", "rewrite"].includes(intentPicker.value)) setIntent("auto");
      }
    }
    setRequestPending(true);
    panel.classList.remove("has-error");
    updateStatus("Saving your writing…", true);
    let preview;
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
      const sentRevision = currentDocument.revision;
      const structure = target.answerOnly ? undefined
        : editorStructure(startingDoc, requestSelection, getAiPreferences(), sentRevision, selectionOnly);
      const data = await documentStorage.request(
        `/api/documents/${encodeURIComponent(requestDocumentId)}/ai`,
        {
          method: "POST",
          signal: controller.signal,
          timeoutMs: inline ? 70000 : 130000,
          onPreview: inline ? undefined : (answer) => {
            if (generation !== requestGeneration || activeDocumentId() !== requestDocumentId) return;
            if (!preview) {
              preview = document.createElement("article");
              preview.className = "ai-message ai-message-assistant";
              preview.setAttribute("aria-hidden", "true");
            }
            if (!preview.isConnected) messages.append(preview);
            preview.textContent = answer;
            thread.scrollTop = thread.scrollHeight;
          },
          headers: window.crypto.randomUUID ? { "Idempotency-Key": window.crypto.randomUUID() } : {},
          body: JSON.stringify({
            instruction,
            selectedText: ["document", "cursor"].includes(requestScope) ? null : requestText,
            [selectionOnly ? "selectedStructure" : "structure"]: structure,
            includeDocumentContext: includeContext,
            referenceIds: target.referenceIds?.length ? target.referenceIds : undefined,
            ...composer.style(),
            includeConversation: Boolean(target.includeChat),
            scope: requestScope,
            intent,
            revision: sentRevision,
            conversation,
          }),
        },
      );
      if (generation !== requestGeneration || activeDocumentId() !== requestDocumentId) return;
      if (data.usage) {
        usageGeneration += 1;
        renderUsage(data.usage);
      }
      const earlierVersion = !editor.state.doc.eq(startingDoc) || getDocumentTitle() !== startingTitle
        || getDocument()?.revision !== sentRevision;
      if (data.revision != null && data.revision !== sentRevision) {
        throw new Error("The document changed. Select the text and request a new edit.");
      }
      const operations = data.operations ?? [];
      const changes = data.changes ?? [];
      if (data.intentMismatch || operations.some(({ action, target: proposedTarget, content }) =>
        !matchesIntent(intent, action, proposedTarget?.kind, content))
        || changes.some(({ anchor, replacement }) => !matchesIntent(intent, null, null, replacement, anchor))) {
        throw new Error(`The AI returned a different type of result. Retry ${actionLabels[intent] ?? "your request"}.`);
      }
      if (["rewrite", "continue"].includes(intent) && !operations.length && !changes.length) {
        throw new Error(intent === "rewrite"
          ? "The AI did not produce a replacement. Retry Rewrite selection."
          : "The AI did not produce a continuation. Retry Continue writing.");
      }
      const suggestedTitle = typeof data.suggestedTitle === "string"
        ? data.suggestedTitle.replace(/\s+/gu, " ").trim().slice(0, 160)
        : "";
      const hasTitleProposal = operations.some(({ action }) => action === "set_document_title");
      if (!earlierVersion && canAcceptSuggestedTitle && suggestedTitle && !hasTitleProposal) {
        setDocumentTitle(suggestedTitle);
      }
      if (operations.length || changes.length) {
        reviewRequest = request;
        staleTextRequest = null;
      }
      const operationCount = operations.length
        ? renderOperationProposals(operations, requestSelection, startingDoc, requestScope, startingTitle, request) : 0;
      let changeCount = 0;
      if (!operations.length && changes.length) {
        pendingOperations = [];
        if (!earlierVersion || (selectedRange && request.mappedRange)) {
          const range = request.mappedRange;
          changeCount = intent === "continue"
            ? renderProposals(changes, "cursor", { from: range.to, to: range.to }, request)
            : renderProposals(changes, requestScope, selectedRange ? range : null, request);
        } else {
          staleTextRequest = request;
          paintProposals();
        }
      }
      if (inline && (operationCount || staleTextRequest === request) && panel.hidden) {
        open();
      }
      const count = changeCount + operationCount;
      if (!inline) {
        let blockId = null;
        if (selectedRange && selectedRange.from < selectedRange.to) {
          const end = startingDoc.resolve(selectedRange.to);
          blockId = (end.depth ? end.node(1) : end.nodeBefore)?.attrs.blockId;
        }
        const hasEdits = Boolean(operations.length || changes.length);
        const insertion = data.answer?.trim() && !hasEdits && !earlierVersion ? { documentId: requestDocumentId, blockId } : null;
        const answer = data.answer || (count ? "Review the proposed edit below." : "I couldn't generate a response.");
        appendMessage("assistant", answer, true, {
          referenceNames: target.referenceIds?.map(id => getDocuments().find(note => note.id === id)?.title || "Untitled"),
          followUp: !hasEdits, retry: { instruction, target, conversation, doc: startingDoc },
          insertion, sources: data.sources ?? [], limitedContext: data.limitedContext, sectionsUsed: data.sectionsUsed,
          earlierVersion: earlierVersion && !hasEdits,
        });
      }
      if (count) {
        editStatus.textContent = count === 1 ? "One edit ready for review." : `${count} edits ready for review.`;
      } else if (staleTextRequest === request) {
        editStatus.textContent = "The target passage changed. Regenerate the edit.";
      } else if (inline) {
        editStatus.textContent = "";
        showToast("No edit was suggested for this selection.");
      } else if (operations.length) {
        reportError("The proposed edit could not be validated. Try a more specific request.");
      } else if (changes.length) {
        reportError("Please select the text you want to edit and ask again.");
      }
    } catch (error) {
      if (generation !== requestGeneration || activeDocumentId() !== requestDocumentId) return;
      failedRequest = activeRequest;
      if (!panel.hidden) refreshUsage();
      reportError(error.status === 409 && !error.code
        ? "The document changed. Select the text and request a new edit."
        : error.message || "I couldn't reach the assistant. Please try again.");
    } finally {
      preview?.remove();
      if (generation === requestGeneration) {
        activeRequest = null;
        setRequestPending(false);
        paintProposals();
        if (review.current().progress !== null) updateReview({ progress: null });
        if (!panel.classList.contains("has-error")) updateStatus("Ready");
      }
    }
  }

  function submitFromInput() {
    const instruction = input.value.trim() || (intentPicker.value === "review"
      ? "Check grammar, clarity, repetition, conflicting statements and missing details." : "");
    if (!instruction || requestPending) return;
    let intent = intentPicker.value;
    if (intent === "auto") {
      const command = instruction.replace(politeLeadIn, "");
      const rewrite = rewriteInstruction.test(command);
      const continuing = continueInstruction.test(command);
      if ((rewrite && /\band (?:then )?(?:continue|keep) writing\b/iu.test(command))
          || (continuing && /\band (?:then )?(?:rewrite|replace|rephrase)\b/iu.test(command))) {
        showToast("Choose Rewrite selection to replace the passage or Continue writing to add after it.");
        intentPicker.focus();
        return;
      }
      if (continuing) intent = "continue";
      else if (replyInstruction.test(command)) intent = "reply";
      else if (rewrite && (["selected", "section"].includes(scope) || /\bselected (?:text|passage|sentence|paragraph)\b/iu.test(command))) {
        intent = "rewrite";
      }
    }
    let target = {
      scope, text: scopeText, range: selectionRange, doc: scopeDocument,
      includeContext: contextPicker.value === "document" && ["selected", "section"].includes(scope),
      includeChat: includeChat.checked, intent, referenceIds: composer.references(),
    };
    if (intent === "rewrite" && (!target.range || target.range.from === target.range.to)) {
      const selection = captureSelection();
      if (!selection) {
        showToast("Select the passage you want to rewrite.");
        return;
      }
      target = { ...target, ...selection, includeContext: contextPicker.value === "document" };
    }
    if (intent === "continue" && !target.range) {
      const { doc, selection } = editor.state;
      const point = TextSelection.near(doc.resolve(selection.to), -1);
      if (!(point instanceof TextSelection)) {
        showToast("Place the cursor where you want to continue writing.");
        return;
      }
      target = { ...target, scope: "cursor", range: { from: point.from, to: point.from }, doc };
    }
    void submitInstruction(instruction, target);
  }

  function runSelectionEdit(instruction) {
    const target = captureSelection();
    if (!target) {
      showToast("Select the text you want to edit.");
      return;
    }
    void submitInstruction(instruction, { ...target, intent: "rewrite" }, true);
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
  newChat.addEventListener("click", () => {
    chatHistory.select(currentChats());
    refreshAfterChatChange();
  });
  chatPicker.addEventListener("change", () => {
    chatHistory.select(currentChats(), chatPicker.value);
    refreshAfterChatChange();
  });
  deleteChat.addEventListener("click", () => {
    chatHistory.remove(currentChats());
    refreshAfterChatChange();
  });
  saveChats.addEventListener("change", () => {
    chatHistory.setSaving(currentChats(), saveChats.checked);
    paintChatControls();
  });
  clearSelectionButton.addEventListener("click", () => {
    capturedSelection = null;
    setIntent("auto");
    setScope("document");
    input.focus();
  });
  contextPicker.addEventListener("change", () => {
    if (contextPicker.value === "document") {
      if (scopeDocument?.eq(editor.state.doc)) setScope(scope, scopeText, selectionRange, "document");
      else setScope("document");
      return;
    }
    if (contextPicker.value === "selected") {
      if (capturedSelection?.doc.eq(editor.state.doc)) {
        setScope("selected", capturedSelection.text, capturedSelection.range);
        return;
      }
      showToast("Select text in the note to use it as context.");
      capturedSelection = null;
    } else {
      const fallback = editor.state.selection.head;
      const position = scopeDocument?.eq(editor.state.doc) ? selectionRange?.from ?? fallback : fallback;
      const section = captureSection(position);
      if (section) {
        setScope("section", section.text, section.range);
        return;
      }
      showToast("Place the cursor in a section with text.");
    }
    setScope("document");
  });
  panel.querySelector("#ai-assistant-meeting-notes").addEventListener("click", () => {
    setScope("document");
    setIntent("edit", true);
    input.value = meetingNotesInstruction;
    input.focus();
  });
  button.addEventListener("click", () => panel.hidden ? open() : close());
  selectionContext.querySelectorAll("[data-ai-selection-action]").forEach((action) => {
    action.addEventListener("click", () => {
      setIntent(action.dataset.aiIntent, useIntentOnce || action.dataset.aiIntent !== intentPicker.value);
      input.value = action.dataset.aiSelectionAction;
      input.focus();
    });
  });
  elements.aiAssistantPanel.querySelectorAll("[data-ai-action]").forEach((action) => {
    action.addEventListener("click", () => {
      const intent = action.dataset.aiIntent ?? "edit";
      setIntent(intent, useIntentOnce || intent !== intentPicker.value);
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
    const workspaceId = getWorkspaceId();
    if (contextWorkspaceId === workspaceId && contextDocumentId === documentId && !documentReplaced) return;
    requestGeneration += 1;
    activeRequest?.controller.abort();
    activeRequest = null;
    failedRequest = null;
    requestError.textContent = "";
    window.clearTimeout(botCommandTimer);
    contextDocumentId = documentId;
    contextWorkspaceId = workspaceId;
    completion.cancel();
    composer.reset();
    composer.loadPreferences();
    comments.load();
    if (!panel.hidden && documentId) refreshUsage();
    if (!documentReplaced) updateReview({ changes: [], progress: null, undo: null });
    pendingOperations = [];
    reviewRequest = null;
    staleTextRequest = null;
    compoundUndo = null;
    paintProposals();
    setRequestPending(false);
    editStatus.textContent = "";
    panel.classList.remove("is-working", "has-error");
    input.value = "";
    capturedSelection = null;
    includeChat.checked = false;
    setIntent("auto");
    setScope("document");
    renderHistory();
    panel.classList.remove("has-error");
    updateStatus("Ready");
    if (!documentId) close();
  }

  return { open, close, setDocumentContext };
}
