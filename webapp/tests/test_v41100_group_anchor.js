// v4.11.0 group anchors in chat.js: link -> action, decoration class, key entry, guide.js notice.
// Run: node webapp/tests/test_v41100_group_anchor.js
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const rd = f => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const src = rd("chat.js"), guide = rd("guide.js"), css = rd("chat.css");
const grab = re => { const m = src.match(re); assert(m, "not found: " + re); return m[0]; };

const A = new Function(grab(/function mapLinkActions\(url, text\) \{[\s\S]*?\n  \}\n/) + "; return mapLinkActions;")();
const r = A("map:group/MONDO:0019056", "neuromuscular disease");
assert.strictEqual(r.group, "MONDO:0019056"); assert.strictEqual(r.label, "neuromuscular disease");
assert(/Group of diseases/.test(r.what) && !r.acts, "a group link carries no inline acts (members come from the server)");
assert.strictEqual(A("map:group", "x"), null);
assert.strictEqual(A("map:disease/MONDO:1", "x").acts[0].type, "select");     // unchanged

assert(/async function runGroup\(id, label\)/.test(src) && /\/api\/group\//.test(src), "runGroup fetches /api/group");
assert(/if \(r\.group\) \{ runGroup\(r\.group, r\.label\)/.test(src), "runMapLink dispatches group links");
assert(/if \(r\.group\) a\.classList\.add\("md-group"\)/.test(src), "decorated with md-group");
assert(/chat-key-sw grp/.test(src) && /md-group/.test(css) && /chat-key-sw\.grp/.test(css), "style and legend entry");
assert(/b\.group/.test(guide) && /gd-group-show/.test(guide) && /map:group\//.test(guide), "briefing notice and button");
console.log("test_v41100_group_anchor: ok");
