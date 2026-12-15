#!/usr/bin/env node
'use strict';

/*
 * Tests for ticket 05: hash routing + user/duel modal rendering.
 * Runs under plain Node (no test runner): `node test/routing.test.js`.
 * DOM-dependent tests need jsdom; they are skipped (not failed) if absent.
 */

const { execSync } = require('child_process');
const assert = require('assert');

function loadJsdom() {
  try { return require('jsdom'); } catch (e) { /* fall through */ }
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(require('path').join(root, 'jsdom'));
  } catch (e) { return null; }
}
const { JSDOM } = loadJsdom() || {};

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

// Provide a DOM before requiring app/modals (both touch globals at load).
let dom = null;
if (JSDOM) {
  dom = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://x.test/board/index.html' });
  global.document = dom.window.document;
  global.window = dom.window;
}

const modals = require('../modals.js');

// ================= hash parsing (pure) =================
test('parseHash #user/test -> {type:user,value:test}', () => {
  assert.deepStrictEqual(modals.parseHash('#user/test'), { type: 'user', value: 'test' });
});
test('parseHash #duel/42 -> {type:duel,value:42} (number)', () => {
  assert.deepStrictEqual(modals.parseHash('#duel/42'), { type: 'duel', value: 42 });
});
test('parseHash #faq -> {type:faq,value:null}', () => {
  assert.deepStrictEqual(modals.parseHash('#faq'), { type: 'faq', value: null });
});
test('parseHash percent-encoded username is decoded', () => {
  assert.deepStrictEqual(modals.parseHash('#user/jo%20hn'), { type: 'user', value: 'jo hn' });
});
test('parseHash of empty / unknown / bare-hash -> null', () => {
  assert.strictEqual(modals.parseHash(''), null);
  assert.strictEqual(modals.parseHash('#'), null);
  assert.strictEqual(modals.parseHash('#nope/x'), null);
  assert.strictEqual(modals.parseHash('#duel/abc'), null);
});

// ================= close clears hash (pure helper) =================
test('clearHash removes the hash via replaceState (no back trap)', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const loc = dom.window.location;
  const hist = dom.window.history;
  hist.replaceState(null, '', '/board/index.html#user/alice');
  assert.strictEqual(loc.hash, '#user/alice', 'hash present before');
  modals.clearHash(loc, hist);
  assert.strictEqual(loc.hash, '', 'hash cleared after');
  assert.strictEqual(loc.pathname + loc.search, '/board/index.html', 'path preserved');
});

// ================= modal rendering =================
const USER = {
  username: 'alice', checkIns: 12, totalPosts: 30,
  firstSeen: '2024-07-18T16:08:09-0400', lastSeen: '2026-11-24T17:28:00-0500',
  wins: 2, losses: 1, draws: 1, points: 8,
  currentStreak: 15, longestDuelDuration: 72, activeDuelId: 7,
};
const DUELS = [
  { id: 7, participants: ['alice', 'bob'], status: 'active', outcome: '', winner: null,
    startDate: '2026-11-27T00:00:00Z', duration: 15, checkInCount: 6,
    checkInsByUser: { alice: 4, bob: 2 }, restarts: 0,
    lastCheckIn: '2026-12-10T00:00:00Z', cadence: {
      weeks: { alice: [1, 1], bob: [0, 1] },
      recentDays: { alice: [1, 0, 1, 0, 1, 0, 1], bob: [0, 0, 1, 0, 0, 0, 1] } } },
  { id: 3, participants: ['alice', 'carol'], status: 'ended', outcome: 'win', winner: 'alice',
    startDate: '2024-05-03T07:53:35-0400', endDate: '2024-05-16T17:32:12-0400', duration: 13,
    checkInCount: 4, checkInsByUser: { alice: 3, carol: 1 }, restarts: 0, lastCheckIn: '2024-05-11T06:05:43-0400',
    cadence: {
      weeks: { alice: [1, 0], carol: [0, 1] },
      recentDays: { alice: [1, 0, 0, 0, 0, 0, 0], carol: [1, 0, 0, 0, 0, 0, 0] } } },
  { id: 99, participants: ['dave', 'erin'], status: 'ended', outcome: 'draw', winner: null,
    startDate: '2025-01-01T00:00:00Z', duration: 5, checkInCount: 2, cadence: null }, // not alice's
];
const DUEL = DUELS[1]; // ended, alice won

