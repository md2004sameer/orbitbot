import { AllSelection, Editor, EditorState, TextSelection, closeHistory, createDocument } from "./vendor/editor.js?v=34";
import { createEditorExtensions } from "./editor-extensions.js?v=60";
import { slashCommands, commandIcon } from "./editor-commands.js?v=33";
import { createEditorInsertions } from "./editor-insertions.js?v=33";
import { positionPopup, workspaceBounds, observeEditorLayout } from "./editor-positioning.js?v=32";

let elements;
let textEditor;
let showToast;
let onContentChange;
let onResize;
let toolbarHideTimer = null;
let toolbarPositionFrame = null;
let linkTrigger = null;
let slashRange = null;
let slashMatches = [];
let slashActiveIndex = 0;
let slashQuery = null;
let currentBlock = null;
let activeBlockDrag = null;
let blockDropPosition = null;
let pointerBlockDrag = null;
let activeTable = null;
let insertions = null;

function markdownInlineJson(value) {
  const content = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*]+\*|_[^_]+_|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/gu;
  let cursor = 0;
  let match;
  while ((match = pattern.exec(value)) !== null) {
    if (match.index > cursor) content.push({ type: "text", text: value.slice(cursor, match.index) });
    const token = match[0];
    if (match[2]) {
      content.push({
        type: "text",
        text: match[2],
        marks: [{
          type: "link",
          attrs: { href: match[3], target: "_blank", rel: "noopener noreferrer nofollow", class: null },
        }],
      });
    } else if (token.startsWith("**") || token.startsWith("__")) {
      content.push({ type: "text", text: token.slice(2, -2), marks: [{ type: "bold" }] });
    } else if (token.startsWith("`")) {
      content.push({ type: "text", text: token.slice(1, -1), marks: [{ type: "code" }] });
    } else {
      content.push({ type: "text", text: token.slice(1, -1), marks: [{ type: "italic" }] });
    }
    cursor = pattern.lastIndex;
  }
  if (cursor < value.length) content.push({ type: "text", text: value.slice(cursor) });
  return content;
}

function markdownParagraphJson(value) {
  return { type: "paragraph", content: markdownInlineJson(value) };
}

function markdownTableJson(lines, start) {
  const rows = [];
  let index = start;
  let isHeader = true;
  while (index < lines.length && /^\|.+\|$/u.test(lines[index])) {
    const divider = /^\|[\s:-]+\|(?:[\s:-]+\|)*$/u.test(lines[index]);
    if (!divider) {
      const cells = lines[index].split("|").slice(1, -1).map((cell) => cell.trim());
      rows.push({
        type: "tableRow",
        content: cells.map((cell) => ({
          type: isHeader ? "tableHeader" : "tableCell",
          content: [markdownParagraphJson(cell)],
        })),
      });
      isHeader = false;
    }
    index += 1;
  }
  return { result: rows.length ? { type: "table", content: rows } : null, next: index };
}

function markdownPasteToJson(text) {
  const value = text.replace(/\r\n?/gu, "\n").trim();
  if (!value) return null;
  const markdownPattern = /(^#{1,3}\s|^[-*+]\s|^\d+[.)]\s|^>\s|^```|^\|.+\|$|\[[ xX]\])/mu;
  if (!markdownPattern.test(value)) return null;

  const lines = value.split("\n");
  const content = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }

    const heading = /^(#{1,3})\s+(.+)$/u.exec(line);
    if (heading) {
      content.push({ type: "heading", attrs: { level: heading[1].length }, content: markdownInlineJson(heading[2]) });
      index += 1;
      continue;
    }
    if (line.startsWith("```")) {
      const language = line.slice(3).trim() || null;
      const code = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith("```")) code.push(lines[index++]);
      if (index < lines.length) index += 1;
      content.push({ type: "codeBlock", attrs: { language }, content: code.length ? [{ type: "text", text: code.join("\n") }] : [] });
      continue;
    }
    if (/^\|.+\|$/u.test(line)) {
      const table = markdownTableJson(lines, index);
      if (table.result) content.push(table.result);
      index = table.next;
      continue;
    }
    if (/^[-*]\s+\[([ xX])\]\s+(.+)$/u.test(line)) {
      const items = [];
      while (index < lines.length) {
        const item = /^[-*]\s+\[([ xX])\]\s+(.+)$/u.exec(lines[index]);
        if (!item) break;
        items.push({
          type: "taskItem",
          attrs: { checked: item[1].toLowerCase() === "x" },
          content: [markdownParagraphJson(item[2])],
        });
        index += 1;
      }
      content.push({ type: "taskList", content: items });
      continue;
    }
    if (/^[-*+]\s+(.+)$/u.test(line)) {
      const items = [];
      while (index < lines.length) {
        const item = /^[-*+]\s+(.+)$/u.exec(lines[index]);
        if (!item) break;
        items.push({ type: "listItem", content: [markdownParagraphJson(item[1])] });
        index += 1;
      }
      content.push({ type: "bulletList", content: items });
      continue;
    }
    if (/^\d+[.)]\s+(.+)$/u.test(line)) {
      const items = [];
      let start = 1;
      const startMatch = /^(\d+)/u.exec(line);
      if (startMatch) start = Number.parseInt(startMatch[1], 10);
      while (index < lines.length) {
        const item = /^\d+[.)]\s+(.+)$/u.exec(lines[index]);
        if (!item) break;
        items.push({ type: "listItem", content: [markdownParagraphJson(item[1])] });
        index += 1;
      }
      content.push({ type: "orderedList", attrs: { start, type: null, tight: true }, content: items });
      continue;
    }
    if (line.startsWith("> ")) {
      const quote = [];
      while (index < lines.length && /^>\s?/u.test(lines[index])) {
        quote.push(lines[index].replace(/^>\s?/u, ""));
        index += 1;
      }
      content.push({
        type: "blockquote",
        content: [markdownParagraphJson(quote.join(" "))],
      });
      continue;
    }
    if (/^---+$|^\*\*\*+$|^___+$/.test(line)) {
      content.push({ type: "horizontalRule" });
      index += 1;
      continue;
    }
    const paragraph = [];
    while (index < lines.length && lines[index].trim()
      && !/^(#{1,3}\s|[-*+]\s|^\d+[.)]\s|>\s|```|^\|.+\|$)/u.test(lines[index])) {
      paragraph.push(lines[index].trim());
      index += 1;
    }
    content.push(markdownParagraphJson(paragraph.join(" ")));
  }
  return content.length ? content : null;
}

