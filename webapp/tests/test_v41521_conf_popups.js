// v4.15.21: neighbour badge says confidence, each badge and tag has a ? popup
const assert = require("assert"); const fs = require("fs"); const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "../static/guide.js"), "utf8");
const ix = fs.readFileSync(path.join(__dirname, "../static/index.html"), "utf8");
assert.ok(src.includes('high: "high confidence"') && src.includes('low: "low confidence"'), "confidence words");
assert.ok(/function nbBadge[\s\S]*?tagQ\(t\)/.test(src), "badge has a ? popup");
assert.strictEqual((src.match(/\+ tagQ\("/g) || []).length, 3, "gene, profile and group tags each have a ? popup");
assert.ok(!/gd-tag-prof" title=/.test(src) && !/gd-tag-gene" title=/.test(src), "no duplicate native tooltips");
assert.ok(src.includes("not clinical, genetic or diagnostic evidence"), "no overselling");
assert.ok(ix.includes("guide.js?v=v41522") && ix.includes("guide.css?v=v41522"), "cache tags");
console.log("test_v41522_conf_popups: ok");
