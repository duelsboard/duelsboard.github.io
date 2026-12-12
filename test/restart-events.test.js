#!/usr/bin/env node
'use strict';

/*
 * Tests for duel lifecycle events: startEvent / endEvent / restartEvents with
 * human-readable reason strings, plus rendering the duel modal timeline.
 * Runs under plain Node: `node test/restart-events.test.js`. DOM tests need
 * jsdom; they skip (not fail) if it is absent.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { computeDuels } = require('../scripts/duels');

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

// ===== Synthetic post helpers (same shape as duels.test.js) =====
const DAY = 86400;
const BASE_EPOCH = 1700000000;

function makePost(number, author, body, offsetDays, opts = {}) {
  const epoch = BASE_EPOCH + offsetDays * DAY;
  const ts = new Date(epoch * 1000).toISOString();
  const mentions = (opts.mentions || []).map(name => ({ name, userId: 1 }));
  return { id: number, number: number + 10, author, userId: 1, timestamp: ts, epoch, body, mentions, quotes: [] };
}
function makeStartPost(number, author, opponent, offsetDays) {
  return makePost(number, 'ZenMode', `@${author} vs @${opponent} match commissioned`, offsetDays, {
    mentions: [author, opponent],
  });
}

// ===== DOM (for the modal render test) =====
let dom = null;
if (JSDOM) {
  dom = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://x.test/board/index.html' });
  global.document = dom.window.document;
  global.window = dom.window;
}
const modals = require('../modals.js');

// ================= restart events =================
test('one grace restart → exactly one restartEvent with restartNumber 1', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'I relapsed but it is only been 2 days, within the grace period', 2),
    makePost(3, 'Alice', 'Check in. Day 1', 4),
    makePost(4, 'Bob', 'Check in. Day 1', 4.5),
    makePost(5, 'Alice', 'Check in. Day 2', 6),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.restarts, 1);
  assert.strictEqual(duel.restartEvents.length, 1, 'exactly one restart event');
  const r = duel.restartEvents[0];
  assert.strictEqual(r.kind, 'restart');
  assert.strictEqual(r.restartNumber, 1, 'restartNumber is 1');
  assert.ok(/Restart 1 of 2/.test(r.reason), 'reason says "Restart 1 of 2": ' + r.reason);
  assert.ok(/@Alice confessed within grace period/.test(r.reason), 'reason names confessor');
  assert.ok(r.post && r.post.postId === 2, 'restart event references the confession post');
});

test('grace-loss (3rd confession) → restartNumbers 1 AND 2 + "all 2 grace restarts" end', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'I relapsed but it is only been 1 day, within the grace period', 1),
    makePost(3, 'Alice', 'I relapsed again but only 1 day since restart, grace period', 3),
    makePost(4, 'Alice', 'I relapsed, sorry. Only 1 day since last restart', 5),
    makePost(5, 'Bob', 'Check in', 5.5),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.restarts, 2);
  const nums = duel.restartEvents.map(e => e.restartNumber);
  assert.deepStrictEqual(nums, [1, 2], 'restartEvents carry numbers 1 and 2');
  assert.strictEqual(duel.outcome, 'win');
  assert.strictEqual(duel.winner, 'Bob');
  assert.ok(/all 2 grace restarts/.test(duel.endEvent.reason),
    'endEvent.reason mentions "all 2 grace restarts": ' + duel.endEvent.reason);
  assert.ok(/@Alice/.test(duel.endEvent.reason), 'end reason names the confessor');
});

// ================= end-reason text per path =================
test('concession → endEvent.reason "Concession by @USER"', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in. Day 1', 1),
    makePost(3, 'Bob', 'Check in. Day 1', 1.5),
    makePost(4, 'Bob', 'You win, I relapsed. Sorry for the weak duel.', 5),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.outcome, 'win');
  assert.strictEqual(duel.endEvent.reason, 'Concession by @Bob');
  assert.strictEqual(duel.endEvent.kind, 'end');
});

test('draw phrase → endEvent.reason "Called a draw"', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'We both relapsed. Shall we call it a draw?', 2),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.outcome, 'draw');
  assert.strictEqual(duel.endEvent.reason, 'Called a draw');
});

test('one-sided silence → "@LOSER silent for 7+ days — win by silence for @WINNER"', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    makePost(4, 'Alice', 'Check in', 3),
    makePost(5, 'Alice', 'Check in', 5),
    makePost(6, 'Alice', 'Check in', 7),
    makePost(7, 'Alice', 'Check in', 9),
    makePost(8, 'Alice', 'Check in', 10),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.detectionMethod, 'one-sided-silence');
  assert.strictEqual(duel.endEvent.reason,
    '@Bob silent for 7+ days \u2014 win by silence for @Alice');
});

test('both silent → "Both silent for 14+ days — duel ruled no contest for both"', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    makePost(4, 'Charlie', 'hello everyone', 16),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.outcome, 'both-loss');
  assert.strictEqual(duel.endEvent.reason,
    'Both silent for 14+ days \u2014 duel ruled no contest for both');
});

test('auto-cancel → "Superseded by a new duel for @USER"', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    makeStartPost(4, 'Alice', 'Charlie', 3),
    makePost(5, 'Alice', 'Check in', 4),
    makePost(6, 'Charlie', 'Check in', 4.5),
  ];
  const duels = computeDuels(posts);
  const old = duels.find(d => d.participants.includes('Bob'));
  assert.strictEqual(old.outcome, 'no-contest');
  assert.strictEqual(old.endEvent.reason, 'Superseded by a new duel for @Alice');
});

// ================= regenerated views.json =================
test('every duel in regenerated views.json has a non-empty startEvent.reason', () => {
  const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8'));
  assert.ok(Array.isArray(views.duels) && views.duels.length > 0, 'views.json has duels');
  for (const d of views.duels) {
    assert.ok(d.startEvent && typeof d.startEvent.reason === 'string' && d.startEvent.reason.length > 0,
      `duel #${d.id} startEvent.reason populated`);
    assert.strictEqual(d.startEvent.kind, 'start', `duel #${d.id} startEvent.kind is start`);
    assert.ok(Array.isArray(d.restartEvents), `duel #${d.id} has restartEvents array`);
  }
});

// ================= modal timeline rendering =================
test('duel modal renders timeline badges + every event reason', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8'));
  // Pick a real duel that actually has a restart so we exercise all three kinds.
  const duel = views.duels.find(d => (d.restartEvents || []).length > 0) || views.duels[0];
  const el = modals.buildDuelModal(duel);
  const text = el.querySelector('.modal-body').textContent;

  // Section heading present.
  const heads = Array.from(el.querySelectorAll('.modal-section h3')).map(h => h.textContent);
  assert.ok(heads.includes('Duel timeline'), 'renders a "Duel timeline" section');

  // Badges for each kind.
  const badges = Array.from(el.querySelectorAll('.event-badge')).map(b => b.textContent);
  assert.ok(badges.includes('Start'), 'Start badge rendered');
  if ((duel.restartEvents || []).length > 0) {
    assert.ok(badges.some(b => /Restart #\d/.test(b)), 'Restart #N badge rendered');
  }
  if (duel.endEvent) assert.ok(badges.includes('End'), 'End badge rendered');

  // Every event reason appears in the rendered text.
  const events = [duel.startEvent, ...(duel.restartEvents || []), duel.endEvent].filter(Boolean);
  for (const e of events) {
    if (!e.reason) continue;
    assert.ok(text.includes(e.reason), 'modal shows reason: ' + e.reason);
  }
});

test('duel modal orders events chronologically and omits End for active duels', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const ref = (n, ts) => ({ text: 'body ' + n, author: 'Alice', postId: n, postNumber: n, permalink: 'x', timestamp: ts });
  const duel = {
    id: 500, participants: ['Alice', 'Bob'], status: 'active', outcome: '', winner: null,
    startDate: '2026-01-01T00:00:00Z', restarts: 1, checkInCount: 2,
    sparkline: null,
    startEvent: { kind: 'start', reason: 'START-REASON-ZZZ', post: ref(1, '2026-01-01T00:00:00Z') },
    restartEvents: [
      { kind: 'restart', reason: 'RESTART-REASON-YYY', post: ref(2, '2026-01-03T00:00:00Z'), restartNumber: 1 },
    ],
    endEvent: null,
  };
  const el = modals.buildDuelModal(duel);
  const reasons = Array.from(el.querySelectorAll('.event-reason')).map(s => s.textContent);
  assert.ok(reasons.includes('START-REASON-ZZZ') && reasons.includes('RESTART-REASON-YYY'),
    'start and restart reasons both rendered');
  assert.deepStrictEqual(reasons, ['START-REASON-ZZZ', 'RESTART-REASON-YYY'], 'chronological order');
  const badges = Array.from(el.querySelectorAll('.event-badge')).map(b => b.textContent);
  assert.ok(!badges.includes('End'), 'no End badge for an active duel');
});

// ===== Summary =====
console.log(`\nRestart-events tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