function updateWritingStats() {
  const characters = textEditor?.getText({ blockSeparator: "\n" }) || "";
  const text = characters.trim();
  const count = text ? text.split(/\s+/u).length : 0;
  elements.wordCount.textContent = `${count} ${count === 1 ? "word" : "words"}`;
  elements.characterCount.textContent =
    `${characters.length} ${characters.length === 1 ? "character" : "characters"}`;
  if (elements.statsPanel.hidden) return;
  const minutes = count / 200;
  elements.readingTime.textContent = minutes > 0 && minutes < 1 ? "Under 1 min" : `${Math.round(minutes)} min`;
  elements.nonSpaceCount.textContent = String(characters.replace(/\s/gu, "").length);
}

function setWritingStatsOpen(open) {
  elements.statsPanel.hidden = !open;
  elements.statsToggle.setAttribute("aria-expanded", String(open));
  if (open) updateWritingStats();
}

function bindWritingStats() {
  const { statsPanel, statsToggle } = elements;
  statsToggle.addEventListener("click", () => setWritingStatsOpen(statsPanel.hidden));
  const dismissOutside = (event) => {
    if (!statsPanel.hidden && !statsToggle.contains(event.target) && !statsPanel.contains(event.target)) {
      setWritingStatsOpen(false);
    }
  };
  document.addEventListener("pointerdown", dismissOutside);
  document.addEventListener("focusin", dismissOutside);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing && !statsPanel.hidden) {
      event.preventDefault();
      setWritingStatsOpen(false);
    }
  }, true);
}

function fuzzyMatches(candidate, query) {
  let candidateIndex = 0;
  for (const character of query) {
    candidateIndex = candidate.indexOf(character, candidateIndex);
    if (candidateIndex === -1) {
      return false;
    }
    candidateIndex += 1;
  }
  return true;
}

function buildColorPalette(palette, colors, kind) {
  for (const color of colors) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "palette-swatch";
    button.dataset.color = color;
    button.setAttribute("aria-label", `${kind} ${color}`);
    button.title = color;
    button.style.setProperty("--swatch-color", color);
    palette.append(button);
  }
  const clearButton = document.createElement("button");
  clearButton.type = "button";
  clearButton.className = "palette-clear";
  clearButton.dataset.clear = "true";
  clearButton.textContent = "Default";
  palette.append(clearButton);
}

function closeFormattingPalettes() {
  elements.textColorPalette.hidden = true;
  elements.highlightPalette.hidden = true;
  elements.toolbar.querySelectorAll("[data-palette]").forEach((button) => {
    button.setAttribute("aria-expanded", "false");
  });
}

function hideFormattingToolbar() {
  window.cancelAnimationFrame(toolbarPositionFrame);
  toolbarPositionFrame = null;
  elements.toolbar.classList.remove("visible");
  elements.toolbar.setAttribute("aria-hidden", "true");
  closeFormattingPalettes();
  window.clearTimeout(toolbarHideTimer);
  toolbarHideTimer = window.setTimeout(() => {
    elements.toolbar.hidden = true;
  }, 140);
}

function renderSlashOptions(query) {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const directMatches = slashCommands.filter((command) =>
    `${command.title} ${command.keywords}`.toLocaleLowerCase().includes(normalizedQuery),
  );
  slashMatches = directMatches.length ? directMatches : slashCommands.filter((command) =>
    [command.title, ...command.keywords.split(" ")].some((alias) => fuzzyMatches(alias.toLocaleLowerCase(), normalizedQuery)),
  );
  slashActiveIndex = Math.min(slashActiveIndex, slashMatches.length - 1);
  elements.slashOptions.replaceChildren();
  elements.slashEmpty.hidden = slashMatches.length > 0;

  slashMatches.forEach((command, index) => {
    const option = document.createElement("button");
    option.type = "button";
    option.id = `slash-command-option-${index}`;
    option.className = "slash-command-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(index === slashActiveIndex));
    option.dataset.commandIndex = String(index);
    option.tabIndex = -1;
    option.classList.toggle("command-group-start", Boolean(command.separator && !normalizedQuery));

    const icon = document.createElement("span");
    icon.className = "slash-command-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = commandIcon(command.icon);

    const copy = document.createElement("span");
    copy.className = "slash-command-copy";
    const title = document.createElement("span");
    title.className = "slash-command-title";
    title.textContent = command.title;
    copy.append(title);
    option.append(icon, copy);
    elements.slashOptions.append(option);
  });

  if (slashMatches.length > 0) {
    textEditor.view.dom.setAttribute("aria-activedescendant", `slash-command-option-${slashActiveIndex}`);
  } else {
    textEditor.view.dom.removeAttribute("aria-activedescendant");
  }
}

function positionSlashMenu() {
  if (!slashRange || !textEditor) {
    return;
  }
  const bounds = workspaceBounds(elements.workspace);
  const dock = document.querySelector("#editor-dock");
  if (!dock.hidden) bounds.bottom = Math.min(bounds.bottom, dock.getBoundingClientRect().top - 8);
  positionPopup(elements.slashMenu, textEditor.view.coordsAtPos(slashRange.from), { bounds });
}

function closeSlashMenu() {
  slashRange = null;
  slashMatches = [];
  slashQuery = null;
  elements.slashMenu.hidden = true;
  textEditor?.view.dom.setAttribute("aria-expanded", "false");
  textEditor?.view.dom.removeAttribute("aria-activedescendant");
}

