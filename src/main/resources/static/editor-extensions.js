import {
  mergeAttributes, Node, StarterKit, Underline, Link, TextStyle, Color,
  Highlight, Placeholder, TaskList, TaskItem, Table, TableRow, TableCell, TableHeader,
  Details, DetailsSummary, DetailsContent, Image, Extension, Plugin, markInputRule,
} from "./vendor/editor.js?v=34";

const stableNodeTypes = new Set([
  "paragraph", "heading", "blockquote", "bulletList", "orderedList", "taskList",
  "listItem", "taskItem", "codeBlock", "table", "tableRow", "tableCell",
  "tableHeader", "callout", "details", "detailsSummary", "detailsContent",
  "horizontalRule", "image",
]);

const StableBlockIds = Extension.create({
  name: "stableBlockIds",
  addGlobalAttributes() {
    return [{
      types: [...stableNodeTypes],
      attributes: {
        blockId: {
          default: null,
          parseHTML: (element) => element.getAttribute("data-block-id"),
          renderHTML: () => ({}),
        },
      },
    }];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction(transactions, oldState, newState) {
        if (oldState.doc === newState.doc && !transactions.some((tr) => tr.getMeta("initializeBlockIds"))) return null;
        const transaction = newState.tr;
        const seen = new Set();
        newState.doc.descendants((node, position) => {
          if (!stableNodeTypes.has(node.type.name)) return;
          const blockId = node.attrs.blockId;
          if (blockId && !seen.has(blockId)) {
            seen.add(blockId);
            return;
          }
          const nextId = crypto.randomUUID();
          seen.add(nextId);
          transaction.setNodeMarkup(position, undefined, { ...node.attrs, blockId: nextId });
        });
        return transaction.docChanged ? transaction.setMeta("addToHistory", false) : null;
      },
    })];
  },
  onCreate() {
    this.editor.view.dispatch(this.editor.state.tr.setMeta("initializeBlockIds", true).setMeta("addToHistory", false));
  },
});

const TextAlignment = Extension.create({
  name: "textAlignment",
  addGlobalAttributes() {
    return [{
      types: ["paragraph", "heading", "blockquote", "callout"],
      attributes: {
        textAlign: {
          default: null,
          parseHTML: (element) => element.style.textAlign || null,
          renderHTML: ({ textAlign }) => textAlign ? { style: `text-align: ${textAlign}` } : {},
        },
      },
    }];
  },
  addCommands() {
    return {
      setTextAlign: (alignment) => ({ commands }) => {
        if (!["left", "center", "right", "justify"].includes(alignment)) return false;
        return ["paragraph", "heading", "blockquote", "callout"]
          .some((type) => commands.updateAttributes(type, { textAlign: alignment }));
      },
      unsetTextAlign: () => ({ commands }) =>
        ["paragraph", "heading", "blockquote", "callout"]
          .some((type) => commands.resetAttributes(type, "textAlign")),
    };
  },
});

const PersistedDetails = Details.extend({
  addNodeView() {
    return ({ editor, getPos, node }) => {
      const dom = document.createElement("div");
      dom.dataset.type = "details";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.contentEditable = "false";
      const contentDOM = document.createElement("div");
      dom.append(toggle, contentDOM);

      function renderOpen(open) {
        dom.classList.toggle("is-open", open);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.setAttribute("aria-label", open ? "Collapse dropdown" : "Expand dropdown");
      }
      renderOpen(Boolean(node.attrs.open));
      toggle.addEventListener("click", () => {
        if (!editor.isEditable) {
          renderOpen(!dom.classList.contains("is-open"));
          return;
        }
        const position = getPos();
        const current = typeof position === "number" ? editor.state.doc.nodeAt(position) : null;
        if (current?.type !== node.type) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(position, undefined, {
          ...current.attrs, open: !current.attrs.open,
        }));
        editor.view.focus();
      });
      return {
        dom, contentDOM,
        update(next) {
          if (next.type !== node.type || !dom.contains(contentDOM) || !dom.contains(toggle)) return false;
          renderOpen(Boolean(next.attrs.open));
          return true;
        },
        ignoreMutation: (mutation) => mutation.type !== "selection" && !contentDOM.contains(mutation.target),
      };
    };
  },
});

const PersistedDetailsContent = DetailsContent.extend({
  addNodeView() {
    return () => {
      const dom = document.createElement("div");
      dom.dataset.type = "detailsContent";
      return { dom, contentDOM: dom };
    };
  },
});

