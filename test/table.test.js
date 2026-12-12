#!/usr/bin/env node
'use strict';

/*
 * Tests for the reusable createTable() helper extracted in ticket 04.
 * Runs under plain Node (no test runner): `node test/table.test.js`.
 * Needs a DOM; resolves jsdom from the global npm install.
 */

const { execSync } = require('child_process');
const assert = require('assert');

function loadJsdom() {
  try { return require('jsdom'); } catch (e) { /* fall through */ }
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(require('path').join(root, 'jsdom'));
  } catch (e) {
    return null;
  }
}

const { JSDOM } = loadJsdom() || {};

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (e) {
    failed++;
    console.error(`  \u2717 ${name}`);
    console.error(`    ${e.message}`);
  }
}

if (!JSDOM) {
  console.error('SKIP: jsdom is not installed; table DOM tests cannot run.');
  process.exit(0);
}

// Provide a DOM for the browser-oriented app.js module.
const dom = new JSDOM('<!DOCTYPE html><body>' +
  '<div id="participants-container"></div>' +
  '<div id="all-duels-container"></div></body>');
global.document = dom.window.document;
global.window = dom.window;

const { createTable, renderAllDuels } = require('../app.js');

// ---- synthetic data ----
function makeData(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({
      id: i + 1,
      name: 'user' + (i + 1),
      score: (i + 1) * 10,
      city: (i % 2 === 0) ? 'alpha' : 'beta',
    });
  }
  return rows;
}

const baseColumns = [
  { key: 'id', label: 'ID', cls: 'col-id', value: r => r.id, render: r => '#' + r.id },
  { key: 'name', label: 'Name', cls: 'col-name', value: r => r.name },
  { key: 'score', label: 'Score', cls: 'col-score', value: r => r.score },
  { key: 'city', label: 'City', cls: 'col-city', value: r => r.city },
];

function mount(data, opts) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return createTable(el, baseColumns, data, opts || {});
}

function ids(t) { return t.getView().pageItems.map(r => r.id); }

// ================= DOM structure =================
test('createTable renders controls, header cells, rows and pagination', () => {
  const t = mount(makeData(25), { pageSize: 10 });
  assert.ok(t.controls.querySelector('.table-search'), 'has search input');
  assert.ok(t.controls.querySelector('.table-sort-select'), 'has sort select');
  const heads = t.table.querySelectorAll('.table-header .table-head-cell');
  assert.strictEqual(heads.length, 4, 'one header cell per column');
  assert.strictEqual(t.getRowEls().length, 10, 'page size = 10 rows on first page');
  assert.ok(t.pagination.querySelector('.page-info'), 'has page info');
});

test('default page size is 10 (with 10 as first/selected selector option)', () => {
  const t = mount(makeData(25));                       // no pageSize passed
  assert.strictEqual(t.state.pageSize, 10, 'state defaults to 10');
  assert.strictEqual(t.getRowEls().length, 10, 'first page shows 10 rows');
  const sel = t.pagination.querySelector('.page-size-select');
  const values = Array.from(sel.options).map(o => o.value);
  assert.deepStrictEqual(values, ['10', '25', '50', 'all'], 'options lead with 10');
  const selected = Array.from(sel.options).find(o => o.selected);
  assert.ok(selected && selected.value === '10', '10 is the default selected option');
});

// ================= Default sort =================
test('default sort orders descending and rank matches position', () => {
  const t = mount(makeData(25), { pageSize: 10, defaultSort: { key: 'score', dir: 'desc' } });
  assert.deepStrictEqual(ids(t), [25, 24, 23, 22, 21, 20, 19, 18, 17, 16],
    'highest scores first');
  const firstRow = t.getRowEls()[0];
  assert.strictEqual(firstRow.querySelector('.col-id').textContent, '#25');
});

// ================= Search =================
test('search filters rows and reports match count chip', () => {
  const t = mount(makeData(25), { pageSize: 10, searchable: ['name', 'city'] });
  t.setSearch('beta');
  const v = t.getView();
  assert.strictEqual(v.matchCount, 12, 'even ids are beta: 12 of 25');
  assert.ok(v.pageItems.every(r => r.city === 'beta'), 'all results are beta');
  const chip = t.controls.querySelector('.table-count-chip');
  assert.strictEqual(chip.hidden, false, 'chip visible while searching');
  assert.strictEqual(chip.textContent, '12 of 25 results', 'chip shows N of M results');
});

