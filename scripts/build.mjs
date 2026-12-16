#!/usr/bin/env node
/*
 * Builds the two installable artefacts from src/:
 *   tablepluck.user.js  - Tampermonkey / Violentmonkey userscript
 *   bookmarklet.txt     - the same code as a javascript: URL
 * and injects the bookmarklet into index.html's install button so the page
 * can never ship a stale copy. Run: node scripts/build.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const extract = readFileSync(join(root, "src/extract.js"), "utf8");
const overlay = readFileSync(join(root, "src/overlay.js"), "utf8");

// The userscript adds a small floating button; the bookmarklet just runs.
const boot = `
;(function () {
  if (window.__tablepluckUserscript) return;
  window.__tablepluckUserscript = true;
  function addButton() {
    if (!document.body || document.getElementById("tablepluck-launch")) return;
    var btn = document.createElement("button");
    btn.id = "tablepluck-launch";
    btn.textContent = "Pluck table";
    btn.title = "tablepluck: export a table on this page as CSV, JSON, Markdown or SQL";
    btn.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483645;" +
      "background:#0e6b5c;color:#fff;border:2px solid #fff;border-radius:999px;" +
      "padding:8px 16px;font:600 13px system-ui,sans-serif;cursor:pointer;" +
      "box-shadow:0 4px 14px rgba(0,0,0,.35)";
    btn.addEventListener("click", function () { window.TablePluckUI.start(); });
    document.body.appendChild(btn);
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addButton);
  } else {
    addButton();
  }
})();
`;

const userscript = `// ==UserScript==
// @name         tablepluck
// @namespace    https://github.com/codewithkrrish/tablepluck
// @version      1.0.0
// @description  Pluck any HTML or ARIA table off a page into CSV, JSON, Markdown or SQL. Rename, drop and reorder columns before export.
// @author       Krrish
// @match        *://*/*
// @grant        none
// @license      MIT
// ==/UserScript==

${extract}
${overlay}
${boot}`;

writeFileSync(join(root, "tablepluck.user.js"), userscript);

// Bookmarklet: same core + overlay, then start immediately. No minifier
// dependency; encodeURIComponent of the readable source is fine for every
// modern browser and keeps the thing auditable, which matters for code you
// are asking people to run on arbitrary pages.
const bookmarkletSource = `(function(){${extract}\n${overlay}\nwindow.TablePluckUI.start();})();`;
const bookmarklet = "javascript:" + encodeURIComponent(bookmarkletSource);
writeFileSync(join(root, "bookmarklet.txt"), bookmarklet + "\n");

const indexPath = join(root, "index.html");
const index = readFileSync(indexPath, "utf8");
const marker = /href="javascript:[^"]*" data-bookmarklet/;
if (!marker.test(index)) {
  console.error("index.html: bookmarklet install button not found (expected href=\"javascript:...\" data-bookmarklet)");
  process.exit(1);
}
writeFileSync(indexPath, index.replace(marker, `href="${bookmarklet}" data-bookmarklet`));

console.log(`userscript ${(userscript.length / 1024).toFixed(1)} KiB, bookmarklet ${(bookmarklet.length / 1024).toFixed(1)} KiB, index.html updated`);
