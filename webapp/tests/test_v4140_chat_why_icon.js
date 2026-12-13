// v4.14.0: an icon next to every disease in a chat answer opens "why close" for the selected disease against that disease;
// the window states the similarity score and the rank. Runs the real chat.js block and pair_view.js simHtml with stubs.
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const chat = S("chat.js"), pv = S("pair_view.js");

// ---- chat icon ----
const i0 = chat.indexOf("/* v4.14.0: next to every disease in an answer"), i1 = chat.indexOf("  window.DisAtlasMapLinks = Object.freeze");
assert.ok(i0 > 0 && i1 > i0, "icon block present");
assert.ok(/paintClasses\(scope\);\s*addWhyIcons\(scope\);/.test(chat), "icons are added when links are decorated");
const block = chat.slice(i0, i1);
function mkLink(id, text) {
  const cells = []; const a = { closest: () => { const c = { cls: new Set(), classList: { add: (x) => c.cls.add(x) } }; cells.push(c); return c; }, cells: cells, dataset: { map: "map:disease/" + id }, textContent: text, nextElementSibling: null, classList: { contains: () => false }, parent: null };
  a.after = (n) => { n.nextElementSibling = a.nextElementSibling; a.nextElementSibling = n; a.parent.items.splice(a.parent.items.indexOf(a) + 1, 0, n); };
  return a;
}
function mkBtn() {
  const cls = new Set();
  return { dataset: {}, title: "", attrs: {}, className: "", type: "", innerHTML: "", nextElementSibling: null,
    classList: { contains: (c) => cls.has(c) || this_has(c, this_b), toggle: (c, on) => { on ? cls.add(c) : cls.delete(c); }, _s: cls },
    setAttribute(k, v) { this.attrs[k] = v; } };
}
let this_b = null; function this_has() { return false; }
const mkBtn2 = () => { const b = mkBtn(); b.classList.contains = (c) => b.classList._s.has(c) || (b.className.split(" ").indexOf(c) >= 0); return b; };
function run(win) {
  const listeners = {}, events = [], opened = [];
  const log = { addEventListener: (t, f) => { (listeners[t] = listeners[t] || []).push(f); } };
  const doc = { createElement: () => mkBtn2() };
  win.DisAtlasPairView = { open: (a, b) => opened.push([a, b]) };
  const diseaseIdOf = (a) => { const m = /^map:disease\/(.+)$/.exec(a.dataset.map); return m ? m[1] : null; };
  const f = new Function("log", "window", "document", "diseaseIdOf", "logEvent", block + "; return { addWhyIcons: addWhyIcons, refreshWhy: refreshWhy };");
  const api = f(log, win, doc, diseaseIdOf, (k, v) => events.push([k, v]));
  return { api, listeners, events, opened };
}
function scopeOf(links) { const s = { items: links.slice(), querySelectorAll: () => s.items.filter((x) => x.dataset.map) }; links.forEach((a) => { a.parent = s; }); return s; }
const click = (r, b) => { let stopped = false; r.listeners.click.forEach((f) => f({ target: { closest: (sel) => (sel === "button.md-why" ? b : null) }, preventDefault() {}, stopPropagation() { stopped = true; } })); return stopped; };
const sel1 = { disease_id: "MONDO:1", label: "asthma" };

// selected disease: one icon after each disease link, enabled, opens the pair (selected, chat disease)
let win = { DisAtlas: { query: sel1, selection: [sel1] } };
let r = run(win);
let links = [mkLink("MONDO:2", "COPD"), mkLink("MONDO:3", "bronchiectasis")], sc = scopeOf(links);
r.api.addWhyIcons(sc); r.api.addWhyIcons(sc);                  // a second pass adds nothing
assert.strictEqual(sc.items.length, 4, "one icon per disease, no duplicates");
links.forEach((a) => assert.ok(a.nextElementSibling && a.nextElementSibling.className === "md-why", "icon directly after the link"));
const b0 = links[0].nextElementSibling;
assert.ok(/<\/i>why$/.test(b0.innerHTML), "the button spells out why: " + b0.innerHTML);
assert.ok(!b0.classList.contains("md-why-off") && /Why are asthma and COPD close/.test(b0.title) && /similarity score and rank/.test(b0.title), b0.title);
assert.ok(click(r, b0), "the click does not reach the disease link handler");
assert.deepStrictEqual(r.opened, [[{ disease_id: "MONDO:1", label: "asthma" }, { disease_id: "MONDO:2", label: "COPD" }]]);
assert.deepStrictEqual(r.events[0], ["why_icon", "MONDO:1 | MONDO:2"]);

