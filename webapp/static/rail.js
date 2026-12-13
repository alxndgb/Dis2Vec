/* DisAtlas section rail (v4.9.0, no dependencies): a thin vertical rail fixed at the left edge of <main> with one marker
   per section present in the page. The section in view is marked (aria-current), a fill shows the page scroll position,
   clicking a marker smooth-scrolls to its section, Alt+Up/Alt+Down (or [ and ] outside text fields) move between
   sections. The rail is a plain fixed element, so a wheel over it scrolls the page. Hidden below 760 px (style.css). */
(function () {
  "use strict";
  /* rail:core:begin */
  // id, label; hidden sections (the hidden attribute on the element or an ancestor) get no marker
  const RAIL_SECTIONS = [
    ["panel-search", "Search"], ["map-panel", "Map"], ["briefing-card", "Briefing"],
    ["panel-neigh", "Neighbours"], ["tr-box", "Shared evidence"], ["panel-info", "Release info"]
  ];
  // v4.10.14: the Selected bar lives inside the map panel, so Map covers it (no separate marker).
  // One small line icon per section (24x24 viewBox, stroke = currentColor) so the docked rail is readable without hovering.
  const RAIL_ICONS = {
    "panel-search": '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.2-4.2"/>',
    "map-panel": '<circle cx="7" cy="8" r="2"/><circle cx="16" cy="7" r="1.6"/><circle cx="12" cy="13" r="2.4"/><circle cx="18" cy="17" r="1.6"/><circle cx="6" cy="17" r="1.4"/>',
    "briefing-card": '<path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4M9.5 12h6M9.5 16h6"/>',
    "panel-neigh": '<circle cx="12" cy="12" r="2.4"/><circle cx="5" cy="6" r="1.8"/><circle cx="19" cy="6" r="1.8"/><circle cx="5" cy="18" r="1.8"/><circle cx="19" cy="18" r="1.8"/><path d="M6.5 7.2l3.6 3.4M17.5 7.2l-3.6 3.4M6.5 16.8l3.6-3.4M17.5 16.8l-3.6-3.4"/>',
    "tr-box": '<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/>',
    "panel-info": '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>'
  };
  function railIcon(id) {
    return '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (RAIL_ICONS[id] || '<circle cx="12" cy="12" r="4"/>') + "</svg>";
  }
  function railHidden(el) {
    for (let e = el; e && e.nodeType === 1; e = e.parentNode) { if (e.hidden) return true; }
    return false;
  }
  // [{id, label, el, nested}] in page order; nested = inside another listed section (e.g. Selected sits inside the map)
  function railPresent(doc) {
    const out = [];
    RAIL_SECTIONS.forEach(function (s) {
      const el = doc.getElementById(s[0]);
      if (el && !railHidden(el)) out.push({ id: s[0], label: s[1], el: el, nested: false });
    });
    out.forEach(function (a) { out.forEach(function (b) { if (a !== b && b.el.contains && b.el.contains(a.el)) a.nested = true; }); });
    return out;
  }
  // index of the section in view: the last top-level section whose top is at or above the probe line; -1 if none
  // (tops are viewport y positions, as from getBoundingClientRect().top)
  function railActive(list, tops, probe) {
    let act = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].nested) continue;
      if (act < 0) act = i;
      if (tops[i] <= probe) act = i;
    }
    return act;
  }
  // index to move to for dir = +1 (next) or -1 (previous), skipping nested sections (they are reached by their marker).
  // Previous first returns to the top of the current section when it has been scrolled past by more than a few pixels.
  function railStep(list, act, dir, actTop) {
    const n = list.length;
    if (!n) return -1;
    if (dir < 0 && act >= 0 && actTop < -8) return act;
    let j = act < 0 ? (dir > 0 ? -1 : n) : act;
    for (j += dir; j >= 0 && j < n; j += dir) { if (!list[j].nested) return j; }
    return -1;
  }
  // page scroll progress in [0, 1]
  function railProgress(scrollY, scrollH, viewH) {
    const room = scrollH - viewH;
    if (!(room > 0)) return 0;
    return Math.max(0, Math.min(1, scrollY / room));
  }
  function railKey(e) {
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) return e.key === "ArrowDown" ? 1 : -1;
    if (e.altKey || e.ctrlKey || e.metaKey) return 0;
    if (e.key !== "[" && e.key !== "]") return 0;
    const t = e.target, tag = t && t.tagName ? String(t.tagName).toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (t && t.isContentEditable)) return 0;
    return e.key === "]" ? 1 : -1;
  }
  /* rail:core:end */

  /* rail:dom:begin */
  function initRail(doc, win) {
    const main = doc.querySelector("main");
    if (!main || doc.getElementById("sec-rail")) return null;
    const nav = doc.createElement("nav");
    nav.id = "sec-rail"; nav.className = "sec-rail"; nav.setAttribute("aria-label", "Page sections");
    const track = doc.createElement("div"); track.className = "sec-rail-track"; track.setAttribute("aria-hidden", "true");
    const fill = doc.createElement("div"); fill.className = "sec-rail-fill"; track.appendChild(fill);
    const ol = doc.createElement("ol");
    nav.appendChild(track); nav.appendChild(ol);
    main.insertBefore(nav, main.firstChild);
    if (doc.body && doc.body.classList) doc.body.classList.add("has-rail");

    let list = [], links = [], act = -1, sig = "", raf = 0, io = null;
    const reduce = () => !!(win.matchMedia && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
    function go(i) {
      const s = list[i]; if (!s) return;
      if (s.el.scrollIntoView) s.el.scrollIntoView({ behavior: reduce() ? "auto" : "smooth", block: "start" });
      setActive(i);
    }
    function setActive(i) {
      act = i;
      links.forEach(function (a, k) { if (k === i) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); });
    }
    function build() {
      const now = railPresent(doc), s2 = now.map(function (s) { return s.id; }).join(",");
      if (s2 === sig) { list = now; return; }
      sig = s2; list = now; links = [];
      ol.textContent = "";
      list.forEach(function (s, i) {
        const li = doc.createElement("li"), a = doc.createElement("a");
        a.href = "#" + s.id; a.title = s.label; a.dataset.target = s.id;
        const ic = doc.createElement("span"); ic.className = "sec-ico"; ic.innerHTML = railIcon(s.id); a.appendChild(ic);
        const lb = doc.createElement("span"); lb.className = "sec-lbl"; lb.textContent = s.label; a.appendChild(lb);
        a.addEventListener("click", function (e) { e.preventDefault(); go(i); if (e.detail > 0 && a.blur) a.blur(); });   // v4.11.5: a mouse click does not leave focus on the link (which kept the rail open)
        if (s.el.setAttribute) s.el.setAttribute("data-rail-target", "");
        li.appendChild(a); ol.appendChild(li); links.push(a);
      });
      nav.hidden = !list.length;
      if (io) { io.disconnect(); list.forEach(function (s) { io.observe(s.el); }); }
      act = -1; update();
    }
    function tops() { return list.map(function (s) { return s.el.getBoundingClientRect().top; }); }
    function update() {
      raf = 0;
      const vh = win.innerHeight || 800, de = doc.documentElement || {}, sc = doc.scrollingElement || de;
      const y = win.pageYOffset != null ? win.pageYOffset : (sc.scrollTop || 0);
      fill.style.height = (railProgress(y, sc.scrollHeight || 0, vh) * 100).toFixed(1) + "%";
      const i = railActive(list, tops(), vh * 0.35);
      if (i !== act) setActive(i);
    }
    const sched = () => { if (!raf) raf = win.requestAnimationFrame ? win.requestAnimationFrame(update) : (update(), 0); };
    // IntersectionObserver triggers a recompute when a section crosses the probe band; scroll/resize is the fallback
    if (win.IntersectionObserver) io = new win.IntersectionObserver(sched, { rootMargin: "-35% 0px -60% 0px", threshold: [0, 1] });
    win.addEventListener("scroll", sched, { passive: true });
    win.addEventListener("resize", sched);
    win.addEventListener("keydown", function (e) {
      const d = railKey(e); if (!d || !list.length) return;
      update();
      const j = railStep(list, act, d, act >= 0 ? list[act].el.getBoundingClientRect().top : 0);
      if (j < 0) return;
      e.preventDefault(); go(j);
    });
    // sections appear and disappear (hidden attribute) and the Selected bar moves into the map
    if (win.MutationObserver) {
      new win.MutationObserver(function () { build(); sched(); }).observe(main, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
    }
    build();
    return { build: build, update: update, go: go, list: function () { return list; }, active: function () { return act; }, nav: nav };
  }
  /* rail:dom:end */

  function start() { window.DisAtlasRail = initRail(document, window); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
