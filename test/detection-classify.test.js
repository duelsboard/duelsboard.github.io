#!/usr/bin/env node
'use strict';

/*
 * classify*-level unit tests: the seam is the detection module's public classifiers.
 * Each test feeds a post and checks the verdict RECORD it returns (patternId / endType /
 * reason / matched / trace), not a boolean — this is where the detection knowledge now
 * lives. The isX projections in scripts/duels.js are checked lightly at the end.
 * Runs under plain Node: `node test/detection-classify.test.js`.
 */

const assert = require('assert');
const {
  classifyStart,
  classifyEnd,
  classifyCheckIn,
  classifyConfession,
  classifyStartEligibility,
} = require('../scripts/detection');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

const post = (author, body, opts = {}) => ({
  id: opts.number || 1, number: opts.number || 1, author,
  body, mentions: (opts.mentions || []).map(name => ({ name, userId: 1 })),
  epoch: opts.epoch || 0, timestamp: opts.timestamp || '', quotes: opts.quotes || [],
});

console.log('Detection classify* tests:\n');

// ===================== classifyStart =====================
test('start: organizer commission -> P1 with a commission reason', () => {
  const p = post('ZenMode', 'Match commissioned: Toni7 vs timonk begins', { number: 40 });
  const r = classifyStart(p, 0, [p]);
  assert.strictEqual(r.verdict, 'start');
  assert.strictEqual(r.patternId, 'P1');
  assert.strictEqual(r.reason, 'Commissioned by @ZenMode');
  assert.ok(Array.isArray(r.trace) && r.trace.length >= 1, 'carries a trace');
  assert.strictEqual(r.trace[0].matched, 'commissioned');
});

test('start: explicit acceptance -> P2', () => {
  const p = post('Alice', 'I accept the challenge.', { number: 5 });
  const r = classifyStart(p, 0, [p]);
  assert.strictEqual(r.patternId, 'P2');
  assert.strictEqual(r.reason, 'Accepted challenge');
  assert.strictEqual(r.trace[0].matched, 'I accept the challenge');
});

test('start: contextual "I\'m in" + nearby duel language -> P3', () => {
  const prior = post('Bob', 'Anyone up for a duel this week?', { number: 9 });
  const p = post('Alice', "I'm in.", { number: 10 });
  const r = classifyStart(p, 1, [prior, p]);
  assert.strictEqual(r.patternId, 'P3');
  assert.strictEqual(r.trace[0].author, 'Alice');
});

test('start: STRICT veto — a hedged "I\'m in the ..." is NOT a start (recall never loosens)', () => {
  // "I'm ready" trips the branch, "I'm in the" trips the hedge guard, and there is no
  // firm "I'm in." — so the veto aborts the WHOLE table (no P3, no fall-through to P4/P5).
  const p = post('Alice', "I'm ready, I'm in the middle of something, deal with it later", { number: 11 });
  assert.strictEqual(classifyStart(p, 0, [p]), null);
});

test('start: "let\'s do it" + a nearby proposal -> P4', () => {
  const prior = post('Bob', 'I want a rematch, a fresh duel', { number: 20 });
  const p = post('Alice', "let's do it", { number: 21 });
  const r = classifyStart(p, 1, [prior, p]);
  assert.strictEqual(r.patternId, 'P4');
});

test('start: broad self-declared phrase -> P5', () => {
  const p = post('Alice', "I'll duel you when you're ready", { number: 30 });
  const r = classifyStart(p, 0, [p]);
  assert.strictEqual(r.patternId, 'P5');
});

test('start: ordinary chatter is not a start', () => {
  const p = post('Alice', 'Hello everyone, how is your week going?', { number: 31 });
  assert.strictEqual(classifyStart(p, 0, [p]), null);
});

// ===== stE: mutual opening check-in (weak-only) =====
const DAY = 86400;
// The D01 opening pair: Simorgh #2 opens the check-in @Uruz; Uruz #4 reciprocates @Simorgh quoting #2.
const openP2 = post('Simorgh', 'Thank you for the new thread! Checking in @Ūruz, ok @ZenMode?', { number: 2, epoch: 0, mentions: ['Ūruz', 'ZenMode'] });
const openP4 = post('Ūruz', 'Checking in, @Simorgh.', { number: 4, epoch: DAY, quotes: [{ author: 'Simorgh', postId: 2 }] });
const openArr = [openP2, openP4];

test('start: stE mutual opening check-in -> P5 "Duel started", WEAK-ONLY, quote variant', () => {
  const r = classifyStart(openP4, 1, openArr);
  assert.ok(r, 'is a start');
  assert.strictEqual(r.verdict, 'start');
  assert.strictEqual(r.patternId, 'P5');
  assert.strictEqual(r.reason, 'Duel started', 'no duel vocabulary -> the P14 directed relabel does not fire');
  assert.strictEqual(r.weakOnly, true, 'the mutual-opening start is flagged weak-only for the state machine');
  assert.strictEqual(r.trace.length, 2, 'trace names the opening post + the reciprocating predecessor');
});

