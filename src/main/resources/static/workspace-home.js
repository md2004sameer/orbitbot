import { $, node, button, pathFor, labelFor, relativeTime, wireDialog, notePicker } from "./workspace-helpers.js?v=61";

export function createWorkspaceHome({ getDocuments, getUser, getActiveId, controller, onOpenDocument, onToggleFavorite, contentToPlainText }) {
  const finder = wireDialog($("#space-finder"));
  const actions = wireDialog($("#space-actions"));
  const collections = $("#home-collections");
  const cache = new WeakMap();
  let workspaceId, layout;
  let section = "recent";

  function textFor(entry) {
    const cached = cache.get(entry);
    if (cached && cached.source === entry.content) return cached.text;
    const text = contentToPlainText(entry.content || "").trim();
    cache.set(entry, { source: entry.content, text });
    return text;
  }

  function search() {
    const mobile = matchMedia("(max-width: 760px)").matches;
    const input = $("#space-query");
    const filters = $("#phone-filters");
    const recent = $("#phone-recent");
    const key = "orbitbot:recent-search:" + workspaceId;
    let queries = [];
    let filter = "All";
    if (mobile) {
      try { queries = JSON.parse(sessionStorage.getItem(key) || "[]"); } catch {}
      if (!Array.isArray(queries)) queries = [];
      function showRecent() {
        recent.hidden = !queries.length || Boolean(input.value);
        recent.replaceChildren(...queries.map(query => button(query, () => {
          input.value = query;
          input.dispatchEvent(new Event("input"));
          input.focus();
        })), button("Clear history", () => {
          queries = [];
          try { sessionStorage.removeItem(key); } catch {}
          showRecent();
        }));
      }
      filters.replaceChildren(...["All", "Favorites", "Projects", "Folders"].map(label => {
        const item = button(label, () => {
          filter = label;
          for (const option of filters.children) option.setAttribute("aria-pressed", String(option === item));
          input.oninput();
        });
        item.setAttribute("aria-pressed", String(filter === label));
        return item;
      }));
      input.value = "";
      showRecent();
      input.addEventListener("input", showRecent);
      finder.addEventListener("close", () => {
        input.removeEventListener("input", showRecent);
        recent.replaceChildren();
        filters.replaceChildren();
      }, { once:true });
    }
    notePicker(finder, getDocuments(), textFor, entry => {
      const query = input.value.trim();
      if (mobile && query) {
        try { sessionStorage.setItem(key, JSON.stringify([query, ...queries.filter(q => q !== query)].slice(0, 4))); } catch {}
      }
      onOpenDocument(entry.id);
    }, entry => filter === "All" || (filter === "Favorites" ? entry.favorite
      : entry.kind === (filter === "Projects" ? "project" : "folder")));
  }
  $("#space-search").onclick = search;
  $("#space-search kbd").textContent = /Mac|iPhone|iPad/u.test(navigator.platform) ? "⌘ K" : "Ctrl K";

  function organize(id) {
    const items = getDocuments();
    const entry = items.find(item => item.id === id);
    if (!entry) return;
    const title = $("#space-action-title");
    title.textContent = labelFor(entry, textFor(entry));
    const list = actions.querySelector(".space-results");
    const choice = (text, handler) => button(text, () => { actions.close(); handler(); });
    list.replaceChildren(
      choice("Rename", () => controller.renameDocument(id)),
      choice("Duplicate", () => controller.duplicateDocument(id)),
      button("Move to…", () => {
        title.textContent = "Move to";
        list.replaceChildren(choice("Workspace root", () => controller.moveDocument(id, null)));
        const excluded = new Set([id]);
        const byId = new Map(items.map(item => [item.id, item]));
        for (const candidate of items) {
          let parent = candidate;
          const seen = new Set();
          while (parent && !seen.has(parent.id) && !excluded.has(parent.id)) {
            seen.add(parent.id);
            parent = byId.get(parent.parentId);
          }
          if (parent) continue;
          const path = [pathFor(candidate, byId), labelFor(candidate, textFor(candidate))].filter(Boolean).join(" / ");
          list.append(choice(path, () => controller.moveDocument(id, candidate.id)));
        }
        list.firstChild.focus();
      }),
      choice("Archive", () => controller.archiveDocument(id)),
    );
    actions.showModal();
  }

  function documentCard(id) {
    const card = node("article", null, "home-document-card");
    card.dataset.documentId = id;
    const open = button(null, () => onOpenDocument(id), "home-document-open");
    open.append(node("strong"), node("span"), node("small"));
    const favorite = button(null, () => onToggleFavorite(id), "home-document-favorite");
    const more = button("•••", () => organize(id), "home-more");
    card.append(open, favorite, more);
    return card;
  }

  function updateCard(card, entry, byId) {
    const [open, star, more] = card.children;
    const text = textFor(entry);
    const label = labelFor(entry, text);
    open.setAttribute("aria-label", "Open document: " + label);
    const action = entry.favorite ? "Remove from favorites" : "Add to favorites";
    star.setAttribute("aria-label", action + ": " + label);
    star.setAttribute("aria-pressed", String(entry.favorite));
    star.title = action;
    star.textContent = entry.favorite ? "★" : "☆";
    more.setAttribute("aria-label", "Manage " + label);
    const parent = pathFor(entry, byId);
    const meta = [parent, entry.pendingSync ? "Waiting to sync" : relativeTime(entry.updatedAt)].filter(Boolean).join(" · ");
    const icon = entry.icon || ({ folder: "▱", project: "◈" })[entry.kind];
    const untitled = !entry.title?.trim() || entry.title === "Untitled";
    const preview = untitled && text ? text.slice(label.length).trim() || "Untitled" : text || "Empty document";
    const values = [(icon ? icon + " " : "") + label, preview, meta];
    values.forEach((value, i) => {
      if (open.children[i].textContent !== value) open.children[i].textContent = value;
    });
    open.title = [parent, label].filter(Boolean).join(" / ");
    let cover = card.querySelector("img");
    if (entry.coverRef && layout === "grid") {
      if (!cover) {
        cover = node("img");
        cover.alt = "";
        cover.loading = "lazy";
        cover.referrerPolicy = "no-referrer";
        cover.onerror = () => { cover.hidden = true; };
        card.append(cover);
      }
      if (cover.getAttribute("src") !== entry.coverRef) {
        cover.hidden = false;
        cover.src = entry.coverRef;
      }
    } else cover?.remove();
  }

  function renderCollection(name, entries, byId) {
    const list = $("#home-" + name);
    list.hidden = name !== section;
    if (!entries.length) {
      list.replaceChildren(node("p", "Star any document to keep it close.", "home-empty-copy"));
      return;
    }
    const existing = new Map([...list.children].map(child => [child.dataset.documentId, child]));
    const ids = new Set(entries.map(entry => entry.id));
    for (const [id, child] of existing) if (!ids.has(id)) child.remove();
    entries.forEach((entry, index) => {
      const card = existing.get(entry.id) || documentCard(entry.id);
      updateCard(card, entry, byId);
      // Preserve the click target when an autosave finishes between pointer events.
      if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
    });
  }

  function render() {
    const user = getUser();
    if (workspaceId !== user.workspaceId) {
      workspaceId = user.workspaceId;
      section = "recent";
      layout = matchMedia("(max-width: 760px)").matches ? "list" : "grid";
      try { const saved = localStorage.getItem("orbitbot:view:" + workspaceId); if (["list", "grid"].includes(saved)) layout = saved; } catch {}
      finder.close();
      actions.close();
      $("#space-action-title").textContent = "";
      actions.querySelector(".space-results").replaceChildren();
      $("#home-all").replaceChildren();
    }
    if (getActiveId()) return;
    const documents = getDocuments();
    const hour = new Date().getHours();
    const firstName = user.authenticated && user.name?.trim().split(" ")[0];
    $("#home-greeting").textContent = "Good " + (hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening")
      + (firstName ? ", " + firstName : "");
    $("#home-summary").textContent = documents.length + (documents.length === 1 ? " document" : " documents") + " in your space";
    $("#home-empty").hidden = documents.length > 0;
    collections.hidden = !documents.length;
    $("#welcome-create-label").textContent = documents.length ? "New document" : "Write your first note";
    const recent = [...documents].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    const byId = new Map(documents.map(item => [item.id, item]));
    collections.dataset.layout = layout;
    for (const control of collections.querySelectorAll("[data-collection],[data-view]")) {
      control.setAttribute("aria-pressed", String(control.dataset.collection === section || control.dataset.view === layout));
    }
    renderCollection("recent", recent.slice(0, 6), byId);
    renderCollection("favorites", recent.filter(entry => entry.favorite), byId);
    if (section === "all") renderCollection("all", documents, byId);
    else $("#home-all").hidden = true;
  }

  for (const control of collections.querySelectorAll("[data-collection],[data-view]")) {
    control.onclick = () => {
      if (control.dataset.collection) section = control.dataset.collection;
      else {
        layout = control.dataset.view;
        try { localStorage.setItem("orbitbot:view:" + workspaceId, layout); } catch {}
      }
      render();
    };
  }
  return { render, search, textFor };
}
