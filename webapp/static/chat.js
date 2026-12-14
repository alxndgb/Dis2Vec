/* DisAtlas chat panel ("Talk to the atlas"). Mounts in <aside id="chat-panel">.
   Uses only window.DisAtlas (integration contract), window.MiniMD (static/vendor/mini-md.js) and fetch().
   Transport: POST /api/chat/stream (text/event-stream: `event: <type>\ndata: <json>\n\n`, types
   step | clarify | delta | final | error); falls back to POST /api/chat (JSON) when the stream endpoint
   is missing. Conversation history is kept client-side and sent with every turn. No external deps. */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ pure helpers (Node-testable) */
  // Incremental SSE parser. feed(text) may be called with arbitrary chunk boundaries; end() flushes.
  function createSSEParser(onEvent) {
    let buf = "", evName = "", data = [];
    function dispatch() {
      if (!data.length) { evName = ""; return; }
      const raw = data.join("\n"); data = [];
      let obj;
      try { obj = JSON.parse(raw); } catch (e) { obj = { type: "error", message: "bad event payload", raw: raw.slice(0, 200) }; }
      if (obj === null || typeof obj !== "object") obj = { value: obj };
      if (!obj.type) obj.type = evName || "message";
      evName = "";
      onEvent(obj);
    }
    function line(l) {
      if (l === "") return dispatch();
      if (l[0] === ":") return;                           // comment / keep-alive
      const k = l.indexOf(":");
      const field = k < 0 ? l : l.slice(0, k);
      let val = k < 0 ? "" : l.slice(k + 1);
      if (val[0] === " ") val = val.slice(1);
      if (field === "event") evName = val;
      else if (field === "data") data.push(val);
    }
    return {
      feed(chunk) {
        buf += chunk;
        let m;
        while ((m = /\r\n|\r|\n/.exec(buf))) {
          if (m[0] === "\r" && m.index === buf.length - 1) break;   // maybe a split \r\n: wait for more
          line(buf.slice(0, m.index)); buf = buf.slice(m.index + m[0].length);
        }
      },
      end() { if (buf) { line(buf); buf = ""; } dispatch(); },
    };
  }
  // "us.anthropic.claude-opus-5-5" -> "Opus 5.5"; "claude-3-5-sonnet-2024..." -> "Sonnet 3.5"
  function prettyModel(id) {
    const s = String(id || "");
    let m = s.match(/claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?!\d)/i);
    if (m) return cap(m[1]) + " " + m[2] + (m[3] ? "." + m[3] : "");
    m = s.match(/claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)/i);
    if (m) return cap(m[3]) + " " + m[1] + (m[2] ? "." + m[2] : "");
    return s.replace(/^.*\//, "") || "model";
  }
  function cap(w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); }
  // Text the model should see for an assistant turn that ended in a clarifying question.
  function clarifyAsText(reply, c) {
    const q = c ? `${c.question}\n${(c.options || []).map((o, i) => `${i + 1}. ${o}`).join("\n")}` : "";
    return [reply || "", q].filter(Boolean).join("\n\n");
  }
  // History window sent to the server: last N messages, starting with a user turn.
  function historyWindow(h, n) {
    let w = h.slice(-n);
    while (w.length && w[0].role !== "user") w = w.slice(1);
    return w.map(m => ({ role: m.role, content: m.content }));
  }

  // v4.9: shareable conversation links. ?session=<id> opens a conversation; &fork=1 continues it as a fork.
  const SID_RE = /^[0-9a-fA-F-]{36}$/;                    // same pattern as _SID_RE in app/chat.py
  function parseSessionParams(href) {
    let q;
    try { q = new URL(String(href || "")).searchParams; } catch (e) { return { session: null, fork: false, bad: false }; }
    const raw = q.get("session");
    if (raw == null || raw === "") return { session: null, fork: false, bad: false };
    const ok = SID_RE.test(raw);
    return { session: ok ? raw : null, fork: ok && /^(1|true|yes)$/i.test(q.get("fork") || ""), bad: !ok };
  }
  // Link to copy: <origin><path>?release=<session release>&session=<id>[&fork=1]. Other page params are not shared.
  function shareLink(href, id, release, fork) {
    const u = new URL(String(href));
    const q = (release ? "release=" + encodeURIComponent(release) + "&" : "") + "session=" + encodeURIComponent(id) + (fork ? "&fork=1" : "");
    return u.origin + u.pathname + "?" + q;
  }
  // Address bar for the current conversation: sets or removes ?session (and ?fork), keeps every other param.
  function sessionUrl(href, id, fork) {
    const u = new URL(String(href));
    if (id) u.searchParams.set("session", id); else u.searchParams.delete("session");
    if (id && fork) u.searchParams.set("fork", "1"); else u.searchParams.delete("fork");
    return u.toString();
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { createSSEParser, prettyModel, clarifyAsText, historyWindow, parseSessionParams, shareLink, sessionUrl };
  }
  if (typeof document === "undefined") return;

  /* ------------------------------------------------------------------ DOM */
  const root = document.getElementById("chat-panel");
  if (!root) return;
  const DA = () => window.DisAtlas || {};
  const MD = () => window.MiniMD;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const md = s => (MD() ? MD().render(s) : "<p>" + esc(s).replace(/\n/g, "<br>") + "</p>");
  const mdInline = s => (MD() ? MD().inline(s) : esc(s));

  const SUGGESTIONS = [
    "Explain why the top neighbours of the selected disease are related",
    "What shared mechanisms link the selected pair? Check the literature.",
    "Which rare diseases are closest to the selected disease?",
    "Color the map by the neighbours of aromatase excess syndrome and explain them",
    "What is this release and how was it built?",
  ];
  const HISTORY_SEND = 24;
  let history = [];               // [{role, content}] — client-side conversation
  let busy = false, ctrl = null, modelId = null;
  let models = { main: null, deep: null };
  const MODE_KEY = "disatlas.chatMode";
  function modeLabel(m) {
    const a = prettyModel(models.main || ""), b = prettyModel(models.deep || "");
    return m === "fast" ? a + " only" : m === "deep" ? b + " only" : a + " + " + b + " for deep research";
  }
  // Server-side sessions: once the server returns a session_id we send only the new user message
  // plus session_id. Until then (or if the server never returns one) full client history is sent.
  const SKEY = "disatlas.chatSession";
  let sessionId = null, sessionRelease = null, forkNext = false, sessionMeta = null, roleAsked = false;
  // Every page load starts a fresh conversation; earlier ones stay available from the conversation list.
  try { localStorage.removeItem(SKEY); } catch (e) { /* storage unavailable */ }
  const names = {};               // disease_id -> label (from onQueryChange / onNeighbours)

  root.classList.add("chat");
  root.innerHTML = `
    <div class="chat-head">
      <h2>Talk to the atlas</h2>
      <span class="chat-model" title="">…</span>
      <select class="chat-mode" title="Which model answers" aria-label="Assistant model">
        <option value="auto">Auto</option><option value="fast">Fast</option><option value="deep">Deep</option>
      </select>
      <span class="chat-head-btns">
        <button type="button" class="chat-apikey-btn" aria-haspopup="true" aria-expanded="false" title="Your API key for the assistant (kept in this tab only)" hidden>Key</button>
        <button type="button" class="chat-cap-btn" aria-haspopup="true" aria-expanded="false" title="Enabled skills, connectors and tools">Capabilities</button>
        <button type="button" class="chat-sess-btn" aria-haspopup="true" aria-expanded="false" title="Saved conversations">Sessions ▾</button>
        <button type="button" class="chat-new" title="Start a new conversation">New</button>
      </span>
    </div>
    <div class="chat-pop chat-apikeys" hidden>
      <div class="chat-sess-head"><span>Your API key</span><button type="button" class="chat-apikey-close" aria-label="Close">✕</button></div>
      <form class="chat-apikey-form" autocomplete="off"><div class="chat-apikey-fields"></div>
        <div class="chat-apikey-msg" role="status"></div>
        <div class="chat-apikey-btns"><button type="submit" class="chat-apikey-save">Use this key</button><button type="button" class="chat-apikey-clear">Forget key</button></div>
        <p class="chat-apikey-note">The key is kept only in this browser tab (sessionStorage) and is removed when you close the tab. It is sent to this DisAtlas server with each chat message, passed to the model provider for that one answer, and never stored, logged or shown by the server. Use a key you are allowed to use here, and only on a server you trust.</p>
      </form>
    </div>
    <div class="chat-pop chat-cap" hidden>
      <div class="chat-sess-head"><span>Capabilities</span><button type="button" class="chat-cap-close" aria-label="Close">✕</button></div>
      <div class="chat-cap-body"><div class="chat-sess-empty">Loading…</div></div>
    </div>
    <div class="chat-pop chat-sessions" hidden>
      <div class="chat-sess-head"><span>Conversations</span><button type="button" class="chat-sess-new">+ New chat</button><button type="button" class="chat-sess-close" aria-label="Close">✕</button></div>
      <ul class="chat-sess-list"><li class="chat-sess-empty">Loading…</li></ul>
    </div>
    <div class="chat-context" title="Context sent with each question"></div>
    <div class="chat-log" aria-live="polite"></div>
    <form class="chat-form">
      <div class="chat-suggest-wrap">
        <button type="button" class="chat-suggest-btn" aria-haspopup="true" aria-expanded="false" title="Suggested questions">Ideas ▾</button>
        <div class="chat-suggest" role="menu" hidden></div>
      </div>
      <div class="chat-atts" hidden></div>
      <button type="button" class="chat-attach" title="Attach images or files (you can also paste a screenshot or drop files here)" aria-label="Attach files"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg></button>
      <input type="file" class="chat-file" multiple hidden accept="image/png,image/jpeg,image/gif,image/webp,.csv,.tsv,.tab,.txt,.json,.md,.pdf,.xlsx,.xls">
      <textarea rows="2" placeholder="Ask about a disease, its neighbours or a pair… (paste or drop images/files)" aria-label="Chat message"></textarea>
      <button type="submit" class="chat-send">Send</button>
    </form>
    <div class="chat-foot">Scores are DisAtlas similarity scores (embedding cosine), not causal evidence; literature claims link to PubMed.</div>`;
  const $ = s => root.querySelector(s);
  const log = $(".chat-log"), ta = $("textarea"), form = $(".chat-form"), ctxEl = $(".chat-context");
  const sessBtn = $(".chat-sess-btn"), sessPanel = $(".chat-sessions"), sessList = $(".chat-sess-list");
  const sendBtn = $(".chat-send"), sugBtn = $(".chat-suggest-btn"), sug = $(".chat-suggest"), badge = $(".chat-model");
  const modeSel = $(".chat-mode");
  const attBox = $(".chat-atts"), attBtn = $(".chat-attach"), fileIn = $(".chat-file");

  /* ---- attachments: paste (Cmd/Ctrl+V), drag-and-drop, paperclip */
  const ATT_MAX = 6, IMG_B64_MAX = 4900000, FILE_MAX = 10 * 1024 * 1024, IMG_SIDE = 2000;
  const ATT_EXT = /\.(csv|tsv|tab|txt|json|md|pdf|xlsx|xls)$/i, IMG_TYPES = /^image\/(png|jpeg|gif|webp)$/;
  let pending = [];                // [{id, name, type, size, file, url, kind}]
  let ATT_SEQ = 0;
  const humanSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  function stamp() { const d = new Date(), z = n => String(n).padStart(2, "0"); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; }
  function attNotice(msg) { addMsg("system", esc(msg)); }
  function addFiles(list, source) {
    let added = 0;
    for (const f of Array.from(list || [])) {
      if (!f) continue;
      if (pending.length >= ATT_MAX) { attNotice(`At most ${ATT_MAX} attachments per message.`); break; }
      const isImg = IMG_TYPES.test(f.type || "");
      let name = f.name || "";
      if (isImg && (!name || /^image\.(png|jpe?g|gif|webp)$/i.test(name))) name = `pasted-${stamp()}${pending.length ? "-" + (pending.length + 1) : ""}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`;
      if (!isImg && !ATT_EXT.test(name)) { attNotice(`${name || "This file"}: unsupported type. Attach an image, CSV/TSV/TXT/JSON/MD, PDF or Excel file.`); continue; }
      if (!isImg && f.size > FILE_MAX) { attNotice(`${name}: larger than 10 MB.`); continue; }
      let url = null;
      try { if (isImg && window.URL && URL.createObjectURL) url = URL.createObjectURL(f); } catch (e) { url = null; }
      pending.push({ id: ++ATT_SEQ, name, type: f.type || "", size: f.size || 0, file: f, url, kind: isImg ? "image" : "file", source: source || "" });
      added++;
    }
    renderAtts();
    return added;
  }
  function removeAtt(id) {
    const a = pending.find(x => x.id === id);
    if (a && a.url) { try { URL.revokeObjectURL(a.url); } catch (e) { /* ignore */ } }
    pending = pending.filter(x => x.id !== id); renderAtts();
  }
  function clearAtts(keepUrls) {
    if (!keepUrls) pending.forEach(a => { if (a.url) { try { URL.revokeObjectURL(a.url); } catch (e) { /* ignore */ } } });
    pending = []; renderAtts();
  }
  function chipHtml(a, removable) {
    const thumb = a.url ? `<img class="chat-att-thumb" src="${esc(a.url)}" alt="">` : `<span class="chat-att-icon">${esc((a.name.split(".").pop() || "file").toUpperCase().slice(0, 4))}</span>`;
    return `<span class="chat-att" data-id="${a.id || ""}" title="${esc(a.name)} · ${esc(humanSize(a.size || 0))}">${thumb}<span class="chat-att-name">${esc(a.name)}</span>`
      + (removable ? `<button type="button" class="chat-att-x" aria-label="Remove ${esc(a.name)}">×</button>` : "") + `</span>`;
  }
  function renderAtts() {
    attBox.innerHTML = pending.map(a => chipHtml(a, true)).join("");
    attBox.hidden = !pending.length;
    form.classList.toggle("has-atts", pending.length > 0);
  }
  attBox.addEventListener("click", e => {
    const x = e.target.closest && e.target.closest(".chat-att-x");
    if (!x) return;
    e.preventDefault(); removeAtt(Number(x.closest(".chat-att").dataset.id));
  });
  attBtn.addEventListener("click", () => fileIn.click());
  fileIn.addEventListener("change", () => { addFiles(fileIn.files, "picker"); fileIn.value = ""; ta.focus(); });
  ta.addEventListener("paste", e => {
    const cd = e.clipboardData; if (!cd) return;
    const files = [];
    Array.from(cd.items || []).forEach(it => { if (it.kind === "file") { const f = it.getAsFile(); if (f) files.push(f); } });
    if (!files.length && cd.files && cd.files.length) files.push(...Array.from(cd.files));
    if (!files.length) return;                                     // plain text paste: default behaviour
    const hasText = Array.from(cd.types || []).some(t => t === "text/plain") && (cd.getData("text/plain") || "").trim();
    if (!hasText) e.preventDefault();
    addFiles(files, "paste");
  });
  let dragDepth = 0;
  const hasFiles = e => Array.from((e.dataTransfer && e.dataTransfer.types) || []).indexOf("Files") >= 0;
  root.addEventListener("dragenter", e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; root.classList.add("chat-drop"); });
  root.addEventListener("dragover", e => { if (!hasFiles(e)) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; });
  root.addEventListener("dragleave", e => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) root.classList.remove("chat-drop"); });
  root.addEventListener("drop", e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; root.classList.remove("chat-drop");
    if (!root.classList.contains("chat-disabled")) addFiles(e.dataTransfer.files, "drop");
  });
  function readB64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => { const s = String(r.result || ""); res(s.slice(s.indexOf(",") + 1)); };
      r.onerror = () => rej(new Error("could not read file"));
      r.readAsDataURL(blob);
    });
  }
  async function shrinkImage(a) {
    // Large screenshots: scale the long side to IMG_SIDE and re-encode (PNG, then JPEG) to stay under the model limit.
    try {
      if (typeof createImageBitmap !== "function" || !document.createElement("canvas").getContext) return null;
      const bmp = await createImageBitmap(a.file);
      const s = Math.min(1, IMG_SIDE / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * s); cv.height = Math.round(bmp.height * s);
      const cx = cv.getContext("2d"); if (!cx) return null;
      cx.drawImage(bmp, 0, 0, cv.width, cv.height);
      for (const [t, q] of [["image/png"], ["image/jpeg", 0.9], ["image/jpeg", 0.75]]) {
        const b = await new Promise(r => cv.toBlob(r, t, q));
        if (!b) continue;
        const d = await readB64(b);
        if (d.length <= IMG_B64_MAX) return { data: d, type: t, name: t === "image/jpeg" ? a.name.replace(/\.\w+$/, ".jpg") : a.name };
      }
    } catch (e) { /* fall through */ }
    return null;
  }
  async function encodeAtts(list) {
    const out = [];
    for (const a of list) {
      let d = await readB64(a.file), type = a.type, name = a.name;
      if (a.kind === "image" && d.length > IMG_B64_MAX) {
        const s = await shrinkImage(a);
        if (!s) throw new Error(`${a.name} is too large to send (${humanSize(a.size)}); crop or resize it.`);
        d = s.data; type = s.type; name = s.name;
      }
      out.push({ name, type, data: d });
    }
    return out;
  }
  try { const v = localStorage.getItem(MODE_KEY); if (v && /^(auto|fast|deep)$/.test(v)) modeSel.value = v; } catch (e) { /* storage blocked */ }
  function refreshMode() {
    if (!models.main) return;
    const m = modeSel.value;
    [["auto", "Auto"], ["fast", "Fast"], ["deep", "Deep"]].forEach(([v, n]) => {
      const o = modeSel.querySelector(`option[value="${v}"]`); if (o) { o.textContent = n; o.title = modeLabel(v); }
    });
    modeSel.title = modeLabel(m);
    setModel(m === "deep" ? models.deep : models.main);
  }
  modeSel.addEventListener("change", () => { try { localStorage.setItem(MODE_KEY, modeSel.value); } catch (e) { /* ignore */ } refreshMode(); });

  /* ---- ideas: 5 data-driven ideas per page load (new chat), shown as cards until the conversation starts,
     then kept in the Ideas dropdown. Falls back to the fixed list if the ideas endpoint is unavailable. */
  let ideas = SUGGESTIONS.slice();
  function renderIdeaMenu() {
    sug.innerHTML = "";
    ideas.forEach(t => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "chat-sugg-item"; b.setAttribute("role", "menuitem"); b.textContent = t;
      b.onclick = () => { ta.value = t; toggleSug(false); ta.focus(); };
      sug.appendChild(b);
    });
  }
  function renderIdeaCards() {
    log.querySelectorAll(".chat-ideas").forEach(x => x.remove());
    if (root.classList.contains("chat-started") || log.children.length) return;
    const box = document.createElement("div");
    box.className = "chat-ideas";
    box.innerHTML = `<div class="chat-ideas-lbl">Try one of these</div>` +
      ideas.map((t, k) => `<button type="button" class="chat-idea" data-k="${k}">${esc(t)}</button>`).join("");
    box.querySelectorAll("button.chat-idea").forEach(b => {
      b.onclick = () => { if (busy) return; const t = ideas[+b.dataset.k]; logEvent("idea_card", t.slice(0, 120)); box.remove(); send(t); };
    });
    log.appendChild(box);
  }
  async function loadIdeas() {
    try {
      const rel = DA().release, seed = Math.floor(Math.random() * 1e9);
      const r = await fetch("/api/ideas?n=5&seed=" + seed + (rel ? "&release=" + encodeURIComponent(rel) : ""));
      if (r.ok) { const j = await r.json(); const t = (j.ideas || []).map(x => x.text).filter(Boolean); if (t.length) ideas = t; }
    } catch (e) { /* keep the fixed list */ }
    renderIdeaMenu(); renderIdeaCards();
  }
  renderIdeaMenu();
  function toggleSug(open) {
    open = open === undefined ? sug.hidden : open;
    sug.hidden = !open; sugBtn.setAttribute("aria-expanded", String(open));
  }
  sugBtn.addEventListener("click", e => { e.stopPropagation(); toggleSug(); });
  document.addEventListener("click", e => { if (!sug.hidden && !sug.contains(e.target) && e.target !== sugBtn) toggleSug(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !sug.hidden) toggleSug(false); });

  /* ---- context chips (one compact line) */
  const ctx = { query_id: null, pair_a: null, pair_b: null };
  const nm = id => (names[id] && names[id] !== id ? names[id] : id);
  function renderCtx() {
    if (ctxEl.querySelector(".chat-rename")) return;      // an open title editor; it re-renders when it closes
    const parts = [`<span class="chat-tag" title="release">${esc(DA().release || "default")}</span>`, sessTagHtml()];
    if (ctx.query_id) parts.push(`<span class="chat-tag" title="query ${esc(ctx.query_id)}">query: ${esc(nm(ctx.query_id))}</span>`);
    if (ctx.pair_a || ctx.pair_b) parts.push(`<span class="chat-tag">pair: ${esc(ctx.pair_a ? nm(ctx.pair_a) : "–")} / ${esc(ctx.pair_b ? nm(ctx.pair_b) : "–")}</span>`);
    ctxEl.innerHTML = parts.join("");
    const st = ctxEl.querySelector(".chat-sess-tag:not(.new)");
    if (st) {
      const copy = () => {
        copyText(sessionId).then(() => {
          st.classList.add("copied"); setTimeout(() => st.classList.remove("copied"), 1200); }, () => {});
        logEvent("copy_id", null);
      };
      // single click copies the ID; double-click (or Enter) renames. The short delay keeps a double-click from copying.
      let clickT = 0;
      st.onclick = () => { clearTimeout(clickT); clickT = setTimeout(copy, 250); };
      st.ondblclick = e => { e.preventDefault(); clearTimeout(clickT); renameTag(st); };
      st.onkeydown = e => {
        if (e.key === "Enter") { e.preventDefault(); renameTag(st); }
        else if (e.key === " ") { e.preventDefault(); copy(); }
      };
    }
    const sb = ctxEl.querySelector(".chat-share-btn");
    if (sb) sb.onclick = e => { e.stopPropagation(); openShare(sb, sessionId, sessionRelease || DA().release || null); };
  }
  // Follow-up actions and feedback for the DisAtlas evaluation (fire-and-forget; never blocks the UI).
  function logEvent(kind, target) {
    try {
      fetch("/api/chat/events", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, kind, target: target ? String(target).slice(0, 120) : null }) }).catch(() => {});
    } catch (e) { /* ignore */ }
  }
  window.DisAtlasChatEvent = logEvent;
  function sendFeedback(body) {
    if (!sessionId) return Promise.resolve(false);
    return fetch("/api/chat/sessions/" + encodeURIComponent(sessionId) + "/feedback", { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.ok, () => false);
  }
  function learn(d) { if (d && d.disease_id && d.label) names[d.disease_id] = d.label; }
  function hook() {
    const d = DA();
    if (d.onQueryChange) d.onQueryChange(q => { learn(q); ctx.query_id = (q && q.disease_id) || (typeof q === "string" ? q : null); renderCtx(); });
    if (d.onReleaseChange) d.onReleaseChange(() => renderCtx());
    if (d.onNeighbours) d.onNeighbours(rows => { (rows || []).forEach(learn); renderCtx(); });
    if (d.query) { learn(d.query); ctx.query_id = d.query.disease_id; }
    renderCtx();
    scheduleUrlOpen();
  }

  /* ---- messages */
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const scroll = force => { if (force || nearBottom()) log.scrollTop = log.scrollHeight; };
  log.addEventListener("click", e => {
    const a = e.target && e.target.closest ? e.target.closest("a.md-map") : null;
    if (!a) return;
    e.preventDefault();
    if (runMapLink(a.dataset.map, a.textContent)) { a.classList.add("md-map-done"); setTimeout(() => a.classList.remove("md-map-done"), 900); }
  });
  function addMsg(role, html) {
    const div = document.createElement("div");
    div.className = `chat-msg chat-${role}`;
    if (html != null) div.innerHTML = html;
    log.appendChild(div); scroll(true);
    return div;
  }
  // Clicking MONDO:xxxx selects it on the map (Ctrl/⌘/middle-click still opens Monarch).
  log.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest("a.md-mondo");
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    const d = DA();
    if (d.setQuery) { e.preventDefault(); Promise.resolve(d.setQuery(a.dataset.mondo)).catch(() => {}); }
  });

  /* ---- tool / file helpers */
  let SEQ = 0;
  const CODE_TOOLS = /^(bash|sh|shell|python|py|r|code|run_python|run_bash|exec|command)$/i;
  const isCodeTool = n => CODE_TOOLS.test(String(n || "").replace(/^.*[.:/]/, ""));
  const langOf = n => (/py/i.test(n) ? "python" : /^r$/i.test(n) ? "r" : /bash|sh|shell|command/i.test(n) ? "bash" : "text");
  const toolLabel = n => { n = String(n || "tool"); return isCodeTool(n) ? (langOf(n) === "python" ? "Python" : langOf(n) === "r" ? "R" : "Bash") : n.replace(/_/g, " "); };
  const firstLine = s => { const l = String(s).split("\n").find(x => x.trim()) || ""; return l.length > 90 ? l.slice(0, 90) + "…" : l; };
  const countLines = s => { const n = String(s).replace(/\n$/, "").split("\n").length; return n + " line" + (n === 1 ? "" : "s"); };
  const CLIP = 20000;
  const clip = s => (s.length > CLIP ? s.slice(0, CLIP) + `\n… [${s.length - CLIP} more characters not shown]` : s);
  const baseName = p => String(p).split(/[?#]/)[0].replace(/\/+$/, "").split("/").pop() || String(p);
  const fmtBytes = b => (b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(1) + " MB");
  function safeHref(u) {
    u = String(u || "").trim();
    if (!u) return null;
    if (/^https?:/i.test(u)) return u;
    if (/^[a-z][a-z0-9+.\-]*:/i.test(u) || /^\/\//.test(u)) return null;      // javascript:, data:, file:, //host
    return u;                                                                   // same-origin relative path
  }
  function fileKind(f) {
    const k = String(f.kind || "").toLowerCase(), p = String(f.path || f.url || "").split(/[?#]/)[0];
    if (k === "image" || /\.(png|jpe?g|gif|svg|webp)$/i.test(p)) return "image";
    if (k === "table" || /\.(csv|tsv|tab|xlsx?|parquet)$/i.test(p)) return "table";
    return "other";
  }
  function parseDelimited(text, sep, maxRows) {
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length && rows.length < maxRows; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"' && cell === "") q = true;
      else if (c === sep) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if ((cell || row.length) && rows.length < maxRows) { row.push(cell); rows.push(row); }
    return rows;
  }
  async function previewTable(box, url, sep) {
    const ROWS = 8, COLS = 12;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const text = (await r.text()).slice(0, 65536);
      const rows = parseDelimited(text, sep, ROWS + 1);
      if (!rows.length) return;
      const head = rows[0].slice(0, COLS), more = rows[0].length > COLS;
      const div = document.createElement("div"); div.className = "chat-file-preview md-table";
      div.innerHTML = `<table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join("")}${more ? "<th>…</th>" : ""}</tr></thead><tbody>` +
        rows.slice(1).map(rw => `<tr>${head.map((_, k) => `<td>${esc(rw[k] == null ? "" : rw[k])}</td>`).join("")}${more ? "<td>…</td>" : ""}</tr>`).join("") +
        `</tbody></table><div class="chat-file-note">first ${Math.max(0, rows.length - 1)} rows${more ? `, ${COLS} of ${rows[0].length} columns` : ""}</div>`;
      box.appendChild(div);
    } catch (e) {
      const n = document.createElement("div"); n.className = "chat-file-note"; n.textContent = "preview unavailable (" + (e.message || e) + ")"; box.appendChild(n);
    }
  }
  let lb = null;
  function lightbox(url, name) {
    if (!lb) {
      lb = document.createElement("div"); lb.className = "chat-lightbox"; lb.hidden = true;
      lb.innerHTML = `<figure><img alt=""><figcaption></figcaption></figure>`;
      lb.addEventListener("click", () => (lb.hidden = true));
      document.addEventListener("keydown", e => { if (e.key === "Escape" && lb && !lb.hidden) lb.hidden = true; });
      document.body.appendChild(lb);
    }
    lb.querySelector("img").src = url; lb.querySelector("img").alt = name;
    lb.querySelector("figcaption").textContent = name + " — click anywhere to close";
    lb.hidden = false;
  }

  // One assistant turn: steps list + tool rows + (clarify card) + answer + files + footer.
  function Turn() {
    const el = addMsg("assistant");
    el.innerHTML = `
      <details class="chat-steps" hidden><summary><span class="chat-spin" aria-hidden="true"></span><span class="chat-steps-title">Working…</span></summary><ol></ol></details>
      <div class="chat-answer"><span class="chat-dots">Thinking<span>.</span><span>.</span><span>.</span></span></div>
      <div class="chat-meta" hidden></div>`;
    const stepsEl = el.querySelector(".chat-steps"), ol = stepsEl.querySelector("ol"), title = stepsEl.querySelector(".chat-steps-title");
    const answer = el.querySelector(".chat-answer"), meta = el.querySelector(".chat-meta");
    const steps = new Map(), tools = new Map(), files = new Set();
    let text = "", raf = 0, done = false, filesEl = null;
    function stepTitle() {
      const all = [...steps.values(), ...tools.values()].sort((a, b) => a.seq - b.seq);
      const running = all.filter(s => s.status === "running");
      const err = all.filter(s => s.status === "error").length;
      const tl = [...tools.values()], ncmd = tl.filter(t => t.cmd).length;
      const parts = [plural(steps.size, "step"), plural(ncmd, "command"), plural(tl.length - ncmd, "tool call")].filter(Boolean);
      const what = parts.join(", ") || "0 steps";
      if (!done) title.textContent = (running.length ? running[running.length - 1].label : "Working…") + "  ·  " + what;
      else title.textContent = "Ran " + what + (err ? ` (${err} failed)` : "");
    }
    const plural = (n, w) => (n ? `${n} ${w}${n === 1 ? "" : "s"}` : "");
    return {
      el,
      step(s) {
        const id = s.id != null ? String(s.id) : "s" + steps.size;
        let rec = steps.get(id);
        if (!rec) {
          const li = document.createElement("li");
          li.innerHTML = `<span class="chat-st"></span><span class="chat-st-label"></span><span class="chat-st-detail"></span>`;
          ol.appendChild(li);
          rec = { li, label: "", status: "running", seq: ++SEQ, last: li }; steps.set(id, rec);
        }
        if (s.label) rec.label = s.label;
        rec.status = s.status || rec.status;
        rec.li.className = "st-" + rec.status;
        rec.li.querySelector(".chat-st-label").textContent = rec.label;
        rec.li.querySelector(".chat-st-detail").textContent = s.detail ? " — " + s.detail : "";
        stepsEl.hidden = false; stepTitle(); scroll();
      },
      // Tool run row (Bash / Python / other tool): collapsible; code shown, output collapsed by default.
      tool(t) {
        const id = t.id != null ? String(t.id) : "t" + tools.size;
        let rec = tools.get(id);
        if (!rec) {
          const li = document.createElement("li");
          li.className = "chat-tool";
          li.innerHTML = `<details class="chat-tool-d"><summary><span class="chat-st"></span><span class="chat-tool-name"></span><span class="chat-st-label"></span><span class="chat-st-detail"></span></summary><div class="chat-tool-body"></div></details>`;
          const parent = t.step_id != null && steps.get(String(t.step_id));
          if (parent) { li.classList.add("sub"); parent.last.after(li); parent.last = li; } else ol.appendChild(li);
          rec = { li, label: "", status: "running", seq: ++SEQ, cmd: false, name: "" }; tools.set(id, rec);
        }
        if (t.name) rec.name = String(t.name);
        rec.cmd = isCodeTool(rec.name);
        if (t.input_summary != null) rec.summary = String(t.input_summary);
        if (t.command_or_code != null) rec.code = typeof t.command_or_code === "string" ? t.command_or_code : JSON.stringify(t.command_or_code, null, 2);
        if (t.output !== undefined) rec.output = t.output;
        rec.status = t.status || rec.status;
        rec.label = toolLabel(rec.name) + (rec.summary ? " " + rec.summary : "");
        rec.li.className = "chat-tool st-" + rec.status + (rec.li.classList.contains("sub") ? " sub" : "");
        rec.li.querySelector(".chat-tool-name").textContent = toolLabel(rec.name);
        rec.li.querySelector(".chat-st-label").textContent = rec.summary || (rec.code ? firstLine(rec.code) : "");
        const outText = rec.output == null ? "" : typeof rec.output === "string" ? rec.output : JSON.stringify(rec.output, null, 2);
        rec.li.querySelector(".chat-st-detail").textContent = rec.status === "running" ? "" : outText ? ` — ${countLines(outText)}` : "";
        const body = rec.li.querySelector(".chat-tool-body");
        body.innerHTML = (rec.code ? `<pre class="chat-code" data-lang="${esc(langOf(rec.name))}"><code>${esc(clip(rec.code))}</code></pre>` : "") +
          (outText ? `<details class="chat-out"><summary>Output · ${esc(countLines(outText))}</summary><pre class="chat-code out"><code>${esc(clip(outText))}</code></pre></details>`
                   : rec.status === "running" ? `<div class="chat-out-wait">running…</div>` : "");
        stepsEl.hidden = false; stepTitle(); scroll();
      },
      // Output file: image inline (click to enlarge), CSV/TSV preview + download, other files as links.
      file(f) {
        if (!f) return;
        const url = safeHref(f.url || f.path), key = (f.url || "") + "|" + (f.path || "");
        if (files.has(key)) return; files.add(key);
        if (!filesEl) { filesEl = document.createElement("div"); filesEl.className = "chat-files"; el.insertBefore(filesEl, meta); }
        const name = baseName(f.path || f.url || "file"), kind = fileKind(f);
        const box = document.createElement("div");
        box.className = "chat-file chat-file-" + kind;
        if (!url) { box.textContent = name + " (unavailable link)"; filesEl.appendChild(box); return; }
        if (kind === "image") {
          box.innerHTML = `<button type="button" class="chat-thumb" title="Click to enlarge"><img alt="" loading="lazy"></button><div class="chat-file-cap"><a target="_blank" rel="noopener noreferrer" download></a></div>`;
          const img = box.querySelector("img"); img.src = url; img.alt = name;
          box.querySelector(".chat-thumb").onclick = () => lightbox(url, name);
        } else {
          box.innerHTML = `<div class="chat-file-cap"><span class="chat-file-ico">${kind === "table" ? "▦" : "⎘"}</span><a target="_blank" rel="noopener noreferrer" download></a>${f.size != null ? `<span class="chat-file-size">${esc(fmtBytes(f.size))}</span>` : ""}</div>`;
          if (kind === "table" && /\.(csv|tsv|tab)(\.txt)?$/i.test(f.path || f.url || "")) previewTable(box, url, /\.(tsv|tab)/i.test(f.path || f.url || "") ? "\t" : ",");
        }
        const a = box.querySelector("a"); a.href = url; a.textContent = name; a.title = f.path || name;
        filesEl.appendChild(box); scroll();
      },
      delta(t) {
        text += t;
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; answer.innerHTML = md(text.replace(/\n*\s*<followups>[\s\S]*$/i, "")); decorateMapLinks(answer); scroll(); });
      },
      clarify(c) {
        if (!c || !c.question || el.querySelector(".chat-clarify")) return;
        const card = document.createElement("div");
        card.className = "chat-clarify";
        card.innerHTML = `<div class="chat-clarify-q">${mdInline(c.question)}</div><div class="chat-clarify-opts"></div>
          <form class="chat-clarify-free"><input type="text" placeholder="Or type your own answer…" aria-label="Clarification answer"><button type="submit">Answer</button></form>`;
        const opts = card.querySelector(".chat-clarify-opts");
        const answerWith = v => {
          v = String(v || "").trim(); if (!v || busy) return;
          card.classList.add("answered");
          card.querySelectorAll("button,input").forEach(x => (x.disabled = true));
          send(v);
        };
        (c.options || []).slice(0, 6).forEach(o => {
          const b = document.createElement("button");
          b.type = "button"; b.className = "chat-opt"; b.textContent = o;
          b.onclick = () => { b.classList.add("picked"); answerWith(o); };
          opts.appendChild(b);
        });
        card.querySelector("form").addEventListener("submit", e => { e.preventDefault(); answerWith(card.querySelector("input").value); });
        el.insertBefore(card, meta); scroll(true);
      },
      final(f, viaFallback) {
        done = true;
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        (f.tools || []).forEach(t => this.tool(Object.assign({ status: "done" }, t)));
        (f.files || []).forEach(x => this.file(x));
        if (viaFallback && steps.size === 0 && tools.size === 0) {
          (f.steps || []).forEach(s => this.step(Object.assign({ status: "done" }, s)));
          if (!f.steps || !f.steps.length) (f.tool_trace || []).forEach((t, k) => this.step({ id: "t" + k, label: t.tool + (t.input_summary ? " " + t.input_summary : ""), detail: t.error ? "error" : (t.n_results != null ? t.n_results + " results" : ""), status: t.error ? "error" : "done" }));
        }
        steps.forEach(r => { if (r.status === "running") { r.status = "done"; r.li.className = "st-done"; } });
        tools.forEach(r => { if (r.status === "running") { r.status = "done"; r.li.classList.replace("st-running", "st-done"); r.li.querySelector(".chat-out-wait") && r.li.querySelector(".chat-out-wait").remove(); } });
        stepsEl.classList.add("done"); stepsEl.open = false; stepTitle();
        const reply = f.reply != null ? f.reply : text;
        if (reply && reply.trim()) { answer.innerHTML = md(reply); decorateMapLinks(answer); } else answer.remove();
        const fu = (f.followups || []).filter(s => s && String(s).trim()).slice(0, 3);
        el.querySelectorAll(".chat-followups").forEach(x => x.remove());
        if (fu.length && !f.clarify) {
          const box = document.createElement("div");
          box.className = "chat-followups";
          box.innerHTML = `<span class="chat-fu-lbl">Continue</span>` + fu.map((s, k) => `<button type="button" class="chat-fu" data-k="${k}">${mdInline(s)}</button>`).join("");
          box.querySelectorAll("button.chat-fu").forEach(b => {
            const s = fu[+b.dataset.k];
            b.querySelectorAll("a.md-map").forEach(a => a.replaceWith(Object.assign(document.createElement("span"), { className: "chat-fu-map", textContent: a.textContent })));
            b.title = "Ask this next";
            b.onclick = () => {
              if (busy) return;
              const lm = /\]\(\s*(map:[^)\s]+)\s*\)/.exec(s), lt = /\[([^\]]+)\]\(\s*map:/.exec(s);
              if (lm) runMapLink(lm[1], lt ? lt[1] : "");                      // a chip with a map link also acts on the map
              logEvent("followup_chip", s.replace(/\]\([^)]*\)/g, "]").slice(0, 120));
              send(s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"));
            };
          });
          el.insertBefore(box, meta);
        }
        if (f.clarify) this.clarify(f.clarify);
        const m = f.model || modelId;
        const used = (f.models && f.models.length ? f.models : (m ? [m] : []));
        meta.hidden = false;
        meta.innerHTML = used.map((x, k) => `<span class="chat-used-model${k ? " deep" : ""}" title="${esc(x)}">${esc(prettyModel(x))}${k ? " (deep research)" : ""}</span>`).join(" + ") +
          `${f.wall_s != null ? ` · <span>${esc(String(Math.round(f.wall_s)))} s</span>` : ""}` + `${f.release ? ` · <span>${esc(f.release)}</span>` : ""}` +
          (reply ? ` · <a href="#" class="chat-copy">copy</a>` : "") +
          (reply && f.session_id && f.turn_index != null && !f.restored ? ` · <span class="chat-fb">Helpful? <a href="#" data-r="up">yes</a> / <a href="#" data-r="down">no</a></span>` : "");
        const fb = meta.querySelector(".chat-fb");
        if (fb) fb.querySelectorAll("a").forEach(a => { a.onclick = e => {
          e.preventDefault();
          sendFeedback({ turn: f.turn_index, rating: a.dataset.r }).then(ok => { fb.textContent = ok ? "Thanks for the feedback." : "Feedback not saved."; });
        }; });
        if (reply && f.session_id && !f.restored && !roleAsked) {
          roleAsked = true;
          const rq = document.createElement("div");
          rq.className = "chat-role";
          rq.innerHTML = `<span>Optional - this helps us improve DisAtlas. I work mainly as a:</span>` +
            [["wetlab", "wet-lab biologist"], ["bioinformatics", "bioinformatician"], ["clinician", "clinician"], ["other", "other"]]
              .map(([k, l]) => `<button type="button" data-k="${k}">${l}</button>`).join("") + `<button type="button" class="x" title="Dismiss">×</button>`;
          rq.querySelectorAll("button").forEach(b => { b.onclick = () => {
            if (b.dataset.k) sendFeedback({ role: b.dataset.k });
            rq.remove();
          }; });
          el.appendChild(rq);
        }
        const cp = meta.querySelector(".chat-copy");
        if (cp) cp.onclick = e => {
          e.preventDefault();
          copyText(reply).then(() => { cp.textContent = "\u2713 copied"; setTimeout(() => (cp.textContent = "copy"), 1500); }, () => (cp.textContent = "copy failed"));
        };
        scroll();
        return reply;
      },
      fail(msg, stopped) {
        done = true;
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        steps.forEach(r => { if (r.status === "running") { r.status = stopped ? "stopped" : "error"; r.li.className = "st-" + r.status; } });
        tools.forEach(r => { if (r.status === "running") { r.status = stopped ? "stopped" : "error"; r.li.classList.replace("st-running", "st-" + r.status); } });
        stepTitle(); stepsEl.classList.add("done");
        const note = document.createElement("div");
        note.className = stopped ? "chat-stopped" : "chat-err";
        note.textContent = msg;
        if (!text) answer.innerHTML = ""; else answer.innerHTML = md(text);
        answer.appendChild(note);
        scroll();
      },
    };
  }

  /* ---- v4.5 map links: [text](map:verb/arg?query) in replies -> page actions */
  function mapLinkActions(url, text) {
    const m = /^map:([a-z]+)(?:\/([^?]*))?(?:\?(.*))?$/i.exec(String(url || "").trim());
    if (!m) return null;
    const verb = m[1].toLowerCase(), arg = decodeURIComponent(m[2] || ""), q = {};
    (m[3] || "").split("&").forEach(kv => { const i = kv.indexOf("="); if (i > 0) q[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1).replace(/\+/g, " ")); });
    const ids = arg.split(",").map(s => s.trim()).filter(Boolean);
    const label = String(text || "").trim().slice(0, 60);
    switch (verb) {
      case "disease": return ids.length ? { what: "Select " + label + " on the map", acts: [{ type: "select", ids: ids.slice(0, 1), mode: "add", top_k: true }, { type: "map_view", zoom_ids: ids.slice(0, 1) }] } : null;
      case "select": return ids.length ? { what: "Add " + ids.length + " disease" + (ids.length > 1 ? "s" : "") + " to the selection", acts: [{ type: "select", ids, mode: "add", top_k: true }, { type: "map_view", zoom_to: "selection" }] } : null;
      case "highlight": return ids.length ? { what: "Highlight " + ids.length + " disease" + (ids.length > 1 ? "s" : "") + " on the map", acts: [{ type: "highlight", ids, label: q.label || label || "chat" }, { type: "map_view", zoom_to: "highlight" }] } : null;
      case "drug": return ids.length ? { what: "Show " + label + " and its diseases on the map", acts: [{ type: "select_drug", compound_id: ids[0], label, zoom: true }] } : null;
      case "gene": case "pathway": case "process":
        return ids.length ? { what: "Show diseases linked to " + label, guide: { kind: verb, id: ids[0], label } } : null;
      case "pair": return ids.length === 2 ? { what: "Why are these two diseases close? Open the evidence view for " + label, pair: ids, label } : null;
      case "group": return ids.length ? { what: "Group of diseases: highlight every disease below " + label, group: ids[0], label } : null;
      case "cluster": return ids.length ? { what: "Highlight cluster C" + ids[0] + " on the map", cluster: ids[0], label } : null;
      case "encode": {
        const a = { type: "map_encoding" }; let any = false;
        ["colour_by", "size_by", "show_only"].forEach(k => { if (q[k]) { a[k] = q[k]; any = true; } });
        return any ? { what: "Change the map: " + label, acts: [a] } : null;
      }
      case "view": return arg ? { what: arg === "fit" ? "Fit the whole map" : "Zoom to the " + arg, acts: [{ type: "map_view", zoom_to: arg }] } : null;
      default: return null;
    }
  }
  /* v4.11.0 group anchors: the server lists the atlas diseases below the category; the click highlights them all */
  async function runGroup(id, label) {
    try {
      const rel = DA().release;
      const res = await fetch("/api/group/" + encodeURIComponent(id) + (rel ? "?release=" + encodeURIComponent(rel) : ""));
      if (!res.ok) throw new Error("HTTP " + res.status);
      const g = await res.json();
      if (!g.ids || !g.ids.length) return;
      applyActions([{ type: "highlight", ids: g.ids, label: (g.label || label || "group") + " (" + g.n_members + " diseases)" }, { type: "map_view", zoom_to: "highlight" }]);
    } catch (e) { if (window.console) console.warn("group link failed", e); }
  }
  function runMapLink(url, text) {
    const r = mapLinkActions(url, text);
    if (!r) return false;
    if (r.pair) { if (window.DisAtlasPairView) { window.DisAtlasPairView.open({ disease_id: r.pair[0] }, { disease_id: r.pair[1] }); } logEvent("map_link", String(url).split("?")[0].slice(0, 120)); return true; }
    if (r.group) { runGroup(r.group, r.label); logEvent("map_link", String(url).split("?")[0].slice(0, 120)); return true; }
    if (r.guide) window.dispatchEvent(new CustomEvent("disatlas:guide-pick", { detail: r.guide }));
    if (r.cluster != null) {
      const M = window.DisAtlasMap, cm = M && M.clusterMembers ? M.clusterMembers(r.cluster) : null;
      if (cm && cm.ids.length) applyActions([{ type: "highlight", ids: cm.ids, label: "C" + r.cluster + (cm.name ? " " + cm.name : "") }, { type: "map_view", zoom_to: "highlight" }]);
    }
    if (r.acts) applyActions(r.acts);
    logEvent("map_link", String(url).split("?")[0].slice(0, 120));
    return true;
  }
  function decorateMapLinks(scope) {
    (scope && scope.querySelectorAll ? scope.querySelectorAll("a.md-map") : []).forEach(a => {
      const r = mapLinkActions(a.dataset.map, a.textContent);
      if (!r) { a.replaceWith(document.createTextNode(a.textContent)); return; }
      a.title = r.what + " (click)"; a.setAttribute("role", "button");
      if (r.group) a.classList.add("md-group");
      if (r.pair) a.classList.add("md-pair");
    });
    // v4.10.0: hub-disease and benchmark-holdout links get their shade and tag (shading.js); hidden kinds are only dimmed here
    if (window.DisAtlasShading) window.DisAtlasShading.decorate(scope);
    paintClasses(scope);
    addWhyIcons(scope);
  }
  /* v4.14.0: next to every disease in an answer, an icon that opens "why close" for the selected disease against that disease */
  function whyContext(b) {
    const DA = window.DisAtlas, id = b.dataset.id, nm = b.dataset.label || id;
    const sel = DA && DA.selection ? DA.selection : [];
    if (sel.length > 1) return { ok: false, tip: "Several diseases are selected. Select a single disease to compare it with " + nm + "." };
    const q = DA && DA.query ? DA.query : (sel.length === 1 ? sel[0] : null);
    if (!q) return { ok: false, tip: "Select a disease first: this icon then shows why it and " + nm + " are close." };
    if (q.disease_id === id) return { ok: false, tip: nm + " is the selected disease." };
    return { ok: true, q: q, tip: "Why are " + (q.label || q.disease_id) + " and " + nm + " close? Opens the shared pathways, genes and neighbour diseases, with the similarity score and rank." };
  }
  function refreshWhy(b) { const c = whyContext(b); b.title = c.tip; b.classList.toggle("md-why-off", !c.ok); b.setAttribute("aria-disabled", c.ok ? "false" : "true"); return c; }
  function addWhyIcons(scope) {
    (scope && scope.querySelectorAll ? scope.querySelectorAll("a.md-map") : []).forEach(a => {
      const id = diseaseIdOf(a); if (!id) return;
      const cell = a.closest ? a.closest("td,th") : null; if (cell) cell.classList.add("md-dis-cell");   // table column with diseases gets a readable width
      const nx = a.nextElementSibling; if (nx && nx.classList && nx.classList.contains("md-why")) return;
      const b = document.createElement("button");
      b.type = "button"; b.className = "md-why"; b.dataset.id = id; b.dataset.label = a.textContent;
      b.setAttribute("aria-label", "Why is " + a.textContent + " close to the selected disease?");
      b.innerHTML = '<i class="pv-ico" aria-hidden="true"></i>why';
      refreshWhy(b); a.after(b);
    });
  }
  log.addEventListener("mouseover", e => { const b = e.target.closest ? e.target.closest("button.md-why") : null; if (b) refreshWhy(b); });
  log.addEventListener("focusin", e => { const b = e.target.closest ? e.target.closest("button.md-why") : null; if (b) refreshWhy(b); });
  log.addEventListener("click", e => {
    const b = e.target.closest ? e.target.closest("button.md-why") : null; if (!b) return;
    e.preventDefault(); e.stopPropagation();
    const c = refreshWhy(b); if (!c.ok || !window.DisAtlasPairView) return;
    window.DisAtlasPairView.open({ disease_id: c.q.disease_id, label: c.q.label }, { disease_id: b.dataset.id, label: b.dataset.label });
    logEvent("why_icon", c.q.disease_id + " | " + b.dataset.id);
  });
  window.DisAtlasMapLinks = Object.freeze({ actions: mapLinkActions, run: runMapLink });

  /* v4.10.4: colour code for disease links (rare = light purple, common = light green, as on the map). While the pointer
     is on a disease link, the same disease is hovered on the map so its hover panel can be read. */
  function diseaseIdOf(a) {
    const m = /^map:disease\/([^?#]+)/.exec(String((a.dataset && a.dataset.map) || ""));
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }
  function paintClasses(scope) {
    const M = window.DisAtlasMap;
    (scope && scope.querySelectorAll ? scope.querySelectorAll("a.md-map") : []).forEach(a => {
      const id = diseaseIdOf(a); if (!id) return;
      const c = M && M.diseaseClass ? M.diseaseClass(id) : null;
      a.classList.remove("cls-rare", "cls-common");
      if (c === "rare" || c === "common") a.classList.add("cls-" + c);
    });
  }
  window.addEventListener("disatlas:maploaded", () => paintClasses(log));
  let hovA = null;
  function hoverOff() { if (hovA) { hovA = null; const M = window.DisAtlasMap; if (M && M.hoverDisease) M.hoverDisease(null); } }
  function hoverOn(t) {
    const a = t && t.closest ? t.closest("a.md-map") : null;
    if (!a) { hoverOff(); return; }
    if (a === hovA) return;
    const id = diseaseIdOf(a), M = window.DisAtlasMap;
    if (!id || !M || !M.hoverDisease) { hoverOff(); return; }
    hovA = a; M.hoverDisease(id);
  }
  log.addEventListener("mouseover", e => hoverOn(e.target));
  log.addEventListener("mouseleave", hoverOff);
  log.addEventListener("focusin", e => hoverOn(e.target));
  log.addEventListener("focusout", hoverOff);
  log.insertAdjacentHTML("afterend", '<div class="chat-key" aria-label="Disease link colors"><span class="chat-key-item"><i class="chat-key-sw cls-rare"></i>rare</span>' +
    '<span class="chat-key-item"><i class="chat-key-sw cls-common"></i>common</span><span class="chat-key-item" title="A category: a click highlights every disease below it"><i class="chat-key-sw grp"></i>group</span><span class="chat-key-item" title="Opens the evidence view that explains why two diseases are close"><i class="chat-key-sw pair"></i>pair</span><span class="chat-key-tip">Hover a disease to see it on the map.</span></div>');

  /* v4.5.7: a reopened answer keeps its map actions behind a button (the map is not changed on reopen) */
  function restoreActions(turn, actions) {
    const acts = (actions || []).filter(a => a && a.type);
    const el = turn && turn.el;
    if (!acts.length || !el) return;
    const n = acts.reduce((s, a) => s + ((a.ids || []).length || 1), 0);
    const b = document.createElement("button");
    b.type = "button"; b.className = "chat-replay-acts";
    b.title = "Re-apply what this answer did on the map";
    b.innerHTML = `<span class="md-map-ico" aria-hidden="true"></span> Show this answer on the map` + (acts[0].label ? ` <span class="sub">(${esc(String(acts[0].label).slice(0, 40))}${n > 1 ? ", " + n + " items" : ""})</span>` : "");
    b.onclick = () => { applyActions(acts); logEvent("replay_actions", String(acts.length)); };
    const meta = el.querySelector(".chat-meta");
    el.insertBefore(b, meta || null);
  }

  function applyActions(actions) {
    if (window.DisAtlasAgent) { (actions || []).forEach((a) => window.DisAtlasAgent.apply(a)); return; }
    const d = DA();
    (actions || []).forEach(a => {
      try {
        if (a.type === "highlight" && d.highlight) d.highlight(a.ids || [], { label: a.label || "assistant" });
        else if (a.type === "set_query" && d.setQuery) d.setQuery(a.id);
        else if (a.type === "set_pair") { if (d.setPairA) d.setPairA(a.a); if (d.setPairB) d.setPairB(a.b); }
      } catch (e) { /* UI action failures must not break chat */ }
    });
  }

  function setBusy(b) {
    busy = b; form.classList.toggle("busy", b);
    sendBtn.textContent = b ? "Stop" : "Send";
    sendBtn.classList.toggle("stop", b);
    sendBtn.type = b ? "button" : "submit";
  }

  async function streamTurn(body, turn, signal) {
    const r = await fetch("/api/chat/stream", {
      method: "POST", signal,
      headers: Object.assign({ "Content-Type": "application/json", Accept: "text/event-stream" }, keyHeaders()),
      body: JSON.stringify(body),
    });
    const ct = r.headers.get("content-type") || "";
    if (r.status === 404 || r.status === 405 || r.status === 501 || (r.ok && ct.indexOf("text/event-stream") < 0) || !r.body) return { fallback: true };
    if (!r.ok) { const j = await r.json().catch(() => ({})); if (r.status === 401) toggleKeys(true, j.detail); throw new Error(j.detail || `HTTP ${r.status}`); }
    let final = null, err = null;
    turn.liveActions = 0;
    const parser = createSSEParser(ev => {
      if (ev.type === "action") { turn.liveActions++; applyActions([ev.action]); }
      else if (ev.type === "step") turn.step(ev);
      else if (ev.type === "tool") turn.tool(ev);
      else if (ev.type === "file") turn.file(ev);
      else if (ev.type === "delta") turn.delta(ev.text || "");
      else if (ev.type === "clarify") turn.clarify(ev);
      else if (ev.type === "final") final = ev;
      else if (ev.type === "error") err = ev.message || "assistant error";
    });
    const reader = r.body.getReader(), dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parser.feed(dec.decode(value, { stream: true }));
    }
    parser.feed(dec.decode()); parser.end();
    if (err && !final) throw new Error(err);
    if (!final) throw new Error("stream ended without a final answer");
    return { final };
  }
  async function jsonTurn(body, signal) {
    const r = await fetch("/api/chat", { method: "POST", signal, headers: Object.assign({ "Content-Type": "application/json" }, keyHeaders()), body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) toggleKeys(true, j.detail);
    if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
    return j;
  }

  async function send(text) {
    text = String(text || "");
    const atts = pending.slice();
    if (busy || (!text.trim() && !atts.length)) return;
    if (needsKey && !hasKey()) { toggleKeys(true, "Add your API key to use the assistant."); return false; }
    if (!text.trim()) text = atts.length > 1 ? "Please look at the attached files." : "Please look at the attached file.";
    let encoded = [];
    if (atts.length) {
      try { encoded = await encodeAtts(atts); }
      catch (e) { attNotice(e.message || String(e)); return false; }
    }
    clearAtts(true);
    toggleSug(false); root.classList.add("chat-started"); log.querySelectorAll(".chat-ideas").forEach(x => x.remove());
    history.push({ role: "user", content: text });
    const ub = addMsg("user", md(text));
    if (atts.length) ub.insertAdjacentHTML("beforeend", `<div class="chat-att-row">${atts.map(a => chipHtml(a, false)).join("")}</div>`);
    const turn = Turn();
    ctrl = new AbortController();
    setBusy(true);
    const body = { release: DA().release || null, context: Object.assign({}, ctx), model_mode: modeSel.value };
    if (encoded.length) body.attachments = encoded;
    try { if (window.DisAtlasAgent) body.context.page = window.DisAtlasAgent.state(); } catch (e) { /* page state is best-effort */ }
    if (sessionId) {
      body.session_id = sessionId; body.messages = [{ role: "user", content: text }];
      if (forkNext) body.fork = true;
    } else body.messages = historyWindow(history, HISTORY_SEND);
    try {
      let res = await streamTurn(body, turn, ctrl.signal);
      let viaFallback = false;
      if (res.fallback) { viaFallback = true; res = { final: await jsonTurn(body, ctrl.signal) }; }
      const f = res.final;
      if (f.model) setModel(f.model);
      if (f.session_id) { forkNext = false; sessionRelease = f.release || body.release; setSession(f.session_id, f.session_meta || { updated: Date.now() }); }
      const reply = turn.final(f, viaFallback);
      history.push({ role: "assistant", content: f.clarify ? clarifyAsText(reply, f.clarify) : (reply || "(no answer)") });
      if (!turn.liveActions) applyActions(f.actions);
    } catch (e) {
      history.pop();   // keep user/assistant alternation: an unanswered question is not resent
      if (atts.length && !pending.length) { pending = atts; renderAtts(); }   // failed send: keep the attachments
      const stopped = e && e.name === "AbortError";
      if (!stopped && sessionId && /\b404\b|session/i.test(String(e && e.message))) {
        setSession(null);   // stale/unknown session on the server: next send starts a fresh one with client history
        addMsg("system", "The saved conversation is no longer available on the server; your next message starts a new one.");
      }
      turn.fail(stopped ? "Stopped. (This question was not kept in the conversation.)" : "Request failed: " + (e.message || e), stopped);
    } finally {
      ctrl = null; setBusy(false); ta.focus();
    }
  }
  form.addEventListener("submit", e => {
    e.preventDefault(); if (busy) return;
    const t = ta.value; ta.value = "";
    Promise.resolve(send(t)).then(r => { if (r === false && !ta.value) ta.value = t; });
  });
  sendBtn.addEventListener("click", e => { if (busy && ctrl) { e.preventDefault(); ctrl.abort(); } });
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) form.requestSubmit(); } });
  function newChat() {
    if (ctrl) ctrl.abort();
    history = []; log.innerHTML = ""; root.classList.remove("chat-started"); clearAtts();
    setSession(null); sessionRelease = null; forkNext = false; toggleSess(false); closeShare();
    loadIdeas();
  }
  loadIdeas();
  $(".chat-new").addEventListener("click", newChat);
  $(".chat-sess-new").addEventListener("click", newChat);

  /* ---- capabilities popover (read-only) */
  const capBtn = $(".chat-cap-btn"), capPanel = $(".chat-cap"), capBody = $(".chat-cap-body");
  let capLoaded = false;
  function toggleCap(open) {
    open = open === undefined ? capPanel.hidden : open;
    if (open) toggleSess(false);
    capPanel.hidden = !open; capBtn.setAttribute("aria-expanded", String(open));
    if (open && !capLoaded) loadCaps();
  }
  capBtn.addEventListener("click", e => { e.stopPropagation(); toggleCap(); });
  $(".chat-cap-close").addEventListener("click", () => toggleCap(false));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !capPanel.hidden) toggleCap(false); });

  /* ---- bring your own key. The key stays in sessionStorage of this tab only (removed when the tab closes) and is
     sent as a request header with each chat turn; the server keeps it in memory for that turn and never stores it. */
  const KEY_STORE = "disatlas.chatKey";
  const keyBtn = $(".chat-apikey-btn"), keyPanel = $(".chat-apikeys"), keyForm = $(".chat-apikey-form");
  const keyFields = $(".chat-apikey-fields"), keyMsg = $(".chat-apikey-msg");
  let provider = "off", needsKey = false, serverKeyLabel = null;
  function loadKey() { try { return JSON.parse(sessionStorage.getItem(KEY_STORE) || "null") || {}; } catch (e) { return {}; } }
  function saveKey(k) {
    try {
      if (k && Object.keys(k).length) sessionStorage.setItem(KEY_STORE, JSON.stringify(k));
      else sessionStorage.removeItem(KEY_STORE);
    } catch (e) { /* storage blocked: the key is then not kept */ }
    refreshKeyBtn();
  }
  function hasKey() {
    const k = loadKey();
    return provider === "anthropic" ? !!k.anthropic : provider === "bedrock" ? !!k.aws_token : false;
  }
  function keyHeaders() {
    const k = loadKey(), h = {};
    if (provider === "anthropic" && k.anthropic) h["X-DisAtlas-Anthropic-Key"] = k.anthropic;
    if (provider === "bedrock" && k.aws_token) {
      h["X-DisAtlas-AWS-Bearer-Token"] = k.aws_token;
      if (k.aws_region) h["X-DisAtlas-AWS-Region"] = k.aws_region;
    }
    return h;
  }
  function refreshKeyBtn() {
    keyBtn.hidden = provider === "off";
    keyBtn.textContent = hasKey() ? "Key ✓" : "Key";
    keyBtn.title = hasKey() ? "Your own API key is in use (this tab only)" : serverKeyLabel ? "Using the default " + serverKeyLabel + " key; click to use your own" : "Your API key for the assistant (kept in this tab only)";
    keyBtn.classList.toggle("chat-apikey-missing", needsKey && !hasKey());
  }
  function keyFormHtml() {
    if (provider === "anthropic") {
      return '<label>Anthropic API key <input type="password" name="anthropic" spellcheck="false" placeholder="from console.anthropic.com"></label>';
    }
    return '<label>Amazon Bedrock API key <input type="password" name="aws_token" spellcheck="false" placeholder="Bedrock API key (bearer token)"></label>' +
      '<label>AWS region <input type="text" name="aws_region" spellcheck="false" placeholder="for example us-east-1"></label>';
  }
  function toggleKeys(open, msg) {
    open = open === undefined ? keyPanel.hidden : open;
    if (open) {
      keyFields.innerHTML = keyFormHtml();
      const k = loadKey(), reg = keyForm.querySelector('[name="aws_region"]');
      if (reg && k.aws_region) reg.value = k.aws_region;
      keyMsg.textContent = msg || (hasKey() ? "A key is set for this tab. Enter a new one to replace it."
        : serverKeyLabel ? "No key of yours is set, so this server's default " + serverKeyLabel + " API key is used, and the cost is charged to " + serverKeyLabel + ". Enter your own key to be charged to it instead." : "");
    } else {
      keyFields.innerHTML = "";                       // never leave a typed key in the page
    }
    keyPanel.hidden = !open; keyBtn.setAttribute("aria-expanded", String(open));
    if (open) { const i = keyForm.querySelector("input"); if (i) i.focus(); }
  }
  keyBtn.addEventListener("click", e => { e.stopPropagation(); toggleKeys(); });
  $(".chat-apikey-close").addEventListener("click", () => toggleKeys(false));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !keyPanel.hidden) toggleKeys(false); });
  keyForm.addEventListener("submit", e => {
    e.preventDefault();
    const v = n => { const i = keyForm.querySelector('[name="' + n + '"]'); return i ? i.value.trim() : ""; };
    const k = provider === "anthropic" ? { anthropic: v("anthropic") } : { aws_token: v("aws_token"), aws_region: v("aws_region") };
    if (provider === "anthropic" ? !k.anthropic : !k.aws_token) { keyMsg.textContent = "Enter a key first."; return; }
    if (provider === "bedrock" && k.aws_region && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(k.aws_region)) { keyMsg.textContent = "That does not look like an AWS region (for example us-east-1)."; return; }
    saveKey(k); toggleKeys(false);
  });
  $(".chat-apikey-clear").addEventListener("click", () => { saveKey(null); toggleKeys(false); });
  async function loadCaps() {
    try {
      const r = await fetch("/api/chat/capabilities");
      if (!r.ok) throw new Error(r.status === 404 ? "capability listing is not available on this server" : "HTTP " + r.status);
      const c = await r.json(); capLoaded = true;
      const chip = t => `<span class="chat-cap-chip">${esc(typeof t === "string" ? t : (t && (t.name || JSON.stringify(t))))}</span>`;
      const sk = c.skills || [], cn = c.connectors || [], tl = c.tools || [];
      capBody.innerHTML =
        (c.model ? `<div class="chat-cap-model">Model: <b title="${esc(c.model)}">${esc(prettyModel(c.model))}</b> <span class="chat-cap-id">${esc(c.model)}</span></div>` : "") +
        `<div class="chat-cap-sec"><div class="chat-cap-h">Skills (${sk.length})</div>` +
        (sk.length ? `<ul class="chat-cap-list">${sk.map(s => `<li><b>${esc(s.name)}</b>${s.description ? ` — <span>${esc(s.description)}</span>` : ""}</li>`).join("")}</ul>` : `<div class="chat-sess-empty">none</div>`) + "</div>" +
        `<div class="chat-cap-sec"><div class="chat-cap-h">Connectors (${cn.length})</div>` +
        (cn.length ? cn.map(x => `<details class="chat-cap-conn"><summary><b>${esc(x.name)}</b> <span class="chat-cap-id">${(x.tools || []).length} tools</span></summary><div class="chat-cap-chips">${(x.tools || []).map(chip).join("")}</div></details>`).join("") : `<div class="chat-sess-empty">none</div>`) + "</div>" +
        `<div class="chat-cap-sec"><div class="chat-cap-h">Tools (${tl.length})</div><div class="chat-cap-chips">${tl.map(chip).join("") || '<span class="chat-sess-empty">none</span>'}</div></div>`;
    } catch (e) {
      capBody.innerHTML = `<div class="chat-sess-empty">${esc(e.message || e)}</div>`;
    }
  }

  /* ---- sessions (server-kept conversations) */
  function setSession(id, meta) {
    if ((id || null) !== sessionId) sessionMeta = null;
    sessionId = id || null;
    if (meta) sessionMeta = Object.assign({}, sessionMeta || {}, meta);
    window.DisAtlasChatSession = sessionId;
    syncUrl();
    renderCtx();
  }
  // Keep ?session (and ?fork while a fork is pending) in the address bar; app.js keeps ?release the same way.
  function syncUrl() {
    try {
      const next = sessionUrl(window.location.href, sessionId, forkNext);
      if (next !== window.location.href) window.history.replaceState(window.history.state, "", next);
    } catch (e) { /* history unavailable */ }
  }
  // "2026-11-06 14:15" in the browser's local time; same-day "last used" shows the time only.
  function fmtStamp(t, ref) {
    if (t == null) return "";
    const ms = typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t);
    if (!isFinite(ms)) return "";
    const d = new Date(ms), p = n => String(n).padStart(2, "0");
    const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
    if (ref != null) {
      const r = new Date(typeof ref === "number" ? (ref < 1e12 ? ref * 1000 : ref) : Date.parse(ref));
      if (r.getFullYear() === d.getFullYear() && r.getMonth() === d.getMonth() && r.getDate() === d.getDate()) return hm;
    }
    return `${day} ${hm}`;
  }
  const shortId = id => String(id || "").replace(/[^0-9a-z]/gi, "").slice(0, 8);
  function sessTagHtml() {
    if (!sessionId) return `<span class="chat-tag chat-sess-tag new" title="A conversation ID is assigned when you send the first question">New conversation</span>`;
    const m = sessionMeta || {};
    const parts = [`ID ${esc(shortId(sessionId))}`], times = [];
    if (m.created != null) times.push(`created ${fmtStamp(m.created)}`);
    if (m.updated != null) times.push(`last used ${fmtStamp(m.updated, m.created)}`);
    // A title the user chose is short and meaningful, so it replaces the times in the tag; an automatic title
    // (the first question) only goes in the tooltip.
    if (m.title_custom && m.title) parts.push(`<span class="chat-sess-name">${esc(m.title)}</span>`);
    else times.forEach(t => parts.push(esc(t)));
    const tip = (m.title ? m.title + "\n" : "") + `Conversation ${sessionId}` + (times.length ? " · " + times.join(" · ") : "") +
      "\nClick to copy the full ID; double-click to rename";
    return `<span class="chat-tag chat-sess-tag" role="button" tabindex="0" title="${esc(tip)}">${parts.join(" · ")}</span>` +
      `<button type="button" class="chat-share-btn" aria-haspopup="true" title="Share a link to this conversation">Share</button>`;
  }
  function relTime(t) {
    if (t == null) return "";
    const ms = typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : Date.parse(t);
    if (!isFinite(ms)) return String(t);
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    if (s < 7 * 86400) return Math.round(s / 86400) + " d ago";
    return new Date(ms).toISOString().slice(0, 10);
  }
  function toggleSess(open) {
    open = open === undefined ? sessPanel.hidden : open;
    if (open) toggleCap(false);
    sessPanel.hidden = !open; sessBtn.setAttribute("aria-expanded", String(open));
    if (open) loadSessions();
  }
  sessBtn.addEventListener("click", e => { e.stopPropagation(); toggleSess(); });
  $(".chat-sess-close").addEventListener("click", () => toggleSess(false));
  document.addEventListener("keydown", e => { if (e.key === "Escape" && !sessPanel.hidden && !shareMenu && !sessList.querySelector(".chat-rename")) toggleSess(false); });
  async function loadSessions() {
    sessList.innerHTML = '<li class="chat-sess-empty">Loading…</li>';
    try {
      const r = await fetch("/api/chat/sessions");
      if (!r.ok) throw new Error(r.status === 404 ? "sessions are not enabled on this server" : "HTTP " + r.status);
      const j = await r.json();
      const rows = Array.isArray(j) ? j : (j.sessions || []);
      rows.sort((a, b) => (Date.parse(b.updated) || b.updated || 0) - (Date.parse(a.updated) || a.updated || 0));
      sessList.innerHTML = rows.length ? "" : '<li class="chat-sess-empty">No saved conversations yet.</li>';
      rows.forEach(s => {
        const li = document.createElement("li");
        li.className = "chat-sess-row" + (s.session_id === sessionId ? " current" : "");
        li.innerHTML = `<button type="button" class="chat-sess-open"><span class="chat-sess-title"></span>
          <span class="chat-sess-sub"><span class="chat-sess-when"></span>${s.release ? '<span class="chat-sess-rel"></span>' : ""}<span class="chat-sess-n"></span></span></button>`;
        li.querySelector(".chat-sess-title").textContent = s.title || "(untitled)";
        li.querySelector(".chat-sess-when").textContent = "ID " + shortId(s.session_id) + " · created " + fmtStamp(s.created) +
          " · last used " + fmtStamp(s.updated || s.created, s.created);
        li.title = "Conversation " + s.session_id + " · last used " + relTime(s.updated || s.created);
        if (s.release) li.querySelector(".chat-sess-rel").textContent = s.release;
        li.querySelector(".chat-sess-n").textContent = s.n_turns != null ? s.n_turns + " turn" + (s.n_turns === 1 ? "" : "s") : "";
        li.querySelector(".chat-sess-open").onclick = () => { toggleSess(false); restore(s.session_id); };
        li.insertAdjacentHTML("beforeend", `<span class="chat-sess-acts"><button type="button" class="chat-sess-edit" title="Rename" aria-label="Rename conversation">✎</button>` +
          `<button type="button" class="chat-sess-share" aria-haspopup="true" title="Share a link" aria-label="Share conversation">Share</button></span>`);
        li.querySelector(".chat-sess-edit").onclick = e => { e.stopPropagation(); renameRow(li, s); };
        li.querySelector(".chat-sess-share").onclick = e => { e.stopPropagation(); openShare(e.currentTarget, s.session_id, s.release || null); };
        sessList.appendChild(li);
      });
    } catch (e) {
      sessList.innerHTML = `<li class="chat-sess-empty">${esc(e.message || e)}</li>`;
    }
  }
  // Re-render a stored session and continue it (subsequent turns send its session_id).
  async function restore(id, quiet) {
    if (!id) return false;
    if (busy) { if (!quiet) addMsg("system", "Wait for the current answer to finish (or press Stop) before opening another conversation."); return false; }
    try {
      const r = await fetch("/api/chat/sessions/" + encodeURIComponent(id));
      if (!r.ok) { if (r.status === 404) setSession(null); throw new Error("HTTP " + r.status); }
      const j = await r.json();
      if (ctrl) ctrl.abort();
      log.innerHTML = ""; history = [];
      const turns = Array.isArray(j.turns) ? j.turns : (Array.isArray(j.messages) ? j.messages : []);
      turns.forEach(t => {
        const role = t.role === "assistant" ? "assistant" : "user";
        let text = t.text || t.content || "";
        if (role === "user") text = text.replace(/^\[Page the user is looking at right now \(live UI state\)\n[\s\S]*?\n\]\n/, "").replace(/^\[UI context - [^\]]*\]\n/, "");
        history.push({ role, content: text });
        if (role === "user") {
          const ub = addMsg("user", md(text));
          const sid = j.session_id || id;
          const ra = (t.attachments || []).map(a => Object.assign({}, a, {
            url: a.kind === "image" && a.path ? "/api/chat/files/" + encodeURIComponent(sid) + "/" + a.path.split("/").map(encodeURIComponent).join("/") : null }));
          if (ra.length) ub.insertAdjacentHTML("beforeend", `<div class="chat-att-row">${ra.map(a => chipHtml(a, false)).join("")}</div>`);
          return;
        }
        const turn = Turn();
        (t.steps || []).forEach((s, k) => turn.step(Object.assign({ id: "r" + k, status: s.status === "error" ? "error" : "done" }, s)));
        turn.final({ restored: true, reply: text, clarify: t.clarify || null, model: t.model || null, models: t.models || null, release: j.release, tools: t.tools || [], files: t.files || [],
                     followups: t.followups || [] }, false);
        restoreActions(turn, t.actions);;
      });
      if (!turns.length) addMsg("system", "This conversation has no stored messages (its transcript may have been removed).");
      sessionRelease = j.release || null;
      const cur = DA().release || null;
      forkNext = !!(sessionRelease && cur && sessionRelease !== cur);   // continuing on another release -> fork
      setSession(j.session_id || id, { created: j.created, updated: j.updated, n_turns: j.n_turns, title: j.title || null, title_custom: !!j.title_custom });
      logEvent("open_session", null);
      if (forkNext) addMsg("system", `This conversation was held on release ${esc(sessionRelease)}; your next question will continue it as a fork on ${esc(cur)}.`);
      root.classList.toggle("chat-started", log.children.length > 0);
      scroll(true);
      return true;
    } catch (e) {
      if (!quiet) addMsg("system", "Could not open conversation: " + esc(e.message || e));
      return false;
    }
  }

  /* ---- v4.9: open a conversation from the URL (?session=<id>[&fork=1]) */
  async function openFromUrl() {
    const p = parseSessionParams(window.location.href);
    if (p.bad) {
      try { window.history.replaceState(window.history.state, "", sessionUrl(window.location.href, null)); } catch (e) { /* ignore */ }
      addMsg("system", "The conversation link is not valid; this is a new conversation.");
      return;
    }
    if (!p.session) return;
    const ok = await restore(p.session, true);
    if (!ok) {
      forkNext = false; setSession(null);
      addMsg("system", "That conversation was not found on this server (or the assistant is locked in this browser); this is a new conversation.");
      return;
    }
    if (p.fork) {
      forkNext = true; syncUrl();
      addMsg("system", "Opened as a fork: your next question continues this conversation as a new one; the original stays unchanged.");
    }
  }
  let urlOpened = false;
  function openFromUrlOnce() { if (urlOpened) return; urlOpened = true; openFromUrl(); }
  // Wait for the page to pick its release (restore() compares it with the conversation's release); give up after 5 s.
  function scheduleUrlOpen() {
    if (!parseSessionParams(window.location.href).session && !parseSessionParams(window.location.href).bad) return;
    if (DA().release) return openFromUrlOnce();
    if (DA().onReleaseChange) DA().onReleaseChange(() => openFromUrlOnce());
    setTimeout(openFromUrlOnce, 5000);
  }

  /* ---- v4.10.2: copy to clipboard. navigator.clipboard only exists on https or localhost; on plain http
     (this server) fall back to a hidden textarea + execCommand("copy"), which works inside a click handler. */
  function copyText(text) {
    text = String(text == null ? "" : text);
    const legacy = () => {
      const ta = document.createElement("textarea");
      ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.top = "-1000px"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (e) { /* older browsers */ }
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      return ok ? Promise.resolve() : Promise.reject(new Error("copy blocked"));
    };
    try {
      if (window.isSecureContext && navigator.clipboard && navigator.clipboard.writeText)
        return navigator.clipboard.writeText(text).catch(legacy);
    } catch (e) { /* fall through */ }
    return legacy();
  }

  /* ---- v4.9: share menu (exact link or fork link) */
  let shareMenu = null;
  function closeShare() { if (shareMenu) { shareMenu.remove(); shareMenu = null; } }
  function openShare(anchor, id, release) {
    const same = shareMenu && shareMenu.dataset.sid === id && shareMenu._anchor === anchor;
    closeShare();
    if (same || !id) return;
    const m = document.createElement("div");
    m.className = "chat-share-menu"; m.setAttribute("role", "menu"); m.dataset.sid = id; m._anchor = anchor;
    m.innerHTML = `<button type="button" role="menuitem" data-fork="0">Copy exact link<span>continues this conversation</span></button>` +
      `<button type="button" role="menuitem" data-fork="1">Copy fork link<span>starts a copy; the original stays unchanged</span></button>` +
      `<div class="chat-share-status" aria-live="polite"></div><input type="text" class="chat-share-url" readonly hidden aria-label="Conversation link">` +
      `<div class="chat-share-note">Conversations are private to the browser that started them: these links open the conversation only in this browser.</div>`;
    const status = m.querySelector(".chat-share-status"), inp = m.querySelector(".chat-share-url");
    m.querySelectorAll("button[data-fork]").forEach(b => {
      b.onclick = e => {
        e.stopPropagation();
        const fork = b.dataset.fork === "1", url = shareLink(window.location.href, id, release, fork);
        logEvent("share_link", fork ? "fork" : "exact");
        const fallback = () => { status.textContent = "Copy the link below:"; inp.hidden = false; inp.value = url; inp.focus(); inp.select(); };
        copyText(url).then(() => {
          m.querySelectorAll("button[data-fork]").forEach(x => x.classList.remove("copied"));
          b.classList.add("copied"); inp.hidden = true;
          status.textContent = "\u2713 Link copied to clipboard" + (fork ? " (fork)" : "");
          clearTimeout(m._t); m._t = setTimeout(() => { if (shareMenu === m) closeShare(); }, 1500);
        }, fallback);
      };
    });
    m.addEventListener("click", e => e.stopPropagation());
    root.appendChild(m);
    const r = root.getBoundingClientRect(), a = anchor.getBoundingClientRect();
    m.style.top = Math.round(a.bottom - r.top + 4) + "px";
    m.style.left = Math.round(Math.max(8, Math.min(a.left - r.left, r.width - m.offsetWidth - 8))) + "px";
    shareMenu = m;
    const first = m.querySelector("button"); if (first) first.focus();
  }
  document.addEventListener("click", e => { if (shareMenu && !shareMenu.contains(e.target)) closeShare(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && shareMenu) { e.stopPropagation(); closeShare(); } }, true);

  /* ---- v4.9: rename (pencil in the Sessions list, double-click or Enter on the session tag) */
  async function saveTitle(id, title) {
    const r = await fetch("/api/chat/sessions/" + encodeURIComponent(id), { method: "PATCH",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const d = j.detail;
      throw new Error(typeof d === "string" ? d : r.status === 422 ? "title must be 1 to 80 characters" : r.status === 404 ? "conversation not found" : r.status === 405 ? "renaming needs the updated server (restart the web app)" : r.status === 403 ? "assistant is locked in this browser" : "HTTP " + r.status);
    }
    if (id === sessionId) setSession(sessionId, { title: j.title, title_custom: true });
    logEvent("rename_session", null);
    return j.title;
  }
  // Inline editor: Enter or blur saves, Escape cancels. onDone(title|null) restores the host element.
  function inlineEdit(place, id, value, onDone) {
    const box = document.createElement("span");
    box.className = "chat-rename";
    box.innerHTML = `<input type="text" maxlength="80" aria-label="Conversation title"><span class="chat-rename-err" aria-live="polite"></span>`;
    const inp = box.querySelector("input"), err = box.querySelector(".chat-rename-err");
    inp.value = value || "";
    place(box);
    let state = "edit";
    const finish = t => { if (state === "done") return; state = "done"; box.remove(); onDone(t); };
    const save = async () => {
      if (state !== "edit") return;
      const v = inp.value.trim();
      if (v === String(value || "").trim()) return finish(null);
      state = "saving"; err.textContent = "";
      try { finish(await saveTitle(id, v)); }
      catch (e) { state = "edit"; err.textContent = e.message || String(e); inp.focus(); }
    };
    inp.addEventListener("keydown", e => {
      e.stopPropagation();
      if (e.key === "Enter") { e.preventDefault(); save(); }
      else if (e.key === "Escape") { e.preventDefault(); finish(null); }
    });
    inp.addEventListener("input", () => { err.textContent = ""; });
    inp.addEventListener("blur", () => { if (state === "edit" && !err.textContent && box.isConnected) save(); });
    ["click", "dblclick", "mousedown"].forEach(k => inp.addEventListener(k, e => e.stopPropagation()));
    inp.focus(); inp.select();
    return box;
  }
  function renameTag(st) {
    if (!sessionId || ctxEl.querySelector(".chat-rename")) return;
    st.hidden = true;
    inlineEdit(box => st.after(box), sessionId, (sessionMeta && sessionMeta.title) || "", () => renderCtx());
  }
  function renameRow(li, s) {
    if (li.querySelector(".chat-rename")) return;
    const t = li.querySelector(".chat-sess-title"), btn = li.querySelector(".chat-sess-open");
    btn.hidden = true;
    inlineEdit(box => li.insertBefore(box, btn), s.session_id, s.title || "", title => {
      btn.hidden = false;
      if (title) { s.title = title; s.title_custom = true; t.textContent = title; }
    });
  }

  function setModel(id) {
    modelId = id;
    badge.textContent = prettyModel(id) + (badge.dataset.extra || "");
    badge.title = id;
  }
  function disable(reason) {
    root.classList.add("chat-disabled");
    ta.disabled = true; sendBtn.disabled = true; sugBtn.disabled = true; attBtn.disabled = true;
    badge.textContent = "offline";
    addMsg("system", "Chat assistant is not available on this server" + (reason ? ": " + esc(reason) : "") + ".");
  }
  fetch("/api/chat/status").then(r => r.json()).then(s => {
    provider = s.provider || "off"; needsKey = !!s.needs_user_key; serverKeyLabel = s.server_key_label || null; refreshKeyBtn();
    if (!s.enabled) return disable(s.reason);
    if (s.access === "locked") return disable("locked in this browser. Open this server\u2019s access link once in this browser (ask whoever runs it)");
    if (needsKey && !hasKey()) addMsg("system", "This server uses your own " + (provider === "bedrock" ? "Amazon Bedrock" : "Anthropic") + " API key for the assistant. Click <b>Key</b> above to add it; it is kept in this tab only.");
    const extra = [s.evidence ? "evidence on" : "", s.research ? "literature on" : ""].filter(Boolean);
    badge.dataset.extra = extra.length ? " · " + extra.join(" · ") : "";
    models = { main: s.model || "", deep: s.deep_model || s.model || "" };
    if (!s.deep_model) modeSel.hidden = true;
    try { if (!localStorage.getItem(MODE_KEY) && s.default_mode) modeSel.value = s.default_mode; } catch (e) { modeSel.value = s.default_mode || "auto"; }
    setModel(s.model || ""); refreshMode();
  }).catch(() => disable("status endpoint unreachable"));

  window.DisAtlasChatAttachments = { add: addFiles, pending: () => pending.map(a => ({ name: a.name, kind: a.kind, size: a.size })), remove: removeAtt, clear: () => clearAtts() };
  if (window.DisAtlas) hook(); else window.addEventListener("load", hook);
})();
