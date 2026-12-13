#!/usr/bin/env node
'use strict';

/*
 * Tests for the Part B polish items:
 *  1. User-modal past-duels table is expandable (mobile row summaries).
 *  2. All-duels + past-duels column order leads with Outcome, Winner, Days.
 *  3. Modal CSS uses 100dvh / min(85dvh, …) viewport sizing.
 * Runs under plain Node: `node test/polish-modal.test.js`. Needs jsdom for the
 * DOM assertions; they skip (not fail) if it is absent.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

function loadJsdom() {
  try { return require('jsdom'); } catch (e) { /* fall through */ }
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(path.join(root, 'jsdom'));
  } catch (e) { return null; }
}
const { JSDOM } = loadJsdom() || {};

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

let dom = null;
if (JSDOM) {
  dom = new JSDOM('<!DOCTYPE html><body><div id="all-duels-container"></div></body>');
  global.document = dom.window.document;
  global.window = dom.window;
}

const app = require('../app.js');
const modals = require('../modals.js');

const FIXTURE_DUELS = [
  { id: 1, participants: ['Alice', 'Bob'], status: 'ended', outcome: 'win', winner: 'Alice',
    startDate: '2024-05-03T07:53:35-0400', duration: 13, checkInCount: 4, restarts: 0,
    sparkline: { weeks: [1, 0], recentDays: [0, 1, 0, 0, 0, 0, 0] } },
  { id: 2, participants: ['Alice', 'Carol'], status: 'ended', outcome: 'draw', winner: null,
    startDate: '2024-06-06T12:15:22-0400', duration: 31, checkInCount: 10, restarts: 0,
    sparkline: null },
];
const USER = { username: 'Alice', checkIns: 12, totalPosts: 30,
  firstSeen: '2024-07-18T16:08:09-0400', lastSeen: '2026-11-24T17:28:00-0500',
  wins: 2, losses: 1, draws: 1, points: 8, currentStreak: 0, longestDuelDuration: 31, activeDuelId: null };

function headLabels(header) {
  return Array.from(header.querySelectorAll('.table-head-cell')).map(c => {
    const ind = c.querySelector('.sort-indicator');
    // The sort indicator (▲/▼) is appended to the label cell; exclude it.
    return (ind ? c.textContent.replace(ind.textContent, '') : c.textContent).trim();
  });
}

// ================= 1. expandable past-duels table =================
test('user-modal past-duels table is expandable (.row-summary present)', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const el = modals.buildUserModal(USER, FIXTURE_DUELS);
  const table = el.querySelector('.past-duels .table');
  assert.ok(table, 'past-duels table rendered');
  assert.ok(table.classList.contains('js-expandable'), 'table marked js-expandable');
  const summaries = el.querySelectorAll('.past-duels .row-summary');
  assert.ok(summaries.length >= 1, '.row-summary elements exist in the modal table');
  assert.strictEqual(summaries.length, FIXTURE_DUELS.length, 'one summary per row');
  // each summary has a chevron + hero for the accordion
  const first = summaries[0];
  assert.ok(first.querySelector('.row-chevron'), 'summary has a chevron');
  assert.ok(first.querySelector('.row-hero'), 'summary has a hero');
});

// ================= 2. column order (shared builder) =================
// Visible header order: the merged Result column replaces the old separate
// Outcome + Winner header cells. outcome/winner are cellless — no header cell —
// but remain sort options (checked separately below). The Timeline (tempo) band
// stays a (CSS-hidden) header cell, so it still appears in the DOM header list.
const DUELS_ORDER = ['ID', 'Participants', 'Result', 'Days',
  'Status', 'Start', 'End', 'Checks', 'Timeline'];

test('all-duels table headers lead with ID, Participants, Result (shared order)', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  app.renderAllDuels(FIXTURE_DUELS);
  const header = document.querySelector('#all-duels-container .table-header');
  assert.ok(header, 'all-duels header rendered');
  const labels = headLabels(header);
  assert.deepStrictEqual(labels.slice(0, 3), ['ID', 'Participants', 'Result'],
    'first three columns are ID, Participants, Result (got ' + labels.join(', ') + ')');
  // full expected order for the all-duels table
  assert.deepStrictEqual(labels, DUELS_ORDER,
    'complete column order matches the shared duels spec');
  // outcome/winner no longer render as header cells...
  assert.ok(!labels.includes('Outcome'), 'Outcome is no longer a visible header cell');
  assert.ok(!labels.includes('Winner'), 'Winner is no longer a visible header cell');
  // ...but they remain sort options in the dropdown.
  const options = Array.from(document.querySelectorAll('#all-duels-container .table-sort-select option'))
    .map(o => o.textContent);
  assert.ok(options.includes('Outcome'), 'Outcome still a sort option');
  assert.ok(options.includes('Winner'), 'Winner still a sort option');
});

test('user-modal past-duels headers equal the shared duels order (incl. Participants)', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const el = modals.buildUserModal(USER, FIXTURE_DUELS);
  const header = el.querySelector('.past-duels .table-header');
  assert.ok(header, 'past-duels header rendered');
  const labels = headLabels(header);
  assert.deepStrictEqual(labels, DUELS_ORDER,
    'past-duels reuse the identical shared column set (got ' + labels.join(', ') + ')');
  assert.ok(labels.includes('Participants'), 'participants column kept in the modal too');
  assert.ok(labels.includes('ID'), 'ID column kept (routing links depend on it)');
});

// ================= 3. modal viewport CSS =================
test('modal CSS uses dynamic viewport height (100dvh / min(85dvh, …))', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
  assert.ok(/100dvh/.test(css), 'style.css references 100dvh');
  assert.ok(/max-height:\s*min\(\s*85dvh\s*,\s*720px\s*\)/.test(css),
    'base modal constrained to min(85dvh, 720px)');
  assert.ok(/@media\s*\(max-width:\s*480px\)[^{]*\{[^}]*padding:\s*0\.25rem/.test(css),
    'small-screen media query reduces overlay padding to 0.25rem');
  // The legacy full 100vh modal sizing is gone.
  assert.ok(!/height:\s*100vh\b/.test(css), 'no fixed 100vh modal height remains');
});

// ===== Summary =====
console.log(`\nPolish-modal tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
