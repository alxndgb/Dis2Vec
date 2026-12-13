// v4.15.24: the standalone HTML button is gone; /nochat/ has a draggable divider for the table width
const assert = require("assert"); const fs = require("fs"); const path = require("path"); const vm = require("vm");
const S = (f) => fs.readFileSync(path.join(__dirname, "../static", f), "utf8");
const ix = S("index.html"), nh = S("nochat/index.html"), ver = S("version.js"), nc = S("nochat/nochat.js"), css = S("nochat/nochat.css");
for (const [n, h] of [["main", ix], ["nochat", nh]]) {
  assert.ok(!/id="standalone-link"/.test(h) && !/standalone HTML/.test(h), n + ": standalone button removed");
  assert.ok(/id="settings-link"/.test(h), n + ": settings link kept");
}
assert.ok(!/standalone/.test(ver) && !/api\/standalone/.test(ver), "version.js no longer fetches the standalone info");
assert.ok(/id="nc-splitter"[^>]*role="separator"/.test(nh) && /id="nc-right"/.test(nh), "divider markup");
assert.ok(nh.indexOf('id="nc-splitter"') < nh.indexOf('id="nc-right"') && nh.indexOf('class="nc-left"') < nh.indexOf('id="nc-splitter"'), "divider sits between map and table");
assert.ok(/--nc-rw/.test(css) && /nc-splitter/.test(css), "css uses the width variable");
assert.ok(/nochat\.js\?v=v4152[456]/.test(nh) && /nochat\.css\?v=v4152[456]/.test(nh), "cache tags");
const box = { URLSearchParams, URL, window: null }; box.window = box; vm.createContext(box); vm.runInContext(nc, box);
const C = box.DisAtlasNoChatSplit;
assert.strictEqual(C.key, "disatlas.nochatTableWidth");
assert.strictEqual(C.clamp(100, 1400), 300, "minimum 300");
assert.strictEqual(C.clamp(700, 1400), 700, "in range");
assert.strictEqual(C.clamp(5000, 1400), 1400 - 16 - 360, "map keeps 360 px");
assert.strictEqual(C.clamp(500, 600), 300, "narrow window falls back to the minimum");
assert.strictEqual(C.clamp("abc", 1400), null, "junk ignored");
assert.ok(/id="nc-intro"[^>]*hidden/.test(nh) && /Select a disease to start/.test(nh) && /What is DisAtlas\?/.test(nh), "intro panel, hidden until JS shows it");
assert.ok(nh.indexOf('id="nc-intro"') < nh.indexOf('id="panel-neigh"'), "intro sits above the table panel");
assert.ok(/<script src="(\.\.)?\/layout\.js\?v=v41016" defer><\/script>/.test(nh), "layout.js (Selected panel) is loaded");   // relative ../ since the URL-prefix shim (reverse proxies)
assert.ok(/id="header-selected"/.test(nh), "Selected panel markup");
assert.ok(!/DEFAULT_ID/.test(nc), "no default disease left in nochat.js");
const Q = (q) => JSON.parse(JSON.stringify(box.DisAtlasNoChatParse(q)));
assert.deepStrictEqual(Q("").ids, [], "no disease in the address: nothing selected");
assert.deepStrictEqual(Q("?disease=0016244").ids, ["MONDO:0016244"]);
assert.strictEqual(box.DisAtlasNoChatExample, "MONDO:0016244");
const lay = S("layout.js");
assert.ok(!/fetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/.test(lay), "layout.js makes no network calls (it only builds the Selected panel and the chat-panel helpers, which do nothing here)");
console.log("test_v41524_split_standalone: ok");