test('start: stE proximity variant fires without a quote (opponent checked in @me within 6 posts / 72h)', () => {
  const a = post('Simorgh', 'Checking in @Ūruz', { number: 8, epoch: 10 * DAY, mentions: ['Ūruz'] });
  const b = post('Ūruz', 'Checking in, @Simorgh.', { number: 9, epoch: 10 * DAY + 3600 }); // no quotes
  const r = classifyStart(b, 1, [a, b]);
  assert.ok(r && r.patternId === 'P5' && r.weakOnly === true, 'proximity mutuality is accepted');
});

test('start: stE rejects a check-in with NO reciprocating mention of the author', () => {
  const oneSided = post('Simorgh', 'Thanks everyone, checking in today!', { number: 2, epoch: 0 });
  const r = classifyStart(openP4, 1, [oneSided, openP4]);
  assert.strictEqual(r, null, 'the quoted predecessor never @mentions Ūruz, so no mutuality');
});

test('start: stE rejects a body of >= 150 chars', () => {
  const long = 'Checking in, @Simorgh. ' + 'just reflecting on the week and everything since we started. '.repeat(4);
  assert.ok(long.length >= 150);
  const lp = post('Ūruz', long, { number: 4, epoch: DAY, quotes: [{ author: 'Simorgh', postId: 2 }] });
  assert.strictEqual(classifyStart(lp, 1, [openP2, lp]), null);
});

test('start: stE rejects a ZenMode author and a day-counter (mid-stream streak, not an opening)', () => {
  const zm = post('ZenMode', 'Checking in, @Simorgh.', { number: 4, epoch: DAY, quotes: [{ author: 'Simorgh', postId: 2 }] });
  assert.strictEqual(classifyStart(zm, 1, [openP2, zm]), null, 'the organizer never opens via stE');
  const dayCount = post('Ūruz', 'Checking in, day 2, @Simorgh!', { number: 4, epoch: DAY, quotes: [{ author: 'Simorgh', postId: 2 }] });
  assert.strictEqual(classifyStart(dayCount, 1, [openP2, dayCount]), null,
    'an accumulated "day N" counter means a mid-stream streak, not the duel opening');
});

test('start: stE rejects an ambiguous opponent set and a quote-header-only (no genuine body mention)', () => {
  const two = post('Ūruz', 'Checking in, @Simorgh and @Bob!', { number: 4, epoch: DAY, quotes: [{ author: 'Simorgh', postId: 2 }], mentions: ['Simorgh', 'Bob'] });
  assert.strictEqual(classifyStart(two, 1, [openP2, two]), null, 'two genuine body opponents is not a clean 1:1 opening');
  const headerOnly = post('Ūruz', 'Checking in!', { number: 4, epoch: DAY, quotes: [{ author: 'Simorgh', postId: 2 }] });
  assert.strictEqual(classifyStart(headerOnly, 1, [openP2, headerOnly]), null,
    'a reply with no genuine @Simorgh in the author\'s own body never pairs (quote-header alone is not enough)');
});

// ===================== classifyEnd =====================
test('end: draw phrasing -> endType draw, P7', () => {
  const r = classifyEnd(post('Alice', 'Shall we call it a draw?', { number: 6 }));
  assert.strictEqual(r.verdict, 'end');
  assert.strictEqual(r.endType, 'draw');
  assert.strictEqual(r.patternId, 'P7');
});

test('end: concession core -> P6, matched names the fired literal', () => {
  const r = classifyEnd(post('Alice', 'I forfeit the duel.', { number: 7 }));
  assert.strictEqual(r.endType, 'concession');
  assert.strictEqual(r.patternId, 'P6');
  assert.strictEqual(r.matched, 'I forfeit');
});

test('end: you-win offer -> concession', () => {
  const r = classifyEnd(post('Alice', 'You win, congrats.', { number: 8 }));
  assert.strictEqual(r.endType, 'concession');
  assert.strictEqual(r.matched, 'You win');
});

test('end: win by default -> endType default-win, P8', () => {
  const r = classifyEnd(post('Alice', 'So do I win by default?', { number: 9 }));
  assert.strictEqual(r.endType, 'default-win');
  assert.strictEqual(r.patternId, 'P8');
});

test('end: an end the type cannot pin -> honest residual "unknown" (caller keeps forced-P6 policy)', () => {
  const r = classifyEnd(post('Alice', 'It is an unfortunate ending of the duel.', { number: 10 }));
  assert.strictEqual(r.endType, 'unknown');
  assert.strictEqual(r.patternId, 'P6');
  assert.strictEqual(r.matched, 'ending of the duel');
});

test('end: relapse that settles on a rematch names the rematch literal', () => {
  const r = classifyEnd(post('Alice', 'I relapsed and lose the duel. Rematch?', { number: 12 }));
  assert.strictEqual(r.endType, 'concession');
  assert.strictEqual(r.matched, 'Rematch');
});

