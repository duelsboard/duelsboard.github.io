#!/usr/bin/env node
'use strict';

/*
 * Per-transition unit tests for the duel-rule module. Each test hands a transition a lone
 * synthetic Duel (no post timelines, no classifier) plus the caller-supplied event data,
 * and asserts the Duel state the transition leaves behind AND the registry effect it
 * returns. These exercise the module's interface directly, so they survive later refactors
 * of its internals. Runs under plain Node: `node test/duel-rule-transitions.test.js`.
 */

const assert = require('assert');
const duelRule = require('../scripts/duel-rule');
const {
  RULES,
  endDuel,
  supersedeDuel,
  graceRestart,
  thirdConfessionLoss,
  recordCheckIn,
} = duelRule;

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

// A Duel in exactly the shape computeDuels maintains (every field a verb touches).
function newDuel() {
  return {
    id: 7,
    participants: ['Alice', 'Bob'],
    status: 'active',
    outcome: null,
    winner: null,
    startDate: '2024-01-01T00:00:00.000Z',
    startEpoch: 1704067200,
    endDate: null,
    endEpoch: null,
    duration: 0,
    checkInCount: 0,
    checkInsByUser: { Alice: 0, Bob: 0 },
    checkInDates: { Alice: [], Bob: [] },
    restarts: 0,
    lastCheckIn: null,
    lastCheckInEpoch: null,
    lastCheckInBy: null,
    lastCheckInByUser: { Alice: null, Bob: null },
    lastCheckInEpochByUser: { Alice: null, Bob: null },
    detectionMethod: 'start-detected',
    startPost: null,
    endPost: null,
    startEvent: { kind: 'start', patternId: 'P1', reason: 'Commissioned', trace: [], post: { postNumber: 10, author: 'ZenMode' } },
    endEvent: null,
    restartEvents: [],
  };
}
function ref(n) { return { postId: n, postNumber: n, author: 'X', text: '', permalink: 'p/' + n, timestamp: 't' }; }

// ===== module interface =====
test('module exposes RULES and exactly the five named verbs (plus restartReason)', () => {
  assert.deepStrictEqual(Object.keys(duelRule).sort(), [
    'RULES', 'endDuel', 'graceRestart', 'recordCheckIn', 'restartReason', 'supersedeDuel', 'thirdConfessionLoss',
  ].sort());
});

test('RULES carries the exact published Duel-rule numbers', () => {
  assert.strictEqual(RULES.graceWindowDays, 3);
  assert.strictEqual(RULES.maxRestarts, 2);
  assert.strictEqual(RULES.silenceOneSidedDays, 7);
  assert.strictEqual(RULES.silenceBothDays, 14);
  assert.strictEqual(RULES.weekDays, 7);
  assert.deepStrictEqual(RULES.points, { win: 3, draw: 1, loss: -1 });
});

// ===== endDuel =====
test('endDuel(draw) sets the ended draw state, stamps endEvent/endPost, frees both participants', () => {
  const d = newDuel();
  const pr = ref(5);
  const trace = [{ postNumber: 5, author: 'Alice', matched: 'call it a draw', detail: 'end phrase in post' }];
  const eff = endDuel(d, { outcome: 'draw', winner: null, endDate: '2024-01-05T00:00:00.000Z', endEpoch: 1704412800, patternId: 'P7', reason: 'Called a draw', trace, postRef: pr });
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(d.outcome, 'draw');
  assert.strictEqual(d.winner, null);
  assert.strictEqual(d.endDate, '2024-01-05T00:00:00.000Z');
  assert.strictEqual(d.endEpoch, 1704412800);
  assert.strictEqual(d.endEvent.kind, 'end');
  assert.strictEqual(d.endEvent.patternId, 'P7');
  assert.strictEqual(d.endEvent.reason, 'Called a draw');
  assert.strictEqual(d.endEvent.trace, trace);
  assert.strictEqual(d.endEvent.post, pr);
  assert.strictEqual(d.endPost, pr);
  assert.deepStrictEqual(eff, { removeParticipants: ['Alice', 'Bob'], removeDuel: true });
});

