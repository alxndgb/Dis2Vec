/* Read-only settings panel. The "settings" tab in the header (shown while the pointer is over the header) opens a
   pop-up that prints the current settings as JSON. Nothing here can change a setting, and no key is ever printed. */
(function () {
  "use strict";
  var link = document.getElementById("settings-link");
  if (!link) { return; }
  var pop = null, pre = null, ver = null, chat = null;

  function safe(f, dflt) { try { var v = f(); return v === undefined ? dflt : v; } catch (e) { return dflt; } }
  function store() {
    var out = {};
    safe(function () {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && k.indexOf("disatlas") === 0) { out[k] = String(localStorage.getItem(k)).slice(0, 200); }
      }
    }, null);
    return out;
  }
  function collect() {
    var DA = window.DisAtlas || {}, M = window.DisAtlasMap || null, SH = window.DisAtlasShading || null, enc = M && M.encoding ? safe(function () { return M.encoding(); }, null) : null;
    return {
      webapp: ver || null,
      release: safe(function () { return DA.release; }, null),
      map: {
        encoding: enc,
        broad_terms: { hidden: true, n_hidden: M && M.nBroadHidden ? safe(function () { return M.nBroadHidden(); }, 0) : 0,
          note: "Very broad disease categories are always left off the map (display only; still searchable and in the neighbour lists)." },
        colour_code_in_chat: { rare: "light purple", common: "light green", map_colours: { rare: "#7b3294", common: "#1a9641", NA: "#b0b0b0" } }
      },
      shading: SH ? { hub_shown: safe(function () { return SH.isShown("hub"); }, null) } : null,
      assistant: chat ? { provider: chat.provider, model: chat.model, needs_user_key: chat.needs_user_key,
        key_set_in_this_tab: safe(function () { return !!sessionStorage.getItem("disatlas.chatKey"); }, false),
        key_storage: "this tab only (sessionStorage); the key itself is never shown here" } : null,
      saved_in_this_browser: store(),
      read_only: true
    };
  }
  function build() {
    pop = document.createElement("div");
    pop.className = "settings-pop"; pop.hidden = true;
    pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", "Settings (read-only)");
    pop.innerHTML = '<div class="settings-box"><div class="settings-head"><b>Settings</b><span class="meta">read-only</span>' +
      '<button type="button" class="settings-close">close</button></div><pre class="settings-json"></pre></div>';
    document.body.appendChild(pop);
    pre = pop.querySelector(".settings-json");
    pop.addEventListener("click", function (e) { if (e.target === pop) { close(); } });
    pop.querySelector(".settings-close").addEventListener("click", close);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && pop && !pop.hidden) { e.stopPropagation(); close(); } }, true);
  }
  function open() {
    if (!pop) { build(); }
    pre.textContent = JSON.stringify(collect(), null, 2);
    pop.hidden = false;
  }
  function close() { if (pop) { pop.hidden = true; } link.focus(); }
  link.addEventListener("click", function (e) { e.preventDefault(); open(); });
  try {
    fetch("api/version").then(function (r) { return r.ok ? r.json() : null; }).then(function (v) {
      if (v) { ver = { version: v.version, build: v.build, server_started: v.started || v.start || v.server_started || null }; }
    }).catch(function () {});
    fetch("api/chat/status").then(function (r) { return r.ok ? r.json() : null; }).then(function (s) {
      if (s) { chat = { provider: s.provider || "off", model: s.model || null, needs_user_key: !!s.needs_user_key }; }
    }).catch(function () {});
  } catch (e) { /* optional */ }
  window.DisAtlasSettings = Object.freeze({ snapshot: collect });
})();
