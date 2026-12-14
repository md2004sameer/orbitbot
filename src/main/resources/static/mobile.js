import { $, button, wireDialog } from "./workspace-helpers.js?v=61";

export function setupPhone(tools, home, editorUi) {
  const phone = matchMedia("(max-width: 760px)");
  const sheet = wireDialog($("#phone-sheet"));
  const ask = $("#ask-workspace");
  function placeActions() {
    if (phone.matches) $(".home-header").append(ask);
    else $("#space-launch").prepend(ask);
  }
  placeActions();
  phone.addEventListener("change", placeActions);
  function menu(title, choices) {
    $("#phone-sheet-title").textContent = title;
    sheet.querySelector(".space-results").replaceChildren(...choices.map(([label, action]) =>
      button(label, () => {
        sheet.close();
        if (typeof action === "string") $(action).click();
        else action();
      })));
    sheet.showModal();
  }
  $("#phone-create").onclick = () => menu("Create", [
    ["New note", "#welcome-create"], ["Quick capture", "#space-launch [data-capture]"],
    ["Project", "#new-project"], ["Folder", "#new-folder"], ["From template", "#new-template"],
  ]);
  for (const item of document.querySelectorAll("[data-phone]")) {
    item.onclick = () => {
      if (item.dataset.phone === "home") $("#welcome-state").scrollIntoView();
      else $("#" + item.dataset.phone).click();
    };
  }
  $("#phone-tabs").onclick = () => {
    const tabs = [...$(".page-strip").querySelectorAll("div")];
    menu("Open tabs", [
      ...tabs.map(tab => [tab.querySelector("[aria-current]") ? "✓ " + tab.firstChild.textContent : tab.firstChild.textContent,
        () => tab.firstChild.click()]),
      ["Find another note", home.search],
      ["New page", ".page-strip > button"],
      ["Close current tab", ".page-strip [aria-current] + button"],
    ]);
  };
  $("#phone-actions").onclick = () => {
    const items = [
      ["Switch note", home.search], ["Link note", "#link-note"],
      ["Quick capture", "#writing-tools [data-capture]"],
      ["Document details · " + $("#word-count").textContent, "#open-document-details"],
      ["Version history", "#open-history"], [$("#focus-toggle").textContent, "#focus-toggle"],
      ["Move to Trash", "#delete-document"],
    ];
    if (!$("#backlinks").hidden) items.unshift([$("#backlinks").textContent, "#backlinks"]);
    for (const parent of document.querySelectorAll(".breadcrumb button")) {
      items.push(["Go to " + parent.textContent, () => parent.click()]);
    }
    menu("Note options", items);
  };

  // Hold the handle for block actions. Movement still starts the editor's native drag.
  const handle = $("#block-drag-button");
  let hold, origin;
  handle.addEventListener("pointerdown", event => {
    if (!phone.matches || event.pointerType !== "touch") return;
    origin = [event.clientX, event.clientY];
    hold = setTimeout(() => editorUi.phoneBlockMenu(menu), 520);
  });
  handle.addEventListener("pointermove", event => {
    if (origin && Math.hypot(event.clientX - origin[0], event.clientY - origin[1]) > 5) clearTimeout(hold);
  });
  for (const type of ["pointerup","pointercancel","lostpointercapture"]) {
    handle.addEventListener(type, () => { origin = null; clearTimeout(hold); });
  }
  function typing(event) {
    const writing = event.target.closest("#content-input,#title-input");
    if (!phone.matches || !writing) return;
    $("#editor").classList.add("phone-writing");
  }
  $("#editor").addEventListener("input", typing);
  $("#editor").addEventListener("pointerdown", () => $("#editor").classList.remove("phone-writing"));
  $("#editor").addEventListener("focusout", () => $("#editor").classList.remove("phone-writing"));
  setupAssistant(phone);
  setupSwipes(phone, tools);
}