function syncSlashMenu() {
  if (!textEditor || !textEditor.isFocused || !textEditor.state.selection.empty || textEditor.view.composing
      || textEditor.isActive("codeBlock") || textEditor.isActive("code") || textEditor.isActive("link")
      || !["paragraph", "heading"].includes(textEditor.state.selection.$from.parent.type.name)) {
    closeSlashMenu();
    return;
  }
  const selection = textEditor.state.selection;
  const textBeforeCursor = selection.$from.parent.textBetween(0, selection.$from.parentOffset, "\n", "\ufffc");
  const trigger = /(^|\s)\/([^\n]*)$/u.exec(textBeforeCursor);
  if (!trigger) {
    closeSlashMenu();
    return;
  }

  slashRange = {
    from: selection.$from.start() + trigger.index + trigger[1].length,
    to: selection.from,
  };
  if (trigger[2] !== slashQuery) {
    slashActiveIndex = 0;
    slashQuery = trigger[2];
  }
  elements.slashMenu.hidden = false;
  textEditor.view.dom.setAttribute("aria-expanded", "true");
  renderSlashOptions(trigger[2]);
  positionSlashMenu();
}

function getTopLevelBlocks() {
  const blocks = [];
  textEditor.state.doc.forEach((node, pos) => {
    blocks.push({ node, pos, dom: textEditor.view.nodeDOM(pos) });
  });
  return blocks;
}

function getBlockAtPosition(position) {
  return getTopLevelBlocks().find((block) => block.pos === position) || null;
}

function getBlockFromTarget(target) {
  if (!(target instanceof Element) || !elements.content.contains(target)) {
    return null;
  }
  return getTopLevelBlocks().find((block) => block.dom instanceof Element && block.dom.contains(target)) || null;
}

function getBlockAtSelection() {
  const selection = textEditor.state.selection;
  return getTopLevelBlocks()[selection.$from.index(0)] || null;
}

function blockLabel(node) {
  const labels = {
    blockquote: "quote",
    bulletList: "bullet list",
    callout: "callout",
    codeBlock: "code block",
    horizontalRule: "divider",
    orderedList: "numbered list",
    paragraph: "paragraph",
    details: "dropdown",
    image: "image",
    taskList: "to-do list",
  };
  if (node.type.name === "heading") {
    return `heading ${node.attrs.level}`;
  }
  return labels[node.type.name] || "block";
}

function positionBlockControls() {
  if (!currentBlock?.dom?.isConnected || elements.blockControls.hidden) {
    return;
  }
  const blockBounds = currentBlock.dom.getBoundingClientRect();
  const controlsBounds = elements.blockControls.getBoundingClientRect();
  const left = Math.max(0, blockBounds.left - controlsBounds.width - 7);
  const top = Math.max(
    6,
    Math.min(blockBounds.top, window.innerHeight - controlsBounds.height - 6),
  );
  elements.blockControls.style.left = `${left}px`;
  elements.blockControls.style.top = `${top}px`;
}

function showBlockControls(block) {
  if (!block?.dom?.isConnected || activeBlockDrag) {
    return;
  }
  currentBlock = block;
  elements.blockDragButton.setAttribute("aria-label", `Move ${blockLabel(block.node)} block`);
  elements.blockInsertButton.setAttribute("aria-label", `Add a block after ${blockLabel(block.node)}`);
  elements.blockControls.hidden = false;
  elements.blockControls.classList.add("visible");
  positionBlockControls();
}

function hideBlockControls() {
  if (activeBlockDrag) {
    return;
  }
  currentBlock = null;
  elements.blockControls.classList.remove("visible");
  elements.blockControls.hidden = true;
}

function announceBlockMove(block, direction) {
  const blocks = getTopLevelBlocks();
  const index = blocks.findIndex((entry) => entry.pos === block.pos);
  elements.blockMoveStatus.textContent =
    `${blockLabel(block.node)} moved ${direction}. Position ${index + 1} of ${blocks.length}.`;
}

function reorderBlock(from, targetPosition, direction = null) {
  const state = textEditor.state;
  const node = state.doc.nodeAt(from);
  if (!node) {
    return null;
  }
  const end = from + node.nodeSize;
  if (targetPosition === from || targetPosition === end
      || (targetPosition > from && targetPosition < end)) {
    return null;
  }

  const insertionPosition = targetPosition > from ? targetPosition - node.nodeSize : targetPosition;
  const transaction = state.tr
    .delete(from, end)
    .insert(insertionPosition, node);
  textEditor.view.dispatch(closeHistory(transaction).scrollIntoView());
  textEditor.view.dispatch(closeHistory(textEditor.state.tr));

  const movedBlock = getBlockAtPosition(insertionPosition);
  if (movedBlock) {
    showBlockControls(movedBlock);
    if (direction) {
      announceBlockMove(movedBlock, direction);
    }
  }
  return movedBlock;
}

function moveBlockByDirection(block, direction) {
  const blocks = getTopLevelBlocks();
  const index = blocks.findIndex((entry) => entry.pos === block?.pos);
  if (index < 0 || (direction < 0 && index === 0) || (direction > 0 && index === blocks.length - 1)) {
    return false;
  }
  const targetPosition = direction < 0
    ? blocks[index - 1].pos
    : blocks[index + 1].pos + blocks[index + 1].node.nodeSize;
  return Boolean(reorderBlock(
    block.pos,
    targetPosition,
    direction < 0 ? "up" : "down",
  ));
}

function addBlockAfterCurrent() {
  const block = currentBlock || getBlockAtSelection();
  if (!block) {
    return;
  }
  const position = block.pos + block.node.nodeSize;
  const inserted = textEditor.chain()
    .focus()
    .insertContentAt(position, {
      type: "paragraph",
      content: [{ type: "text", text: "/" }],
    })
    .setTextSelection(position + 2)
    .run();
  if (!inserted) {
    showToast("Couldn't add a block here. Please try again.");
  }
}

