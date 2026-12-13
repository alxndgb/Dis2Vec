// v4.15.22: /nochat/ page: query-string parsing, no assistant scripts, chat requests blocked, assistant buttons hidden
const assert = require("assert"); const fs = require("fs"); const path = require("path"); const vm = require("vm");
const S = (f) => fs.readFileSync(path.join(__dirname, "../static", f), "utf8");
const js = S("nochat/nochat.js"), html = S("nochat/index.html"), guide = S("guide.js");

const box = { window: {}, URLSearchParams, URL };
box.window = box; vm.createContext(box); vm.runInContext(js, box);
const P0 = box.DisAtlasNoChatParse;
const P = (q) => JSON.parse(JSON.stringify(P0(q)));   // plain objects: the page code runs in another vm context
assert.deepStrictEqual(P("").ids, [], "no default disease (v4.15.24)");
assert.strictEqual(P("").k, 50); assert.strictEqual(P("").by, "probability"); assert.strictEqual(P("").cls, "");
assert.deepStrictEqual(P("?disease=MONDO:0005147").ids, ["MONDO:0005147"]);
assert.deepStrictEqual(P("?disease=0016244").ids, ["MONDO:0016244"], "bare number gets the MONDO prefix");
assert.deepStrictEqual(P("?disease=mondo_16244").ids, ["MONDO:0016244"]);
assert.deepStrictEqual(P("?disease=MONDO:0016244,MONDO:0005147,MONDO:0016244").ids, ["MONDO:0016244", "MONDO:0005147"], "several ids, no duplicates");
assert.deepStrictEqual(P("?disease=").ids, [], "empty means none");
assert.strictEqual(P("?k=9").k, 50); assert.strictEqual(P("?k=501").k, 50); assert.strictEqual(P("?k=abc").k, 50); assert.strictEqual(P("?k=100").k, 100);
assert.strictEqual(P("?by=cosine").by, "cosine"); assert.strictEqual(P("?by=zzz").by, "probability");
assert.strictEqual(P("?class=rare").cls, "rare"); assert.strictEqual(P("?class=all").cls, "");

// the page loads none of the assistant scripts and has no chat panel
for (const bad of ["chat.js", "agent_bridge", "chat-panel", "chat-splitter", "chat.css"]) assert.ok(!html.replace(/nochat/g, "").includes(bad), "page must not contain " + bad);
for (const need of ["app.js", "map.js", "guide.js", "nochat/nochat.js", 'id="map-panel"', 'id="panel-neigh"', 'id="nb-k"', "DisAtlasNoChat"]) assert.ok(html.includes(need), "page must contain " + need);
assert.ok(!html.includes("<base"), "no base tag (it would break the # links)");
assert.ok(html.indexOf('id="map-panel"') < html.indexOf('id="panel-neigh"'), "map first (left), table second (right)");
assert.ok(!/fetch\([^)]*api\/chat/.test(js), "nochat.js makes no chat call");

// the fetch wrapper: relative API calls go to /api/, chat routes are refused
const shimSrc = html.match(/<script>\s*\/\* \/nochat\/: this page uses no language model[\s\S]*?<\/script>/)[0].replace(/<\/?script>/g, "");
const calls = [];
const w = { URL, document: { baseURI: "http://h:8020/nochat/?release=v3.2.0" }, navigator: {}, fetch: (u) => { calls.push(String(u)); return Promise.resolve("ok"); } };
w.window = w; vm.createContext(w); vm.runInContext(shimSrc, w);
(async () => {
  await w.fetch("api/diseases?q=x"); assert.strictEqual(calls[0], "http://h:8020/api/diseases?q=x", "relative call goes to /api/");
  await w.fetch("http://h:8020/nochat/api/neighbours/MONDO:1"); assert.strictEqual(calls[1], "http://h:8020/api/neighbours/MONDO:1");
  await w.fetch("/api/map?release=v3.2.0"); assert.strictEqual(calls[2], "/api/map?release=v3.2.0");
  let refused = 0;
  for (const u of ["api/chat", "/api/chat/events", "http://h:8020/nochat/api/chat/sessions"]) { try { await w.fetch(u); } catch (e) { refused++; } }
  assert.strictEqual(refused, 3, "all chat routes refused"); assert.strictEqual(calls.length, 3, "none reached the network");
  assert.strictEqual(w.DisAtlasNoChatBlocked.length, 3);
  // assistant-only buttons are left out of the briefing when the flag is set
  assert.ok(/NOCHAT\(\) \? "" : '<button type="button" class="gd-step" data-act="ask"/.test(guide), "ask button hidden");
  assert.ok(/NOCHAT\(\) \? "" : '<button type="button" class="gd-btn ghost" id="gd-copy"/.test(guide), "copy-prompt button hidden");
  assert.ok(guide.includes('s.kind !== "ask"'), "ask next-step chips hidden");
  console.log("test_v41522_nochat: ok");
})().catch((e) => { console.error(e); process.exit(1); });
