// A minimal fixed notice for GPU fallbacks (DOM, app layer only): one line, optionally one button.
export function showGpuNotice(text: string, button?: { label: string; onClick: () => void }): void {
  if (typeof document === "undefined") return;
  document.getElementById("gpu-notice")?.remove();
  const el = document.createElement("div");
  el.id = "gpu-notice";
  el.setAttribute("role", "status");
  el.className = "notice notice--info";
  el.style.cssText =
    "position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:30;margin:0;max-width:92vw;display:flex;gap:12px;align-items:center;color:#fff;background:rgba(20,16,8,.92)";
  el.append(document.createTextNode(text));
  if (button) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn btn--primary";
    b.textContent = button.label;
    b.addEventListener("click", button.onClick);
    el.append(b);
  }
  document.body.append(el);
  if (!button) setTimeout(() => el.remove(), 8000);
}
