// v4.15.13: rare / common colours in the left panel; confidence in the Color menu
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const mj = S("static/map.js"), ix = S("static/index.html"), py = S("app/atlas_guide.py"), pt = S("app/page_tools.py"), gj = S("static/guide.js"), cp = S("static/class_paint.js"), cc = S("static/class_paint.css"), chat = S("static/chat.css");
assert.ok(/<option value="conf_rank">confidence<\/option>/.test(mj.slice(mj.indexOf('map-colour'), mj.indexOf('map-size'))), "Color menu has confidence");
assert.ok(!/<option value="conf_rank">/.test(mj.slice(mj.indexOf('map-size'), mj.indexOf('map-size') + 900)), "Size menu has no confidence");
assert.ok(!/conf_rank: \[/.test(mj), "no size classes for confidence");
assert.ok(/"high confidence": "#047857"/.test(mj) && /"medium confidence"/.test(mj) && /"low confidence"/.test(mj), "palette");
assert.ok(/S\.colourBy === "conf_rank"\) \{ return v === 3/.test(mj), "categories");
assert.ok(/S\.colourBy === "conf_rank"\) \{ ensureConf/.test(mj), "loaded on demand");
assert.ok(/\/api\/guide\/confidence_all/.test(mj) && /def overall_level\(/.test(py), "server side");
assert.ok(/"therapeutic_area_proxy", "conf_rank"\]/.test(pt) && !/"prev_norm", "conf_rank"/.test(pt), "assistant: colour only (no GWAS or prevalence in the release)");
// the colours are those of the chat
const col = (css, cls) => css.match(new RegExp("\\." + cls + " \\{ background: (#[0-9a-f]{6})"))[1];
assert.strictEqual(col(cc, "cls-rare:not\\(\\.pv-act2\\)"), col(chat, "chat-msg a\\.md-map\\.cls-rare"));
assert.strictEqual(col(cc, "cls-common:not\\(\\.pv-act2\\)"), col(chat, "chat-msg a\\.md-map\\.cls-common"));
assert.ok(/data-cls-id=/.test(gj), "title carries the id");
assert.ok(/M\.diseaseClass\(id\)/.test(cp) && /data-hover-id\], \[data-cls-id/.test(cp) && /disatlas:maploaded/.test(cp), "painter");
assert.ok(/class_paint\.js\?v=v41513/.test(ix) && /class_paint\.css\?v=v41513/.test(ix) && /map\.js\?v=v(?:4151[34]|41523)/.test(ix), "cache tags");
console.log("test_v41513_class_colour: ok");
