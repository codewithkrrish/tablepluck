"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const TP = require("../src/extract.js");

function tableFrom(html, selector = "table") {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`);
  return dom.window.document.querySelector(selector);
}

test("basic thead table", () => {
  const t = tableFrom(`<table><caption>Team</caption>
    <thead><tr><th>Name</th><th>Score</th></tr></thead>
    <tbody><tr><td>Asha</td><td>42</td></tr><tr><td>Ravi</td><td>37</td></tr></tbody></table>`);
  const data = TP.parseTable(t);
  assert.equal(data.caption, "Team");
  assert.deepEqual(data.headers, ["Name", "Score"]);
  assert.deepEqual(data.rows, [["Asha", "42"], ["Ravi", "37"]]);
  assert.equal(data.headerSource, "thead");
});

test("rowspan and colspan flatten by repeating the spanned value", () => {
  const t = tableFrom(`<table>
    <tr><th>Region</th><th>City</th><th>Sales</th></tr>
    <tr><td rowspan="2">North</td><td>Delhi</td><td>10</td></tr>
    <tr><td>Jaipur</td><td>7</td></tr>
    <tr><td colspan="2">South total</td><td>25</td></tr></table>`);
  const data = TP.parseTable(t);
  assert.deepEqual(data.rows, [
    ["North", "Delhi", "10"],
    ["North", "Jaipur", "7"],
    ["South total", "South total", "25"],
  ]);
});

test("multi-row thead combines into one header per column", () => {
  const t = tableFrom(`<table><thead>
      <tr><th rowspan="2">Product</th><th colspan="2">Sales</th></tr>
      <tr><th>Q1</th><th>Q2</th></tr></thead>
    <tbody><tr><td>Widget</td><td>5</td><td>9</td></tr></tbody></table>`);
  const data = TP.parseTable(t);
  assert.deepEqual(data.headers, ["Product", "Sales / Q1", "Sales / Q2"]);
  assert.deepEqual(data.rows, [["Widget", "5", "9"]]);
});

test("no header anywhere generates column names and keeps every row", () => {
  const t = tableFrom(`<table><tr><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table>`);
  const data = TP.parseTable(t);
  assert.deepEqual(data.headers, ["column_1", "column_2"]);
  assert.equal(data.rows.length, 2);
  const forced = TP.parseTable(t, { firstRowHeader: true });
  assert.deepEqual(forced.headers, ["a", "1"]);
  assert.equal(forced.rows.length, 1);
});

test("duplicate and empty headers are made unique", () => {
  const t = tableFrom(`<table><tr><th>Price</th><th>Price</th><th></th></tr>
    <tr><td>1</td><td>2</td><td>3</td></tr></table>`);
  assert.deepEqual(TP.parseTable(t).headers, ["Price", "Price_2", "column_3"]);
});

test("nested table text does not leak into the parent cell", () => {
  const t = tableFrom(`<table><tr><th>Item</th><th>Detail</th></tr>
    <tr><td>Box</td><td>outer <table><tr><td>inner secret</td></tr></table></td></tr></table>`);
  const data = TP.parseTable(t);
  assert.equal(data.rows[0][1], "outer");
});

test("ARIA table with columnheaders", () => {
  const el = tableFrom(`<div role="table" aria-label="Grid data">
    <div role="row"><span role="columnheader">A</span><span role="columnheader">B</span></div>
    <div role="row"><span role="cell">x</span><span role="cell">2</span></div></div>`,
    "[role='table']");
  const data = TP.parseTable(el);
  assert.equal(data.caption, "Grid data");
  assert.deepEqual(data.headers, ["A", "B"]);
  assert.deepEqual(data.rows, [["x", "2"]]);
});

test("empty cells, blank spacer rows and ragged rows", () => {
  const t = tableFrom(`<table><tr><th>A</th><th>B</th><th>C</th></tr>
    <tr><td>1</td><td></td></tr>
    <tr><td></td><td></td><td></td></tr>
    <tr><td>4</td><td>5</td><td>6</td></tr></table>`);
  const data = TP.parseTable(t);
  assert.deepEqual(data.rows, [["1", "", ""], ["4", "5", "6"]]);
});

test("findTables lists every table, biggest first", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <table><tr><th>x</th></tr><tr><td>1</td></tr></table>
    <table><caption>Big</caption><tr><th>a</th><th>b</th></tr>
    <tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table></body>`);
  const found = TP.findTables(dom.window.document);
  assert.equal(found.length, 2);
  assert.equal(found[0].caption, "Big");
});

