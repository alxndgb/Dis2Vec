/* v4.10.0 drug card + drug search shading (tiny DOM stub, no jsdom: the cluster jsdom needs a newer node than v10).
   Hub-disease and benchmark-holdout links are shown with classes, tags and legend toggles; the toggles hide / show them
   on the card and in the rows sent to the map. Synthetic data only (holdout flag mocked on /api/drug rows).
   Node v10. Run: node webapp/tests/test_drug_card_shading.js */
"use strict";
var assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm"), URLc = require("url").URL;

function El(tag) {
  var cls = new Set();
  var e = { tagName: String(tag).toUpperCase(), children: [], parentNode: null, hidden: false, style: {}, dataset: {}, attrs: {}, _h: {},
    textContent: "", title: "", value: "", scrollTop: 0, clientHeight: 0, scrollHeight: 0, _html: "" };
  Object.defineProperty(e, "className", { get: function () { return Array.from(cls).join(" "); }, set: function (v) { cls = new Set(String(v).split(/\s+/).filter(Boolean)); } });
  Object.defineProperty(e, "innerHTML", { get: function () { return e._html; }, set: function (v) { e._html = String(v); e.children = []; } });
  e.classList = { add: function (c) { cls.add(c); }, remove: function (c) { cls.delete(c); }, contains: function (c) { return cls.has(c); },
    toggle: function (c, on) { if (on === undefined) { on = !cls.has(c); } if (on) { cls.add(c); } else { cls.delete(c); } return on; } };
  e.setAttribute = function (k, v) { e.attrs[k] = String(v); };
  e.appendChild = function (c) { c.parentNode = e; e.children.push(c); return c; };
  e.addEventListener = function (t, f) { (e._h[t] = e._h[t] || []).push(f); };
  e.fire = function (t, ev) { (e._h[t] || []).forEach(function (f) { f(ev || {}); }); };
  e.querySelector = function () { return null; }; e.querySelectorAll = function () { return []; };
  e.focus = function () {}; e.blur = function () {}; e.remove = function () {};
  return e;
}
var ids = {}; ["search-drug", "drug-card", "query-summary"].forEach(function (k) { ids[k] = El("div"); ids[k].id = k; });
var wrap = El("div"); wrap.className = "map-canvas-wrap";
var document = { readyState: "complete", body: El("body"), getElementById: function (k) { return ids[k] || null; },
  querySelector: function (s) { return /map-canvas-wrap/.test(s) ? wrap : null; }, addEventListener: function () {},
  createElement: function (t) {
    var e = El(t);
    if (t === "div") {   // the floating card (any div may become it): the inner nodes drugs.js looks up
      var parts = {}; [".gd-pop-body", ".gd-pop-x", ".gd-pop-min", ".gd-pop-head", ".gd-pop-title"].forEach(function (s) { parts[s] = El("div"); });
      e.querySelector = function (s) { return parts[s] || null; };
    }
    return e;
  } };
var wh = {}, events = [];
function CustomEvent(type, o) { this.type = type; this.detail = o ? o.detail : undefined; }
var DRUG = { compound_id: "SYN:DRUG1", label: "synthetic drug", n_off_map: 1,
  status_labels: { approved: "approved", phase4: "phase 4", phase3: "phase 3", phase2: "phase 2", phase1: "phase 1", other: "trial" },
  counts: { approved: 1, phase4: 0, phase3: 1, phase2: 1, phase1: 1, other: 0 }, off_map: { approved: 0, phase4: 0, phase3: 0, phase2: 1, phase1: 0, other: 0 },
  on_map: [
    { disease_id: "SYN:A", label: "alpha disease", status: "approved", n_trials: 0, holdout: false },
    { disease_id: "SYN:HUB", label: "hub disease one", status: "phase2", n_trials: 4, holdout: false },
    { disease_id: "SYN:HO", label: "holdout disease", status: "phase3", n_trials: 2, holdout: true },
    { disease_id: "SYN:C", label: "gamma disease", status: "phase1", n_trials: 1 }
  ] };
function fetchStub(u) {
  var url = String(u);
  var body = /api\/hub_diseases/.test(url) ? { ok: true, ids: ["SYN:HUB"], tooltip: "Hub disease: top 1% of 1,000 diseases (at least 50 neighbours)." } :
    /api\/drugs\?/.test(url) ? { total: 2, results: [
      { compound_id: "SYN:DRUG1", label: "synthetic drug", best: "approved", n_approved: 1, n_diseases: 4, n_holdout: 1 },
      { compound_id: "SYN:DRUG2", label: "other drug", best: "phase2", n_approved: 0, n_diseases: 2 }] } :
    /api\/drug\?/.test(url) ? DRUG : {};
  return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve(JSON.parse(JSON.stringify(body))); } });
}
var mem = {};
var win = { location: { href: "http://localhost/" }, fetch: fetchStub, localStorage: { getItem: function (k) { return k in mem ? mem[k] : null; }, setItem: function (k, v) { mem[k] = String(v); } },
  addEventListener: function (t, f) { (wh[t] = wh[t] || []).push(f); },
  dispatchEvent: function (ev) { if (ev.type === "disatlas:drug") { events.push(ev.detail); } (wh[ev.type] || []).forEach(function (f) { f(ev); }); return true; } };
var ctx = { window: win, document: document, CustomEvent: CustomEvent, URL: URLc, fetch: fetchStub, localStorage: win.localStorage,
  setTimeout: setTimeout, clearTimeout: clearTimeout, console: console, Promise: Promise };
