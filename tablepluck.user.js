// ==UserScript==
// @name         tablepluck
// @namespace    https://github.com/codewithkrrish/tablepluck
// @version      1.0.0
// @description  Pluck any HTML or ARIA table off a page into CSV, JSON, Markdown or SQL. Rename, drop and reorder columns before export.
// @author       Krrish
// @match        *://*/*
// @grant        none
// @license      MIT
// ==/UserScript==

/*
 * tablepluck extraction core.
 *
 * Turns an HTML <table> (or an ARIA role="table" / role="grid") into a plain
 * { headers, rows } shape, then renders that shape as CSV, JSON, Markdown or
 * SQL INSERTs. No DOM UI in here on purpose: the overlay and the install page
 * both sit on top of this, and the tests drive it through jsdom.
 *
 * Works three ways: browser global (window.TablePluck), CommonJS (tests),
 * and concatenated into the bookmarklet / userscript by scripts/build.mjs.
 */
(function (global) {
  "use strict";

  var MAX_ROWS = 5000; // a runaway page table should not freeze the tab

  /* ------------------------------------------------------------------ text */

  function cleanText(raw) {
    if (raw == null) return "";
    return String(raw)
      .replace(/[\u00a0\u2007\u202f]/g, " ") // nbsp family -> plain space
      .replace(/[▲▼↑↓⇅↕]/g, "") // sort arrows some sites bake into headers
      .replace(/\s+/g, " ")
      .trim();
  }

  // Cell text, but skip anything inside a nested table: that table is its own
  // pluckable thing, and folding its text into the parent cell makes mush.
  function cellText(cell) {
    var clone = cell.cloneNode(true);
    var nested = clone.querySelectorAll("table, [role='table'], [role='grid']");
    for (var i = 0; i < nested.length; i++) nested[i].remove();
    var breaks = clone.querySelectorAll("br");
    for (var j = 0; j < breaks.length; j++) breaks[j].replaceWith(" ");
    return cleanText(clone.textContent);
  }

  /* ------------------------------------------------------------ grid build */

  // Flatten row elements into a rectangular grid of strings, expanding
  // colspan/rowspan by repeating the spanned value. Repeating is what you
  // want for data work: a region label merged over 4 rows should appear on
  // all 4 exported rows, not once with three blanks under it.
  function flattenRows(rowEls, cellSelector) {
    var grid = [];
    var pending = {}; // colIndex -> { value, rowsLeft } from rowspans above

    rowEls.forEach(function (rowEl) {
      var cells = Array.prototype.slice.call(rowEl.querySelectorAll(cellSelector));
      // querySelectorAll would also catch cells of a nested table.
      cells = cells.filter(function (c) {
        return c.closest("tr, [role='row']") === rowEl;
      });

      var out = [];
      var col = 0;
      var ci = 0;

      function fillPending() {
        while (pending[col] && pending[col].rowsLeft > 0) {
          out[col] = pending[col].value;
          pending[col].rowsLeft -= 1;
          if (pending[col].rowsLeft === 0) delete pending[col];
          col += 1;
        }
      }

      while (ci < cells.length) {
        fillPending();
        var cell = cells[ci++];
        var value = cellText(cell);
        var colspan = Math.max(1, parseInt(cell.getAttribute("colspan") || cell.getAttribute("aria-colspan") || "1", 10) || 1);
        var rowspan = Math.max(1, parseInt(cell.getAttribute("rowspan") || cell.getAttribute("aria-rowspan") || "1", 10) || 1);
        for (var k = 0; k < colspan; k++) {
          out[col] = value;
          if (rowspan > 1) pending[col] = { value: value, rowsLeft: rowspan - 1 };
          col += 1;
        }
      }
      fillPending();
      grid.push(out);
    });

    var width = grid.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    return grid.map(function (r) {
      var copy = r.slice();
      while (copy.length < width) copy.push("");
      for (var i = 0; i < width; i++) if (copy[i] == null) copy[i] = "";
      return copy;
    });
  }

  function dedupeHeaders(headers) {
    var seen = {};
    return headers.map(function (h, i) {
      var name = cleanText(h) || "column_" + (i + 1);
      if (seen[name]) {
        seen[name] += 1;
        return name + "_" + seen[name];
      }
      seen[name] = 1;
      return name;
    });
  }

  // Combine stacked header rows ("Sales" over "Q1 | Q2") into one name per
  // column: "Sales / Q1". Repeated parts from a colspan are collapsed.
  function combineHeaderRows(headerGrid) {
    if (!headerGrid.length) return [];
    var width = headerGrid[0].length;
    var out = [];
    for (var c = 0; c < width; c++) {
      var parts = [];
      headerGrid.forEach(function (row) {
        var part = cleanText(row[c]);
        if (part && parts[parts.length - 1] !== part) parts.push(part);
      });
      out.push(parts.join(" / "));
    }
    return out;
  }

  /**
   * Parse one table element into { headers, rows, caption, headerSource }.
   * options.firstRowHeader: true/false to force, omit for auto-detect
   * (thead, or a first row made of <th> / columnheaders).
   */
  function parseTable(table, options) {
    options = options || {};
    if (!table || typeof table.querySelectorAll !== "function") {
      throw new TypeError("parseTable needs a table element");
    }
    var isAria = table.getAttribute && /^(table|grid)$/.test(table.getAttribute("role") || "");
    var rowSelector = isAria ? "[role='row']" : "tr";
    var cellSelector = isAria
      ? "[role='cell'], [role='gridcell'], [role='columnheader'], [role='rowheader']"
      : "th, td";

    var allRows = Array.prototype.slice.call(table.querySelectorAll(rowSelector))
      .filter(function (r) {
        // Rows belonging to a nested table are not ours.
        var owner = r.closest("table, [role='table'], [role='grid']");
        return owner === table;
      })
      .slice(0, MAX_ROWS);

    if (!allRows.length) {
      return { headers: [], rows: [], caption: captionOf(table), headerSource: "none" };
    }

    var headRows = [];
    var bodyRows = allRows;
    var headerSource = "generated";

    if (!isAria) {
      var thead = table.querySelector(":scope > thead");
      if (thead) {
        headRows = allRows.filter(function (r) { return thead.contains(r); });
        bodyRows = allRows.filter(function (r) { return !thead.contains(r); });
        if (headRows.length) headerSource = "thead";
      }
    }
    if (!headRows.length && options.firstRowHeader !== false) {
      var first = allRows[0];
      var firstCells = Array.prototype.slice.call(first.querySelectorAll(cellSelector))
        .filter(function (c) { return c.closest("tr, [role='row']") === first; });
      var looksLikeHeader = firstCells.length > 0 && firstCells.every(function (c) {
        return c.tagName === "TH" || c.getAttribute("role") === "columnheader";
      });
      if (looksLikeHeader || options.firstRowHeader === true) {
        headRows = [first];
        bodyRows = allRows.slice(1);
        headerSource = looksLikeHeader ? "first-row-th" : "forced";
      }
    }
    if (options.firstRowHeader === true && headerSource === "thead") {
      // thead already consumed; nothing extra to force.
    }
    if (options.firstRowHeader === false && headerSource === "thead") {
      bodyRows = headRows.concat(bodyRows);
      headRows = [];
      headerSource = "generated";
    }

    // Drop tfoot summary rows from the body when they are clearly totals?
    // No — silently dropping data is worse than exporting one extra row the
    // user can see in the preview. They stay.

    var headerGrid = flattenRows(headRows, cellSelector);
    var bodyGrid = flattenRows(bodyRows, cellSelector);
    var width = Math.max(
      headerGrid.length ? headerGrid[0].length : 0,
      bodyGrid.length ? bodyGrid[0].length : 0
    );

    var headers = headRows.length
      ? combineHeaderRows(headerGrid)
      : Array.from({ length: width }, function (_, i) { return "column_" + (i + 1); });
    while (headers.length < width) headers.push("column_" + (headers.length + 1));

    var rows = bodyGrid.map(function (r) {
      var copy = r.slice(0, width);
      while (copy.length < width) copy.push("");
      return copy;
    });
    // Fully blank spacer rows are layout noise, not data.
    rows = rows.filter(function (r) { return r.some(function (v) { return v !== ""; }); });

    return {
      headers: dedupeHeaders(headers),
      rows: rows,
      caption: captionOf(table),
      headerSource: headerSource,
    };
  }

  function captionOf(table) {
    var cap = table.querySelector && table.querySelector(":scope > caption");
    if (cap) return cleanText(cap.textContent);
    return cleanText(
      (table.getAttribute && (table.getAttribute("aria-label") || table.getAttribute("summary"))) || ""
    );
  }

  /** Every pluckable table under root, biggest first (the real data usually is). */
  function findTables(root) {
    root = root || global.document;
    var els = Array.prototype.slice.call(
      root.querySelectorAll("table, [role='table'], [role='grid']")
    );
    return els
      .map(function (el) {
        var parsed;
        try { parsed = parseTable(el); } catch (e) { return null; }
        if (!parsed.headers.length) return null;
        return {
          element: el,
          caption: parsed.caption,
          columns: parsed.headers.length,
          rows: parsed.rows.length,
          headers: parsed.headers,
        };
      })
      .filter(Boolean)
      .sort(function (a, b) { return b.rows * b.columns - a.rows * a.columns; });
  }

  /* --------------------------------------------------------- column shaping */

  /**
   * Apply the user's column choices. spec is an array in output order:
   * [{ index, name, include }]. Returns a new { headers, rows }.
   */
  function applyColumns(data, spec) {
    var kept = spec.filter(function (c) { return c.include !== false; });
    return {
      headers: dedupeHeaders(kept.map(function (c) { return c.name; })),
      rows: data.rows.map(function (row) {
        return kept.map(function (c) { return row[c.index] == null ? "" : row[c.index]; });
      }),
      caption: data.caption || "",
    };
  }

  /* ------------------------------------------------------------ type guess */

  var CURRENCY = /^[₹$€£¥]\s?(-?[\d,]+(?:\.\d+)?)$/;
  var PERCENT = /^(-?[\d,]+(?:\.\d+)?)\s?%$/;
  var PLAIN_NUMBER = /^-?[\d,]+(?:\.\d+)?$/;
  var ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?$/;
  var LONG_DATE = /^(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{4})$/i;
  var MONTHS = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
                 jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

  // Only unambiguous shapes get converted. 03/04/2026 stays text — guessing
  // day-first vs month-first wrong is worse than leaving it alone.
  function convertValue(raw) {
    var v = cleanText(raw);
    if (v === "" || v === "-" || v === "—" || /^n\/?a$/i.test(v)) return null;
    var m;
    if ((m = v.match(CURRENCY))) return parseFloat(m[1].replace(/,/g, ""));
    if ((m = v.match(PERCENT))) {
      // Round off float dust: 11.7% should be 0.117, not 0.11700000000000001.
      return Math.round((parseFloat(m[1].replace(/,/g, "")) / 100) * 1e10) / 1e10;
    }
    if (PLAIN_NUMBER.test(v) && /\d/.test(v)) {
      // Keep things like 007 or 1,2,3 (not a thousands grouping) as text.
      if (/^-?0\d/.test(v)) return v;
      if (v.indexOf(",") !== -1 && !/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(v) &&
          !/^-?\d{1,3}(,\d{2})*,\d{3}(\.\d+)?$/.test(v)) return v; // Indian grouping ok
      return parseFloat(v.replace(/,/g, ""));
    }
    if (/^(true|yes)$/i.test(v)) return true;
    if (/^(false|no)$/i.test(v)) return false;
    if (ISO_DATE.test(v)) return v.replace(" ", "T");
    if ((m = v.match(LONG_DATE))) {
      var day = ("0" + m[1]).slice(-2);
      return m[3] + "-" + MONTHS[m[2].slice(0, 3).toLowerCase()] + "-" + day;
    }
    return v;
  }

  function inferColumnType(values) {
    var kinds = {};
    values.forEach(function (raw) {
      var v = convertValue(raw);
      if (v === null) return;
      var kind = typeof v === "number" ? "number"
        : typeof v === "boolean" ? "boolean"
        : /^\d{4}-\d{2}-\d{2}/.test(v) ? "date" : "text";
      kinds[kind] = true;
    });
    var list = Object.keys(kinds);
    return list.length === 1 ? list[0] : "text";
  }

  /* -------------------------------------------------------------- renderers */

  function csvField(value) {
    var s = value == null ? "" : String(value);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(data, options) {
    options = options || {};
    var lines = [data.headers.map(csvField).join(",")];
    data.rows.forEach(function (row) {
      lines.push(row.map(function (cell) {
        var v = options.typed ? convertValue(cell) : cleanText(cell);
        return csvField(v == null ? "" : v);
      }).join(","));
    });
    // BOM so Excel opens UTF-8 (₹, accents) correctly instead of mojibake.
    return (options.bom === false ? "" : "\ufeff") + lines.join("\r\n") + "\r\n";
  }

  function toJSON(data, options) {
    options = options || {};
    var records = data.rows.map(function (row) {
      var obj = {};
      data.headers.forEach(function (h, i) {
        obj[h] = options.typed === false ? cleanText(row[i]) : convertValue(row[i]);
      });
      return obj;
    });
    return JSON.stringify(records, null, 2) + "\n";
  }

  function toMarkdown(data, options) {
    options = options || {};
    function esc(s) { return String(s == null ? "" : s).replace(/\|/g, "\\|").replace(/\n/g, " "); }
    var aligns = data.headers.map(function (_, i) {
      var type = inferColumnType(data.rows.map(function (r) { return r[i]; }));
      return type === "number" ? "---:" : type === "boolean" ? ":---:" : "---";
    });
    var lines = [
      "| " + data.headers.map(esc).join(" | ") + " |",
      "| " + aligns.join(" | ") + " |",
    ];
    data.rows.forEach(function (row) {
      lines.push("| " + row.map(function (cell) {
        var v = options.typed ? convertValue(cell) : cleanText(cell);
        return esc(v == null ? "" : v);
      }).join(" | ") + " |");
    });
    return lines.join("\n") + "\n";
  }

  function sqlIdent(name) {
    var cleaned = String(name).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
    if (!cleaned) cleaned = "column";
    if (/^\d/.test(cleaned)) cleaned = "c_" + cleaned;
    return '"' + cleaned + '"';
  }

  function sqlValue(raw, typed) {
    var v = typed === false ? cleanText(raw) : convertValue(raw);
    if (v === null || v === "") return "NULL";
    if (typeof v === "number") return String(v);
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return "'" + String(v).replace(/'/g, "''") + "'";
  }

  function toSQL(data, options) {
    options = options || {};
    var table = sqlIdent(options.tableName || "plucked_table");
    var cols = data.headers.map(sqlIdent).join(", ");
    if (!data.rows.length) return "-- tablepluck: no rows to insert\n";
    var batch = Math.max(1, options.batchSize || 100);
    var statements = [];
    for (var i = 0; i < data.rows.length; i += batch) {
      var chunk = data.rows.slice(i, i + batch);
      var values = chunk.map(function (row) {
        return "  (" + row.map(function (c) { return sqlValue(c, options.typed); }).join(", ") + ")";
      });
      statements.push(
        "INSERT INTO " + table + " (" + cols + ") VALUES\n" + values.join(",\n") + ";"
      );
    }
    return statements.join("\n\n") + "\n";
  }

  var FORMATS = {
    csv: { label: "CSV", ext: "csv", mime: "text/csv", render: toCSV },
    json: { label: "JSON", ext: "json", mime: "application/json", render: toJSON },
    markdown: { label: "Markdown", ext: "md", mime: "text/markdown", render: toMarkdown },
    sql: { label: "SQL", ext: "sql", mime: "text/plain", render: toSQL },
  };

  function render(data, format, options) {
    var f = FORMATS[format];
    if (!f) throw new Error("unknown format: " + format);
    return f.render(data, options);
  }

  var api = {
    cleanText: cleanText,
    parseTable: parseTable,
    findTables: findTables,
    applyColumns: applyColumns,
    dedupeHeaders: dedupeHeaders,
    convertValue: convertValue,
    inferColumnType: inferColumnType,
    toCSV: toCSV,
    toJSON: toJSON,
    toMarkdown: toMarkdown,
    toSQL: toSQL,
    render: render,
    FORMATS: FORMATS,
    MAX_ROWS: MAX_ROWS,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.TablePluck = api;
})(typeof window !== "undefined" ? window : globalThis);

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
