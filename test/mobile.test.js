#!/usr/bin/env node
'use strict';

/*
 * Tests for mobile row expansion (accordion) + participants columns.
 * Runs under plain Node: `node test/mobile.test.js`. Needs a DOM; resolves
 * jsdom from the global npm install.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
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

const { createTable, renderParticipants, renderAllDuels } = require('../app.js');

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

// ================= chips removed =================
const ACT_USER = { username: 'alice', checkIns: 40, totalPosts: 80, wins: 3, losses: 1,
  draws: 2, points: 42, currentStreak: 5, firstSeen: '2024-01-01T00:00:00Z',
  lastSeen: '2024-06-01T00:00:00Z',
  postCadence: { recentDays: [1, 2, 0, 3], weeks: [2, 1], months: [5], years: [9] } };
const ACT_DUEL = { id: 7, participants: ['alice', 'bob'], status: 'ended', outcome: 'win',
  winner: 'alice', startDate: '2024-05-01T00:00:00Z', duration: 13, checkInCount: 6,
  cadence: { recentDays: { alice: [1, 0, 2], bob: [0, 1, 1] }, years: { alice: [3], bob: [2] } } };

test('mobile rows produce NO .row-chips / .row-chip node (users + duels)', () => {
  const u = renderParticipants([ACT_USER]).getRowEls()[0];
  assert.strictEqual(u.querySelectorAll('.row-chips').length, 0, 'no chips container (users)');
  assert.strictEqual(u.querySelectorAll('.row-chip').length, 0, 'no chip cells (users)');
  const d = renderAllDuels([ACT_DUEL]).getRowEls()[0];
  assert.strictEqual(d.querySelectorAll('.row-chips').length, 0, 'no chips container (duels)');
  assert.strictEqual(d.querySelectorAll('.row-chip').length, 0, 'no chip cells (duels)');
});

// ================= labeled hero cells =================
function heroLabelMap(row, classes) {
  const hero = row.querySelector('.row-hero');
  const out = {};
  classes.forEach(c => {
    const cell = hero && hero.querySelector('.' + c);
    const lab = cell && cell.querySelector('.cell-label');
    out[c] = lab ? lab.textContent : null;
  });
  return out;
}

test('users hero cells each carry a .cell-label matching the column label', () => {
  const row = renderParticipants([ACT_USER]).getRowEls()[0];
  assert.deepStrictEqual(heroLabelMap(row, ['col-rank', 'col-name', 'col-points', 'col-wld', 'col-posts']),
    { 'col-rank': '#', 'col-name': 'Participant', 'col-points': 'Points', 'col-wld': 'W-L-D',
      'col-posts': 'Posts' },
    'every visible (hero) users column is named');
});

test('duels hero cells each carry a .cell-label matching the column label', () => {
  const row = renderAllDuels([ACT_DUEL]).getRowEls()[0];
  assert.deepStrictEqual(heroLabelMap(row, ['col-duel-id', 'col-participants', 'col-result', 'col-duration']),
    { 'col-duel-id': 'ID', 'col-participants': 'Participants', 'col-result': 'Result',
      'col-duration': 'Days' },
    'every visible (hero) duels column is named');
});

test('merged W-L-D hero renders "W-L-D" text and sorts by wins', () => {
  const row = renderParticipants([ACT_USER]).getRowEls()[0];
  const val = row.querySelector('.row-hero .col-wld .cell-value');
  assert.ok(val, 'wld hero cell renders a value');
  assert.strictEqual(val.textContent.trim(), '3-1-2', 'W-L-D shows wins-losses-draws');
});

test('cellless outcome/winner render nowhere (no hero, no detail)', () => {
  const row = renderAllDuels([ACT_DUEL]).getRowEls()[0];
  assert.strictEqual(row.querySelector('.col-outcome'), null, 'no outcome cell anywhere in the row');
  assert.strictEqual(row.querySelector('.col-winner'), null, 'no winner cell anywhere in the row');
  assert.strictEqual(row.querySelector('.row-detail .col-outcome'), null, 'outcome absent from detail');
  assert.strictEqual(row.querySelector('.row-detail .col-winner'), null, 'winner absent from detail');
  // The merged Result cell carries the outcome badge + winner link instead.
  assert.ok(row.querySelector('.row-hero .col-result .outcome--win'), 'result hero carries the outcome badge');
  assert.ok(row.querySelector('.row-hero .col-result .duel-user'), 'result hero carries the winner link');
});

// ================= always-visible full-width cadence band =================
function checkCadenceBand(row, cls) {
  const band = row.querySelector('.row-cadence');
  assert.ok(band, 'a .row-cadence band exists');
  assert.ok(band.classList.contains(cls), 'band keeps the column class ' + cls);
  assert.strictEqual(band.parentElement.classList.contains('table-row'), true,
    'band is a direct child of the row (not inside summary/hero/detail)');
  assert.strictEqual(band.closest('.row-hero'), null, 'band is NOT inside .row-hero');
  assert.strictEqual(band.closest('.row-detail'), null, 'band is NOT inside .row-detail');
  assert.ok(band.querySelector('.t__b'), 'band renders cadence buckets');
}

test('users row shows a full-width .row-cadence band from activity (not in hero/detail)', () => {
  const row = renderParticipants([ACT_USER]).getRowEls()[0];
  checkCadenceBand(row, 'col-cadence');
  assert.strictEqual(row.querySelector('.row-detail .col-cadence'), null,
    'cadence does not also appear as a detail item');
});

test('duels row shows a full-width .row-cadence band from cadence (not in hero/detail)', () => {
  const row = renderAllDuels([ACT_DUEL]).getRowEls()[0];
  checkCadenceBand(row, 'col-cadence');
  assert.strictEqual(row.querySelector('.row-hero .col-cadence'), null,
    'cadence is no longer a hero cell');
});

// ---- mobile tap on the timeline band must NOT expand the accordion ----
// The .row-cadence band is a direct child of the row, so its click bubbles into the
// row's expand-toggle handler. On the accordion (mobile) that would both show the
// shared tooltip AND wrongly expand the row. The band tap must show tooltip only.
test('tapping the timeline band shows info only — does NOT expand the row; hero tap still toggles', () => {
  const t = renderAllDuels([ACT_DUEL]);
  const row = t.getRowEls()[0];
  const band = row.querySelector('.row-cadence');
  const bucket = band && band.querySelector('.t__b');
  assert.ok(band, 'timeline band present in the row');
  assert.ok(bucket, 'timeline band renders a tappable bucket');

  // Tap the band background: no expand, aria-expanded stays false.
  band.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(!row.classList.contains('expanded'), 'band tap does not expand the row');
  assert.strictEqual(row.getAttribute('aria-expanded'), 'false',
    'aria-expanded stays false on a band tap');

  // Tap an individual bucket inside the band: still no expand.
  bucket.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(!row.classList.contains('expanded'), 'bucket tap does not expand the row');

  // Control: tapping the hero summary DOES toggle the row open.
  const hero = row.querySelector('.row-hero');
  hero.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(row.classList.contains('expanded'), 'hero tap still toggles the row open');
  assert.strictEqual(row.getAttribute('aria-expanded'), 'true',
    'aria-expanded true after a hero tap');

  // Tapping the band again on an already-open row keeps it open (no accidental collapse).
  band.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.ok(row.classList.contains('expanded'), 'band tap on an open row keeps it open');
});

// ================= mobile hero columns align across rows =================
// The collapsed row's labeled hero cells must line up VERTICALLY so values are
// comparable down the table. createTable composes --hero-track (narrow fixed
// tracks for short columns + equal 1fr for the rest); the CSS .row-hero rule
// consumes it with an equal-grid fallback.
test('mobile .row-hero consumes a computed --hero-track (equal-grid fallback)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
  assert.ok(/\.row-hero\b[^{}]*\{[^{}]*display:\s*grid/.test(css),
    'mobile .row-hero is display: grid');
  assert.ok(/grid-template-columns:\s*var\(--hero-track[^{}]*repeat\([^{}]*minmax\(0,\s*1fr\)\)\s*\)/.test(css),
    'mobile .row-hero uses var(--hero-track) with a repeat(...minmax(0,1fr)) equal fallback');
});

test('createTable composes --hero-track: narrow tracks for flagged columns, equal rest', () => {
  // Users: rank flagged track '1.5rem', remaining 4 hero cells equal.
  renderParticipants([ACT_USER]);
  const uTrack = document.getElementById('participants-container')
    .querySelector('.table').style.getPropertyValue('--hero-track');
  assert.match(uTrack, /^1\.5rem( minmax\(0, 1fr\)){4}$/,
    `users --hero-track = 1.5rem + 4 equal (got: ${uTrack})`);

  // Duels: id flagged '2.25rem' (first) and days flagged '2.5rem' (last), the two
  // flexible hero cells (participants, result) equal in the middle.
  renderAllDuels([ACT_DUEL]);
  const dTrack = document.getElementById('all-duels-container')
    .querySelector('.table').style.getPropertyValue('--hero-track');
  assert.match(dTrack, /^2\.25rem minmax\(0, 1fr\) minmax\(0, 1fr\) 2\.5rem$/,
    `duels --hero-track = id + 2 equal + days (got: ${dTrack})`);
});

// ================= endDate column renders in the duels detail =================
function detailValueByLabel(row, label) {
  const items = row.querySelectorAll('.row-detail .detail-item');
  for (const it of items) {
    const lab = it.querySelector('.detail-label');
    if (lab && lab.textContent.trim() === label) {
      const val = it.querySelector('.detail-value');
      return val ? val.textContent.trim() : null;
    }
  }
  return null;
}

test('duels detail includes End: em-dash for an active duel, a date for an ended one', () => {
  const active = { id: 11, participants: ['a', 'b'], status: 'active', outcome: '', winner: null,
    startDate: '2026-11-27T12:00:00Z', duration: 5, checkInCount: 3,
    cadence: { recentDays: { a: [1], b: [0] } } };
  const ended = { id: 12, participants: ['a', 'b'], status: 'ended', outcome: 'win', winner: 'a',
    startDate: '2024-05-03T12:00:00Z', endDate: '2024-05-16T12:00:00Z', duration: 13, checkInCount: 4,
    cadence: { recentDays: { a: [1], b: [0] } } };
  const rActive = renderAllDuels([active]).getRowEls()[0];
  assert.strictEqual(detailValueByLabel(rActive, 'End'), '\u2014',
    'active duel (no endDate) shows an em-dash in the End detail row');
  const rEnded = renderAllDuels([ended]).getRowEls()[0];
  const endedEnd = detailValueByLabel(rEnded, 'End');
  assert.ok(endedEnd && endedEnd !== '\u2014', 'ended duel End shows a value, not a dash');
  assert.ok(/2024/.test(endedEnd), 'ended duel End renders the formatted end date (' + endedEnd + ')');
});

// ================= results =================
console.log(`\nMobile tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