function dropTargetAt(clientX, clientY) {
  const editorBounds = elements.editor.getBoundingClientRect();
  if (clientX < editorBounds.left - 48 || clientX > editorBounds.right
      || clientY < editorBounds.top || clientY > editorBounds.bottom) {
    return null;
  }
  const blocks = getTopLevelBlocks().filter((block) => block.dom instanceof Element);
  if (blocks.length === 0) {
    return { position: textEditor.state.doc.content.size, top: elements.content.getBoundingClientRect().top };
  }

  for (const block of blocks) {
    const bounds = block.dom.getBoundingClientRect();
    if (clientY < bounds.top) {
      return { position: block.pos, top: bounds.top };
    }
    if (clientY <= bounds.bottom) {
      return clientY < bounds.top + bounds.height / 2
        ? { position: block.pos, top: bounds.top }
        : { position: block.pos + block.node.nodeSize, top: bounds.bottom };
    }
  }

  const lastBlock = blocks.at(-1);
  const lastBounds = lastBlock.dom.getBoundingClientRect();
  return {
    position: textEditor.state.doc.content.size,
    top: lastBounds.bottom,
  };
}

function updateBlockDropTarget(clientX, clientY) {
  if (!activeBlockDrag) {
    return;
  }
  const target = dropTargetAt(clientX, clientY);
  if (!target || target.position === activeBlockDrag.from
      || target.position === activeBlockDrag.from + activeBlockDrag.nodeSize) {
    blockDropPosition = null;
    elements.blockDropIndicator.hidden = true;
    return;
  }

  blockDropPosition = target.position;
  const contentBounds = elements.content.getBoundingClientRect();
  elements.blockDropIndicator.style.left = `${contentBounds.left}px`;
  elements.blockDropIndicator.style.top = `${target.top}px`;
  elements.blockDropIndicator.style.width = `${contentBounds.width}px`;
  elements.blockDropIndicator.hidden = false;
}

function beginBlockDrag(block) {
  if (!block) {
    return;
  }
  activeBlockDrag = { from: block.pos, nodeSize: block.node.nodeSize };
  elements.blockControls.classList.add("is-dragging");
}

function finishBlockDrag(shouldMove) {
  let movedBlock = null;
  if (shouldMove && activeBlockDrag && blockDropPosition !== null) {
    movedBlock = reorderBlock(activeBlockDrag.from, blockDropPosition);
  }
  activeBlockDrag = null;
  blockDropPosition = null;
  elements.blockControls.classList.remove("is-dragging");
  elements.blockDropIndicator.hidden = true;
  if (movedBlock) {
    showBlockControls(movedBlock);
  } else if (!elements.blockControls.hidden) {
    positionBlockControls();
  }
}

function startPointerBlockDrag(event) {
  if (!pointerBlockDrag || activeBlockDrag) {
    return;
  }
  const distance = Math.hypot(
    event.clientX - pointerBlockDrag.startX,
    event.clientY - pointerBlockDrag.startY,
  );
  if (distance < 7) {
    return;
  }
  beginBlockDrag(pointerBlockDrag.block);
}

function getTableContextAtPosition(position) {
  let context = null;
  textEditor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "table" || pos !== position) {
      return;
    }
    const nodeDom = textEditor.view.nodeDOM(pos);
    const table = nodeDom instanceof Element
      ? (nodeDom.matches("table") ? nodeDom : nodeDom.querySelector("table"))
      : null;
    if (table) {
      context = {
        node,
        pos,
        table,
        wrapper: table.closest(".tableWrapper") || table,
      };
    }
    return false;
  });
  return context;
}

function getTableContextFromTarget(target) {
  if (!(target instanceof Element)) {
    return null;
  }
  const table = target.closest("table") || target.closest(".tableWrapper")?.querySelector("table");
  if (!table) {
    return null;
  }
  let context = null;
  textEditor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "table") {
      return;
    }
    const nodeDom = textEditor.view.nodeDOM(pos);
    if (nodeDom instanceof Element && (nodeDom === table || nodeDom.contains(table))) {
      context = {
        node,
        pos,
        table,
        wrapper: table.closest(".tableWrapper") || table,
      };
      return false;
    }
  });
  return context;
}

function getTableContextFromSelection() {
  const selection = textEditor.state.selection;
  for (let depth = selection.$from.depth; depth > 0; depth -= 1) {
    if (selection.$from.node(depth).type.name === "table") {
      return getTableContextAtPosition(selection.$from.before(depth));
    }
  }
  return null;
}

function closeTableActionsMenu(returnFocus = false) {
  elements.tableActionsMenu.hidden = true;
  elements.tableActionsTrigger.setAttribute("aria-expanded", "false");
  if (returnFocus) {
    elements.tableActionsTrigger.focus();
  }
}

function hideTableControls() {
  activeTable = null;
  closeTableActionsMenu();
  elements.tableControls.classList.remove("visible");
  elements.tableControls.hidden = true;
  elements.tableAddRow.hidden = true;
  elements.tableAddColumn.hidden = true;
}

function positionTableControls() {
  if (!activeTable?.wrapper?.isConnected || elements.tableControls.hidden) {
    return;
  }
  const bounds = activeTable.wrapper.getBoundingClientRect();
  const triggerBounds = elements.tableControls.getBoundingClientRect();
  const padding = 6;
  const left = Math.max(
    padding,
    Math.min(bounds.right - triggerBounds.width, window.innerWidth - triggerBounds.width - padding),
  );
  // Mobile tables reserve a header so the menu doesn't cover the preceding text.
  const headerPadding = Number.parseFloat(window.getComputedStyle(activeTable.wrapper).paddingTop) || 0;
  const above = bounds.top + headerPadding - triggerBounds.height - 5;
  elements.tableControls.style.left = `${left}px`;
  elements.tableControls.style.top = `${above >= padding ? above : Math.min(bounds.top + 5, window.innerHeight - triggerBounds.height - padding)}px`;

  const rowBounds = elements.tableAddRow.getBoundingClientRect();
  const rowLeft = Math.max(
    padding,
    Math.min(bounds.left + (bounds.width - rowBounds.width) / 2, window.innerWidth - rowBounds.width - padding),
  );
  elements.tableAddRow.style.left = `${rowLeft}px`;
  elements.tableAddRow.style.top = `${Math.max(padding, Math.min(bounds.bottom - rowBounds.height / 2, window.innerHeight - rowBounds.height - padding))}px`;

  const columnBounds = elements.tableAddColumn.getBoundingClientRect();
  elements.tableAddColumn.style.left = `${Math.max(padding, Math.min(bounds.right - columnBounds.width / 2, window.innerWidth - columnBounds.width - padding))}px`;
  elements.tableAddColumn.style.top = `${Math.max(padding, Math.min(bounds.top + (bounds.height - columnBounds.height) / 2, window.innerHeight - columnBounds.height - padding))}px`;
  if (!elements.tableActionsMenu.hidden) {
    positionTableMenu();
  }
}

