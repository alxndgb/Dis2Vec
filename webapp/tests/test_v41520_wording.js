// v4.15.20: neighbour list wording (heading, scope line, score tooltip, basis and group tags, drug subtitle)
const fs = require("fs"), path = require("path"), assert = require("assert");
const src = fs.readFileSync(path.join(__dirname, "..", "static", "guide.js"), "utf8");
assert.ok(!src.includes("<h3>Closest diseases</h3>"), "old heading gone");
assert.ok(src.includes("<h3>Most similar disease profiles</h3>"), "new heading");
assert.ok(src.includes("does not measure how often two diseases occur together"), "scope line");
assert.ok(src.includes("not clinical, genetic or diagnostic evidence"), "strength tooltip says what it is not");
assert.ok(src.includes("profile only") && src.includes("gene-linked") && src.includes("group of "), "tags");
assert.ok(src.includes("an idea to test, not evidence for this disease"), "drug subtitle");
assert.ok(!/closest diseases/i.test(src), "no 'closest diseases' wording left in the briefing");
const ix = fs.readFileSync(path.join(__dirname, "..", "static", "index.html"), "utf8");
assert.ok(/guide\.js\?v=v4152[0123456]/.test(ix) && /guide\.css\?v=v4152[0123456]/.test(ix), "cache tags");
console.log("test_v41520_wording: ok");