test("applyColumns renames, drops and reorders", () => {
  const data = { headers: ["A", "B", "C"], rows: [["1", "2", "3"]], caption: "" };
  const out = TP.applyColumns(data, [
    { index: 2, name: "Third", include: true },
    { index: 0, name: "First", include: true },
    { index: 1, name: "B", include: false },
  ]);
  assert.deepEqual(out.headers, ["Third", "First"]);
  assert.deepEqual(out.rows, [["3", "1"]]);
});

test("convertValue only converts unambiguous shapes", () => {
  assert.equal(TP.convertValue("₹1,250.50"), 1250.5);
  assert.equal(TP.convertValue("$2,000"), 2000);
  assert.equal(TP.convertValue("12.5%"), 0.125);
  assert.equal(TP.convertValue("1,00,000"), 100000); // Indian grouping
  assert.equal(TP.convertValue("007"), "007"); // an id, not a number
  assert.equal(TP.convertValue("03/04/2026"), "03/04/2026"); // ambiguous, left alone
  assert.equal(TP.convertValue("4 Dec 2026"), "2026-12-04");
  assert.equal(TP.convertValue("2026-12-04"), "2026-12-04");
  assert.equal(TP.convertValue("Yes"), true);
  assert.equal(TP.convertValue("N/A"), null);
  assert.equal(TP.convertValue(""), null);
  assert.equal(TP.convertValue("hello"), "hello");
});

test("CSV quotes properly and carries a BOM for Excel", () => {
  const data = { headers: ["Name", "Note"], rows: [["Asha", 'said "hi", twice'], ["Ravi", ""]], caption: "" };
  const csv = TP.toCSV(data);
  assert.ok(csv.startsWith("\ufeffName,Note\r\n"));
  assert.ok(csv.includes('Asha,"said ""hi"", twice"'));
  assert.ok(!TP.toCSV(data, { bom: false }).startsWith("\ufeff"));
});

test("JSON is typed by default, raw on request", () => {
  const data = { headers: ["City", "Sales"], rows: [["Delhi", "₹1,000"], ["Pune", ""]], caption: "" };
  assert.deepEqual(JSON.parse(TP.toJSON(data)), [
    { City: "Delhi", Sales: 1000 },
    { City: "Pune", Sales: null },
  ]);
  assert.deepEqual(JSON.parse(TP.toJSON(data, { typed: false }))[0], { City: "Delhi", Sales: "₹1,000" });
});

test("Markdown escapes pipes and right-aligns numbers", () => {
  const data = { headers: ["Item", "Qty"], rows: [["a|b", "3"]], caption: "" };
  const md = TP.toMarkdown(data);
  assert.ok(md.includes("| Item | Qty |"));
  assert.ok(md.includes("| --- | ---: |"));
  assert.ok(md.includes("a\\|b"));
});

test("SQL escapes strings, nulls empties and sanitises identifiers", () => {
  const data = {
    headers: ["Full Name", "O'Brien score", "2026 rank"],
    rows: [["Asha D'Souza", "9.5", "1"], ["Ravi", "", "2"]],
    caption: "",
  };
  const sql = TP.toSQL(data, { tableName: "My Table!" });
  assert.ok(sql.startsWith('INSERT INTO "my_table" ("full_name", "o_brien_score", "c_2026_rank") VALUES'));
  assert.ok(sql.includes("'Asha D''Souza', 9.5, 1"));
  assert.ok(sql.includes("'Ravi', NULL, 2"));
});

test("SQL with no rows says so instead of emitting broken syntax", () => {
  assert.match(TP.toSQL({ headers: ["A"], rows: [], caption: "" }), /no rows/);
});

test("bad input fails loudly, not silently", () => {
  assert.throws(() => TP.parseTable(null), TypeError);
  assert.throws(() => TP.render({ headers: [], rows: [] }, "yaml"), /unknown format/);
});

test("sort arrows and nbsp are cleaned out of headers", () => {
  const t = tableFrom(`<table><tr><th>Price ▲</th><th>Unit&nbsp;cost</th></tr>
    <tr><td>1</td><td>2</td></tr></table>`);
  assert.deepEqual(TP.parseTable(t).headers, ["Price", "Unit cost"]);
});