test('search is case-insensitive substring on any searchable field', () => {
  const t = mount(makeData(25), { pageSize: 50, searchable: ['name'] });
  t.setSearch('USER10');
  assert.deepStrictEqual(ids(t), [10], 'matches user10 only');
});

test('empty search restores all rows and hides chip', () => {
  const t = mount(makeData(25), { pageSize: 50, searchable: ['name'] });
  t.setSearch('user1');
  t.setSearch('');
  assert.strictEqual(t.getView().matchCount, 25, 'all rows back');
  assert.strictEqual(t.controls.querySelector('.table-count-chip').hidden, true, 'chip hidden');
});

// ================= Sorting =================
test('clicking a header toggles direction desc -> asc -> desc', () => {
  const t = mount(makeData(25), { pageSize: 50, defaultSort: { key: 'score', dir: 'desc' } });
  assert.strictEqual(t.getView().pageItems[0].score, 250, 'starts desc');
  t.toggleSort('score'); // -> asc
  assert.strictEqual(t.state.sortDir, 'asc');
  assert.strictEqual(t.getView().pageItems[0].score, 10, 'asc puts lowest first');
  t.toggleSort('score'); // -> desc
  assert.strictEqual(t.getView().pageItems[0].score, 250, 'back to desc');
});

test('switching sort column resets direction to desc', () => {
  const t = mount(makeData(25), { pageSize: 50, defaultSort: { key: 'score', dir: 'asc' } });
  assert.strictEqual(t.state.sortDir, 'asc');
  t.toggleSort('id');
  assert.strictEqual(t.state.sortDir, 'desc', 'new column starts desc');
  assert.strictEqual(t.getView().pageItems[0].id, 25);
});

test('setSort via the dropdown selects the named column', () => {
  const t = mount(makeData(25), { pageSize: 50 });
  t.setSort('name', 'asc');
  assert.strictEqual(t.getView().pageItems[0].name, 'user1');
});

test('sort direction indicator reflects active column', () => {
  const t = mount(makeData(5), { pageSize: 50, defaultSort: { key: 'score', dir: 'desc' } });
  const sorted = t.table.querySelector('.table-head-cell.is-sorted');
  assert.ok(sorted, 'active header marked is-sorted');
  assert.ok(/\u25BC/.test(sorted.textContent), 'shows down arrow when desc');
});

// ================= Pagination =================
test('pagination slices correct items per page', () => {
  const t = mount(makeData(25), { pageSize: 10, defaultSort: { key: 'score', dir: 'asc' } });
  assert.strictEqual(t.getView().totalPages, 3, 'ceil(25/10)=3');
  assert.deepStrictEqual(ids(t), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'page 1 slice');
  t.setPage(2);
  assert.deepStrictEqual(ids(t), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20], 'page 2 slice');
  t.setPage(3);
  assert.deepStrictEqual(ids(t), [21, 22, 23, 24, 25], 'page 3 has the remainder');
  assert.ok(t.pagination.querySelector('.page-info').textContent.indexOf('Page 3 of 3') !== -1,
    'page info shows current page');
});

test('page controls disable at boundaries', () => {
  const t = mount(makeData(25), { pageSize: 10 });
  const btns = t.pagination.querySelectorAll('.page-btn');
  // first, prev, next, last in order
  assert.strictEqual(btns[0].disabled, true, 'first disabled on page 1');
  assert.strictEqual(btns[3].disabled, false, 'last enabled on page 1');
  t.setPage(t.getView().totalPages);
  const btns2 = t.pagination.querySelectorAll('.page-btn');
  assert.strictEqual(btns2[0].disabled, false, 'first enabled on last page');
  assert.strictEqual(btns2[3].disabled, true, 'last disabled on last page');
});

test('setPageSize changes slice and resets to page 1', () => {
  const t = mount(makeData(25), { pageSize: 10, defaultSort: { key: 'score', dir: 'asc' } });
  t.setPage(2);
  t.setPageSize(50);
  assert.strictEqual(t.state.page, 1, 'page reset');
  assert.strictEqual(t.getView().pageItems.length, 25, 'all rows fit on one page');
});

test('searching resets to page 1', () => {
  const t = mount(makeData(25), { pageSize: 10, searchable: ['name'] });
  t.setPage(3);
  assert.strictEqual(t.state.page, 3);
  t.setSearch('user');
  assert.strictEqual(t.state.page, 1, 'page reset on search');
});

