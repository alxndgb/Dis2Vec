// Conversation ID tag: time formatting and short id (functions extracted from static/chat.js).
// Run: node webapp/tests/test_session_meta.js
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const src = fs.readFileSync(path.join(__dirname, "..", "static", "chat.js"), "utf8");
const grab = re => { const m = src.match(re); assert(m, "not found: " + re); return m[0]; };
const fmtSrc = grab(/function fmtStamp\(t, ref\) \{[\s\S]*?\n  \}\n/);
const idSrc = grab(/const shortId = [^\n]*\n/);
const fmtStamp = new Function(fmtSrc + "; return fmtStamp;")();
const shortId = new Function(idSrc + "; return shortId;")();
const p = n => String(n).padStart(2, "0");
const d = new Date(2026, 10, 6, 14, 15, 30);              // local time
const sec = d.getTime() / 1000;
assert.strictEqual(fmtStamp(sec), "2026-11-06 14:15");     // server times are epoch seconds
assert.strictEqual(fmtStamp(d.getTime()), "2026-11-06 14:15"); // client times are epoch ms
const later = new Date(2026, 10, 6, 16, 2).getTime() / 1000;
assert.strictEqual(fmtStamp(later, sec), "16:02");         // same day as created: time only
const nextDay = new Date(2026, 10, 7, 9, 5).getTime() / 1000;
assert.strictEqual(fmtStamp(nextDay, sec), "2026-11-07 09:05");
assert.strictEqual(fmtStamp(null), "");
assert.strictEqual(fmtStamp("not a date"), "");
assert.strictEqual(shortId("3f2a9c1e-77aa-4b1c-9d2e-000000000000"), "3f2a9c1e");
assert.strictEqual(shortId(null), "");
// the tag sits right after the release tag in the context line
assert(/title="release">\$\{esc\(DA\(\)\.release \|\| "default"\)\}<\/span>`, sessTagHtml\(\)\]/.test(src), "tag not next to release");
// restored turns never show the feedback control
assert(/turn\.final\(\{ restored: true,/.test(src));
// v4.5.7: reopened answers keep follow-up chips and their map actions (behind a button, not re-applied on open)
assert(/turn\.final\(\{ restored: true,[\s\S]{0,300}followups: t\.followups \|\| \[\]/.test(src), "restore drops follow-ups");
assert(/restoreActions\(turn, t\.actions\);/.test(src), "restore drops map actions");
const ra = grab(/function restoreActions\(turn, actions\) \{[\s\S]*?\n  \}\n/);
assert(/b\.onclick = \(\) => \{ applyActions\(acts\)/.test(ra) && !/^\s*applyActions\(acts\);/m.test(ra), "actions must wait for a click");
// map-link clicks are delegated on the log, so links in reopened answers still drive the map
assert(/log\.addEventListener\("click", e => \{\s*const a = e\.target && e\.target\.closest \? e\.target\.closest\("a\.md-map"\)/.test(src));
console.log("test_session_meta: ok");
