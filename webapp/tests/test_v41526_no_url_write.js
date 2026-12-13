const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const nc = S("nochat/nochat.js"), nh = S("nochat/index.html");
assert.ok(!/syncUrl|replaceState|pushState|location\.(href|search|hash)\s*=/.test(nc), "nochat.js never writes the address");
assert.ok(!/addRowToSelection/.test(nc) && /blockRowClick/.test(nc) && /stopPropagation/.test(nc), "row click blocked, not used to select");
assert.ok(/tr\.row \{ cursor: default; \}/.test(S("nochat/nochat.css")), "default cursor on rows");
const g = nh.indexOf("v4.15.26: this page never changes its own address");
assert.ok(g > 0 && g < nh.indexOf("/app.js") && g < nh.indexOf("/nb_order.js"), "history guard comes before every other script");
assert.ok(/H\.replaceState = function \(\) \{\}/.test(nh) && /H\.pushState = function \(\) \{\}/.test(nh), "replaceState and pushState are no-ops");
// run the guard against a stub
const m = nh.match(/<script>\/\* v4\.15\.26[\s\S]*?<\/script>/)[0].replace(/^<script>|<\/script>$/g, "");
const calls = []; const win = { history: { replaceState: () => calls.push("r"), pushState: () => calls.push("p") } };
require("vm").runInNewContext(m, { window: win }); win.history.replaceState(null, "", "x"); win.history.pushState(null, "", "x");
assert.deepStrictEqual(calls, [], "address changes are blocked");
console.log("test_v41526_no_url_write: ok");