function setupAssistant(phone) {
  const panel = $("#ai-assistant-panel");
  const grip = $("#phone-ai-grip");
  const minimize = $("#phone-ai-min");
  const sizes = ["small", "half", "full"];
  function resize(size) {
    panel.dataset.size = size;
    grip.setAttribute("aria-label", size === "full" ? "Half-height assistant" : "Expand assistant");
    minimize.hidden = size === "small";
    if (size === "small") grip.focus({ preventScroll:true });
    panel.scrollTop = 0;
  }
  new MutationObserver(() => {
    if (!panel.hidden) resize("half");
  }).observe(panel, { attributes:true, attributeFilter:["hidden"] });
  function viewport() {
    const view = window.visualViewport;
    const height = view?.height || innerHeight;
    const gap = Math.max(0, innerHeight - height - (view?.offsetTop || 0));
    panel.style.setProperty("--phone-height", height + "px");
    panel.style.setProperty("--phone-gap", gap + "px");
    panel.classList.toggle("short-view", height < 530);
  }
  viewport();
  window.visualViewport?.addEventListener("resize", viewport);
  window.visualViewport?.addEventListener("scroll", viewport);
  window.addEventListener("resize", viewport);
  minimize.onclick = () => resize("small");
  let start, dragged;
  grip.onpointerdown = event => {
    start = event.clientY;
    dragged = false;
    grip.setPointerCapture(event.pointerId);
  };
  grip.onpointermove = event => {
    if (start == null) return;
    const delta = start - event.clientY;
    if (Math.abs(delta) < 8) return;
    dragged = true;
    panel.style.height = Math.max(56, panel.offsetHeight + delta) + "px";
    start = event.clientY;
  };
  grip.onpointerup = grip.onpointercancel = () => {
    if (dragged) {
      const ratio = panel.offsetHeight / (window.visualViewport?.height || innerHeight);
      panel.style.height = "";
      resize(sizes[ratio < .33 ? 0 : ratio < .8 ? 1 : 2]);
    }
    start = null;
  };
  grip.onclick = event => {
    if (!dragged || !event.detail) resize(panel.dataset.size === "full" ? "half" : "full");
  };
  $("#ai-assistant-input").addEventListener("focus", () => {
    if (phone.matches) resize("full");
  });
}

function setupSwipes(phone, { controller, getDocuments, getWorkspaceId, request, showToast }) {
  const cards = $("#home-collections");
  const notice = $("#phone-undo");
  let gesture, timer, busy;
  cards.addEventListener("pointerdown", event => {
    const card = event.target.closest(".home-document-card");
    if (!phone.matches || !card || !event.isPrimary || event.pointerType !== "touch" || busy) return;
    gesture = { card, x:event.clientX, y:event.clientY };
  });
  cards.addEventListener("pointermove", event => {
    if (!gesture) return;
    const dx = event.clientX - gesture.x;
    if (Math.abs(event.clientY - gesture.y) > Math.abs(dx)) return cancel();
    gesture.card.style.transform = "translateX(" + Math.max(-85, Math.min(85, dx)) + "px)";
    gesture.card.dataset.swipe = dx > 0 ? "star" : "archive";
  });
  function cancel() {
    if (!gesture) return;
    gesture.card.style.transform = "";
    delete gesture.card.dataset.swipe;
    gesture = null;
  }
  cards.addEventListener("pointercancel", cancel);
  cards.addEventListener("pointerup", async event => {
    if (!gesture) return;
    const { card, x } = gesture;
    const distance = event.clientX - x;
    cancel();
    if (Math.abs(distance) < 68) return;
    const suppress = e => { e.preventDefault(); e.stopPropagation(); };
    card.addEventListener("click", suppress, { capture:true, once:true });
    setTimeout(() => card.removeEventListener("click", suppress, true), 400);
    const id = card.dataset.documentId;
    const entry = getDocuments().find(doc => doc.id === id);
    if (!entry) return;
    const archive = distance < 0;
    if (archive && getDocuments().some(doc => doc.parentId === id)) {
      showToast("Use the note menu to archive a page with children.");
      return;
    }
    const workspace = getWorkspaceId();
    busy = true;
    const updated = await (archive ? controller.archiveDocument(id) : controller.toggleFavorite(id));
    busy = false;
    if (!updated || workspace !== getWorkspaceId()) return;
    notice.querySelector("span").textContent = archive ? "Archived" : updated.favorite ? "Added to favorites" : "Favorite removed";
    notice.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { notice.hidden = true; }, 6000);
    notice.querySelector("button").onclick = async () => {
      notice.hidden = true;
      if (workspace !== getWorkspaceId()) return;
      if (!archive) {
        const latest = getDocuments().find(doc => doc.id === id);
        if (latest?.favorite === updated.favorite) await controller.toggleFavorite(id);
        return;
      }
      try {
        const restored = await request("/api/documents/" + id + "/organization", {
          method:"PUT", body:JSON.stringify({ parentId:entry.parentId, archived:false, rowVersion:updated.rowVersion }),
        });
        if (workspace === getWorkspaceId()) controller.applyServerDocument(restored);
      } catch { showToast("Couldn’t undo. Check Archive to restore this note."); }
    };
  });
}
