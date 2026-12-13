/* DisAtlas layout helpers (no dependencies; uses only window.DisAtlas):
   1. draggable vertical splitter between <main> (map) and the assistant panel; width clamped to
      [280px, 80% of viewport], persisted in localStorage "disatlas.chatWidth2", keyboard-adjustable;
      the map canvas follows via its ResizeObserver, and a window 'resize' event is also dispatched.
   2. "Selected: <name> · <id>" in the page header from DisAtlas.onQueryChange. */
(function () {
  "use strict";
  /* splitter:begin */
  const KEY = "disatlas.chatWidth2", MIN = 280, MAXF = 0.8;
  const panel = document.getElementById("chat-panel"), bar = document.getElementById("chat-splitter");
  const clamp = w => Math.round(Math.max(MIN, Math.min(window.innerWidth * MAXF, w)));
  function setW(w, save) {
    if (!panel) return;
    w = clamp(w);
    panel.style.width = w + "px"; panel.style.flexBasis = w + "px"; panel.style.flexGrow = "0"; panel.style.flexShrink = "0";
    if (bar) { bar.setAttribute("aria-valuenow", String(w)); bar.setAttribute("aria-valuemax", String(Math.round(window.innerWidth * MAXF))); }
    if (save) { try { localStorage.setItem(KEY, String(w)); } catch (e) { /* storage unavailable */ } }
  }
  let rafPending = false;
  const notify = () => { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; window.dispatchEvent(new Event("resize")); }); };

  if (panel && bar) {
    let saved = NaN;
    try { saved = parseFloat(localStorage.getItem(KEY)); } catch (e) { /* ignore */ }
    if (isFinite(saved)) setW(saved, false);
    bar.setAttribute("aria-valuemin", String(MIN));
    // v4.8.1: the drag is tracked on the window and ends on any release, cancel, lost capture, blur, Escape or a move with no
    // button held, so a missed pointerup can no longer leave the splitter following the cursor.
    let dragging = false, pid = null;
    const stop = save => {
      if (!dragging) return;
      dragging = false; document.body.classList.remove("splitter-dragging");
      if (pid !== null) { try { bar.releasePointerCapture(pid); } catch (err) { /* ignore */ } }
      pid = null;
      setW(panel.getBoundingClientRect().width, save); notify();
    };
    bar.addEventListener("pointerdown", e => {
      if (e.button !== 0 || dragging) return;
      dragging = true; pid = e.pointerId;
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* window listeners below still end the drag */ }
      document.body.classList.add("splitter-dragging"); e.preventDefault();
    });
    window.addEventListener("pointermove", e => {
      if (!dragging) return;
      if (e.pointerType === "mouse" && e.buttons === 0) { stop(true); return; }
      setW(panel.getBoundingClientRect().right - e.clientX, false); notify();
    });
    window.addEventListener("pointerup", () => stop(true));
    window.addEventListener("pointercancel", () => stop(true));
    window.addEventListener("blur", () => stop(true));
    bar.addEventListener("lostpointercapture", () => stop(true));
    document.addEventListener("visibilitychange", () => { if (document.hidden) stop(true); });
    window.addEventListener("keydown", e => { if (dragging && e.key === "Escape") stop(true); });
    bar.addEventListener("dblclick", () => { panel.style.width = ""; panel.style.flexBasis = ""; panel.style.flexGrow = ""; panel.style.flexShrink = ""; try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } notify(); });
    bar.addEventListener("keydown", e => {
      const step = e.shiftKey ? 64 : 16, w = panel.getBoundingClientRect().width;
      if (e.key === "ArrowLeft") { setW(w + step, true); notify(); e.preventDefault(); }
      else if (e.key === "ArrowRight") { setW(w - step, true); notify(); e.preventDefault(); }
    });
    window.addEventListener("resize", () => { if (panel.style.width) { const w = parseFloat(panel.style.width); if (w !== clamp(w)) setW(w, false); } });
  }
  /* splitter:end */

  // ---- "Selected: name · id" bar right below the map (feeds the Top-K table under it)
  const sel = document.getElementById("header-selected");
  const SHOW_TAGS = 30;
  let expanded = false, selCollapsed = false;
  function btn(cls, text, title, fn) {
    const x = document.createElement("button"); x.type = "button"; x.className = cls; x.textContent = text;
    if (title) { x.title = title; x.setAttribute("aria-label", title); }
    x.addEventListener("click", fn); return x;
  }
  // v4.3.3: the bar lives inside the map panel, just above the legend (it replaced the "Hover shows" line)
  function placeSel() {
    if (!sel) return false;
    // v4.4.1: the Selected panel floats on the left of the map canvas (the map itself sits right of centre)
    const wrap = document.querySelector("#map-panel .map-canvas-wrap");
    if (!wrap) return false;
    if (sel.parentNode !== wrap) wrap.appendChild(sel);
    sel.classList.add("in-map", "side"); return true;
  }
  let kLab = null;
  function kLabel() {
    if (kLab) return kLab;
    const kk = document.getElementById("nb-k"); if (!kk) return null;
    kLab = kk.closest ? kk.closest("label") : kk.parentNode;
    if (!kLab) return null;
    kLab.classList.add("sel-k");
    if (kLab.firstChild && kLab.firstChild.nodeType === 3) kLab.firstChild.textContent = "Top-K ";
    return kLab;
  }
  function showSel() {
    if (!sel) return;
    placeSel();
    const DA = window.DisAtlas; if (!DA) return;
    const list = DA.selection || [], n = list.length;
    if (kLab && kLab.parentNode && sel.contains(kLab)) { const c = document.querySelector("#panel-neigh .controls"); if (c) c.insertBefore(kLab, c.firstChild); }
    sel.textContent = "";
    if (!n) {
      sel.className = "selected-bar in-map side empty";
      sel.title = "Click points on the map (or use the Disease box) to select one or more diseases; their Top-K neighbours are shown automatically.";
      sel.textContent = "Click diseases to select";
      return;
    }
    sel.className = "selected-bar in-map side" + (selCollapsed ? " collapsed" : ""); sel.title = "";
    const head = document.createElement("span"); head.className = "sel-head";
    const lab = document.createElement("span"); lab.className = "sel-lab"; lab.textContent = "Selected (" + n + ")"; head.append(lab);
    // v4.4.2: the whole header row toggles the panel (chevron is only an indicator)
    const chev = document.createElement("span"); chev.className = "sel-chev"; chev.setAttribute("aria-hidden", "true"); chev.textContent = selCollapsed ? "\u25BE" : "\u25B4"; head.append(chev);
    head.setAttribute("role", "button"); head.tabIndex = 0;
    head.title = selCollapsed ? "Show the selected diseases" : "Collapse the selection panel";
    head.setAttribute("aria-expanded", selCollapsed ? "false" : "true");
    const tog = () => { selCollapsed = !selCollapsed; showSel(); };
    head.addEventListener("click", tog);
    head.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tog(); } });
    sel.append(head);
    const tags = document.createElement("span"); tags.className = "sel-tags";
    list.slice(0, expanded ? n : SHOW_TAGS).forEach((d) => {
      const tg = document.createElement("span"); tg.className = "sel-tag" + (d.note ? " noted" : "");
      tg.dataset.id = d.disease_id; tg.title = (d.label ? d.label + " · " : "") + d.disease_id + (d.note ? "\n" + d.note : "");
      const nm = document.createElement("span"); nm.className = "sel-name"; nm.textContent = d.label || d.disease_id; tg.append(nm);
      if (d.note) { const nt = document.createElement("span"); nt.className = "sel-note"; nt.textContent = d.note; tg.append(nt); }
      tg.append(btn("sel-x", "×", "Unselect " + (d.label || d.disease_id), () => DA.toggleSelect(d.disease_id)));
      tags.append(tg);
    });
    if (n > SHOW_TAGS) tags.append(btn("sel-more", expanded ? "show less" : "+" + (n - SHOW_TAGS) + " more", "", () => { expanded = !expanded; showSel(); }));
    sel.append(tags);
    const act = document.createElement("span"); act.className = "sel-actions";
    // v4.3.5: the k selector lives here (moved from the Top-K panel); Top-K is shown automatically for the selection
    const kl = kLabel();
    if (kl) { kl.title = n > 1 ? "Top-K: other diseases ranked by their mean score over the " + n + " selected" : "Top-K neighbours of the selected disease"; act.append(kl); }
    if (!DA.topkActive) act.append(btn("sel-topk", "Show Top-K", "Show the Top-K neighbours of the selection", () => DA.topK()));
    else if (n > 1) { const h = document.createElement("span"); h.className = "sel-hint"; h.textContent = "mean of " + n; act.append(h); }
    act.append(btn("sel-clear", "× Clear", "Clear the selection (Esc)", () => { if (DA.clearSelection) DA.clearSelection(); else if (DA.clearQuery) DA.clearQuery(); }));
    sel.append(act);
  }
  function hook() {
    const DA = window.DisAtlas;
    if (!DA) return;
    if (DA.onSelectionChange) DA.onSelectionChange(() => showSel());
    if (DA.onNeighbours) DA.onNeighbours(() => showSel());
    const kk = document.getElementById("nb-k"); if (kk) kk.addEventListener("change", () => showSel());
    showSel();
    { let tries = 0; const t = setInterval(() => { if (placeSel() || ++tries > 40) clearInterval(t); }, 250); }
  }
  if (window.DisAtlas) hook(); else window.addEventListener("load", hook);
})();

/* fit the docked assistant panel to the visible window so the input row is always on screen (v16) */
(function () {
  function fit() {
    const p = document.getElementById("chat-panel");
    if (!p) return;
    if ((window.matchMedia && window.matchMedia("(max-width: 640px)").matches) || document.body.classList.contains("chat-collapsed")) { p.style.height = ""; return; }
    const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
    const top = Math.max(8, p.getBoundingClientRect().top);
    p.style.height = Math.max(240, Math.floor(vh - top - 16)) + "px";
  }
  let raf = 0;
  const sched = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; fit(); }); };
  window.addEventListener("resize", sched);
  window.addEventListener("scroll", sched, { passive: true, capture: true });
  if (window.visualViewport) window.visualViewport.addEventListener("resize", sched);
  window.addEventListener("load", fit);
  document.addEventListener("DOMContentLoaded", fit);
  if (window.ResizeObserver) { const h = document.querySelector("header"); if (h) new ResizeObserver(sched).observe(h); }
  if (window.MutationObserver) new MutationObserver(sched).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  setTimeout(fit, 300);
  window.DisAtlasFitChat = fit;
})();
