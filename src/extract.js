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
