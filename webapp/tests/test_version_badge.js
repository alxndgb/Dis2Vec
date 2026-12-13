// node webapp/tests/test_version_badge.js
const assert = require("assert");
const v = require("../static/version.js");
const el = { textContent: "", title: "" };
v.render(el, { version: "4.0.0", build: "ab12cd34", started: "2026-11-06T15:00:00Z" });
assert.strictEqual(el.textContent, "webapp v4.0.0 \u00b7 build ab12cd34");
assert.ok(/server started 2026-11-06 \d\d:\d\d/.test(el.title), el.title);
const fs = require("fs"), path = require("path");
const html = fs.readFileSync(path.join(__dirname, "../static/index.html"), "utf8");
assert.ok(html.indexOf('id="app-version"') > 0 && html.indexOf('id="app-version"') < html.indexOf('release-select'));
assert.ok(/<script src="version.js"><\/script>/.test(html));
console.log("test_version_badge: ok");
