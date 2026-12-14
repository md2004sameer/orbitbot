import { closeHistory, EditorState, TextSelection } from "./vendor/editor.js?v=34";
import { aiOperationRegistry, editorCommands } from "./editor-commands.js?v=32";

const textMarkNames = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strike: "strike",
  code: "code",
};
const alignments = new Set(["left", "center", "right", "justify"]);
const blockTypes = new Set([
  "paragraph", "heading-1", "heading-2", "heading-3", "bulletList",
  "orderedList", "taskList", "codeBlock", "blockquote", "divider",
  "callout", "table", "image",
]);
const insertionActions = new Set(["insert_content", "insert_block", "create_table", "insert_image"]);
const textActions = new Set(["replace_text", "set_mark"]);

export function normalizeAiOperation(value, id) {
  if (!value || typeof value !== "object" || Array.isArray(value)
      || !Object.hasOwn(aiOperationRegistry, value.action)) return null;
  const target = value.target && typeof value.target === "object" && !Array.isArray(value.target)
    ? value.target : {};
  const attributes = value.attributes && typeof value.attributes === "object" && !Array.isArray(value.attributes)
    ? value.attributes : {};
  const content = typeof value.content === "string" ? value.content : "";
  if (content.length > 10000 || (value.format && value.format !== "markdown" && value.format !== "text")) return null;
  if (target.blockId != null && (typeof target.blockId !== "string" || target.blockId.length > 80)) return null;
  if (target.anchor != null && (typeof target.anchor !== "string" || target.anchor.length > 10000)) return null;
  if (target.beforeBlockId != null && (typeof target.beforeBlockId !== "string" || target.beforeBlockId.length > 80)) return null;
  const summary = typeof value.summary === "string" ? value.summary.slice(0, 300) : "";
  return { ...value, id, target, attributes, content, summary };
}

function findBlock(doc, blockId) {
  if (!blockId) throw new Error("The AI edit has no stable block target.");
  const matches = [];
  doc.descendants((node, position) => {
    if (node.attrs.blockId === blockId) matches.push({ node, position });
  });
  if (matches.length !== 1) throw new Error("A target block changed. Request a fresh edit.");
  return matches[0];
}

function findTopLevelBlock(doc, blockId) {
  let result = null;
  doc.forEach((node, position) => {
    if (node.attrs.blockId === blockId) {
      if (result) throw new Error("A target block is ambiguous. Request a fresh edit.");
      result = { node, position };
    }
  });
  if (!result) throw new Error("A target block changed. Request a fresh edit.");
  return result;
}

function blockRange(doc, position, node, anchor) {
  if (!node.isTextblock) throw new Error("The AI edit target is not a text block.");
  const start = position + 1;
  const text = doc.textBetween(start, start + node.content.size, "\n", () => "\ufffc");
  if (typeof anchor !== "string" || !anchor) throw new Error("The AI edit needs an exact text anchor.");
  const first = text.indexOf(anchor);
  if (first < 0 || text.indexOf(anchor, first + 1) >= 0) {
    throw new Error("The selected text changed or is ambiguous. Request a fresh edit.");
  }
  return { from: start + first, to: start + first + anchor.length };
}

function operationRange(doc, operation, requestSelection) {
  const { target } = operation;
  if (target.kind === "selection" || target.kind === "cursor") {
    if (!requestSelection) throw new Error("The original selection is no longer available.");
    return requestSelection;
  }
  const { node, position } = findBlock(doc, target.blockId);
  return blockRange(doc, position, node, target.anchor);
}

function insertPosition(doc, target, requestSelection) {
  if (target.kind === "selection" || target.kind === "cursor") {
    if (!requestSelection) throw new Error("The original cursor position is no longer available.");
    return requestSelection;
  }
  if (target.kind === "document_end") return { from: doc.content.size, to: doc.content.size };
  if (target.kind === "before_block" || target.kind === "after_block") {
    const { node, position } = findTopLevelBlock(doc, target.blockId);
    const from = target.kind === "before_block" ? position : position + node.nodeSize;
    return { from, to: from };
  }
  throw new Error("The AI edit target is not supported.");
}

