// v4.11.2: the neighbour table becomes a sideways-scrolling box when it is wider than its card.
// Run: node webapp/tests/test_v41102_table_fit.js
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..", "static");
const cls = new Set();
const wrap = { clientWidth: 700, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) } };
const tbl = { offsetWidth: 700, parentNode: wrap };
let ro; const queue = []; const flush = () => { while (queue.length) queue.shift()(); };
const win = { addEventListener() {}, ResizeObserver: function (cb) { ro = cb; this.observe = () => {}; } };
const ctx = { window: win, document: { getElementById: id => (id === "nb-table" ? tbl : null) }, requestAnimationFrame: f => { queue.push(f); return 1; } };
ctx.window.requestAnimationFrame = ctx.requestAnimationFrame;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "tablefit.js"), "utf8"), ctx);
const F = ctx.window.DisAtlasTableFit;
assert.strictEqual(F.wantWide(900, 700), true);  assert.strictEqual(F.wantWide(700, 700), false); assert.strictEqual(F.wantWide(701, 700), false);
assert.strictEqual(F.wantWide(702, 700), true);
flush(); assert.ok(!cls.has("wide"), "fits: page-level flow");
tbl.offsetWidth = 880; ro(); flush(); assert.ok(cls.has("wide"), "wider than the card: scroll box");
wrap.clientWidth = 685; ro(); flush(); assert.ok(cls.has("wide"), "a vertical scrollbar narrows the box: stays a scroll box");
wrap.clientWidth = 900; tbl.offsetWidth = 900; ro(); flush(); assert.ok(!cls.has("wide"), "fits again: back to page-level flow");
const css = fs.readFileSync(path.join(root, "style.css"), "utf8"), html = fs.readFileSync(path.join(root, "index.html"), "utf8");
assert.ok(/\.table-wrap\.wide\s*\{[^}]*overflow:\s*auto[^}]*max-height/.test(css), "css for the scroll box");
assert.ok(/tablefit\.js/.test(html), "script is loaded");
console.log("test_v41102_table_fit: ok");
