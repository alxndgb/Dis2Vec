const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const nc = S("nochat/nochat.js"), nh = S("nochat/index.html");
assert.ok(/map-clear-ann, \.sel-clear/.test(nc), "Clear All and Selected-Clear are handled on the nochat page");
assert.ok(/zoomTo\("fit"\)/.test(nc) && /clearSelection/.test(nc) && /clearQuery/.test(nc) && /clearLayers/.test(nc), "clears the selection, query and layers, then fits the map");
assert.ok(!/agent_bridge/.test(nh), "assistant bridge still not loaded");
const blk = nc.slice(nc.indexOf("v4.15.25: Clear All"), nc.indexOf("function ready()"));
assert.ok(blk.length > 500 && !/fetch\(|XMLHttpRequest|sendBeacon|WebSocket/.test(blk), "no network calls in the new v4.15.25 code");
assert.ok(/data-hover-id/.test(blk), "row hover id kept");
assert.ok(!/addRowToSelection|style\.cursor/.test(nc), "row click and pointer cursor removed (v4.15.26)");
// run the handler against stubs
const calls = [];
const handlers = {};
const sandbox = { calls, document: { addEventListener: (t, f) => { handlers[t] = f; }, querySelector: () => null, getElementById: () => null }, setTimeout: (f) => f(),
  location: { search: "" }, history: { replaceState() {} }, URLSearchParams, URL, console };
sandbox.window = sandbox;
sandbox.DisAtlas = { clearSelection: () => calls.push("sel"), clearQuery: () => calls.push("query"), clearHighlight: () => calls.push("hl") };
sandbox.DisAtlasMap = { clearLayers: () => calls.push("layers"), zoomTo: (t) => calls.push("zoom:" + t) };
require("vm").runInNewContext(nc, sandbox);
const btn = (cls) => ({ target: { closest: () => ({ classList: { contains: (c) => c === cls } }) } });
handlers.click(btn("map-clear-ann"));
assert.deepStrictEqual(calls, ["layers", "hl", "sel", "query", "zoom:fit"], "Clear All order");
calls.length = 0; handlers.click(btn("sel-clear")); assert.deepStrictEqual(calls, ["zoom:fit"], "Selected Clear zooms out");
calls.length = 0; handlers.click({ target: { closest: () => null } }); assert.deepStrictEqual(calls, [], "other clicks ignored");
console.log("test_v41525_clear_all: ok");