const MarkdownShortcuts = Extension.create({
  name: "orbitbotMarkdownShortcuts",
  addInputRules() {
    const rules = [];
    if (this.editor.schema.marks.bold) rules.push(markInputRule({
        find: /\*\*([^*]+)\*\*$/u,
        type: this.editor.schema.marks.bold,
        getAttributes: (match) => match,
      }), markInputRule({
        find: /__([^_]+)__$/u,
        type: this.editor.schema.marks.bold,
        getAttributes: (match) => match,
      }));
    if (this.editor.schema.marks.italic) rules.push(markInputRule({
        find: /(?<!\*)\*([^*]+)\*$/u,
        type: this.editor.schema.marks.italic,
        getAttributes: (match) => match,
      }), markInputRule({
        find: /(?<!_)_([^_]+)_$/u,
        type: this.editor.schema.marks.italic,
        getAttributes: (match) => match,
      }));
    if (this.editor.schema.marks.code) rules.push(markInputRule({
        find: /`([^`]+)`$/u,
        type: this.editor.schema.marks.code,
        getAttributes: (match) => match,
      }));
    if (this.editor.schema.marks.strike) rules.push(markInputRule({
        find: /~~([^~]+)~~$/u,
        type: this.editor.schema.marks.strike,
        getAttributes: (match) => match,
      }));
    return rules;
  },
});

const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "callout" }), 0];
  },
});


const BodyImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      caption: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-caption"),
        renderHTML: ({ caption }) => caption ? { "data-caption": caption } : {},
      },
    };
  },
  renderText({ node }) {
    return node.attrs.alt || "Image";
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("figure");
      dom.className = "editor-image";
      dom.contentEditable = "false";
      const image = document.createElement("img");
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      const caption = document.createElement("figcaption");
      caption.className = "editor-image-caption";
      caption.contentEditable = "false";
      const failure = document.createElement("figcaption");
      failure.setAttribute("role", "status");
      failure.hidden = true;
      dom.append(image, caption, failure);
      let source = null;
      const update = (current) => {
        image.alt = current.attrs.alt || "";
        image.title = current.attrs.title || "";
        caption.textContent = current.attrs.caption || "";
        caption.hidden = !current.attrs.caption;
        failure.textContent = `Image couldn't load${current.attrs.alt ? `: ${current.attrs.alt}` : ". Check its HTTPS URL."}`;
        if (source !== current.attrs.src) {
          source = current.attrs.src;
          image.hidden = false;
          failure.hidden = true;
          image.src = source;
        }
      };
      image.addEventListener("error", () => { image.hidden = true; failure.hidden = false; dom.classList.add("image-failed"); });
      image.addEventListener("load", () => { image.hidden = false; failure.hidden = true; dom.classList.remove("image-failed"); });
      update(node);
      return {
        dom,
        update(current) { if (current.type.name !== "image") return false; update(current); return true; },
        ignoreMutation: (mutation) => mutation.type !== "selection",
        selectNode: () => dom.classList.add("ProseMirror-selectednode"),
        deselectNode: () => dom.classList.remove("ProseMirror-selectednode"),
      };
    };
  },
});

export function createEditorExtensions() {
  return [
    StableBlockIds,
    TextAlignment,
    MarkdownShortcuts,
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: false, underline: false,
    }),
    Underline,
    Link.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
    TextStyle,
    Color.configure({ types: ["textStyle"] }),
    Highlight.configure({ multicolor: true }),
    Placeholder.configure({ placeholder: "Start writing, or type / for commands" }),
    TaskList,
    TaskItem.extend({
      addAttributes() {
        return {
          ...this.parent?.(),
          dueDate: {
            default: null,
            parseHTML: el => el.getAttribute("data-due"),
            renderHTML: attrs => attrs.dueDate ? { "data-due": attrs.dueDate } : {},
          },
          priority: {
            default: null,
            parseHTML: el => el.getAttribute("data-priority"),
            renderHTML: attrs => attrs.priority ? { "data-priority": attrs.priority } : {},
          },
        };
      },
    }).configure({ nested: true }),
    Callout,
    PersistedDetails.configure({ persist: true }),
    DetailsSummary.configure({ HTMLAttributes: { "aria-label": "Dropdown summary" } }),
    PersistedDetailsContent,
    BodyImage,
    Table.configure({
      resizable: true,
      cellMinWidth: 96,
      lastColumnResizable: true,
      allowTableNodeSelection: true,
    }),
    TableRow,
    TableHeader,
    TableCell,
  ];
}
