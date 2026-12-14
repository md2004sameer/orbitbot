export function action(label, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

export function suggestPrompt(doc, title) {
  const text = title + "\n" + doc.textBetween(0, Math.min(3000, doc.content.size), "\n");
  if (doc.firstChild?.type.name === "codeBlock" || /^(import |def |class |function |const )/mu.test(text)) {
    return ["Explain code", "Explain the code and point out edge cases with examples.", "reply"];
  }
  if (/\b(meeting|agenda|attendees|standup|minutes|action items)\b/iu.test(text)) {
    return ["Find open questions", "List unresolved questions and decisions still needed from this meeting.", "reply"];
  }
  if (/^(dear |hi |hello |subject:)|\b(email|regards)\b/imu.test(text)) {
    return ["Polish email", "Polish the email, preserving my voice and making the request clear.", "edit"];
  }
  if (/\b(report|findings|analysis|proposal|research)\b/iu.test(text)) {
    return ["Check evidence", "Review conclusions for missing evidence or conflicting claims.", "review"];
  }
  return ["Find weak spots", "Review this writing for clarity, grammar, repetition, contradictions and missing details.", "review"];
}

export function createComposer({ panel, input, getWorkspaceId, getDocuments, activeDocumentId, captureSelection, showToast }) {
  const settings = document.querySelector("#ai-settings");
  const style = settings.querySelector("#ai-style");
  const sample = settings.querySelector("#ai-sample");
  const autocomplete = settings.querySelector("#ai-autocomplete");
  const voice = panel.querySelector("#ai-voice");
  const picker = panel.querySelector("#ai-mention-results");
  const chips = panel.querySelector("#ai-attachments");
  const references = new Map();
  let preferences = {};
  let recognition;
  let activeIndex = 0;

  function key() {
    return "orbitbot:ai-writing:" + getWorkspaceId();
  }

  function loadPreferences() {
    preferences = {};
    try {
      const saved = getWorkspaceId() && JSON.parse(localStorage.getItem(key()));
      if (saved && typeof saved.writingStyle === "string" && typeof saved.styleSample === "string") preferences = saved;
    } catch {
      showToast("Writing preferences are unavailable on this device.");
    }
    panel.querySelector("#ai-style-indicator").hidden = !preferences.writingStyle && !preferences.styleSample;
  }
  loadPreferences();
  panel.querySelector("#ai-settings-open").onclick = () => {
    stopVoice();
    style.value = preferences.writingStyle || "";
    sample.value = preferences.styleSample || "";
    autocomplete.checked = preferences.autocomplete === true;
    settings.querySelector("#ai-use-sample").disabled = !captureSelection();
    settings.showModal();
  };
  settings.querySelector("#ai-settings-cancel").onclick = () => settings.close();
  settings.querySelector("#ai-use-sample").onclick = () => {
    sample.value = captureSelection()?.text.slice(0, sample.maxLength) || "";
  };
  settings.querySelector("#ai-forget-style").onclick = () => {
    style.value = sample.value = "";
  };
  settings.querySelector("form").onsubmit = (event) => {
    event.preventDefault();
    const next = { writingStyle: style.value.trim(), styleSample: sample.value.trim(), autocomplete: autocomplete.checked };
    try {
      if (!getWorkspaceId()) throw new Error();
      if (!Object.values(next).some(Boolean)) localStorage.removeItem(key());
      else localStorage.setItem(key(), JSON.stringify(next));
      loadPreferences();
      settings.close();
    } catch {
      showToast("Could not save writing preferences on this device.");
    }
  };

  function paintChips() {
    chips.hidden = references.size === 0;
    chips.replaceChildren();
    for (const [id, name] of references) {
      const chip = action("@" + name + " ×", () => {
        references.delete(id);
        paintChips();
      });
      chip.setAttribute("aria-label", "Remove reference " + name);
      chips.append(chip);
    }
  }

  function highlight(index) {
    const items = picker.querySelectorAll("button");
    activeIndex = (index + items.length) % items.length;
    items.forEach((item, i) => item.classList.toggle("is-active", i === activeIndex));
    items[activeIndex]?.scrollIntoView({ block: "nearest" });
  }

  function search() {
    const end = input.selectionStart;
    const match = /(?:^|\s)@([^@\n]{0,160})$/u.exec(input.value.slice(0, end));
    picker.replaceChildren();
    picker.hidden = !match;
    if (!match) return;
    const query = match[1].toLocaleLowerCase();
    const found = getDocuments().filter(note => note.id !== activeDocumentId() && !note.archived
      && !note.pendingSync && !references.has(note.id) && (note.title || "Untitled").toLocaleLowerCase().includes(query));
    if (references.size === 3 || !found.length) {
      picker.textContent = references.size === 3 ? "Up to three notes per request." : "No matching saved notes.";
      return;
    }
    for (const note of found.slice(0, 8)) {
      const name = note.title || "Untitled";
      picker.append(action(name, () => {
        references.set(note.id, name);
        paintChips();
        input.setRangeText("", end - match[1].length - 1, end, "end");
        picker.hidden = true;
        input.focus();
      }));
    }
    highlight(0);
  }
  panel.querySelector("#ai-mention").onclick = () => {
    const space = input.selectionStart && !/\s$/u.test(input.value.slice(0, input.selectionStart));
    input.setRangeText(space ? " @" : "@", input.selectionStart, input.selectionEnd, "end");
    input.focus();
    search();
  };
  input.addEventListener("input", search);
  input.addEventListener("click", search);
  input.addEventListener("keydown", event => {
    if (picker.hidden || event.isComposing) return;
    if (event.key === "Escape") picker.hidden = true;
    else if (!picker.querySelector("button")) return;
    else if (event.key === "ArrowDown") highlight(activeIndex + 1);
    else if (event.key === "ArrowUp") highlight(activeIndex - 1);
    else if (event.key === "Enter" && !event.shiftKey) picker.querySelector(".is-active").click();
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });

  function stopVoice() {
    const current = recognition;
    recognition = null;
    voice.textContent = "Dictate";
    voice.setAttribute("aria-pressed", "false");
    current?.abort();
  }
  voice.onclick = () => {
    if (recognition) return stopVoice();
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) return showToast("Voice input is unavailable in this browser. Use your keyboard’s dictation.");
    try {
      const session = recognition = new Speech();
      session.lang = navigator.language;
      session.onresult = event => {
        if (session !== recognition) return;
        const words = event.results[0][0].transcript.trim();
        const prefix = input.selectionStart && !/\s$/u.test(input.value.slice(0, input.selectionStart)) ? " " : "";
        const room = input.maxLength - input.value.length + input.selectionEnd - input.selectionStart;
        input.setRangeText((prefix + words).slice(0, room), input.selectionStart, input.selectionEnd, "end");
        input.focus();
      };
      session.onerror = () => {
        if (session === recognition) showToast("Dictation failed. Check microphone access or type your prompt.");
      };
      session.onend = () => {
        if (session !== recognition) return;
        recognition = null;
        stopVoice();
      };
      voice.textContent = "Stop dictation";
      voice.setAttribute("aria-pressed", "true");
      session.start();
    } catch {
      stopVoice();
      showToast("Could not start dictation in this browser.");
    }
  };

  function reset() {
    stopVoice();
    references.clear();
    picker.hidden = true;
    paintChips();
  }

  return {
    reset, stopVoice, loadPreferences,
    autocomplete: () => preferences.autocomplete === true,
    references: () => [...references.keys()],
    style: () => ({ writingStyle: preferences.writingStyle || undefined, styleSample: preferences.styleSample || undefined }),
  };
}
