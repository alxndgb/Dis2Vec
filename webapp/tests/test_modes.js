// v4.4 modes.js: mode switching, exclusive drug/bio layers, tab visibility, Esc back to clusters (tiny DOM stub, no jsdom)
"use strict";
const assert = require("assert"), fs = require("fs"), vm = require("vm"), path = require("path");
function El(tag) {
  const e = { tagName: String(tag).toUpperCase(), children: [], parentNode: null, hidden: false, style: {}, dataset: {}, attrs: {}, _cls: new Set(), _h: {}, textContent: "", title: "" };
  Object.defineProperty(e, "className", { get() { return Array.from(e._cls).join(" "); }, set(v) { e._cls = new Set(String(v).split(/\s+/).filter(Boolean)); } });
  e.classList = { add: (...c) => c.forEach((x) => e._cls.add(x)), remove: (...c) => c.forEach((x) => e._cls.delete(x)), contains: (c) => e._cls.has(c),
    toggle: (c, on) => { if (on === undefined) on = !e._cls.has(c); on ? e._cls.add(c) : e._cls.delete(c); return on; } };
  e.setAttribute = (k, v) => { e.attrs[k] = String(v); };
  e.appendChild = (c) => { c.parentNode = e; e.children.push(c); return c; };
  e.insertBefore = (c, ref) => { c.parentNode = e; const i = e.children.indexOf(ref); e.children.splice(i < 0 ? e.children.length : i, 0, c); return c; };
  e.addEventListener = (t, f) => { (e._h[t] = e._h[t] || []).push(f); };
  e.closest = (sel) => { let n = e; while (n) { if (matches(n, sel)) return n; n = n.parentNode; } return null; };
  Object.defineProperty(e, "innerHTML", { set(html) { e.children = [];
    const re = /<button[^>]*class="([^"]*)"[^>]*data-v="(\w+)"[^>]*?(hidden)?>/g; let m;
    while ((m = re.exec(html))) { const b = El("button"); b.className = m[1]; b.dataset.v = m[2]; b.hidden = !!m[3]; const l = El("span"); l.className = "ctx-lbl"; b.appendChild(l); e.appendChild(b); } } });
  e.querySelectorAll = (sel) => { const out = []; (function walk(n) { n.children.forEach((c) => { if (matches(c, sel)) out.push(c); walk(c); }); })(e); return out; };
  e.querySelector = (sel) => e.querySelectorAll(sel)[0] || null;
  return e;
}
function matches(n, sel) {
  sel = sel.trim().split(/\s+/).pop();
  let m = sel.match(/^\[data-v="(\w+)"\]$/); if (m) return n.dataset.v === m[1];
  m = sel.match(/^([a-z]*)((?:\.[\w-]+)*)(#[\w-]+)?$/i); if (!m) return false;
  if (m[1] && n.tagName !== m[1].toUpperCase()) return false;
  if (m[3] && n.id !== m[3].slice(1)) return false;
  return (m[2] || "").split(".").filter(Boolean).every((c) => n._cls.has(c));
}
const body = El("body"), panel = El("div"); panel.id = "map-panel"; body.appendChild(panel);
const legend = El("div"); legend.className = "map-legend"; panel.appendChild(legend);
const docH = {};
const document = { readyState: "complete", body, createElement: El,
  querySelector: (s) => (s === "#map-panel" ? panel : body.querySelector(s)), addEventListener: (t, f) => { docH[t] = f; } };
const ctx = { window: {}, document, setInterval: (f) => { f(); return 1; }, clearInterval() {}, console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "static", "modes.js"), "utf8"), ctx);
const MD = ctx.DisAtlasModes; assert.ok(MD, "DisAtlasModes exported");
const tabs = panel.querySelector(".ctx-tabs"), strip = panel.querySelector(".ctx-strip");
assert.ok(tabs && strip, "tabs and strip mounted");
assert.ok(panel.children.indexOf(strip) < panel.children.indexOf(legend), "strip sits above the cluster legend");
assert.strictEqual(MD.mode(), "disease"); assert.strictEqual(tabs.hidden, true, "no tabs while only clusters exist");
const changes = []; MD.onChange((m) => changes.push(m));
MD.activate("drug", "prednisolone");
assert.strictEqual(MD.mode(), "drug"); assert.strictEqual(tabs.hidden, false);
assert.strictEqual(legend.style.display, "none", "legend hidden while the drug dock is shown");
assert.strictEqual(MD.dock("drug").hidden, false); assert.strictEqual(MD.dock("bio").hidden, true);
assert.strictEqual(tabs.querySelector('[data-v="drug"]').querySelector(".ctx-lbl").textContent, "prednisolone");
assert.ok(body.classList.contains("mode-drug"));
MD.activate("bio", "IL6");
let s = MD.state(); assert.strictEqual(s.mode, "bio"); assert.strictEqual(s.drug_layer, false, "bio replaces drug"); assert.strictEqual(tabs.querySelector('[data-v="drug"]').hidden, true);
MD.show("disease"); assert.strictEqual(MD.view(), "disease"); assert.strictEqual(MD.mode(), "bio", "Legend tab only switches the strip"); assert.strictEqual(legend.style.display, "");
MD.show("bio"); docH.keydown({ key: "Escape", target: { tagName: "CANVAS" } }); assert.strictEqual(MD.view(), "disease", "Esc returns to clusters");
MD.show("drug"); assert.strictEqual(MD.view(), "disease", "cannot show an inactive layer");
MD.activate("drug", "x"); MD.show("drug"); MD.show("bio"); assert.strictEqual(MD.view(), "drug", "clicking an inactive Biology tab takes no action (stays on the current view)");
assert.strictEqual(MD.state().biology_layer, false); assert.ok(legend.classList.contains("ctx-off"), "the cluster legend is hidden (class) while the Drug tab is open"); MD.deactivate("drug"); assert.ok(!legend.classList.contains("ctx-off"), "legend back on the Legend tab"); MD.activate("bio", "IL6");
MD.deactivate("bio"); s = MD.state(); assert.strictEqual(s.mode, "disease"); assert.strictEqual(tabs.hidden, true);
assert.deepStrictEqual(changes, ["drug", "bio", "drug", "disease", "bio", "disease"]);
const mcss = fs.readFileSync(path.join(__dirname, "..", "static", "map.css"), "utf8");
assert.ok(/\.ctx-tab\[hidden\]\s*\{\s*display:\s*none/.test(mcss), "hidden Drug / Biology tabs are not displayed");
assert.ok(/data-v="disease"[^>]*>(?:<i[^>]*><\/i>)?Legend<\/button>/.test(fs.readFileSync(path.join(__dirname, "..", "static", "modes.js"), "utf8")), "the first tab is labelled Legend");
console.log("ok modes");
