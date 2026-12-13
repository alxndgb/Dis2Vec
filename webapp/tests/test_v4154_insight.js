// v4.15.4: save_insight notes: what the page must keep true (functions and patterns read from static/chat.js).
// Run: node webapp/tests/test_v4154_insight.js
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const src = fs.readFileSync(path.join(__dirname, "..", "static", "chat.js"), "utf8");
const py = fs.readFileSync(path.join(__dirname, "..", "app", "learnings.py"), "utf8");
const grab = re => { const m = src.match(re); assert(m, "not found: " + re); return m[0]; };
// the 8-character tag a note carries is the tag the page shows for the conversation
const shortId = new Function(grab(/const shortId = [^\n]*\n/) + "; return shortId;")();
assert.strictEqual(shortId("3f2a9c1e-77aa-4b1c-9d2e-000000000000"), "3f2a9c1e");
assert(/tag = sid\.replace\("-", ""\)\.lower\(\)\[:8\]/.test(py), "server tag no longer the first 8 characters of the id");
// server-supplied step labels (e.g. "Leaving a note for the DisAtlas curators") are written as text, never as HTML
assert(/rec\.li\.querySelector\("\.chat-st-label"\)\.textContent = rec\.label;/.test(src), "step label must use textContent");
assert(!/\.chat-st-label"\)\.innerHTML/.test(src), "step label must not use innerHTML");
// a tool that is not known to the page still gets a readable name (underscores -> spaces)
const toolLabel = new Function(grab(/const toolLabel = [^\n]*\n/).replace(/isCodeTool\(n\)/, "false").replace(/langOf\(n\)/g, "''") + "; return toolLabel;")();
assert.strictEqual(toolLabel("save_insight"), "save insight");
// the page never offers the model's note text or file name to the user as a link
assert(!/save_insight|agent-insight_/.test(src), "chat.js must not know about insight files");
console.log("test_v4154_insight: ok");