function positionTableMenu() {
  const controlBounds = elements.tableControls.getBoundingClientRect();
  const menuBounds = elements.tableActionsMenu.getBoundingClientRect();
  const padding = 8;
  const left = Math.max(
    padding,
    Math.min(controlBounds.right - menuBounds.width, window.innerWidth - menuBounds.width - padding),
  );
  const below = controlBounds.bottom + 5;
  const top = below + menuBounds.height <= window.innerHeight - padding
    ? below
    : Math.max(padding, controlBounds.top - menuBounds.height - 5);
  elements.tableActionsMenu.style.left = `${left}px`;
  elements.tableActionsMenu.style.top = `${top}px`;
}

function showTableControls(context) {
  if (!context?.wrapper?.isConnected) {
    hideTableControls();
    return;
  }
  if (activeTable?.pos !== context.pos) {
    closeTableActionsMenu();
  }
  activeTable = context;
  elements.tableControls.hidden = false;
  elements.tableAddRow.hidden = false;
  elements.tableAddColumn.hidden = false;
  elements.tableControls.classList.add("visible");
  positionTableControls();
}

function addParagraphAfterTable() {
  if (!activeTable) {
    return;
  }
  const position = activeTable.pos + activeTable.node.nodeSize;
  const inserted = textEditor.chain()
    .focus()
    .insertContentAt(position, { type: "paragraph" })
    .setTextSelection(position + 1)
    .run();
  if (!inserted) {
    showToast("Couldn't add a paragraph after this table.");
  }
}

function runTableAction(action) {
  if (!activeTable) {
    return;
  }
  closeTableActionsMenu();
  if (action === "addParagraphAfterTable") {
    addParagraphAfterTable();
    return;
  }

  const command = {
    addRowBefore: "addRowBefore",
    addRowAfter: "addRowAfter",
    deleteRow: "deleteRow",
    addColumnBefore: "addColumnBefore",
    addColumnAfter: "addColumnAfter",
    deleteColumn: "deleteColumn",
    toggleHeaderRow: "toggleHeaderRow",
    deleteTable: "deleteTable",
  }[action];
  if (!command) {
    return;
  }
  const changed = textEditor.chain().focus()[command]().run();
  if (!changed) {
    showToast("Couldn't update the table. Select a cell and try again.");
  }
  if (action === "deleteTable") {
    hideTableControls();
  }
}

function moveSlashSelection(offset) {
  if (slashMatches.length === 0) {
    return;
  }
  slashActiveIndex = (slashActiveIndex + offset + slashMatches.length) % slashMatches.length;
  elements.slashOptions.querySelectorAll(".slash-command-option").forEach((option, index) => {
    option.setAttribute("aria-selected", String(index === slashActiveIndex));
  });
  textEditor.view.dom.setAttribute("aria-activedescendant", `slash-command-option-${slashActiveIndex}`);
  elements.slashOptions.children[slashActiveIndex].scrollIntoView({ block: "nearest" });
}

function runSlashCommand(index) {
  const command = slashMatches[index];
  if (!command || !slashRange) {
    return;
  }
  const range = slashRange;
  closeSlashMenu();
  if (!insertions.run(command.id, { slashRange: range })) {
    showToast(`Couldn't insert ${command.title.toLocaleLowerCase()} here.`);
  }
}

function positionFormattingToolbar() {
  if (!textEditor || textEditor.state.selection.empty) {
    hideFormattingToolbar();
    return;
  }
  const { from, to } = textEditor.state.selection;
  const start = textEditor.view.coordsAtPos(from);
  const end = textEditor.view.coordsAtPos(to);
  const bounds = workspaceBounds(elements.workspace);
  elements.toolbar.style.maxWidth = `${Math.max(0, bounds.width - 24)}px`;
  const toolbarBounds = elements.toolbar.getBoundingClientRect();
  positionPopup(elements.toolbar, {
    left: (start.left + end.right) / 2 - toolbarBounds.width / 2,
    top: Math.min(start.top, end.top), bottom: Math.max(start.bottom, end.bottom),
  }, { bounds, above: true });
}

function updateFormattingToolbar() {
  if (!textEditor || textEditor.state.selection.empty
      || (!textEditor.isFocused && !elements.toolbar.contains(document.activeElement)
        && linkTrigger?.closest(".formatting-toolbar") !== elements.toolbar)) {
    hideFormattingToolbar();
    return;
  }

  const selection = textEditor.state.selection;
  elements.toolbar.querySelector(".toolbar-ai-actions").hidden =
    !(selection instanceof TextSelection || selection instanceof AllSelection);
  window.clearTimeout(toolbarHideTimer);
  elements.toolbar.hidden = false;
  elements.toolbar.setAttribute("aria-hidden", "false");
  positionFormattingToolbar();
  window.cancelAnimationFrame(toolbarPositionFrame);
  toolbarPositionFrame = window.requestAnimationFrame(() => elements.toolbar.classList.add("visible"));
  elements.toolbar.querySelectorAll("[data-format]").forEach((button) => {
    const format = button.dataset.format;
    const active = format === "link"
      ? textEditor.isActive("link")
      : format === "color"
        ? Boolean(textEditor.getAttributes("textStyle").color)
        : format === "highlight"
          ? textEditor.isActive("highlight")
          : textEditor.isActive(format);
    button.setAttribute("aria-pressed", String(active));
  });
  elements.toolbar.querySelectorAll("[data-heading]").forEach((button) => {
    button.setAttribute("aria-pressed", String(
      textEditor.isActive("heading", { level: Number(button.dataset.heading) }),
    ));
  });
  elements.toolbar.querySelector('[data-palette="text"]').setAttribute(
    "aria-pressed",
    String(Boolean(textEditor.getAttributes("textStyle").color)),
  );
  elements.toolbar.querySelector('[data-palette="highlight"]').setAttribute(
    "aria-pressed",
    String(textEditor.isActive("highlight")),
  );
}

