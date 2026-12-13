// v4.9 shareable conversation links: ?session / ?fork parsing, exact and fork share links, address-bar updates
// that keep other params, and the fork-on-open wiring. Functions are extracted from static/chat.js.
// Run: node webapp/tests/test_session_share.js   (works on Node 10+)
"use strict";
var fs = require("fs"), path = require("path"), assert = require("assert");
var src = fs.readFileSync(path.join(__dirname, "..", "static", "chat.js"), "utf8");
function grab(re) { var m = src.match(re); assert(m, "not found: " + re); return m[0]; }

var block = grab(/const SID_RE = [\s\S]*?\n  function sessionUrl\(href, id, fork\) \{[\s\S]*?\n  \}\n/);
var api = new Function("URL", block + "; return { SID_RE: SID_RE, parseSessionParams: parseSessionParams, shareLink: shareLink, sessionUrl: sessionUrl };")(URL);
var parseSessionParams = api.parseSessionParams, shareLink = api.shareLink, sessionUrl = api.sessionUrl;

// the client id pattern is the server's _SID_RE
var py = fs.readFileSync(path.join(__dirname, "..", "app", "chat.py"), "utf8");
assert(py.indexOf('_SID_RE = re.compile(r"^[0-9a-fA-F-]{36}$")') >= 0, "server pattern changed");
assert.strictEqual(api.SID_RE.source, "^[0-9a-fA-F-]{36}$");

var ID = "3f2a9c1e-77aa-4b1c-9d2e-0123456789ab";
var BASE = "https://atlas.example.org:8020/disatlas/";

// 1) parsing and validation of ?session and ?fork
assert.deepStrictEqual(parseSessionParams(BASE + "?release=v3.2.0"), { session: null, fork: false, bad: false });
assert.deepStrictEqual(parseSessionParams(BASE + "?release=v3.2.0&session=" + ID), { session: ID, fork: false, bad: false });
assert.deepStrictEqual(parseSessionParams(BASE + "?session=" + ID + "&fork=1"), { session: ID, fork: true, bad: false });
assert.deepStrictEqual(parseSessionParams(BASE + "?fork=1&session=" + ID.toUpperCase()), { session: ID.toUpperCase(), fork: true, bad: false });
assert.strictEqual(parseSessionParams(BASE + "?session=" + ID + "&fork=0").fork, false);
assert.strictEqual(parseSessionParams(BASE + "?session=" + ID + "&fork=").fork, false);
assert.strictEqual(parseSessionParams(BASE + "?fork=1").fork, false, "fork without a session does nothing");
assert.strictEqual(parseSessionParams(BASE + "?session=").bad, false, "empty param is ignored");
["abc", ID + "0", ID.slice(1), ID.replace("3", "g"), "../../etc/passwd" + Array(21).join("x"), "<script>alert(1)</script>-----------------"]
  .forEach(function (bad) {
    var r = parseSessionParams(BASE + "?session=" + encodeURIComponent(bad) + "&fork=1");
    assert.deepStrictEqual(r, { session: null, fork: false, bad: true }, bad);
  });
assert.deepStrictEqual(parseSessionParams("not a url"), { session: null, fork: false, bad: false });
assert.strictEqual(parseSessionParams(BASE + "?session=" + ID + "#map").session, ID);

// 2) share links: <origin><path>?release=<session release>&session=<id>[&fork=1]; other page params are not shared
var page = BASE + "?release=v3.3.0&q=MONDO%3A0005148&session=" + ID + "#map";
assert.strictEqual(shareLink(page, ID, "v3.2.0", false), "https://atlas.example.org:8020/disatlas/?release=v3.2.0&session=" + ID);
assert.strictEqual(shareLink(page, ID, "v3.2.0", true), "https://atlas.example.org:8020/disatlas/?release=v3.2.0&session=" + ID + "&fork=1");
assert.strictEqual(shareLink("http://127.0.0.1:8020/", ID, null, false), "http://127.0.0.1:8020/?session=" + ID);
assert.strictEqual(shareLink(BASE, ID, "v3.2.0+rc 1", false), "https://atlas.example.org:8020/disatlas/?release=v3.2.0%2Brc%201&session=" + ID);
// a share link round-trips through the parser
assert.deepStrictEqual(parseSessionParams(shareLink(page, ID, "v3.2.0", true)), { session: ID, fork: true, bad: false });
assert.deepStrictEqual(parseSessionParams(shareLink(page, ID, "v3.2.0", false)), { session: ID, fork: false, bad: false });

