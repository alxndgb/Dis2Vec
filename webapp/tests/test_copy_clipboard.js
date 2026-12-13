// v4.10.2 copy to clipboard on plain-http pages (no navigator.clipboard): copyText falls back to execCommand("copy");
// the share menu marks the copied item with a check mark. Functions are extracted from static/chat.js.
// Run: node webapp/tests/test_copy_clipboard.js   (works on Node 10+)
"use strict";
var fs = require("fs"), path = require("path"), assert = require("assert");
var src = fs.readFileSync(path.join(__dirname, "..", "static", "chat.js"), "utf8");
var css = fs.readFileSync(path.join(__dirname, "..", "static", "chat.css"), "utf8");
var m = src.match(/\n  function copyText\(text\) \{[\s\S]*?\n  \}\n/); assert(m, "copyText not found");

function env(opts) {
  var log = { exec: 0, removed: 0, appended: 0, clip: [] };
  var doc = {
    body: { appendChild: function () { log.appended++; }, removeChild: function () { log.removed++; } },
    createElement: function () { return { style: {}, setAttribute: function () {}, select: function () {}, setSelectionRange: function () {} }; },
    execCommand: function (c) { assert.strictEqual(c, "copy"); log.exec++; if (opts.execThrows) throw new Error("x"); return !!opts.execOk; }
  };
  var nav = opts.clipboard ? { clipboard: { writeText: function (t) { log.clip.push(t); return opts.clipFails ? Promise.reject(new Error("denied")) : Promise.resolve(); } } } : {};
  var win = { isSecureContext: !!opts.secure };
  var copyText = new Function("window", "navigator", "document", m[0] + "; return copyText;")(win, nav, doc);
  return { copyText: copyText, log: log };
}
function settle(p) { return p.then(function () { return "ok"; }, function () { return "fail"; }); }

var cases = [
  // plain http (this server): no secure context, no clipboard API -> legacy copy
  [{ secure: false, clipboard: false, execOk: true }, "ok", function (l) { assert.strictEqual(l.exec, 1); assert.strictEqual(l.appended, l.removed); }],
  [{ secure: false, clipboard: true, execOk: true }, "ok", function (l) { assert.strictEqual(l.clip.length, 0, "clipboard API not used off https"); assert.strictEqual(l.exec, 1); }],
  [{ secure: false, clipboard: false, execOk: false }, "fail", function (l) { assert.strictEqual(l.removed, 1); }],
  [{ secure: false, clipboard: false, execThrows: true }, "fail", function (l) { assert.strictEqual(l.removed, 1); }],
  // https: clipboard API first, legacy only if it is refused
  [{ secure: true, clipboard: true, execOk: true }, "ok", function (l) { assert.deepStrictEqual(l.clip, ["http://h/?session=1"]); assert.strictEqual(l.exec, 0); }],
  [{ secure: true, clipboard: true, clipFails: true, execOk: true }, "ok", function (l) { assert.strictEqual(l.exec, 1); }],
];
Promise.all(cases.map(function (c) {
  var e = env(c[0]);
  return settle(e.copyText("http://h/?session=1")).then(function (r) { assert.strictEqual(r, c[1], JSON.stringify(c[0])); c[2](e.log); });
})).then(function () {
  // every copy action goes through copyText; none calls navigator.clipboard directly
  assert.strictEqual((src.match(/\(navigator\.clipboard \?/g) || []).length, 0);
  assert((src.match(/copyText\((url|sessionId|reply)\)/g) || []).length === 3, "share, session id and reply copy use copyText");
  // share menu: check mark on the copied item, status line, link box only on failure, menu closes itself
  var share = src.match(/copyText\(url\)\.then\([\s\S]*?\}, fallback\);/); assert(share, "share copy block");
  assert(/b\.classList\.add\("copied"\)/.test(share[0]));
  assert(/inp\.hidden = true/.test(share[0]));
  assert(/\\u2713 Link copied to clipboard/.test(share[0]));
  assert(/closeShare\(\)/.test(share[0]));
  assert(/\.chat-share-menu button\.copied::after \{ content: "\\2713"/.test(css), "check mark style");
  console.log("test_copy_clipboard: ok");
}).catch(function (e) { console.error(e); process.exit(1); });