test('endDuel leaves detectionMethod untouched unless one is passed', () => {
  const d = newDuel();
  endDuel(d, { outcome: 'win', winner: 'Bob', endDate: 'e', endEpoch: 1, patternId: 'P6', reason: 'r', trace: [], postRef: ref(1) });
  assert.strictEqual(d.detectionMethod, 'start-detected');
  const e = newDuel();
  endDuel(e, { outcome: 'win', winner: 'Bob', endDate: 'e', endEpoch: 1, patternId: 'P9', reason: 'r', trace: [], postRef: ref(1), detectionMethod: 'one-sided-silence' });
  assert.strictEqual(e.detectionMethod, 'one-sided-silence');
});

test('endDuel assigns the winner it is given verbatim (no internal fallback)', () => {
  const d = newDuel();
  d.participants = ['Alice', 'Bob'];
  endDuel(d, { outcome: 'win', winner: 'Bob', endDate: 'e', endEpoch: 1, patternId: 'P6', reason: 'r', trace: [], postRef: ref(1) });
  assert.strictEqual(d.winner, 'Bob');
  const e = newDuel();
  endDuel(e, { outcome: 'draw', winner: null, endDate: 'e', endEpoch: 1, patternId: 'P7', reason: 'r', trace: [], postRef: ref(1) });
  assert.strictEqual(e.winner, null);
});

// ===== supersedeDuel =====
test('supersedeDuel ends as no-contest, frees ONLY the superseded participant, sets no endEpoch', () => {
  const d = newDuel();
  const pr = ref(9);
  const eff = supersedeDuel(d, { supersededParticipant: 'Alice', newP1: 'Alice', newP2: 'Cara', triggerPostNumber: 20, triggerPostAuthor: 'ZenMode', postRef: pr, endDate: '2024-01-03T00:00:00.000Z' });
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(d.outcome, 'no-contest');
  assert.strictEqual(d.winner, null);
  assert.strictEqual(d.endDate, '2024-01-03T00:00:00.000Z');
  assert.strictEqual(d.endEpoch, null, 'supersede never sets endEpoch');
  assert.strictEqual(d.endEvent.kind, 'end');
  assert.strictEqual(d.endEvent.patternId, 'P13');
  assert.strictEqual(d.endEvent.reason, 'Superseded by a new duel for @Alice');
  assert.deepStrictEqual(d.endEvent.trace, [
    { postNumber: 20, author: 'ZenMode', matched: 'new duel @Alice vs @Cara', detail: 'supersedes active duel for @Alice (strong detection)' },
  ]);
  assert.strictEqual(d.endEvent.post, pr);
  assert.strictEqual(d.endPost, pr);
  assert.deepStrictEqual(eff, { removeParticipants: ['Alice'], removeDuel: true });
});

// ===== graceRestart =====
test('graceRestart bumps the counter, resets the clock, appends a P10 restart event, frees nobody', () => {
  const d = newDuel();
  const post = { id: 101, number: 101, author: 'Alice', epoch: 1704153600, timestamp: '2024-01-02T00:00:00.000Z', body: 'I relapsed' };
  const pr = ref(101);
  const eff = graceRestart(d, post, { postRef: pr, days: 2.0, kw: 'relapsed' });
  assert.strictEqual(d.restarts, 1);
  assert.strictEqual(d.startEpoch, post.epoch);
  assert.strictEqual(d.startDate, post.timestamp);
  assert.strictEqual(d.restartEvents.length, 1);
  const r = d.restartEvents[0];
  assert.strictEqual(r.kind, 'restart');
  assert.strictEqual(r.patternId, 'P10');
  assert.strictEqual(r.restartNumber, 1);
  assert.strictEqual(r.reason, '@Alice confessed within grace period (day 2 \u2264 3). Restart 1 of 2.');
  assert.deepStrictEqual(r.trace, [
    { postNumber: 101, author: 'Alice', matched: 'relapsed', detail: 'confession by participant' },
    { postNumber: 10, author: 'Alice', matched: '(start)', detail: 'day 2 \u2264 3, restart 1 of 2' },
  ]);
  assert.strictEqual(r.post, pr);
  assert.deepStrictEqual(eff, { removeParticipants: [], removeDuel: false });
});

