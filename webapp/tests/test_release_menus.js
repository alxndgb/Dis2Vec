// Release web interface: the map menus offer no GWAS or prevalence encodings (no such tables in the release data), on the
// main page and on the no-chat page (both load the same map.js), and the assistant cannot ask for them.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const mj = S("map.js"), ix = S("index.html"), nc = S("nochat/index.html");
const menus = mj.slice(mj.indexOf('<select class="map-colour">'), mj.indexOf('class="map-labels"'));
for (const v of ["gwas_any", "gwas_assoc", "prev_known", "prev_norm"]) assert.ok(menus.indexOf('value="' + v + '"') < 0, "no menu option " + v);
for (const t of ["GWAS evidence", "GWAS hits", "prevalence known", ">prevalence<"]) assert.ok(menus.indexOf(t) < 0, "no menu label " + t);
for (const v of ["area_fine", "therapeutic_area_proxy", "gene_count", "symptom_count", "pathway_count", "drug_count", "drug_approved"])
  assert.ok(menus.indexOf('value="' + v + '"') > 0, "release option kept: " + v);
assert.ok(/src="map\.js\?v=/.test(ix) && /src="\.\.\/map\.js\?v=/.test(nc), "both pages load the shared map.js");
assert.strictEqual(ix.match(/map\.js\?v=([\w]+)/)[1], nc.match(/map\.js\?v=([\w]+)/)[1], "same map.js cache tag on both pages");
const pt = fs.readFileSync(path.join(__dirname, "..", "app", "page_tools.py"), "utf8");
assert.ok(!/"gwas_any"|"prev_known"|"prev_norm"|"gwas_assoc"/.test(pt.slice(pt.indexOf("SPECS = ["), pt.indexOf("NAMES ="))), "assistant tools offer no GWAS or prevalence fields");
console.log("test_release_menus: ok");
