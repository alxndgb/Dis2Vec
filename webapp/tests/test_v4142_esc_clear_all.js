// v4.14.2: one Esc press on the main page runs Clear All; a pop-up, menu, text field or the Why close window keeps the key
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "..", "static", "agent_bridge.js"), "utf8");
function page(over) {
  const L = [], calls = [], st = Object.assign({ query: null, selection: [], drug: null, overlay: false, pair: false }, over);
  const el = () => ({ addEventListener() {}, appendChild() {}, style: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, setAttribute() {}, querySelector: () => null });
  const document = { getElementById: () => null, createElement: el, addEventListener: (t, f) => { if (t === "keydown") L.push(f); }, body: el(),
    querySelector: (s) => (st.overlay ? { matched: s } : null),
    querySelectorAll: (s) => (st.overlay ? [{ matched: s, closest: () => null }] : []).concat(st.hiddenDialog ? [{ matched: s, closest: () => ({}) }] : []) };
  const win = { DisAtlas: { get query() { return st.query; }, get selection() { return st.selection; }, clearAnnotations() {}, clearHighlight() { calls.push("clearHighlight"); }, clearSelection() { calls.push("clearSelection"); }, clearQuery() { calls.push("clearQuery"); }, pageState: () => ({}) },
    DisAtlasMap: { clearLayers() { calls.push("clearLayers"); }, zoomTo() { calls.push("fit"); }, state: () => ({}) },
    DisAtlasDrug: { state: () => st.drug, clear() { calls.push("clearDrug"); } }, DisAtlasPairView: { isOpen: () => st.pair },
    addEventListener() {}, dispatchEvent() {}, document };
  const ctx = vm.createContext({ window: win, document, console, CustomEvent: function () {}, Set, Map, Promise, Array, Object, Math, JSON, setTimeout, clearTimeout, fetch: () => new Promise(() => {}) });
  vm.runInContext(src, ctx);
  const key = (k, target) => { const ev = { key: k, target: target || { tagName: "DIV" }, prevented: false, defaultPrevented: false, preventDefault() { this.prevented = true; this.defaultPrevented = true; } }; L.forEach((f) => f(ev)); return ev; };
  return { key, calls, st };
}
const settle = () => new Promise((r) => setTimeout(r, 20));
(async () => {
  let p = page({ selection: [{ disease_id: "D1" }] });
  let ev = p.key("Escape"); await settle();
  assert.ok(ev.prevented, "one press is consumed");
  assert.ok(p.calls.includes("clearSelection") && p.calls.includes("clearQuery") && p.calls.includes("fit"), "one press runs the Clear All steps: " + p.calls);
  p = page({ query: { disease_id: "D1" } }); p.key("Escape"); await settle(); assert.ok(p.calls.includes("clearQuery"), "a query disease alone is cleared");
  p = page({ drug: { compound_id: "X" } }); p.key("Escape"); await settle(); assert.ok(p.calls.includes("clearDrug"), "a drug alone is cleared");
  p = page({}); ev = p.key("Escape"); await settle(); assert.ok(!ev.prevented && p.calls.length === 0, "nothing to clear: the key is left alone");
  p = page({ selection: [{ disease_id: "D1" }], pair: true }); p.key("Escape"); await settle(); assert.strictEqual(p.calls.length, 0, "Why close window open: it owns Esc");
  p = page({ selection: [{ disease_id: "D1" }], overlay: true }); p.key("Escape"); await settle(); assert.strictEqual(p.calls.length, 0, "a pop-up or menu is open: it owns Esc");
  p = page({ selection: [{ disease_id: "D1" }] }); p.key("Escape", { tagName: "INPUT", value: "lup" }); await settle(); assert.strictEqual(p.calls.length, 0, "typing in a field: Esc does not clear");
  p = page({ selection: [{ disease_id: "D1" }], hiddenDialog: true }); p.key("Escape"); await settle(); assert.ok(p.calls.includes("clearSelection"), "a dialog inside a hidden host does not own Esc");
  p = page({ selection: [{ disease_id: "D1" }] }); p.key("Escape", { tagName: "SELECT" }); await settle(); assert.ok(p.calls.includes("clearSelection"), "focus on the Top-K list does not block Esc");
  p = page({ selection: [{ disease_id: "D1" }] }); p.key("Escape", { tagName: "INPUT", value: "" }); await settle(); assert.ok(p.calls.includes("clearSelection"), "an empty search box does not block Esc");
  p = page({ selection: [{ disease_id: "D1" }] }); p.key("Escape", { tagName: "TEXTAREA" }); await settle(); assert.strictEqual(p.calls.length, 0);
  p = page({ selection: [{ disease_id: "D1" }] }); p.key("Enter"); await settle(); assert.strictEqual(p.calls.length, 0, "only Esc");
  assert.ok(!/key !== "Escape"/.test(fs.readFileSync(path.join(__dirname, "..", "static", "app.js"), "utf8")), "no second Esc handler in app.js");
  console.log("test_v4142_esc_clear_all: ok");
})().catch((e) => { console.error(e); process.exit(1); });
