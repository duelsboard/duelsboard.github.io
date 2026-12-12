#!/usr/bin/env node
'use strict';

/*
 * Tests for mobile row expansion (accordion) + participants columns.
 * Runs under plain Node: `node test/mobile.test.js`. Needs a DOM; resolves
 * jsdom from the global npm install.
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
  console.error('SKIP: jsdom is not installed; mobile DOM tests cannot run.');
  process.exit(0);
}

const dom = new JSDOM('<!DOCTYPE html><body>' +
  '<div id="participants-container"></div>' +
  '<div id="all-duels-container"></div></body>');
global.document = dom.window.document;
global.window = dom.window;

const { createTable, renderParticipants } = require('../app.js');

function makeData(n) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push({ id: i + 1, name: 'user' + (i + 1), score: (i + 1) * 10 });
  }
  return rows;
}

// One hero column, one chip column, one plain column.
const expandColumns = [
  { key: 'name', label: 'Name', cls: 'col-name', hero: true, value: r => r.name,
    render: r => `<a href="#user/${r.name}" class="duel-user">@${r.name}</a>` },
  { key: 'score', label: 'Score', cls: 'col-score', value: r => r.score,
    chip: r => r.score + ' pts' },
  { key: 'id', label: 'ID', cls: 'col-id', value: r => r.id },
];

function mountExpandable(data) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return createTable(el, expandColumns, data, { expandable: true, pageSize: 50 });
}

function clickRow(t, idx) {
  const row = t.getRowEls()[idx];
  // Target a non-link element (the row itself) so the click is treated as expand.
  row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  return row;
}

// ================= structure =================
test('expandable rows produce .row-summary + .row-detail siblings', () => {
  const t = mountExpandable(makeData(3));
  assert.ok(t.table.classList.contains('js-expandable'), 'table marked js-expandable');
  const rows = t.getRowEls();
  assert.strictEqual(rows.length, 3, 'three rows');
  for (const row of rows) {
    const summary = row.querySelector('.row-summary');
    const detail = row.querySelector('.row-detail');
    assert.ok(summary, 'has .row-summary');
    assert.ok(detail, 'has .row-detail');
    assert.strictEqual(detail.parentElement, row, '.row-detail is a direct child of the row');
    assert.ok(summary.querySelector('.row-hero'), 'summary has .row-hero');
    assert.ok(summary.querySelector('.row-chevron'), 'summary has .row-chevron');
    assert.strictEqual(row.getAttribute('aria-expanded'), 'false', 'starts collapsed');
  }
});

test('chevron is the FIRST child of .row-summary, before .row-hero (DOM order)', () => {
  const t = mountExpandable(makeData(2));
  for (const row of t.getRowEls()) {
    const summary = row.querySelector('.row-summary');
    const kids = Array.from(summary.children);
    const ci = kids.findIndex(k => k.classList.contains('row-chevron'));
    const hi = kids.findIndex(k => k.classList.contains('row-hero'));
    assert.ok(ci !== -1, 'chevron present in summary');
    assert.ok(hi !== -1, 'hero present in summary');
    assert.strictEqual(ci, 0, 'chevron is the first child of .row-summary');
    assert.ok(ci < hi, 'chevron precedes .row-hero in DOM order');
    // Glyph (▸ / ▾) is swapped via CSS ::before, so the element itself is empty.
    assert.strictEqual(kids[ci].textContent, '', 'chevron glyph comes from CSS, not text');
  }
});

test('detail lists every column as label + value', () => {
  const t = mountExpandable(makeData(1));
  const detail = t.getRowEls()[0].querySelector('.row-detail');
  const items = detail.querySelectorAll('.detail-item');
  assert.strictEqual(items.length, 3, 'one detail item per column');
  assert.ok(detail.querySelector('.detail-label'), 'has labels');
  assert.ok(detail.querySelector('.detail-value'), 'has values');
});

// ================= expand toggle =================
test('clicking a row toggles .expanded and aria-expanded', () => {
  const t = mountExpandable(makeData(3));
  const row = clickRow(t, 0);
  assert.ok(row.classList.contains('expanded'), 'row gains .expanded on click');
  assert.strictEqual(row.getAttribute('aria-expanded'), 'true', 'aria-expanded true');
  // click again collapses
  row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(!row.classList.contains('expanded'), 'second click removes .expanded');
  assert.strictEqual(row.getAttribute('aria-expanded'), 'false', 'aria-expanded false again');
});

test('only one row expanded per table at a time', () => {
  const t = mountExpandable(makeData(3));
  clickRow(t, 0);
  clickRow(t, 1);
  const expanded = t.getRowEls().filter(r => r.classList.contains('expanded'));
  assert.strictEqual(expanded.length, 1, 'exactly one expanded');
  assert.ok(t.getRowEls()[1].classList.contains('expanded'), 'the newly clicked row');
  assert.ok(!t.getRowEls()[0].classList.contains('expanded'), 'previous row collapsed');
});

// ================= inner links do NOT expand =================
test('clicking an inner link does NOT toggle expand', () => {
  const t = mountExpandable(makeData(2));
  const link = t.getRowEls()[0].querySelector('.row-hero a');
  assert.ok(link, 'hero renders a link');
  link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(!t.getRowEls()[0].classList.contains('expanded'),
    'row stays collapsed when a link is tapped');
});

// ================= participants: clickable @username =================
test('renderParticipants renders @username as a hash link', () => {
  const users = [
    { username: 'blue-sky-900', checkIns: 458, totalPosts: 484, wins: 2, losses: 1, draws: 0,
      points: 231, currentStreak: 12, firstSeen: '2024-07-18T16:08:09-0400', lastSeen: '2026-11-24T17:28:00-0500' },
  ];
  const t = renderParticipants(users);
  assert.ok(t, 'returns a controller');
  const nameCell = t.getRowEls()[0].querySelector('.col-name');
  const a = nameCell.querySelector('a');
  assert.ok(a, 'username is an <a>');
  assert.strictEqual(a.getAttribute('href'), '#user/blue-sky-900', 'href points to #user/<name>');
  assert.strictEqual(a.textContent, '@blue-sky-900', 'label shows @username');
  assert.ok(a.classList.contains('duel-card__user'), 'matches active-duel @username style');
});

test('participants default-sorts by currentStreak desc', () => {
  const users = [
    { username: 'a', currentStreak: 3, checkIns: 100, totalPosts: 100, wins: 0, losses: 0, draws: 0, points: 5 },
    { username: 'b', currentStreak: 30, checkIns: 1, totalPosts: 1, wins: 0, losses: 0, draws: 0, points: 0 },
    { username: 'c', currentStreak: 0, checkIns: 999, totalPosts: 999, wins: 0, losses: 0, draws: 0, points: 0 },
  ];
  const t = renderParticipants(users);
  const order = t.getView().pageItems.map(r => r.username);
  assert.deepStrictEqual(order, ['b', 'a', 'c'], 'streak is the hero sort metric');
});

// ================= results =================
console.log(`\nMobile tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
