# tablepluck

![License: MIT](https://img.shields.io/badge/license-MIT-green)
![No dependencies](https://img.shields.io/badge/dependencies-none-blue)
![Bookmarklet + userscript](https://img.shields.io/badge/install-bookmarklet%20%2F%20userscript-orange)

I kept needing numbers off web pages — a pricing table here, some stats there —
and every time it was the same twenty minutes: select, copy, paste into a
spreadsheet, un-merge the cells, fix the headers, retype the numbers that came
across as text. tablepluck is the button I wanted instead. Click it on any page,
pick the table, take it home as CSV, JSON, Markdown or SQL.

**[Try the live demo](https://codewithkrrish.github.io/tablepluck/)** — sample
tables, paste-your-own-HTML, and the real overlay, no install needed to see it work.

## Install

**Bookmarklet (no extension):** open the
[demo page](https://codewithkrrish.github.io/tablepluck/) and drag the amber
**Pluck table** button to your bookmarks bar. Or copy the code from
[`bookmarklet.txt`](bookmarklet.txt) and paste it as the URL of a new bookmark.

**Userscript:** install [`tablepluck.user.js`](tablepluck.user.js) with
Tampermonkey or Violentmonkey. You get a small "Pluck table" button on every page.

**From source:**

```bash
git clone https://github.com/codewithkrrish/tablepluck.git
cd tablepluck
npm install   # dev only, for the tests
npm test
npm run build # regenerates the userscript, bookmarklet and demo button
```

## How it works

1. Click the bookmark / button. Every table on the page is outlined with its size.
2. Pick one. A preview opens where you can rename columns, drop the ones you
   don't want, and reorder them with the arrow buttons.
3. Choose CSV, JSON, Markdown or SQL, then copy or download.

## The messy cases, handled

Real sites don't ship clean tables. These are the ones I built for:

- **Colspan / rowspan** — merged cells flatten by repeating the value across the
  span, so a region merged over four rows lands on all four exported rows.
- **Stacked headers** — "Sales" over "Q1 | Q2" becomes `Sales / Q1`, `Sales / Q2`.
- **Duplicate or empty headers** — made unique (`Price`, `Price_2`, `column_3`)
  instead of silently overwriting each other in JSON.
- **No header row** — you get `column_1…n` and keep every row; one tick in the
  preview promotes the first row if it really was a header.
- **Typed values** — `₹1,250.50` → `1250.5`, `12.5%` → `0.125`,
  `4 Dec 2026` → `2026-12-04`, `Yes` → `true`. But `007` stays text (it's an ID)
  and `03/04/2026` stays text (day-first or month-first is not mine to guess).
  Untick "typed values" to keep the page's exact text.
- **Nested tables** — a table inside a cell is its own pluckable table; its text
  doesn't leak into the parent cell.
- **ARIA tables** — `role="table"` and `role="grid"` work, not just `<table>`.
- **Excel-proof CSV** — proper quoting, CRLF, and a UTF-8 BOM so ₹ and accented
  names open correctly instead of as mojibake.

Example — the regional sales sample from the demo, as SQL:

```sql
INSERT INTO "regional_sales_fy_2026" ("region", "city", "sales_q1", "sales_q2", "growth") VALUES
  ('North', 'Delhi', 1240000, 1385500, 0.117),
  ('North', 'Jaipur', 610250, 598000, -0.02),
  ('South', 'Bengaluru', 1875000, 2120400, 0.131),
  ('South', 'Chennai', 944900, 1002750, 0.061);
```

## Project structure

```
index.html            install page + live demo (self-contained, no build step)
src/extract.js        extraction + CSV/JSON/Markdown/SQL rendering (the core)
src/overlay.js        in-page picker and preview panel (shadow DOM)
scripts/build.mjs     builds the userscript + bookmarklet from src/
tablepluck.user.js    generated userscript (committed so install is one click)
bookmarklet.txt       generated bookmarklet code
tests/                jsdom tests for the extraction core
```

The core has no DOM UI in it on purpose: the overlay, the demo page and the
tests all sit on the same `parseTable` / `render` functions, so what the tests
prove is what the bookmarklet does.

## Limitations

- Sites that draw "tables" from styled divs with no table semantics can't be
  plucked — there is no structure to read. That's an accessibility bug on their
  side as much as anything.
- Capped at 5,000 rows so a runaway page can't freeze your tab. Bigger than
  that, you want the site's own export or API.
- Date conversion only covers unambiguous shapes (ISO, `4 Dec 2026`). Slash
  dates pass through as text rather than being guessed wrong.
- The bookmarklet won't run on pages with a strict Content-Security-Policy
  that blocks `javascript:` URLs from bookmarks in some browsers; the
  userscript route works there.

## Privacy

Everything runs in the page you're looking at. No server, no analytics, no
network calls. The source is short and readable — check it before you drag it,
that's what it's there for.

## License

MIT — see [LICENSE](LICENSE).

Built by [Krrish](https://github.com/codewithkrrish) ·
[Instagram @espreesio](https://www.instagram.com/espreesio)
