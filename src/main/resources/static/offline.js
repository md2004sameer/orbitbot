const key = "orbitbot.offlineCapture";
const field = document.querySelector("textarea");
const statusLine = document.querySelector("[role=status]");
try { field.value = sessionStorage.getItem(key) || ""; } catch {}
function save() {
  try {
    if (field.value) sessionStorage.setItem(key, field.value);
    else sessionStorage.removeItem(key);
    statusLine.textContent = field.value ? "Saved in this tab" : "";
    return true;
  } catch {
    statusLine.textContent = "Storage unavailable. Copy your writing before leaving.";
    return false;
  }
}
field.oninput = save;
document.querySelector("#clear").onclick = () => {
  if (confirm("Clear your offline draft?")) { field.value = ""; save(); }
};
document.querySelector("#resume").onclick = () => {
  if (save()) location.replace(field.value ? "/?open=draft" : "/");
};
