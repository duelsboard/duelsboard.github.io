#!/usr/bin/env node
'use strict';

/*
 * D01 (Simorgh <-> Uruz) replay micro-corpus.
 *
 * Reproduces the whole D01 arc on a SEVEN-post corpus and pins the recovered duel end to end:
 *   #2  Simorgh  opening check-in @Uruz (pre-start, opens=false in GT)   -> NOT the start
 *   #4  Uruz     reciprocating check-in @Simorgh, quoting #2              -> WEAK-ONLY start, P5
 *   #10 Uruz     mid check-in @Simorgh                                    -> check-in on D01
 *   #41 Uruz     mid check-in @Simorgh                                    -> check-in on D01
 *   #44 Simorgh  check-in (quotes #41)                                    -> check-in on D01
 *   #49 Uruz     long "stop checking in daily" @Simorgh                   -> check-in on D01
 *   #58 Simorgh  concession "I admit my first defeat"                     -> end, P6, win Uruz
 *
 * Asserts exactly ONE duel, participants {Simorgh, Uruz}, start #4 P5, end #58 P6, outcome win
 * winner Uruz, check-ins attributed to BOTH participants, and byte-determinism across two runs
 * (computeDuels gets a fresh array each time, so the author-map cache never leaks between runs).
 */

const assert = require('assert');
const { computeDuels } = require('../scripts/duels');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

const DAY = 86400, BASE = 1714340000;
function mk(n, author, body, off, o = {}) {
  const epoch = BASE + off * DAY;
  return { id: 3782900 + n, number: n, author, userId: 1,
    timestamp: new Date(epoch * 1000).toISOString(), epoch, body,
    mentions: (o.mentions || []).map(name => ({ name, userId: 1 })), quotes: o.quotes || [] };
}

// Post ids are stable and referenced by the `quotes` below (postId = id of the quoted post).
const P2 = mk(2, 'Simorgh', 'Thank you so much for the great work on this new thread!\n\nChecking in @\u016aruz\n\nWe ought to just continue here, is that ok @ZenMode?', 0, { mentions: ['\u016aruz', 'ZenMode'] });
const P4 = mk(4, '\u016aruz', 'Checking in, @Simorgh.', 1, { quotes: [{ author: 'Simorgh', userId: 1, postId: P2.id }], mentions: ['Simorgh'] });
const P10 = mk(10, '\u016aruz', 'Checking in, @Simorgh.', 2, { quotes: [{ author: 'Simorgh', userId: 1, postId: 3782909 }], mentions: ['Simorgh'] });
const P41 = mk(41, '\u016aruz', 'Checking in, @Simorgh.', 7, { quotes: [{ author: 'Simorgh', userId: 1, postId: 3785329 }], mentions: ['Simorgh'] });
const P44 = mk(44, 'Simorgh', 'Checking in!', 7.15, { quotes: [{ author: '\u016aruz', userId: 1, postId: P41.id }], mentions: ['Simorgh'] });
const P49 = mk(49, '\u016aruz', 'Checking in!\n\n@Simorgh, I will stop checking in daily from now on. Gonna take a little brake from this website for a week or two, but will still try to check in once a week as per the rules.', 8.9, { quotes: [{ author: 'Simorgh', userId: 1, postId: P44.id }], mentions: ['Simorgh'] });
const P58 = mk(58, 'Simorgh', 'I relapsed, @\u016aruz  wins. I admit my first defeat in this Championship.\n\nTill then', 11.4, { mentions: ['\u016aruz'] });

const corpus = () => [P2, P4, P10, P41, P44, P49, P58];
const spn = d => d.startEvent && d.startEvent.post ? d.startEvent.post.postNumber : null;
const epn = d => d.endEvent && d.endEvent.post ? d.endEvent.post.postNumber : null;

console.log('D01 replay micro-corpus tests:\n');

const duels = computeDuels(corpus());

test('exactly one duel is produced by the micro-corpus', () => {
  assert.strictEqual(duels.length, 1, 'expected a single D01 duel, got ' + duels.length);
});

test('participants are {Simorgh, Uruz}, start #4 (P5), end #58 (P6), win for Uruz', () => {
  const d = duels[0];
  assert.deepStrictEqual(d.participants.slice().sort(), ['Simorgh', '\u016aruz']);
  assert.strictEqual(spn(d), 4, 'start is the reciprocating opening, not Simorgh pre-start #2');
  assert.strictEqual(d.startEvent.patternId, 'P5');
  assert.strictEqual(d.startEvent.reason, 'Duel started');
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(epn(d), 58, 'ends at the concession post');
  assert.strictEqual(d.endEvent.patternId, 'P6', 'concession');
  assert.strictEqual(d.outcome, 'win');
  assert.strictEqual(d.winner, '\u016aruz', 'the non-conceding participant wins');
});

test('check-ins are attributed to BOTH participants across the duel', () => {
  const d = duels[0];
  assert.ok(d.checkInCount > 0, 'at least one check-in is attributed');
  assert.ok(d.checkInsByUser['Simorgh'] >= 1, 'Simorgh credited');
  assert.ok(d.checkInsByUser['\u016aruz'] >= 4, 'Uruz #4/#10/#41/#49 check-ins route to D01');
});

test('Simorgh pre-start opening #2 is not attributed as a check-in', () => {
  const d = duels[0];
  // Simorgh credited only for #44 (its own post) — the #2 opening precedes the start and is dropped.
  assert.strictEqual(d.checkInsByUser['Simorgh'], 1, 'only the post-start Simorgh check-in counts');
});

test('the replay is deterministic: two fresh runs are byte-identical', () => {
  const a = JSON.stringify(computeDuels(corpus()));
  const b = JSON.stringify(computeDuels(corpus()));
  assert.strictEqual(a, b, 'computeDuels output must not depend on run order / cached author map');
});

console.log(`\nD01 replay tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