test('graceRestart numbers the second restart "Restart 2 of 2"', () => {
  const d = newDuel();
  d.restarts = 1;
  const post = { id: 111, number: 111, author: 'Alice', epoch: 1704240000, timestamp: '2024-01-03T00:00:00.000Z', body: 'relapsed again' };
  graceRestart(d, post, { postRef: ref(111), days: 1.0, kw: 'relapsed' });
  const r = d.restartEvents[0];
  assert.strictEqual(r.restartNumber, 2);
  assert.ok(/Restart 2 of 2/.test(r.reason), 'reason says "Restart 2 of 2": ' + r.reason);
  assert.ok(/restart 2 of 2/.test(r.trace[1].detail), 'trace says "restart 2 of 2": ' + r.trace[1].detail);
});

// ===== thirdConfessionLoss =====
test('thirdConfessionLoss ends the duel with the opponent winning (no fallback) and frees both', () => {
  const d = newDuel();
  const post = { id: 55, number: 55, author: 'Alice', epoch: 1704240000, timestamp: '2024-01-03T00:00:00.000Z' };
  const pr = ref(55);
  const eff = thirdConfessionLoss(d, post, { postRef: pr, daysSinceStart: 1.0, kw: 'relapsed', endDetail: 'confession by participant' });
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(d.outcome, 'win');
  assert.strictEqual(d.winner, 'Bob');
  assert.strictEqual(d.endDate, '2024-01-03T00:00:00.000Z');
  assert.strictEqual(d.endEpoch, post.epoch);
  assert.strictEqual(d.endEvent.kind, 'end');
  assert.strictEqual(d.endEvent.patternId, 'P12');
  assert.strictEqual(d.endEvent.reason, '@Alice used all 2 grace restarts');
  assert.deepStrictEqual(d.endEvent.trace, [
    { postNumber: 55, author: 'Alice', matched: 'relapsed', detail: 'confession by participant' },
    { postNumber: 55, author: 'Alice', matched: 'restarts=2', detail: 'day 1 \u2264 3 with both restarts used \u2192 confessor loses' },
  ]);
  assert.strictEqual(d.endEvent.post, pr);
  assert.strictEqual(d.endPost, pr);
  assert.deepStrictEqual(eff, { removeParticipants: ['Alice', 'Bob'], removeDuel: true });
});

test('thirdConfessionLoss keeps the caller-supplied trace detail (end vs non-end path differ)', () => {
  const post = { id: 55, number: 55, author: 'Alice', epoch: 1704240000, timestamp: 't' };
  const end = newDuel();
  thirdConfessionLoss(end, post, { postRef: ref(55), daysSinceStart: 1, kw: 'relapsed', endDetail: 'confession by participant' });
  const nonEnd = newDuel();
  thirdConfessionLoss(nonEnd, post, { postRef: ref(55), daysSinceStart: 1, kw: 'relapsed', endDetail: 'confession by participant (non-end path)' });
  assert.strictEqual(end.endEvent.trace[0].detail, 'confession by participant');
  assert.strictEqual(nonEnd.endEvent.trace[0].detail, 'confession by participant (non-end path)');
  assert.notStrictEqual(end.endEvent.trace[0].detail, nonEnd.endEvent.trace[0].detail);
});

// ===== recordCheckIn =====
test('recordCheckIn updates counts and last-check-in clocks and frees nobody', () => {
  const d = newDuel();
  const eff = recordCheckIn(d, { author: 'Bob', epoch: 1704153600, timestamp: '2024-01-02T00:00:00.000Z' });
  assert.strictEqual(d.checkInCount, 1);
  assert.strictEqual(d.checkInsByUser.Bob, 1);
  assert.strictEqual(d.checkInsByUser.Alice, 0);
  assert.deepStrictEqual(d.checkInDates.Bob, [1704153600]);
  assert.strictEqual(d.lastCheckInBy, 'Bob');
  assert.strictEqual(d.lastCheckInEpoch, 1704153600);
  assert.strictEqual(d.lastCheckInByUser.Bob, '2024-01-02T00:00:00.000Z');
  assert.strictEqual(d.lastCheckInEpochByUser.Bob, 1704153600);
  assert.deepStrictEqual(eff, { removeParticipants: [], removeDuel: false });
});

console.log(`\nduel-rule transition tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