function closeLinkEditor() {
  if (!linkTrigger) return;
  linkTrigger.setAttribute("aria-expanded", "false");
  linkTrigger = null;
  elements.linkEditor.hidden = true;
}

function positionLinkEditor() {
  if (!linkTrigger) return;
  const above = linkTrigger === elements.dockLink;
  const { left } = linkTrigger.getBoundingClientRect();
  const { top, bottom } = (above ? linkTrigger.parentElement : elements.toolbar).getBoundingClientRect();
  positionPopup(elements.linkEditor, { left, top, bottom }, {
    bounds: workspaceBounds(elements.workspace), above,
  });
}

function editLink(trigger) {
  const alreadyOpen = linkTrigger === trigger;
  closeLinkEditor();
  if (alreadyOpen) {
    textEditor.commands.focus(undefined, { scrollIntoView: false });
    return;
  }
  insertions.closeMenu();
  closeSlashMenu();
  closeFormattingPalettes();
  if (trigger === elements.dockLink) hideFormattingToolbar();
  linkTrigger = trigger;
  const href = textEditor.getAttributes("link").href || "";
  elements.linkInput.value = href;
  elements.linkInput.setCustomValidity("");
  elements.linkText.value = "";
  elements.linkText.hidden = !textEditor.state.selection.empty || Boolean(href);
  elements.linkEditor.querySelector('[data-action="remove-link"]').hidden = !href;
  elements.linkEditor.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  positionLinkEditor();
  elements.linkInput.focus();
}

function applyLink(href) {
  const url = href.trim();
  if (url && !textEditor.can().setLink({ href: url })) {
    elements.linkInput.setCustomValidity("Enter a valid link URL.");
    elements.linkInput.reportValidity();
    return;
  }
  const chain = textEditor.chain().focus().extendMarkRange("link");
  if (url && !elements.linkText.hidden) {
    chain.insertContent({
      type: "text", text: elements.linkText.value.trim() || url,
      marks: [{ type: "link", attrs: { href: url } }],
    }).run();
  } else if (url) {
    chain.setLink({ href: url }).run();
  } else {
    chain.unsetLink().run();
  }
  closeLinkEditor();
  updateFormattingToolbar();
}

function applyToolbarAction(button) {
  if (button.dataset.heading) {
    textEditor.chain().focus()
      .toggleHeading({ level: Number(button.dataset.heading) })
      .run();
    return;
  }

  const command = {
    bold: "toggleBold",
    italic: "toggleItalic",
    underline: "toggleUnderline",
    strike: "toggleStrike",
    code: "toggleCode",
  }[button.dataset.format];
  if (command) {
    textEditor.chain().focus()[command]().run();
  } else if (button.dataset.format === "link") {
    editLink(button);
  }
}

function bindFormattingToolbar() {
  buildColorPalette(
    elements.textColorPalette,
    ["#37352f", "#9b9a97", "#d44c47", "#d9730d", "#cb912f", "#448361", "#337ea9", "#9065b0"],
    "Text color",
  );
  buildColorPalette(
    elements.highlightPalette,
    ["#fef3c7", "#fde2e2", "#e4f2e7", "#e2efff", "#eee5f8", "#f0efed"],
    "Highlight",
  );

  elements.toolbar.addEventListener("mousedown", (event) => {
    if (!event.target.closest("input, select")) {
      event.preventDefault();
    }
  });
  elements.toolbar.addEventListener("click", (event) => {
    const paletteButton = event.target.closest("[data-palette]");
    if (paletteButton) {
      const palette = paletteButton.dataset.palette === "text"
        ? elements.textColorPalette
        : elements.highlightPalette;
      const wasOpen = !palette.hidden;
      closeFormattingPalettes();
      palette.hidden = wasOpen;
      paletteButton.setAttribute("aria-expanded", String(!wasOpen));
      return;
    }

    const swatch = event.target.closest(".palette-swatch, .palette-clear");
    if (swatch) {
      const palette = swatch.closest(".toolbar-palette");
      if (palette === elements.textColorPalette) {
        const chain = textEditor.chain().focus();
        (swatch.dataset.clear ? chain.unsetColor() : chain.setColor(swatch.dataset.color)).run();
      } else {
        const chain = textEditor.chain().focus();
        (swatch.dataset.clear ? chain.unsetHighlight() : chain.setHighlight({ color: swatch.dataset.color })).run();
      }
      closeFormattingPalettes();
      updateFormattingToolbar();
      return;
    }

    const button = event.target.closest("[data-format], [data-heading]");
    if (button) {
      applyToolbarAction(button);
    }
  });
  elements.linkEditor.addEventListener("submit", (event) => {
    event.preventDefault();
    applyLink(elements.linkInput.value);
  });
  elements.linkEditor.querySelector("[data-action='remove-link']").addEventListener("click", () => {
    applyLink("");
  });
  elements.linkInput.addEventListener("input", () => elements.linkInput.setCustomValidity(""));
  elements.linkEditor.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    closeLinkEditor();
    textEditor.commands.focus(undefined, { scrollIntoView: false });
  });
  elements.linkEditor.addEventListener("focusout", (event) => {
    if (event.relatedTarget && !elements.linkEditor.contains(event.relatedTarget)) closeLinkEditor();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!linkTrigger?.contains(event.target) && !elements.linkEditor.contains(event.target)) closeLinkEditor();
  });
}