export function aiOperationTargetChanged(doc, operation, documentTitle) {
  const { action, target, requestDoc, requestTitle } = operation;
  if (action === "set_document_title") return documentTitle !== requestTitle;
  if (target.kind === "document_end") return false;
  if (target.kind === "selection" || target.kind === "cursor") return !operation.request.mappedRange;
  const affected = [target.blockId];
  if (action === "move_block") affected.push(target.beforeBlockId);
  try {
    return affected.some((id) => !findBlock(requestDoc, id).node.eq(findBlock(doc, id).node));
  } catch {
    return true;
  }
}

function mappedTargetRange(operation) {
  const range = operation.request.mappedRange;
  if (range && operation.target.kind === "cursor") {
    return { from: range.to, to: range.to };
  }
  return range;
}

function verifyTarget(doc, operation, documentTitle) {
  const { action, target, requestDoc, requestSelection, requestScope, requestTitle } = operation;
  if (action === "set_document_title") {
    if (requestScope !== "document" || documentTitle !== requestTitle) {
      throw new Error("The title is outside this request or has changed. Request a fresh edit.");
    }
    return;
  }
  const allowedKinds = insertionActions.has(action)
    ? ["selection", "cursor", "document_end", "before_block", "after_block"]
    : textActions.has(action) ? ["selection", "block"] : ["block"];
  if (!allowedKinds.includes(target.kind)) throw new Error("The editor operation has an invalid target.");
  if (target.kind === "document_end") {
    if (requestScope !== "document") throw new Error("The insertion is outside your selection.");
    return;
  }
  if (["selection", "cursor"].includes(target.kind)) {
    const range = mappedTargetRange(operation);
    if (!range) throw new Error("The target passage changed. Regenerate the edit.");
    return;
  }
  const affected = [target.blockId];
  if (action === "move_block") affected.push(target.beforeBlockId);
  for (const id of affected) {
    if (!findBlock(requestDoc, id).node.eq(findBlock(doc, id).node)) {
      throw new Error("A target block changed. Request a fresh edit.");
    }
  }
  if (requestScope === "document") return;

  const { node, position } = findBlock(requestDoc, target.blockId);
  let range;
  if (target.kind === "before_block" || target.kind === "after_block") {
    range = insertPosition(requestDoc, target, requestSelection);
  } else if (action === "replace_text" || action === "set_mark") {
    range = blockRange(requestDoc, position, node, target.anchor);
  } else {
    const inset = node.isTextblock || node.type.name === "taskItem" ? 1 : 0;
    range = { from: position + inset, to: position + node.nodeSize - inset };
  }
  if (!requestSelection || range.from < requestSelection.from || range.to > requestSelection.to
      || action === "move_block") {
    throw new Error("The proposed change extends outside your selection.");
  }
}

function copyWithoutBlockIds(node) {
  if (node.isText) return node;
  const children = [];
  node.forEach((child) => children.push(copyWithoutBlockIds(child)));
  return node.type.create({ ...node.attrs, blockId: null }, children, node.marks);
}

function createTable(schema, rows, columns, headerRow = false, cellData = []) {
  const tableType = schema.nodes.table;
  const rowType = schema.nodes.tableRow;
  const cellType = schema.nodes.tableCell;
  const headerType = schema.nodes.tableHeader;
  if (!tableType || !rowType || !cellType) throw new Error("Tables are not supported by this editor.");
  if (!Number.isInteger(rows) || rows < 1 || rows > 20
      || !Number.isInteger(columns) || columns < 1 || columns > 10) {
    throw new Error("The requested table size is outside the supported limits.");
  }
  const content = [];
  for (let row = 0; row < rows; row += 1) {
    const rowCells = [];
    for (let column = 0; column < columns; column += 1) {
      const type = headerRow && row === 0 && headerType ? headerType : cellType;
      const value = cellData?.[row]?.[column];
      const paragraph = typeof value === "string" && value.length <= 1000
        ? schema.nodes.paragraph.create({ blockId: null }, value ? schema.text(value) : null)
        : null;
      const cell = paragraph
        ? type.create({ blockId: null }, [paragraph])
        : type.createAndFill({ blockId: null });
      if (!cell) throw new Error("The requested table doesn't fit the editor schema.");
      rowCells.push(cell);
    }
    content.push(rowType.create({ blockId: null }, rowCells));
  }
  return tableType.create({ blockId: null }, content);
}

