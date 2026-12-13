/* DisAtlas neighbour table fit (v4.11.2). The table normally grows with the page and its header sticks to the window. When it is wider
   than its card (the chat takes half the window), the card becomes a scroll box instead: it scrolls sideways, and the header sticks to
   the box (class "wide" on .table-wrap, see style.css). Pure decision in DisAtlasTableFit.wantWide so it can be tested. */
(function () {
  "use strict";
  // table width is >= its minimum content width; with the box in scroll mode a vertical scrollbar narrows clientWidth, which can only keep
  // the table "wider", so the two modes do not flip-flop
  function wantWide(tableW, boxW) { return Number(tableW) > Number(boxW) + 1; }
  window.DisAtlasTableFit = Object.freeze({ wantWide });
  const tbl = document.getElementById("nb-table"), wrap = tbl && tbl.parentNode;
  if (!wrap || !wrap.classList) return;
  let raf = 0;
  function fit() { raf = 0; wrap.classList.toggle("wide", wantWide(tbl.offsetWidth, wrap.clientWidth)); }
  const sched = () => { if (!raf) raf = requestAnimationFrame(fit); };
  window.addEventListener("resize", sched);
  if (window.ResizeObserver) { const ro = new window.ResizeObserver(sched); ro.observe(wrap); ro.observe(tbl); }
  if (window.MutationObserver) new window.MutationObserver(sched).observe(tbl, { childList: true, subtree: true });
  sched();
})();