// ================= renderAllDuels integration =================
test('renderAllDuels wires into #all-duels-container and renders badge/outcome', () => {
  const fixtures = [
    { id: 1, participants: ['Alice', 'Bob'], status: 'ended', outcome: 'win',
      winner: 'Alice', startDate: '2024-05-03T07:53:35-0400', duration: 13, checkInCount: 4,
      sparkline: { weeks: [1, 0], recentDays: [0, 1, 0, 0, 0, 0, 0] } },
    { id: 2, participants: ['Carol', 'Dave'], status: 'active', outcome: '', winner: null,
      startDate: '2024-06-06T12:15:22-0400', duration: 31, checkInCount: 10, sparkline: null },
  ];
  const t = renderAllDuels(fixtures);
  assert.ok(t, 'returns a controller');
  const container = document.getElementById('all-duels-container');
  assert.ok(container.querySelector('.table--duels'), 'renders duels table variant');
  // newest first by startDate desc -> duel 2 then 1
  const rows = t.getRowEls();
  assert.strictEqual(rows.length, 2, 'both duels on page 1');
  assert.ok(rows[0].querySelector('.status-badge--active'), 'active badge rendered');
  assert.ok(rows[1].querySelector('.status-badge--ended'), 'ended badge rendered');
  assert.ok(rows[1].querySelector('.outcome--win'), 'win outcome colored');
  assert.ok(rows[0].querySelector('.dash'), 'blank outcome shows dash');
  assert.ok(container.querySelector('.duel-user'), 'participant rendered as link');
});

// ================= cellless columns (sort/search only) =================
test('cellless outcome/winner render no header/row cell but stay as sort options', () => {
  const fixtures = [
    { id: 1, participants: ['Alice', 'Bob'], status: 'ended', outcome: 'win', winner: 'Alice',
      startDate: '2024-05-03T07:53:35-0400', duration: 13, checkInCount: 4,
      sparkline: { weeks: [1, 0], recentDays: [0, 1] } },
  ];
  const t = renderAllDuels(fixtures);
  const container = document.getElementById('all-duels-container');
  // No header cell and no row cell anywhere for the cellless columns...
  assert.strictEqual(container.querySelectorAll('.col-outcome').length, 0,
    'zero .col-outcome cells in the whole duels DOM (header + rows)');
  assert.strictEqual(container.querySelectorAll('.col-winner').length, 0,
    'zero .col-winner cells in the whole duels DOM');
  // ...but the merged Result header cell IS present.
  assert.ok(container.querySelector('.table-header .col-result'), 'Result header cell present');
  // ...and outcome/winner remain selectable sort options in the dropdown.
  const options = Array.from(container.querySelectorAll('.table-sort-select option'))
    .map(o => o.textContent);
  assert.ok(options.includes('Outcome'), 'Outcome still a sort option');
  assert.ok(options.includes('Winner'), 'Winner still a sort option');
  // Selecting a cellless sort key still sorts (they are real sort sources).
  t.setSort('winner', 'asc');
  assert.strictEqual(t.state.sortKey, 'winner', 'cellless winner is a sortable key');
});
// Row-builder appends hero cells before aux cells, but on desktop display:contents
// flattens them into the grid; without an explicit `order` the flattened order
// diverges from the header/columns-array order (the column-reorder bug).
test('expandable rows pin each cell order to its column-array index', () => {
  const cols = [
    { key: 'outcome', label: 'Outcome', cls: 'c0', value: r => r.id },               // aux, idx 0
    { key: 'winner',  label: 'Winner',  cls: 'c1', value: r => r.id },               // aux, idx 1
    { key: 'name',    label: 'Name',    cls: 'c2', value: r => r.name, hero: true },  // hero, idx 2
    { key: 'days',    label: 'Days',    cls: 'c3', value: r => r.score },            // aux, idx 3
  ];
  const el = document.createElement('div');
  document.body.appendChild(el);
  const t = createTable(el, cols, makeData(2), { expandable: true });
  const row = t.getRowEls()[0];
  assert.strictEqual(row.querySelector('.c0').style.order, '0', 'first aux pinned to 0');
  assert.strictEqual(row.querySelector('.c1').style.order, '1', 'second aux pinned to 1');
  assert.strictEqual(row.querySelector('.c2').style.order, '2', 'hero pinned to its array index 2, not DOM-first');
  assert.strictEqual(row.querySelector('.c3').style.order, '3', 'last aux pinned to 3');
});

// ================= results =================
console.log(`\nTable tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
