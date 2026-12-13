// v4.15.7: the set briefing card has its own Why button next to the heading; it opens the selection window for the members.
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const G = require("../static/guide.js"), PV = require("../static/pair_view.js");
const gsrc = S("guide.js"), ix = S("index.html");
const mem = [["MONDO:1", "lupus"], ["MONDO:2", "<img src=x onerror=alert(1)>"]].map((x) => ({ disease_id: x[0], label: x[1] }));
const B = { kind: "set", available: true, n_members: 2, members: mem, confidence: { label: "weak" }, genes: [], pathways: [], processes: [], drugs: [], nearest: [], text: "x" };
const h = G.setBriefingHtml(B, PV.confHtml);
const head = h.slice(0, h.indexOf("</div>"));
assert.ok(/Briefing: 2 selected diseases/.test(head) && /class="pv-btn gd-whyset"/.test(head) && />Why<\/button>/.test(head), "Why button inside the briefing heading");
assert.strictEqual((h.match(/gd-whyset/g) || []).length, 1, "one Why button");
assert.ok(head.indexOf("shared by k of n") < head.indexOf("gd-whyset"), "button sits after the badge and note");
assert.ok(!/undefined|NaN/.test(h), "clean");
assert.ok(/querySelectorAll\("\.gd-whyset"\)[\s\S]{0,200}PV\.openSelectionWhy\(/.test(gsrc), "click opens the selection window with the briefing members");
assert.ok(/guide\.js\?v=v415(?:[789]|2[0123])/.test(ix), "cache tag");
console.log("test_v4157_briefing_why: ok");