function q(el, sel) { return el.querySelector(sel); }

test('user modal: title, stats grid, W-L-D, streak badge', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const el = modals.buildUserModal(USER, DUELS);
  assert.ok(q(el, '.modal--user'), 'has user modal class');
  assert.ok(/@alice/.test(q(el, '.modal-title').textContent), 'title shows @username');
  assert.ok(q(el, '.stat-grid'), 'has stat grid');
  const txt = el.querySelector('.modal-body').textContent;
  assert.ok(/Record2-1-1/.test(txt), 'record W-L-D rendered');
  assert.ok(/Points8/.test(txt), 'points rendered');
  assert.ok(q(el, '.badge--success'), 'active streak badge is success tone');
});

test('user modal: active duel card shown when activeDuelId set', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const el = modals.buildUserModal(USER, DUELS);
  assert.ok(q(el, '.duel-card'), 'active duel compact card rendered');
  assert.ok(q(el, '.duel-card .duel-card__day-num').textContent === '15', 'day counter shown');
});

test('user modal: past-duels table filters to this user only', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const el = modals.buildUserModal(USER, DUELS);
  const rows = el.querySelectorAll('.past-duels .table-row');
  assert.strictEqual(rows.length, 2, 'only alice duels (7 and 3), not 99');
  assert.ok(q(el, '.past-duels .duel-link'), 'duel id renders as #Nduel link');
  const ids = Array.from(el.querySelectorAll('.past-duels .col-duel-id a'))
    .map(a => a.getAttribute('href'));
  assert.ok(ids.includes('#duel/7') && ids.includes('#duel/3'), 'links point at own duels');
});

test('duel modal: status + outcome badges, participants as links', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const el = modals.buildDuelModal(DUEL);
  assert.ok(q(el, '.modal--duel'), 'has duel modal class');
  assert.ok(/#3/.test(q(el, '.modal-title').textContent), 'title shows #id');
  assert.ok(q(el, '.status-badge--ended'), 'ended status badge');
  assert.ok(q(el, '.outcome--win'), 'win outcome badge');
  const links = Array.from(el.querySelectorAll('.duel-participants .duel-user'))
    .map(a => a.getAttribute('href'));
  assert.ok(links.includes('#user/alice') && links.includes('#user/carol'),
    'both participants are #user links');
});

test('duel modal: winner highlighted, rich cadence strip, meta rendered', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const el = modals.buildDuelModal(DUEL);
  assert.ok(q(el, '.duel-participant--winner'), 'winning participant highlighted');
  assert.ok(q(el, '.cadence-modal'), 'rich cadence strip container rendered');
  assert.strictEqual(el.querySelectorAll('.cadence-modal .t__row').length, 2,
    'one rich row per duelist');
  assert.ok(q(el, '.cadence-modal .t__legend'), 'legend rendered in the duel modal');
  assert.ok(q(el, '.cadence-modal .t--y') || q(el, '.cadence-modal .t--w') || q(el, '.cadence-modal .t--d'),
    'cadence buckets rendered');
  const txt = el.querySelector('.stat-grid').textContent;
  assert.ok(/Duration13/.test(txt), 'duration rendered');
  assert.ok(/Rules/.test(txt) && /No PMO/.test(txt), 'rules shown');
});

test('duel modal: ongoing shows "ongoing" and no end reason box when absent', () => {
  if (!dom) { console.log('    (skipped: no DOM)'); return; }
  const live = { id: 7, participants: ['x', 'y'], status: 'active', outcome: '', winner: null,
    startDate: '2026-11-27T00:00:00Z', duration: 15, checkInCount: 6,
    checkInsByUser: { x: 4, y: 2 }, restarts: 1, cadence: null };
  const el = modals.buildDuelModal(live);
  assert.ok(/ongoing/.test(el.querySelector('.stat-grid').textContent), 'ended cell says ongoing');
  assert.ok(!q(el, '.end-quote'), 'no end-reason box without endReason');
});

// ================= results =================
console.log(`\nRouting tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