win.window = win; win.document = document; win.CustomEvent = CustomEvent; win.setTimeout = setTimeout; win.clearTimeout = clearTimeout;
vm.createContext(ctx);
// window globals are reachable both as window.X and bare X (as in a browser)
var src = function (f) { return fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8"); };
vm.runInContext("(function(window){" + src("shading.js") + "\n})(window);", ctx);
vm.runInContext("(function(window){" + src("drugs.js") + "\n})(window);", ctx);
var tick = function (ms) { return new Promise(function (r) { setTimeout(r, ms || 15); }); };

function liOf(html, id) {
  var re = /<li([^>]*)>([\s\S]*?)<\/li>/g, m;
  while ((m = re.exec(html))) { if (m[2].indexOf('data-id="' + id + '"') >= 0) { return { attrs: m[1], body: m[2] }; } }
  return null;
}
function click(sel) {   // sel: {cls, sh}
  var t = { dataset: { sh: sel.sh }, classList: { contains: function (c) { return c === sel.cls; } } };
  ids["drug-card"].fire("click", { target: { closest: function () { return t; } }, preventDefault: function () {} });
}

(async function () {
  await tick();
  var SH = win.DisAtlasShading, DR = win.DisAtlasDrug;
  assert.ok(SH && DR, "modules loaded");
  assert.ok(SH.isHub("SYN:HUB"), "hub list fetched from api/hub_diseases");
  await DR.selectId("SYN:DRUG1", "synthetic drug"); await tick(30);
  var html = ids["drug-card"].innerHTML;
  // classes + tags
  assert.ok(/class="sh-hub"/.test(liOf(html, "SYN:HUB").attrs), "hub row shaded");
  assert.ok(/class="sh-holdout"/.test(liOf(html, "SYN:HO").attrs), "holdout row shaded");
  assert.strictEqual(liOf(html, "SYN:A").attrs, ""); assert.strictEqual(liOf(html, "SYN:C").attrs, "");
  var hb = liOf(html, "SYN:HUB").body, ho = liOf(html, "SYN:HO").body;
  assert.ok(/<span class="tag hub"[^>]*title="[^"]*at least 50 neighbours[^"]*"[^>]*>hub<\/span>/.test(hb), hb);
  assert.ok(/<span class="tag holdout"[^>]*>benchmark holdout<\/span>/.test(ho), ho);
  assert.ok(ho.indexOf('title="In the benchmark holdout split used for model selection; shown for completeness"') >= 0, ho);
  // legend entries / toggles, default shown
  assert.ok(/class="drug-sh"/.test(html), "shading legend on the card");
  assert.ok(/sh-toggle[^"]*" data-sh="hub" aria-pressed="true"/.test(html) && /data-sh="holdout" aria-pressed="true"/.test(html), "default shown");
  var last = events[events.length - 1];
  assert.strictEqual(last.rows.length, 4, "all rows sent to the map");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(last.shading)), { counts: { hub: 1, holdout: 1 }, shown: { hub: true, holdout: true } });
  assert.ok(SH.isHoldout("SYN:HO") && !SH.isHoldout("SYN:A"), "holdout ids known for chat-link decoration");
  // toggle hub off -> card + map rows drop the hub row; legend entry stays (off)
  click({ cls: "sh-toggle", sh: "hub" }); await tick();
  html = ids["drug-card"].innerHTML;
  assert.strictEqual(liOf(html, "SYN:HUB"), null, "hub row hidden by toggle");
  assert.ok(/data-sh="hub" aria-pressed="false"/.test(html), "hub entry marked off");
  last = events[events.length - 1];
  assert.deepStrictEqual(last.rows.map(function (r) { return r.disease_id; }), ["SYN:A", "SYN:HO", "SYN:C"]);
  assert.strictEqual(last.shading.shown.hub, false);
  click({ cls: "sh-toggle", sh: "holdout" }); await tick();
  assert.strictEqual(liOf(ids["drug-card"].innerHTML, "SYN:HO"), null, "holdout row hidden by toggle");
  assert.deepStrictEqual(events[events.length - 1].rows.map(function (r) { return r.disease_id; }), ["SYN:A", "SYN:C"]);
  var st = DR.state();
  assert.ok(st.shading && st.shading.hub_shown === false && st.shading.holdout_shown === false, "page state carries toggle state");
  assert.strictEqual(mem["disatlas.show.hub"], "0", "toggle persisted");
  // both back on
  click({ cls: "sh-toggle", sh: "hub" }); click({ cls: "sh-toggle", sh: "holdout" }); await tick();
  html = ids["drug-card"].innerHTML;
  assert.ok(liOf(html, "SYN:HUB") && liOf(html, "SYN:HO"), "rows back");
  st = DR.state();
  var sr = {}; st.rows.forEach(function (r) { sr[r.disease_id] = r; });
  assert.ok(sr["SYN:HUB"].hub && !sr["SYN:HUB"].holdout && sr["SYN:HO"].holdout && !sr["SYN:A"].hub && !sr["SYN:A"].holdout, "state rows carry flags");
  // drug search: holdout tag where the result has holdout links
  var box = ids["search-drug"], inp = box.children[0], dd = box.children[1];
  inp.value = "syn"; inp.fire("input"); await tick(250);
  var opts = dd.children.filter(function (c) { return c.classList.contains("gd-opt"); });
  assert.strictEqual(opts.length, 2);
  assert.ok(/class="tag holdout"/.test(opts[0].innerHTML), "search result with holdout links is tagged");
  assert.ok(!/tag holdout/.test(opts[1].innerHTML), "no tag without holdout links");
  console.log("drug card shading ok");
})().catch(function (e) { console.error(e); process.exit(1); });