// nothing selected: disabled, with a reason, and a click opens nothing
win.DisAtlas = { query: null, selection: [] }; r.opened.length = 0;
click(r, b0); assert.strictEqual(r.opened.length, 0); assert.ok(b0.classList.contains("md-why-off") && /Select a disease first/.test(b0.title), b0.title);
// several selected
win.DisAtlas = { query: sel1, selection: [sel1, { disease_id: "MONDO:9", label: "x" }] };
click(r, b0); assert.strictEqual(r.opened.length, 0); assert.ok(/Several diseases are selected/.test(b0.title), b0.title);
// the chat disease is the selected one
win.DisAtlas = { query: { disease_id: "MONDO:2", label: "COPD" }, selection: [{ disease_id: "MONDO:2" }] };
click(r, b0); assert.strictEqual(r.opened.length, 0); assert.ok(/is the selected disease/.test(b0.title), b0.title);
// selection without a query disease (one tag) still works, and the state is re-read on hover
win.DisAtlas = { query: null, selection: [sel1] };
r.listeners.mouseover.forEach((f) => f({ target: { closest: () => b0 } })); assert.ok(!b0.classList.contains("md-why-off"), "re-enabled on hover");
// a table cell holding a disease gets the width class (the CSS keeps the column readable)
assert.ok(links[0].cells.length > 0 && links[0].cells[0].cls.has("md-dis-cell"), "disease cell is marked");
const css = S("chat.css");
assert.ok(/td\.md-dis-cell[^{]*\{[^}]*min-width:\s*13em/.test(css), "min-width rule for disease columns");
// group / drug links get no icon
const g = mkLink("x", "t"); g.dataset.map = "map:cluster/34"; const sc2 = scopeOf([g]); r.api.addWhyIcons(sc2); assert.strictEqual(sc2.items.length, 1, "only disease links get an icon");

// ---- window: similarity score and rank ----
const a0 = pv.indexOf("function fmtN"), a1 = pv.indexOf("function bodyHtml(");
assert.ok(a0 > 0 && a1 > a0, "simHtml present");
const sim = new Function("esc", "name", "qm", pv.slice(a0, a1) + "; return simHtml;")(
  (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"), (d) => d.label, (t) => "[?" + t + "]");
const h = sim({ a: { label: "asthma" }, b: { label: "COPD" }, similarity: { probability: 0.91234, probability_sd: 0.01, cosine_mean: 0.5, rank_ab: 12, rank_ba: 1234, n_candidates: 24567, by: "probability" } });
assert.ok(/Similarity score/.test(h) && /<b>0\.912<\/b>/.test(h) && /rank <b>12<\/b> of 24,567 among asthma's neighbours/.test(h) && /rank <b>1,234<\/b> among COPD's/.test(h), h);
assert.ok(/row number in the Top-K table/.test(h), "hover explains the rank");
assert.strictEqual(sim({ a: { label: "a" }, b: { label: "b" } }), "", "no score, no line");
assert.strictEqual(sim({ a: { label: "a" }, b: { label: "b" }, similarity: null }), "");
assert.ok(/function bodyHtml\(r, st, radar\) \{[^]*?return \(isSet\(r\) \? setHeadHtml\(r\) : simHtml\(r\)\) \+ inner; \}/.test(pv), "the line leads every body (v4.15.2: the set view leads with the set header instead)");
console.log("test_v4140_chat_why_icon: ok");