function blockFromRegistry(schema, operation, parseMarkdown) {
  const blockType = operation.attributes.blockType;
  if (!blockTypes.has(blockType) || !editorCommands.some((entry) => entry.id === blockType)) {
    throw new Error("The requested block type is not available in the editor.");
  }
  if (blockType === "table") {
    return createTable(
      schema,
      operation.attributes.rows ?? 3,
      operation.attributes.columns ?? 3,
      false,
      operation.attributes.cells,
    );
  }
  if (blockType === "image") {
    return createAiImage(schema, operation.attributes);
  }
  if (blockType === "divider") return schema.nodes.horizontalRule.create({ blockId: null });
  const parsed = parseMarkdown(schema, operation.content);
  if (blockType.startsWith("heading-")) {
    const level = Number(blockType.at(-1));
    const text = parsed.nodes.flatMap((node) => node.isTextblock ? node.content.content : []).filter((node) => node.isInline);
    return schema.nodes.heading.create({ level, blockId: null }, text);
  }
  const typeNames = {
    paragraph: "paragraph",
    bulletList: "bulletList",
    orderedList: "orderedList",
    taskList: "taskList",
    codeBlock: "codeBlock",
    blockquote: "blockquote",
    callout: "callout",
  };
  const type = schema.nodes[typeNames[blockType]];
  if (!type) throw new Error("The requested block type is not supported by the editor schema.");
  if (blockType === "paragraph" || blockType === "codeBlock") {
    const text = operation.content.replace(/\r\n?/gu, "\n");
    const child = text ? schema.text(text) : null;
    return type.create({ blockId: null }, child ? [child] : null);
  }
  if (blockType === "blockquote" || blockType === "callout") {
    if (!parsed.nodes.length) throw new Error("Provide content for the requested block.");
    return type.create({ blockId: null }, parsed.nodes);
  }
  const matching = parsed.nodes.filter((node) => node.type === type);
  if (matching.length === 1) return matching[0];
  if (blockType === "bulletList" || blockType === "orderedList" || blockType === "taskList") {
    const listItem = schema.nodes[blockType === "taskList" ? "taskItem" : "listItem"];
    const paragraphs = parsed.nodes.flatMap((node) => node.isTextblock ? [node] : []);
    const items = paragraphs.map((paragraph) => listItem.create(
      blockType === "taskList" ? { checked: false, blockId: null } : { blockId: null },
      paragraph,
    ));
    if (items.length) return type.create({ blockId: null }, items);
  }
  throw new Error("The requested content doesn't match the selected block type.");
}

export function createAiImage(schema, attributes) {
  const source = attributes.src;
  let url;
  try {
    url = new URL(source);
  } catch {
    throw new Error("AI image URLs must be valid HTTPS URLs.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("AI image URLs must be valid HTTPS URLs.");
  }
  const alt = typeof attributes.alt === "string" ? attributes.alt.slice(0, 300) : "";
  const caption = typeof attributes.caption === "string" ? attributes.caption.slice(0, 300) : null;
  return schema.nodes.image.create({ src: url.href, alt, title: null, caption, blockId: null });
}

function findTableCell(tablePosition, table, rowIndex, columnIndex) {
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= table.childCount) {
    throw new Error("The requested table row no longer exists.");
  }
  const row = table.child(rowIndex);
  if (!Number.isInteger(columnIndex) || columnIndex < 0 || columnIndex >= row.childCount) {
    throw new Error("The requested table column no longer exists.");
  }
  let rowPosition = tablePosition + 1;
  for (let index = 0; index < rowIndex; index += 1) rowPosition += table.child(index).nodeSize;
  let cellPosition = rowPosition + 1;
  for (let index = 0; index < columnIndex; index += 1) cellPosition += row.child(index).nodeSize;
  return { row, cell: row.child(columnIndex), position: cellPosition };
}

