/* mini-md.js — small, dependency-free, HTML-safe markdown renderer for the DisAtlas chat.
   Written for this project (no third-party code). Supports: ATX headings, paragraphs, **bold**,
   *italic* / _italic_, ~~strike~~, `inline code`, fenced code blocks, blockquotes, horizontal rules,
   nested bullet / numbered lists (indent-based, keeps the start number), GFM pipe tables,
   [text](http/https/mailto/relative) links, bare https URLs, and two domain autolinks:
     PMID 12345678 / PMIDs 1, 2 and 3 / PMID:123  -> https://pubmed.ncbi.nlm.nih.gov/<id>/
     MONDO:0007690                                 -> https://monarchinitiative.org/MONDO:0007690 (+ data-mondo attr)
   Safety model: all source text is HTML-escaped before it reaches the output; tags are generated only
   by this file; link URLs are scheme-whitelisted (http, https, mailto, relative) and attribute-escaped.
   API: MiniMD.render(src) -> html string; MiniMD.escape(s); MiniMD.inline(s). Browser global + Node module. */
(function (global) {
  "use strict";
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ESC[c]);
  const PUBMED = "https://pubmed.ncbi.nlm.nih.gov/", MONARCH = "https://monarchinitiative.org/";

  function safeUrl(u) {
    u = String(u || "").trim();
    if (/^(https?:|mailto:)/i.test(u)) return u;
    if (/^[a-z][a-z0-9+.\-]*:/i.test(u) || /^\/\//.test(u)) return null;   // javascript:, data:, protocol-relative
    return u;                                                              // relative path / #anchor
  }
  const ext = (href, text, cls) =>
    `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer"${cls ? ` class="${cls}"` : ""}>${text}</a>`;

  // Autolinks on already-escaped plain text (contains no tags).
  function autolink(t) {
    t = t.replace(/\bPMIDs?\b:?\s*(\d{1,9}(?:\s*(?:,|;|and|&amp;)\s*(?:PMID:?\s*)?\d{1,9})*)/g, m =>
      m.replace(/\d{1,9}/g, id => ext(PUBMED + id + "/", id, "md-pmid")));
    t = t.replace(/\bMONDO[:_](\d{7})\b/g, (m, n) =>
      `<a href="${MONARCH}MONDO:${n}" target="_blank" rel="noopener noreferrer" class="md-mondo" data-mondo="MONDO:${n}">MONDO:${n}</a>`);
    t = t.replace(/(^|[\s(])(https?:\/\/[^\s<]*[^\s<.,;:!?)\]'"&])/g, (m, pre, u) => pre + ext(u.replace(/&amp;/g, "&"), u));
    return t;
  }
  function emph(t) {
    return t
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
      .replace(/__(?=\S)([\s\S]*?\S)__/g, "<strong>$1</strong>")
      .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, "$1<em>$2</em>")
      .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, "$1<em>$2</em>")
      .replace(/~~(?=\S)([^~\n]*?\S)~~/g, "<del>$1</del>");
  }
  // Inline: code spans and explicit links go into placeholders, the rest is escaped then decorated.
  function inline(src) {
    const slots = [];
    const hold = html => "\u0000" + (slots.push(html) - 1) + "\u0000";
    let s = String(src).replace(/\u0000/g, "");
    s = s.replace(/`([^`\n]+)`/g, (m, c) => hold(`<code>${esc(c)}</code>`));
    s = s.replace(/\[([^\]\n]+)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)/g, (m, txt, url) => {
      const label = emph(esc(txt));
      if (/^map:[a-z]+/i.test(url)) {   // v4.5: DisAtlas map action link (chat.js turns the click into a page action)
        return hold(`<a href="#" class="md-map" data-map="${esc(url)}"><span class="md-map-ico" aria-hidden="true"></span>${label}</a>`);
      }
      const u = safeUrl(url);
      return hold(u ? ext(u, label) : label);
    });
    s = autolink(emph(esc(s)));
    return s.replace(/\u0000(\d+)\u0000/g, (m, k) => slots[+k]);
  }

  const RE_LI = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
  const RE_HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
  const RE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = l => l.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, "|"));
  const indentOf = s => s.replace(/\t/g, "    ").length;

  function render(src) {
    const L = String(src == null ? "" : src).replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0, para = [];
    const flush = () => { if (para.length) { out.push(`<p>${para.map(inline).join("<br>")}</p>`); para = []; } };
    while (i < L.length) {
      const line = L[i];
      let m;
      if ((m = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/))) {                 // fenced code
        flush(); const fence = m[1], buf = []; i++;
        while (i < L.length && !L[i].trim().startsWith(fence)) buf.push(L[i++]);
        i++;
        out.push(`<pre class="md-code"><code${m[2] ? ` data-lang="${esc(m[2])}"` : ""}>${esc(buf.join("\n"))}</code></pre>`);
        continue;
      }
      if (!line.trim()) { flush(); i++; continue; }
      if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/))) {             // # -> h3 inside a chat bubble
        flush(); const n = Math.min(6, m[1].length + 2);
        out.push(`<h${n} class="md-h">${inline(m[2])}</h${n}>`); i++; continue;
      }
      if (RE_HR.test(line)) { flush(); out.push("<hr>"); i++; continue; }
      if (line.indexOf("|") >= 0 && i + 1 < L.length && RE_SEP.test(L[i + 1])) {   // GFM table
        flush();
        const head = cells(line);
        const align = cells(L[i + 1]).map(c => /^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : "");
        const st = k => (align[k] ? ` style="text-align:${align[k]}"` : "");
        let h = `<div class="md-table"><table><thead><tr>${head.map((c, k) => `<th${st(k)}>${inline(c)}</th>`).join("")}</tr></thead><tbody>`;
        i += 2;
        while (i < L.length && L[i].trim() && L[i].indexOf("|") >= 0) {
          const r = cells(L[i++]);
          h += "<tr>" + head.map((_, k) => `<td${st(k)}>${inline(r[k] || "")}</td>`).join("") + "</tr>";
        }
        out.push(h + "</tbody></table></div>"); continue;
      }
      if (/^\s*>/.test(line)) {                                                // blockquote (recursive)
        flush(); const buf = [];
        while (i < L.length && /^\s*>/.test(L[i])) buf.push(L[i++].replace(/^\s*>\s?/, ""));
        out.push(`<blockquote>${render(buf.join("\n"))}</blockquote>`); continue;
      }
      if (RE_LI.test(line)) { flush(); i = list(L, i, out); continue; }
      para.push(line.trim()); i++;
    }
    flush();
    return out.join("");
  }

  // Indent-based nested lists; indented non-item lines continue the current item.
  function list(L, i, out) {
    const stack = [];                                                        // [{type, indent}]
    let html = "";
    const pop = () => { html += `</li></${stack.pop().type}>`; };
    while (i < L.length) {
      const line = L[i], m = line.match(RE_LI);
      if (!line.trim()) {
        const nx = L[i + 1];
        if (nx !== undefined && (RE_LI.test(nx) || /^\s{2,}\S/.test(nx))) { i++; continue; }
        break;
      }
      if (m) {
        const ind = indentOf(m[1]), type = /\d/.test(m[2]) ? "ol" : "ul", num = parseInt(m[2], 10);
        while (stack.length > 1 && ind < stack[stack.length - 1].indent) pop();
        let top = stack[stack.length - 1];
        if (top && ind <= top.indent && top.type !== type) { pop(); top = stack[stack.length - 1]; }
        if (!top || ind > top.indent) {
          html += `<${type}${type === "ol" && num !== 1 ? ` start="${num}"` : ""}>`;
          stack.push({ type, indent: ind });
        } else html += "</li>";
        html += `<li>${inline(m[3])}`; i++; continue;
      }
      if (stack.length && /^\s+\S/.test(line)) { html += "<br>" + inline(line.trim()); i++; continue; }
      break;
    }
    while (stack.length) pop();
    out.push(html);
    return i;
  }

  const api = { render, escape: esc, inline };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.MiniMD = api;
})(typeof window !== "undefined" ? window : globalThis);