export function initializeEditorUi(options) {
  elements = options.elements;
  showToast = options.showToast;
  onContentChange = options.onContentChange;
  onResize = options.onResize;

document.addEventListener("pointerdown", (event) => {
  if (!elements.tableControls.contains(event.target) && !elements.tableActionsMenu.hidden) {
    closeTableActionsMenu();
  }
});
elements.slashMenu.addEventListener("mousedown", (event) => {
  if (event.target.closest(".slash-command-option")) {
    event.preventDefault();
  }
});
elements.slashMenu.addEventListener("click", (event) => {
  const option = event.target.closest(".slash-command-option");
  if (option) {
    runSlashCommand(Number(option.dataset.commandIndex));
  }
});
elements.tableControls.addEventListener("mousedown", (event) => {
  if (event.target.closest("button")) {
    event.preventDefault();
  }
});
elements.tableActionsTrigger.addEventListener("click", () => {
  const opening = elements.tableActionsMenu.hidden;
  elements.tableActionsMenu.hidden = !opening;
  elements.tableActionsTrigger.setAttribute("aria-expanded", String(opening));
  if (opening) {
    positionTableMenu();
    elements.tableActionsMenu.querySelector("[role='menuitem']").focus();
  }
});
elements.tableActionsMenu.addEventListener("click", (event) => {
  const action = event.target.closest("[data-table-action]");
  if (action) {
    runTableAction(action.dataset.tableAction);
  }
});
elements.tableActionsMenu.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeTableActionsMenu(true);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
    return;
  }
  event.preventDefault();
  const items = Array.from(elements.tableActionsMenu.querySelectorAll("[role='menuitem']"));
  const currentIndex = items.indexOf(document.activeElement);
  const offset = event.key === "ArrowDown" ? 1 : -1;
  items[(currentIndex + offset + items.length) % items.length].focus();
});
for (const control of [elements.tableControls, elements.tableAddRow, elements.tableAddColumn]) {
  control.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") {
      return;
    }
    if (
      !elements.content.contains(event.relatedTarget)
      && !elements.tableControls.contains(event.relatedTarget)
      && !elements.tableAddRow.contains(event.relatedTarget)
      && !elements.tableAddColumn.contains(event.relatedTarget)
      && !elements.tableActionsMenu.contains(document.activeElement)
    ) {
      hideTableControls();
    }
  });
}
for (const button of [elements.tableAddRow, elements.tableAddColumn]) {
  button.addEventListener("mousedown", (event) => event.preventDefault());
}
elements.tableAddRow.addEventListener("click", () => {
  if (!textEditor.chain().focus().addRowAfter().run()) {
    showToast("Couldn't add a row. Select a table cell and try again.");
  }
});
elements.tableAddColumn.addEventListener("click", () => {
  if (!textEditor.chain().focus().addColumnAfter().run()) {
    showToast("Couldn't add a column. Select a table cell and try again.");
  }
});
elements.blockControls.addEventListener("mousedown", (event) => {
  if (!event.target.closest(".block-drag-button")) {
    event.preventDefault();
  }
});
elements.blockInsertButton.addEventListener("click", addBlockAfterCurrent);
elements.blockDragButton.addEventListener("keydown", (event) => {
  if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) {
    return;
  }
  event.preventDefault();
  moveBlockByDirection(currentBlock, event.key === "ArrowUp" ? -1 : 1);
});
elements.blockDragButton.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0 || !currentBlock) {
    return;
  }
  event.preventDefault();
  pointerBlockDrag = {
    block: currentBlock,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
  };
  elements.blockDragButton.setPointerCapture(event.pointerId);
});
elements.blockDragButton.addEventListener("pointermove", (event) => {
  if (!pointerBlockDrag || event.pointerId !== pointerBlockDrag.pointerId) {
    return;
  }
  event.preventDefault();
  startPointerBlockDrag(event);
  updateBlockDropTarget(event.clientX, event.clientY);
});
elements.blockDragButton.addEventListener("pointerup", (event) => {
  if (!pointerBlockDrag || event.pointerId !== pointerBlockDrag.pointerId) {
    return;
  }
  updateBlockDropTarget(event.clientX, event.clientY);
  finishBlockDrag(Boolean(activeBlockDrag));
  pointerBlockDrag = null;
});
elements.blockDragButton.addEventListener("pointercancel", () => {
  if (pointerBlockDrag) {
    finishBlockDrag(false);
    pointerBlockDrag = null;
  }
});
elements.blockControls.addEventListener("pointerleave", (event) => {
  if (!elements.content.contains(event.relatedTarget) && !textEditor.isFocused) {
    hideBlockControls();
  }
});
elements.content.addEventListener("pointermove", (event) => {
  const tableContext = getTableContextFromTarget(event.target);
  if (tableContext) {
    showTableControls(tableContext);
  } else if (!elements.tableActionsMenu.contains(document.activeElement)) {
    hideTableControls();
  }
  if (!activeBlockDrag && !pointerBlockDrag) {
    const block = getBlockFromTarget(event.target);
    if (block) {
      showBlockControls(block);
    }
  }
});
elements.content.addEventListener("pointerleave", (event) => {
  if (event.pointerType === "touch") {
    return;
  }
  if (
    !elements.tableControls.contains(event.relatedTarget)
    && !elements.tableAddRow.contains(event.relatedTarget)
    && !elements.tableAddColumn.contains(event.relatedTarget)
    && !elements.tableActionsMenu.contains(document.activeElement)
  ) {
    hideTableControls();
  }
  if (
    !elements.blockControls.contains(event.relatedTarget)
    && !textEditor.isFocused
  ) {
    hideBlockControls();
  }
});
textEditor = new Editor({
  element: elements.content,
  extensions: createEditorExtensions(),
  editorProps: {
    scrollThreshold: { top: 70, bottom: 110, left: 12, right: 12 },
    scrollMargin: { top: 80, bottom: 130, left: 12, right: 12 },
    handlePaste(view, event) {
      if (event.clipboardData?.getData("text/html")) return false;
      const text = event.clipboardData?.getData("text/plain") || "";
      const content = markdownPasteToJson(text);
      if (!content) return false;
      event.preventDefault();
      textEditor.chain().focus().insertContent(content).run();
      return true;
    },
    attributes: {
      class: "tiptap-content",
      role: "textbox",
      "aria-label": "Document body",
      "aria-multiline": "true",
      "aria-describedby": "block-move-help",
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown Alt+Enter Alt+F10",
      "data-placeholder": "Start writing, or type / for commands",
      spellcheck: "true",
    },
    handleKeyDown(_view, event) {
      if (event.isComposing || event.keyCode === 229 || _view.composing) return false;
      if (event.altKey && event.key === "F10") {
        event.preventDefault();
        insertions.focusToolbar();
        return true;
      }
      if (slashRange) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          moveSlashSelection(1);
          return true;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          moveSlashSelection(-1);
          return true;
        }
        if (event.key === "Enter" && slashMatches.length > 0) {
          event.preventDefault();
          runSlashCommand(slashActiveIndex);
          return true;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          closeSlashMenu();
          return true;
        }
      }
      if (event.altKey && !event.metaKey && !event.ctrlKey
          && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        event.preventDefault();
        moveBlockByDirection(getBlockAtSelection(), event.key === "ArrowUp" ? -1 : 1);
        return true;
      }
      if (event.altKey && !event.metaKey && !event.ctrlKey && event.key === "Enter") {
        event.preventDefault();
        addBlockAfterCurrent();
        return true;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter"
          && getTableContextFromSelection()) {
        event.preventDefault();
        addParagraphAfterTable();
        return true;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "k") {
        if (textEditor.state.selection.empty && !textEditor.isActive("link")) {
          return false;
        }
        event.preventDefault();
        editLink(elements.dockLink);
        return true;
      }
      return false;
    },
  },
  onUpdate() {
    updateWritingStats();
    updateFormattingToolbar();
    onContentChange();
    syncSlashMenu();
    insertions?.layout();
    if (textEditor.isFocused) {
      showBlockControls(getBlockAtSelection());
      showTableControls(getTableContextFromSelection());
    }
  },
  onSelectionUpdate() {
    updateFormattingToolbar();
    syncSlashMenu();
    insertions?.layout();
    if (textEditor.isFocused) {
      showBlockControls(getBlockAtSelection());
      showTableControls(getTableContextFromSelection());
    }
  },
  onFocus() {
    updateFormattingToolbar();
    syncSlashMenu();
    showBlockControls(getBlockAtSelection());
    showTableControls(getTableContextFromSelection());
  },
  onBlur() {
    window.setTimeout(() => {
      if (textEditor.isFocused) return;
      if (!elements.toolbar.contains(document.activeElement) && !elements.linkEditor.contains(document.activeElement)) {
        hideFormattingToolbar();
      }
      if (!elements.slashMenu.contains(document.activeElement)) {
        closeSlashMenu();
      }
      if (!elements.blockControls.contains(document.activeElement)) {
        hideBlockControls();
      }
      if (
        !elements.tableControls.contains(document.activeElement)
        && !elements.tableAddRow.contains(document.activeElement)
        && !elements.tableAddColumn.contains(document.activeElement)
      ) {
        hideTableControls();
      }
    }, 0);
  },
});
bindFormattingToolbar();
bindWritingStats();
insertions = createEditorInsertions({
  elements, editor: textEditor, getDocumentId: options.getDocumentId, showToast,
  closeEditorMenus: () => { closeSlashMenu(); hideFormattingToolbar(); closeLinkEditor(); },
  applyFormatting: applyToolbarAction,
});
elements.content.addEventListener("compositionstart", closeSlashMenu);
elements.content.addEventListener("compositionend", () => window.requestAnimationFrame(syncSlashMenu));
textEditor.view.dom.setAttribute("aria-controls", "slash-command-menu");
window.addEventListener("resize", onResize);
observeEditorLayout(elements, () => {
  const obscured = Boolean(document.querySelector("dialog[open]")) || elements.appShell.classList.contains("mobile-sidebar-open");
  if (obscured) {
    hideFormattingToolbar(); closeLinkEditor(); closeSlashMenu(); hideBlockControls(); hideTableControls();
    setWritingStatsOpen(false);
  }
  if (!elements.toolbar.hidden) {
    positionFormattingToolbar();
  }
  if (!elements.slashMenu.hidden) {
    positionSlashMenu();
  }
  positionBlockControls();
  positionTableControls();
  insertions.layout();
  positionLinkEditor();
});

  return {
    editor: textEditor,
    loadDocument(content, switched, structure) {
      if (switched) setWritingStatsOpen(false);
      const { schema, options } = textEditor;
      let doc;
      if (structure?.type === "doc") {
        try {
          doc = createDocument(structure, schema, options.parseOptions, { errorOnInvalidContent: true });
        } catch {
          // Existing notes retain an HTML copy when their JSON uses an older schema.
        }
      }
      doc ??= createDocument(content, schema, options.parseOptions);
      if (!switched && textEditor.state.doc.eq(doc)) return false;
      // Let editor plugins repair the incoming content before resetting history.
      textEditor.chain().setMeta("addToHistory", false).setContent(doc, { emitUpdate: false }).run();
      const loaded = textEditor.state;
      textEditor.view.updateState(EditorState.create({ doc: loaded.doc, plugins: loaded.plugins }));
      return true;
    },
    hideBlockControls,
    hideFormattingToolbar() {
      hideFormattingToolbar();
      closeLinkEditor();
    },
    hideTableControls,
    updateWritingStats,
    phoneBlockMenu(menu) {
      const block = currentBlock;
      if (!block) return;
      menu("Block actions", [
        ["Insert below", addBlockAfterCurrent],
        ["Move up", () => moveBlockByDirection(block, -1)],
        ["Move down", () => moveBlockByDirection(block, 1)],
      ]);
    },
    syncDocument: insertions.syncDocument,
  };
}
