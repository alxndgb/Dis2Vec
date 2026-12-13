// v4.15.14: confidence is computed at start; the legend explains the wait
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const mj = S("static/map.js"), py = S("app/atlas_guide.py"), mn = S("app/main.py"), ix = S("static/index.html");
assert.ok(/def warm_conf\(/.test(py) && /def _conf_start\(/.test(py), "warm-up and shared start");
assert.ok(/atlas_guide\.warm_conf\(reg\.get\(\)\)/.test(mn), "started with the server");
assert.ok(/computing confidence for all diseases/.test(mj), "legend explains the wait");
assert.ok(/map\.js\?v=v(?:41514|41523)/.test(ix), "cache tag");
console.log("test_v41514_conf_warm: ok");