// 3) address bar: session set/cleared, other params (release included) and the hash kept
var u1 = new URL(sessionUrl(BASE + "?release=v3.2.0&q=x#map", ID, false));
assert.strictEqual(u1.searchParams.get("release"), "v3.2.0");
assert.strictEqual(u1.searchParams.get("q"), "x");
assert.strictEqual(u1.searchParams.get("session"), ID);
assert.strictEqual(u1.searchParams.get("fork"), null);
assert.strictEqual(u1.hash, "#map");
var u2 = new URL(sessionUrl(u1.toString(), ID, true));
assert.strictEqual(u2.searchParams.get("fork"), "1");
var u3 = new URL(sessionUrl(u2.toString(), null, false));                    // New chat
assert.strictEqual(u3.searchParams.get("session"), null);
assert.strictEqual(u3.searchParams.get("fork"), null);
assert.strictEqual(u3.searchParams.get("release"), "v3.2.0");
assert.strictEqual(u3.searchParams.get("q"), "x");
var u4 = new URL(sessionUrl(u2.toString(), "aaaaaaaa-0000-4000-8000-000000000000", false));   // fork answered: new id, fork dropped
assert.strictEqual(u4.searchParams.get("session"), "aaaaaaaa-0000-4000-8000-000000000000");
assert.strictEqual(u4.searchParams.get("fork"), null);
assert.strictEqual(sessionUrl(BASE + "?release=v3.2.0", null, true), BASE + "?release=v3.2.0", "no session: nothing to add");

// 4) wiring in the panel
// the page's `history` array shadows window.history inside chat.js, so the address bar must go through window.history
assert(!/[^.\w]history\.replaceState/.test(src), "use window.history.replaceState");
assert(/window\.history\.replaceState\(window\.history\.state, "", next\)/.test(src));
var setSess = grab(/function setSession\(id, meta\) \{[\s\S]*?\n  \}\n/);
assert(/syncUrl\(\);/.test(setSess), "setSession updates the address bar");
var newChat = grab(/function newChat\(\) \{[\s\S]*?\n  \}\n/);
assert(/setSession\(null\)[\s\S]*forkNext = false/.test(newChat) || /forkNext = false[\s\S]*setSession\(null\)/.test(newChat));
var syncSrc = grab(/function syncUrl\(\) \{[\s\S]*?\n  \}\n/);
assert(/sessionUrl\(window\.location\.href, sessionId, forkNext\)/.test(syncSrc));
// a fork link: restore(), then forkNext = true and a note; send() then posts fork: true
var ofu = grab(/async function openFromUrl\(\) \{[\s\S]*?\n  \}\n/);
assert(/parseSessionParams\(window\.location\.href\)/.test(ofu));
assert(/await restore\(p\.session, true\)/.test(ofu));
assert(/if \(p\.fork\) \{\s*forkNext = true; syncUrl\(\);\s*addMsg\("system", "Opened as a fork/.test(ofu), "fork-on-open flag");
assert(/if \(p\.bad\)[\s\S]*?addMsg\("system", "The conversation link is not valid/.test(ofu), "bad id message");
assert(/if \(!ok\) \{[\s\S]*?setSession\(null\)[\s\S]*?not found/.test(ofu), "unknown id message");
assert(/if \(forkNext\) body\.fork = true;/.test(src), "send() forks when forkNext is set");
// after the answer forkNext is cleared before the new id goes to the address bar (so ?fork is dropped)
assert(/forkNext = false; sessionRelease = f\.release \|\| body\.release; setSession\(f\.session_id/.test(src));
// restore() keeps the release-mismatch fork and reports success
var rs = grab(/async function restore\(id, quiet\) \{[\s\S]*?\n  \}\n/);
assert(/forkNext = !!\(sessionRelease && cur && sessionRelease !== cur\)/.test(rs));
assert(/return true;/.test(rs) && /return false;/.test(rs));
// share menu: both items, clipboard fallback, access note, Escape / outside click
var os = grab(/function openShare\(anchor, id, release\) \{[\s\S]*?\n  \}\n/);
assert(/Copy exact link/.test(os) && /Copy fork link/.test(os) && /Link copied/.test(os));
assert(/shareLink\(window\.location\.href, id, release, fork\)/.test(os));
assert(/readonly/.test(os) && /fallback/.test(os), "selectable fallback when clipboard is blocked");
assert(/Conversations are private to the browser that started them/.test(os), "access note: conversations are per browser");
assert(/e\.key === "Escape" && shareMenu/.test(src) && /!shareMenu\.contains\(e\.target\)\) closeShare\(\)/.test(src));
console.log("test_session_share: ok");
