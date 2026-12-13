// v4.10.16: map and chat split the width 50/50 by default; a dragged width stops the panel growing (source check)
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const S = (f) => fs.readFileSync(path.join(__dirname, "..", "static", f), "utf8");
const css = S("style.css"), js = S("layout.js");
const tail = css.slice(css.indexOf("v4.10.16"));
assert.ok(/@media \(min-width: 641px\) \{\s*\.layout > main \{ flex: 1 1 0; \}\s*#chat-panel \{ flex: 1 1 0; width: auto; \}/.test(tail), "equal flex shares");
assert.ok(/panel\.style\.flexGrow = "0"; panel\.style\.flexShrink = "0";/.test(js), "a dragged width does not grow");
assert.ok(/panel\.style\.flexGrow = ""; panel\.style\.flexShrink = "";/.test(js), "double-click returns to 50/50");
assert.ok(js.indexOf('"disatlas.chatWidth2"') > 0 && js.indexOf('"disatlas.chatWidth"') < 0, "old saved width ignored");
console.log("test_v41016_chat_half: ok");