function ensureSimpleGrid(table) {
  const columns = table.firstChild.childCount;
  table.forEach((row) => {
    if (row.childCount !== columns) throw new Error("Select a table with a consistent number of columns.");
    row.forEach((cell) => {
      if (cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1) {
        throw new Error("Select an unmerged table for this edit.");
      }
    });
  });
}

function applyMarkOperation(transaction, operation, requestSelection) {
  const range = operationRange(transaction.doc, operation, requestSelection);
  if (range.from >= range.to) throw new Error("Select text before applying formatting.");
  const { schema } = transaction.doc.type;
  const { attributes } = operation;
  for (const [attribute, markName] of Object.entries(textMarkNames)) {
    if (typeof attributes[attribute] !== "boolean") continue;
    const mark = schema.marks[markName];
    if (!mark) throw new Error(`The ${attribute} format is unavailable.`);
    if (attributes[attribute]) transaction.addMark(range.from, range.to, mark.create());
    else transaction.removeMark(range.from, range.to, mark);
  }
  if (typeof attributes.color === "string") {
    if (!/^#[0-9a-f]{6}$/iu.test(attributes.color)) throw new Error("The requested text color is invalid.");
    transaction.addMark(range.from, range.to, schema.marks.textStyle.create({ color: attributes.color }));
  }
  if (typeof attributes.highlight === "boolean" || typeof attributes.highlightColor === "string") {
    const mark = schema.marks.highlight;
    if (!mark) throw new Error("Highlight formatting is unavailable.");
    if (attributes.highlight === false) transaction.removeMark(range.from, range.to, mark);
    else {
      const color = attributes.highlightColor || "#fff176";
      if (!/^#[0-9a-f]{6}$/iu.test(color)) throw new Error("The requested highlight color is invalid.");
      transaction.addMark(range.from, range.to, mark.create({ color }));
    }
  }
}

function applyOperation(transaction, operation, context, chain, editor) {
  const { parseMarkdown, replaceText } = context;
  const originalSelection = mappedTargetRange(operation);
  const requestSelection = originalSelection && {
    from: transaction.mapping.map(originalSelection.from, originalSelection.from === originalSelection.to ? 1 : -1),
    to: transaction.mapping.map(originalSelection.to, 1),
  };
  const { schema } = transaction.doc.type;
  const { target, attributes } = operation;
  if (operation.action === "insert_content" || operation.action === "replace_text") {
    const range = operation.action === "replace_text"
      ? operationRange(transaction.doc, operation, requestSelection)
      : insertPosition(transaction.doc, target, requestSelection);
    const anchor = transaction.doc.textBetween(range.from, range.to, "\n", () => "\ufffc");
    const continuation = operation.request.target.intent === "continue";
    const beforeInsertion = transaction.steps.length;
    const position = replaceText(transaction, {
      range, anchor, replacement: operation.content, format: operation.format,
      continuation,
    });
    if (continuation) {
      context.continuationPosition = position ?? transaction.mapping.slice(beforeInsertion).map(range.to, 1);
    }
    return;
  }
  if (operation.action === "set_mark") {
    applyMarkOperation(transaction, operation, requestSelection);
    return;
  }
  if (operation.action === "set_heading") {
    const { node, position } = findBlock(transaction.doc, target.blockId);
    const level = attributes.level;
    if (!node.isTextblock || !Number.isInteger(level) || level < 1 || level > 3 || !schema.nodes.heading) {
      throw new Error("The requested heading level is not supported.");
    }
    const heading = editorCommands.find((command) => command.id === `heading-${level}`);
    if (!heading.execute(chain().setTextSelection(position + 1)).run()) {
      throw new Error("The target cannot be changed into a heading.");
    }
    const updated = transaction.doc.nodeAt(position);
    if (updated?.type !== schema.nodes.heading) throw new Error("The target cannot be changed into a heading.");
    transaction.setNodeMarkup(position, undefined, {
      ...updated.attrs, blockId: node.attrs.blockId, textAlign: node.attrs.textAlign ?? null,
    });
    return;
  }
  if (operation.action === "set_task_checked") {
    const { node, position } = findBlock(transaction.doc, target.blockId);
    if (node.type.name !== "taskItem" || typeof attributes.checked !== "boolean") {
      throw new Error("The target is not a checklist item.");
    }
    transaction.setNodeMarkup(position, undefined, { ...node.attrs, checked: attributes.checked });
    return;
  }
  if (operation.action === "set_alignment") {
    const { node, position } = findBlock(transaction.doc, target.blockId);
    if (!["paragraph", "heading", "blockquote", "callout"].includes(node.type.name)
        || !alignments.has(attributes.alignment)) {
      throw new Error("The requested block alignment is not supported.");
    }
    transaction.setNodeMarkup(position, undefined, { ...node.attrs, textAlign: attributes.alignment });
    return;
  }
  if (operation.action === "insert_block") {
    const range = insertPosition(transaction.doc, target, requestSelection);
    const block = blockFromRegistry(schema, operation, parseMarkdown);
    transaction.replaceWith(range.from, range.to, block);
    return;
  }
  if (operation.action === "delete_block" || operation.action === "duplicate_block"
      || operation.action === "move_block") {
    const source = findTopLevelBlock(transaction.doc, target.blockId);
    if (operation.action === "delete_block") {
      transaction.delete(source.position, source.position + source.node.nodeSize);
      return;
    }
    if (operation.action === "duplicate_block") {
      transaction.insert(source.position + source.node.nodeSize, copyWithoutBlockIds(source.node));
      return;
    }
    const beforeBlockId = target.beforeBlockId;
    const destination = findTopLevelBlock(transaction.doc, beforeBlockId);
    if (source.node === destination.node) throw new Error("A block cannot be moved relative to itself.");
    const sourceEnd = source.position + source.node.nodeSize;
    let insertAt = destination.position + (target.position === "after" ? destination.node.nodeSize : 0);
    if (source.position < insertAt) insertAt -= source.node.nodeSize;
    transaction.delete(source.position, sourceEnd);
    transaction.insert(insertAt, source.node);
    return;
  }
  if (operation.action === "create_table") {
    const range = insertPosition(transaction.doc, target, requestSelection);
    const table = createTable(
      schema,
      attributes.rows ?? 3,
      attributes.columns ?? 3,
      attributes.headerRow === true,
      attributes.cells,
    );
    transaction.replaceWith(range.from, range.to, table);
    return;
  }
  if (operation.action === "update_table_cell" || operation.action === "add_table_row"
      || operation.action === "add_table_column") {
    const { node: table, position: tablePosition } = findTopLevelBlock(transaction.doc, target.blockId);
    if (table.type.name !== "table") throw new Error("The target block is not a table.");
    ensureSimpleGrid(table);
    if (operation.action === "update_table_cell") {
      const cellInfo = findTableCell(tablePosition, table, attributes.row, attributes.column);
      const text = operation.content || attributes.value || "";
      if (typeof text !== "string" || text.length > 10000) throw new Error("The table cell content is invalid.");
      const parsed = parseMarkdown(schema, text);
      const replacement = parsed.nodes.length
        ? cellInfo.cell.type.create(cellInfo.cell.attrs, parsed.nodes)
        : cellInfo.cell.type.createAndFill(cellInfo.cell.attrs);
      if (!replacement) throw new Error("The new table cell doesn't fit the editor schema.");
      transaction.replaceWith(cellInfo.position, cellInfo.position + cellInfo.cell.nodeSize, replacement);
      return;
    }
    const addRow = operation.action === "add_table_row";
    const count = addRow ? table.childCount : table.firstChild.childCount;
    const index = attributes.index ?? count;
    if (!Number.isInteger(index) || index < 0 || index > count || count >= (addRow ? 20 : 10)) {
      throw new Error("The requested table position or size is invalid.");
    }
    const reference = Math.min(index, count - 1);
    const { position } = findTableCell(tablePosition, table, addRow ? reference : 0, addRow ? 0 : reference);
    const selection = TextSelection.near(transaction.doc.resolve(position + 1));
    const command = `add${addRow ? "Row" : "Column"}${index === count ? "After" : "Before"}`;
    // Table commands map positions against their own starting document.
    // Replay their steps into the batch so earlier edits are not mapped twice.
    const state = EditorState.create({ doc: transaction.doc, selection });
    if (!editor.extensionManager.commands[command]()({
      state,
      dispatch: (edit) => {
        for (const step of edit.steps) transaction.step(step);
      },
    })) throw new Error("The requested table edit could not be applied.");
    return;
  }
  if (operation.action === "insert_image") {
    const image = createAiImage(schema, attributes);
    const range = insertPosition(transaction.doc, target, requestSelection);
    transaction.replaceWith(range.from, range.to, image);
    return;
  }
  if (operation.action === "set_image_caption") {
    const { node, position } = findBlock(transaction.doc, target.blockId);
    if (node.type.name !== "image" || typeof attributes.caption !== "string" || attributes.caption.length > 300) {
      throw new Error("The image caption is invalid.");
    }
    transaction.setNodeMarkup(position, undefined, { ...node.attrs, caption: attributes.caption });
    return;
  }
  if (operation.action === "set_document_title") {
    if (typeof operation.content !== "string" || !operation.content.trim() || operation.content.length > 160) {
      throw new Error("The document title must be between 1 and 160 characters.");
    }
    if (typeof context.setDocumentTitle !== "function") {
      throw new Error("Document title editing is unavailable.");
    }
    context.titleChange = operation.content.trim();
    return;
  }
  throw new Error("The AI requested an unsupported editor operation.");
}

function prepareAiOperations(editor, operations, context, afterOperation) {
  const beforeDoc = editor.state.doc;
  const titleBefore = context.getDocumentTitle?.() ?? null;
  for (const operation of operations) verifyTarget(beforeDoc, operation, titleBefore);
  const batch = editor.chain().command(({ tr, chain }) => {
    closeHistory(tr);
    for (const operation of operations) {
      const before = tr.doc;
      applyOperation(tr, operation, context, chain, editor);
      afterOperation?.(operation, before, tr.doc);
    }
    tr.doc.check();
    return true;
  });
  return { batch, beforeDoc, titleBefore };
}

export function previewAiOperations(editor, operations, context) {
  const previews = new Map();
  prepareAiOperations(editor, operations, context, (operation, before, after) => {
    const from = before.content.findDiffStart(after.content);
    if (from === null) return;
    const to = before.content.findDiffEnd(after.content).b;
    if (to <= from) return;
    const nodes = [];
    after.forEach((node, position) => {
      if (position < to && position + node.nodeSize > from) nodes.push(node);
    });
    if (nodes.length) previews.set(operation.id, nodes);
  });
  return previews;
}

export function applyAiOperations(editor, operations, context) {
  if (!operations.length) return null;
  const { batch, beforeDoc, titleBefore } = prepareAiOperations(editor, operations, context);
  if (context.titleChange !== undefined) context.setDocumentTitle(context.titleChange);
  batch.run();
  editor.view.dispatch(closeHistory(editor.state.tr));
  return {
    beforeDoc,
    afterDoc: editor.state.doc,
    titleBefore,
    titleAfter: context.titleChange || null,
    continuationPosition: context.continuationPosition,
  };
}