test('end: negation guard -> not an end', () => {
  assert.strictEqual(classifyEnd(post('Alice', 'You win, but I believe I will win the next one.', { number: 13 })), null);
});

test('end: the rules post (#1) is never an end', () => {
  assert.strictEqual(classifyEnd(post('Alice', 'you win', { number: 1 })), null);
});

test('end: ordinary chatter is not an end', () => {
  assert.strictEqual(classifyEnd(post('Alice', 'Hello everyone, good luck out there!', { number: 14 })), null);
});

test('end gate: the "we can run it again" continuation guard keeps the old sorry exception (B1)', () => {
  // A relapse + "we can run it again" + "sorry … duel": the old isEnd did NOT veto this
  // (the continue-guard is skipped when the post also concedes), so it settles as an end.
  const withSorry = post('Alice',
    'I relapsed yesterday, we can run it again, sorry the duel was too short.', { number: 15 });
  const r = classifyEnd(withSorry);
  assert.ok(r, 'with the sorry-concession it is still an end');
  assert.strictEqual(r.endType, 'concession');
});

test('end gate: the SAME relapse-without-sorry post IS vetoed by the continuation guard', () => {
  // Identical relapse + "we can run it again" but no "sorry … duel/weak" concession:
  // the continuation guard fires and the post is NOT an end (recall not widened either).
  const noSorry = post('Alice',
    'I relapsed yesterday, we can run it again tomorrow, maybe.', { number: 16 });
  assert.strictEqual(classifyEnd(noSorry), null);
});

// ===================== classifyConfession =====================
test('confession: a relapse inside the text carries the matched keyword', () => {
  const r = classifyConfession(post('Alice', 'I relapsed but it has only been two days.'));
  assert.ok(r, 'is a confession');
  assert.strictEqual(r.matched, 'relapsed');
});

test('confession: a settled concession phrase excludes the confession signal', () => {
  assert.strictEqual(classifyConfession(post('Alice', 'you win, I relapsed')), null);
});

test('confession: an over-long post is not a grace confession', () => {
  const long = 'I relapsed. ' + 'filler words to push this past two hundred and fifty characters. '.repeat(6);
  assert.strictEqual(classifyConfession(post('Alice', long)), null);
});

test('confession: no relapse word is not a confession', () => {
  assert.strictEqual(classifyConfession(post('Alice', 'Doing great, kept my streak today.')), null);
});

// ===================== classifyCheckIn =====================
test('check-in: a leading "Check in" matches with a trace', () => {
  const r = classifyCheckIn(post('Alice', 'Check in. Day 5 clean.'));
  assert.ok(r, 'is a check-in');
  assert.strictEqual(typeof r.matched, 'string');
  assert.ok(Array.isArray(r.trace) && r.trace.length >= 1, 'carries a trace');
});

test('check-in: "Day N" at the start matches', () => {
  const r = classifyCheckIn(post('Alice', 'Day 10 no PMO'));
  assert.ok(r && r.matched === 'Day 10');
});

test('check-in: a future-plan hedge is not a check-in', () => {
  assert.strictEqual(classifyCheckIn(post('Alice', 'I will be checking in tomorrow if I can')), null);
});

test('check-in: ordinary chatter is not a check-in', () => {
  assert.strictEqual(classifyCheckIn(post('Alice', 'Hello how are you doing today everyone')), null);
});

// ===================== classifyStartEligibility =====================
test('eligibility: a vs line / a mention / the organizer are STRONG starts', () => {
  assert.strictEqual(classifyStartEligibility(post('A', 'Toni7 vs timonk begins')).strong, true);
  assert.strictEqual(classifyStartEligibility(post('A', 'hey @bob let us duel')).strong, true);
  assert.strictEqual(classifyStartEligibility(post('ZenMode', 'just saying hi')).strong, true);
});

test('eligibility: a context-only post is a WEAK start', () => {
  assert.strictEqual(classifyStartEligibility(post('A', 'lets do it, sounds good')).strong, false);
});

// ===================== isX projections (light) =====================
test('duels.js isX are exact != null projections over the classifiers', () => {
  const { isStart, isEnd, isConfession, isCheckIn } = require('../scripts/duels');
  const samples = [
    post('ZenMode', 'Match commissioned: A vs B begins', { number: 40 }),
    post('Alice', 'I forfeit the duel.', { number: 7 }),
    post('Alice', 'I relapsed, only just today.'),
    post('Alice', 'Check in. Day 3'),
    post('Alice', 'Hello everyone how are you all doing today'),
  ];
  for (const p of samples) {
    const arr = [p];
    assert.strictEqual(isStart(p, 0, arr), classifyStart(p, 0, arr) != null);
    assert.strictEqual(isEnd(p, 0, arr), classifyEnd(p) != null);
    assert.strictEqual(isConfession(p), classifyConfession(p) != null);
    assert.strictEqual(isCheckIn(p), classifyCheckIn(p) != null);
  }
});

console.log(`\nDetection-classify tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
