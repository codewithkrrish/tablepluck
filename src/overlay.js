/*
 * tablepluck in-page overlay.
 *
 * window.TablePluckUI.start() highlights every table on the page; picking one
 * opens a preview panel (rename / drop / reorder columns, pick a format,
 * copy or download). Everything lives in a shadow root so the host page's CSS
 * cannot break it and it cannot break the host page.
 */
(function (global) {
  "use strict";

  var TP = global.TablePluck;
  if (!TP) return; // extract.js must load first; build.mjs guarantees order

  var HOST_ID = "tablepluck-host";
  var state = null;

  var CSS = [
    ":host{all:initial}",
    "*{box-sizing:border-box;font-family:ui-sans-system,system-ui,'Segoe UI',Roboto,sans-serif}",
    ".badge{position:absolute;z-index:2147483646;background:#0e6b5c;color:#fff;border:2px solid #fff;",
    "border-radius:999px;padding:5px 12px;font-size:13px;font-weight:600;cursor:pointer;",
    "box-shadow:0 4px 14px rgba(0,0,0,.35)}",
    ".badge:hover{background:#0a5549}",
    ".scrim{position:fixed;inset:0;background:rgba(18,24,21,.55);z-index:2147483647;",
    "display:flex;align-items:center;justify-content:center;padding:16px}",
    ".panel{background:#fffdf7;color:#17201c;border-radius:14px;width:min(920px,100%);",
    "max-height:92vh;display:flex;flex-direction:column;overflow:hidden;",
    "box-shadow:0 24px 60px rgba(0,0,0,.4)}",
    ".head{display:flex;align-items:center;gap:12px;padding:16px 20px;border-bottom:1px solid #e6dfd0}",
    ".head h2{margin:0;font-size:18px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".head .meta{color:#5c6a63;font-size:13px}",
    ".x{border:0;background:none;font-size:22px;line-height:1;cursor:pointer;color:#5c6a63;padding:4px 8px}",
    ".body{overflow:auto;padding:16px 20px}",
    ".cols{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}",
    ".col{border:1px solid #ddd4bf;border-radius:10px;padding:8px;background:#faf6ea;min-width:150px;flex:1}",
    ".col.off{opacity:.45}",
    ".col label{display:flex;gap:6px;align-items:center;font-size:12px;color:#5c6a63;margin-bottom:6px}",
    ".col input[type=text]{width:100%;padding:6px 8px;border:1px solid #cfc5a8;border-radius:6px;font-size:13px}",
    ".col .move{display:flex;gap:6px;margin-top:6px}",
    ".col .move button{flex:1;border:1px solid #cfc5a8;background:#fff;border-radius:6px;cursor:pointer;padding:3px 0}",
    ".col .type{font-size:11px;color:#0e6b5c;font-weight:600;text-transform:uppercase;letter-spacing:.04em}",
    "table.prev{border-collapse:collapse;width:100%;font-size:13px;margin-bottom:14px}",
    "table.prev th,table.prev td{border:1px solid #e6dfd0;padding:5px 8px;text-align:left;",
    "max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    "table.prev th{background:#f1ead8}",
    ".tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}",
    ".tabs button{border:1px solid #0e6b5c;background:#fff;color:#0e6b5c;border-radius:999px;",
    "padding:6px 16px;font-weight:600;cursor:pointer;font-size:13px}",
    ".tabs button[aria-selected=true]{background:#0e6b5c;color:#fff}",
    ".opts{display:flex;gap:16px;flex-wrap:wrap;align-items:center;font-size:13px;margin-bottom:10px}",
    ".opts input[type=text]{padding:5px 8px;border:1px solid #cfc5a8;border-radius:6px}",
    "textarea.out{width:100%;height:180px;font-family:ui-monospace,Menlo,Consolas,monospace;",
    "font-size:12.5px;padding:10px;border:1px solid #ddd4bf;border-radius:10px;background:#17201c;color:#e8f0ea}",
    ".foot{display:flex;gap:10px;padding:14px 20px;border-top:1px solid #e6dfd0;flex-wrap:wrap;align-items:center}",
    ".btn{border:0;border-radius:999px;padding:10px 20px;font-weight:700;cursor:pointer;font-size:14px}",
    ".btn.primary{background:#e8a33d;color:#241a05}",
    ".btn.ghost{background:#fff;border:1px solid #cfc5a8;color:#17201c}",
    ".status{font-size:13px;color:#0e6b5c;font-weight:600}",
    ".empty{padding:28px;text-align:center;color:#5c6a63}",
    "@media (prefers-reduced-motion:no-preference){.panel{animation:pop .16s ease-out}}",
    "@keyframes pop{from{transform:translateY(8px);opacity:0}to{transform:none;opacity:1}}",
  ].join("\n");

  function host() {
    var el = global.document.getElementById(HOST_ID);
    if (el) return el;
    el = global.document.createElement("div");
    el.id = HOST_ID;
    global.document.body.appendChild(el);
    var root = el.attachShadow({ mode: "open" });
    var style = global.document.createElement("style");
    style.textContent = CSS;
    root.appendChild(style);
    return el;
  }

  function clear() {
    var el = global.document.getElementById(HOST_ID);
    if (el) el.remove();
    if (state && state.outlined) {
      state.outlined.forEach(function (t) {
        t.style.outline = t.dataset.tpPrevOutline || "";
        delete t.dataset.tpPrevOutline;
      });
    }
    state = null;
    global.document.removeEventListener("keydown", onKey, true);
  }

  function onKey(e) {
    if (e.key === "Escape") clear();
  }

  function toast(message) {
    var root = host().shadowRoot;
    var bar = global.document.createElement("div");
    bar.className = "scrim";
    bar.innerHTML = '<div class="panel" style="width:min(420px,100%)">' +
      '<div class="empty">' + message + "</div>" +
      '<div class="foot"><button class="btn primary" data-close>OK</button></div></div>';
    bar.querySelector("[data-close]").addEventListener("click", clear);
    bar.addEventListener("click", function (e) { if (e.target === bar) clear(); });
    root.appendChild(bar);
  }

  /** Highlight every table on the page and let the user pick one. */
  function start() {
    clear();
    var tables = TP.findTables(global.document);
    if (!tables.length) {
      toast("No tables found on this page. tablepluck looks for HTML tables " +
            "and ARIA tables/grids — this page has neither.");
      return 0;
    }
    if (tables.length === 1) {
      open(tables[0].element);
      return 1;
    }
    var root = host().shadowRoot;
    state = { outlined: [] };
    tables.forEach(function (info) {
      var el = info.element;
      el.dataset.tpPrevOutline = el.style.outline || "";
      el.style.outline = "3px solid #e8a33d";
      el.style.outlineOffset = "2px";
      state.outlined.push(el);

      var rect = el.getBoundingClientRect();
      var badge = global.document.createElement("button");
      badge.className = "badge";
      badge.textContent = "Pluck this table · " + info.rows + " rows × " + info.columns + " cols";
      badge.style.top = (rect.top + global.scrollY - 14) + "px";
      badge.style.left = (rect.left + global.scrollX + 8) + "px";
      badge.addEventListener("click", function () { open(el); });
      root.appendChild(badge);
    });
    global.document.addEventListener("keydown", onKey, true);
    return tables.length;
  }

  /** Open the preview/export panel for one table element. */
  function open(tableEl) {
    var outlined = state && state.outlined;
    clear();
    if (outlined) outlined.forEach(function (t) { t.style.outline = t.dataset.tpPrevOutline || ""; });

    var parsed;
    try {
      parsed = TP.parseTable(tableEl);
    } catch (err) {
      toast("Could not read that table: " + err.message);
      return;
    }

    var model = {
      raw: parsed,
      tableEl: tableEl,
      format: "csv",
      typed: true,
      firstRowHeader: parsed.headerSource !== "generated",
      tableName: (parsed.caption || "plucked_table").toLowerCase()
        .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "plucked_table",
      columns: parsed.headers.map(function (name, i) {
        return { index: i, name: name, include: true };
      }),
    };
    state = { model: model };

    var root = host().shadowRoot;
    var scrim = global.document.createElement("div");
    scrim.className = "scrim";
    scrim.setAttribute("role", "dialog");
    scrim.setAttribute("aria-label", "tablepluck export preview");
    root.appendChild(scrim);
    global.document.addEventListener("keydown", onKey, true);
    scrim.addEventListener("click", function (e) { if (e.target === scrim) clear(); });

    function shaped() {
      return TP.applyColumns(model.raw, model.columns);
    }
    function output() {
      return TP.render(shaped(), model.format, {
        typed: model.typed,
        tableName: model.tableName,
      });
    }

    function render() {
      var data = shaped();
      var colCards = model.columns.map(function (col, pos) {
        var type = TP.inferColumnType(model.raw.rows.map(function (r) { return r[col.index]; }));
        return '<div class="col' + (col.include ? "" : " off") + '">' +
          '<label><input type="checkbox" data-inc="' + pos + '"' + (col.include ? " checked" : "") +
          '> include · <span class="type">' + type + "</span></label>" +
          '<input type="text" data-name="' + pos + '" value="' + escapeAttr(col.name) +
          '" aria-label="Column name">' +
          '<div class="move"><button data-move="' + pos + ':-1" aria-label="Move left">←</button>' +
          '<button data-move="' + pos + ':1" aria-label="Move right">→</button></div></div>';
      }).join("");

      var previewRows = data.rows.slice(0, 8).map(function (row) {
        return "<tr>" + row.map(function (c) { return "<td>" + escapeHtml(c) + "</td>"; }).join("") + "</tr>";
      }).join("");

      var tabs = Object.keys(TP.FORMATS).map(function (key) {
        return '<button role="tab" data-format="' + key + '" aria-selected="' +
          (model.format === key) + '">' + TP.FORMATS[key].label + "</button>";
      }).join("");

      scrim.innerHTML =
        '<div class="panel">' +
        '<div class="head"><h2>' + escapeHtml(model.raw.caption || "Plucked table") + "</h2>" +
        '<span class="meta">' + data.rows.length + " rows × " + data.headers.length + " cols</span>" +
        '<button class="x" data-close aria-label="Close">×</button></div>' +
        '<div class="body">' +
        '<div class="cols">' + colCards + "</div>" +
        (data.rows.length
          ? '<table class="prev"><thead><tr>' +
            data.headers.map(function (h) { return "<th>" + escapeHtml(h) + "</th>"; }).join("") +
            "</tr></thead><tbody>" + previewRows + "</tbody></table>" +
            (data.rows.length > 8
              ? '<p class="meta">Preview shows first 8 of ' + data.rows.length + " rows. Export includes all.</p>"
              : "")
          : '<div class="empty">This table has headers but no data rows.</div>') +
        '<div class="tabs" role="tablist">' + tabs + "</div>" +
        '<div class="opts">' +
        '<label><input type="checkbox" data-opt="typed"' + (model.typed ? " checked" : "") +
        "> typed values (numbers, dates, booleans)</label>" +
        '<label><input type="checkbox" data-opt="header"' + (model.firstRowHeader ? " checked" : "") +
        "> first row is a header</label>" +
        (model.format === "sql"
          ? '<label>table name <input type="text" data-opt="tablename" value="' +
            escapeAttr(model.tableName) + '"></label>'
          : "") +
        "</div>" +
        '<textarea class="out" readonly aria-label="Export output"></textarea>' +
        "</div>" +
        '<div class="foot"><button class="btn primary" data-copy>Copy ' +
        TP.FORMATS[model.format].label + '</button>' +
        '<button class="btn ghost" data-download>Download .' + TP.FORMATS[model.format].ext +
        '</button><span class="status" data-status></span></div></div>';

      scrim.querySelector("textarea.out").value = output();
      wire();
    }

    function wire() {
      scrim.querySelector("[data-close]").addEventListener("click", clear);
      scrim.querySelectorAll("[data-format]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          model.format = btn.getAttribute("data-format");
          render();
        });
      });
      scrim.querySelectorAll("[data-inc]").forEach(function (box) {
        box.addEventListener("change", function () {
          model.columns[+box.getAttribute("data-inc")].include = box.checked;
          render();
        });
      });
      scrim.querySelectorAll("[data-name]").forEach(function (input) {
        input.addEventListener("change", function () {
          model.columns[+input.getAttribute("data-name")].name = input.value;
          render();
        });
      });
      scrim.querySelectorAll("[data-move]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var parts = btn.getAttribute("data-move").split(":");
          var pos = +parts[0], dir = +parts[1], next = pos + dir;
          if (next < 0 || next >= model.columns.length) return;
          var tmp = model.columns[pos];
          model.columns[pos] = model.columns[next];
          model.columns[next] = tmp;
          render();
        });
      });
      var typedBox = scrim.querySelector('[data-opt="typed"]');
      typedBox.addEventListener("change", function () { model.typed = typedBox.checked; render(); });
      var headerBox = scrim.querySelector('[data-opt="header"]');
      headerBox.addEventListener("change", function () {
        model.firstRowHeader = headerBox.checked;
        model.raw = TP.parseTable(model.tableEl, { firstRowHeader: headerBox.checked });
        model.columns = model.raw.headers.map(function (name, i) {
          return { index: i, name: name, include: true };
        });
        render();
      });
      var nameInput = scrim.querySelector('[data-opt="tablename"]');
      if (nameInput) {
        nameInput.addEventListener("change", function () {
          model.tableName = nameInput.value;
          render();
        });
      }
      scrim.querySelector("[data-copy]").addEventListener("click", function () {
        var text = output();
        var status = scrim.querySelector("[data-status]");
        function done() { status.textContent = "Copied " + text.length + " characters."; }
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
          global.navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
        } else {
          fallbackCopy(text, done);
        }
      });
      scrim.querySelector("[data-download]").addEventListener("click", function () {
        var fmt = TP.FORMATS[model.format];
        var blob = new global.Blob([output()], { type: fmt.mime + ";charset=utf-8" });
        var a = global.document.createElement("a");
        a.href = global.URL.createObjectURL(blob);
        a.download = model.tableName + "." + fmt.ext;
        global.document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { global.URL.revokeObjectURL(a.href); }, 1000);
        scrim.querySelector("[data-status]").textContent = "Downloaded " + a.download + ".";
      });
    }

    function fallbackCopy(text, done) {
      var ta = scrim.querySelector("textarea.out");
      ta.removeAttribute("readonly");
      ta.select();
      try { global.document.execCommand("copy"); done(); }
      catch (e) { scrim.querySelector("[data-status]").textContent = "Copy blocked — select the text and copy manually."; }
      ta.setAttribute("readonly", "");
    }

    render();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function escapeAttr(s) { return escapeHtml(s); }

  global.TablePluckUI = { start: start, open: open, close: clear };
})(typeof window !== "undefined" ? window : globalThis);
