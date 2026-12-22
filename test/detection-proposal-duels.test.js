#!/usr/bin/env node
'use strict';

/*
 * Regression tests for the three detection gaps that produced the owner's newly-required
 * duels, plus a whole-corpus no-phantom / stability guard. Covers:
 *   (1) GLUED @mention resolution  - "@luxtorpedayou" resolves to "luxtorpeda" (name/next-word
 *       boundary) but the fail-closed quote-header rule is untouched.
 *   (2) GRACE-EXPIRY loss signal   - "the 3 Days are over, so the Duel counts" is an End (P17),
 *       not a grace Restart; needs both a break admission and the expiry declaration.
 *   (3) MID-STREAM silence signal  - "@opp you've been silent for a week" is a silence accusation
 *       that can end a Duel at THAT post rather than waiting for the end-of-data sweep.
 *   (4) corroborated quote-header pairing is a LAST-RESORT candidate only (never overrides a
 *       genuine body @mention) and the directed-invitation phrasings ("match me up with X",
 *       "looking for a duel buddy") are recognised.
 *   (5) FULL CORPUS: the three new duels land with the owner's exact outcomes, #4/#5 are the only
 *       active duels, every other duel is byte-stable vs the human-reviewed fixture, and NO new
 *       pair appears (zero phantoms).
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { computeDuels } = require('../scripts/duels');
const { gluedAuthorPrefix } = require('../scripts/util.js');
const {
  classifyGraceExpiry, classifySilenceAccusation, directedInvitationToAuthor,
  genuinelyMentions,
} = require('../scripts/detection');
const { extractParticipants } = require('../scripts/duels');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name); console.error('    ' + e.message); }
}
const DAY = 86400, BASE = 1700000000;
function mk(n, author, body, off, o = {}) {
  const epoch = BASE + off * DAY;
  return { id: n, number: n, author, userId: 1,
    timestamp: new Date(epoch * 1000).toISOString(), epoch, body,
    mentions: (o.mentions || []).map(name => ({ name, userId: 1 })), quotes: o.quotes || [] };
}
const pk = d => d.participants.slice().sort().join('|');
const spn = d => d.startEvent && d.startEvent.post ? d.startEvent.post.postNumber : null;
const epn = d => d.endEvent && d.endEvent.post ? d.endEvent.post.postNumber : null;

console.log('Detection proposal-duels regression tests:\n');

// ===== (1) glued @mention boundary =====
test('gluedAuthorPrefix resolves a name fused to the next word', () => {
  const names = ['luxtorpeda', 'bluedragon9', 'ZenMode', 'Chrispl', 'timonk'];
  assert.strictEqual(gluedAuthorPrefix('luxtorpedayou', names), 'luxtorpeda',
    '"@luxtorpedayou" token resolves to luxtorpeda');
  assert.strictEqual(gluedAuthorPrefix('nope', names), null, 'a short/unknown token resolves to null');
  assert.strictEqual(gluedAuthorPrefix('zz', names), null, 'below the length floor resolves to null');
});

test('genuinelyMentions stays fail-closed for a bare name and matches only raw @Name', () => {
  assert.strictEqual(genuinelyMentions('Bob', '@Bob checking in'), true);
  assert.strictEqual(genuinelyMentions('Bob', 'asked Bob yesterday'), false,
    'a name with no @ is not a genuine mention (quote-header-safe)');
});

// ===== (2) grace-expiry loss signal =====
test('classifyGraceExpiry fires only on a break + explicit "grace is over" declaration', () => {
  assert.ok(classifyGraceExpiry({ body: 'Check in. I forgot to write, but I PMOed, sorry. It was within 3 days. Now the 3 Days are over, so the Duel counts.' }),
    'a declared grace expiry after a break is an End signal');
  assert.strictEqual(classifyGraceExpiry({ body: 'I PMOed. The last relapse was 3 days ago, so it counts.' }), null,
    'an in-grace confession (no expiry declaration) is NOT an end');
  assert.strictEqual(classifyGraceExpiry({ body: 'The 3 days are over, great work everyone' }), null,
    'an expiry phrase with no break admission is NOT an end');
});

// ===== (3) mid-stream silence-accusation signal =====
test('classifySilenceAccusation names an opponent long-silent, not an unrelated "quiet"', () => {
  assert.ok(classifySilenceAccusation({ body: 'Check in @ZenMode are you around? You have been silent for a week' }));
  assert.strictEqual(classifySilenceAccusation({ body: 'You are so quiet today, hope you are well' }), null,
    '"quiet today" with no duration is not a silence accusation');
  assert.strictEqual(classifySilenceAccusation({ body: 'I have been silent for a week, sorry all' }), null,
    'the author describing THEMSELVES silent is not an accusation of the opponent');
});

// ===== (4) directed invitation phrasings + last-resort quote-header =====
test('directedInvitationToAuthor recognises naming / offer phrasings, rejects broadcasts', () => {
  assert.strictEqual(directedInvitationToAuthor({ body: '@ZenMode, this round goes to you. Did PMO. Does it make sense to match me up with Chrispl?' }, 'Chrispl'), true,
    '"match me up with Chrispl" names Chrispl as counterpart');
  assert.strictEqual(directedInvitationToAuthor({ body: 'Sorry for late reply, are you still looking for a duel buddy?' }, 'luxtorpeda'), true,
    '"looking for a duel buddy" is a directed re-engagement offer');
  assert.strictEqual(directedInvitationToAuthor({ body: 'Anyone up for a duel this week?' }, 'Chrispl'), false,
    'a room-wide broadcast is not directed at the author');
});

test('the quote-header pairing is a LAST RESORT: a genuine body @mention always wins', () => {
  // Author genuinely @mentions Blue (a known poster) while QUOTING a third party (Bob). The
  // genuine mention must resolve the opponent; the quote header must never be consulted.
  const bob = mk(1, 'Bob', 'anyone around today?', 0);
  const blue = mk(2, 'Blue', 'I am on day 3, checking in', 0.5);
  const post = mk(3, 'Alice', '@Blue yes let us duel', 1, { quotes: [{ author: 'Bob', userId: 1, postId: 1 }] });
  const posts = [bob, blue, post];
  const parts = extractParticipants(post, 2, posts);
  assert.ok(parts && parts.includes('Blue'), 'the genuine @mention (Blue) is the opponent: ' + JSON.stringify(parts));
  assert.ok(!parts.includes('Bob'), 'the quoted-post header author (Bob) is NOT used when a genuine mention exists');
});

// ===== (5) FULL CORPUS: exact outcomes, active set, byte-stability, zero phantoms =====
const posts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'posts.json'), 'utf8'));
// Human-reviewed pair baseline - the source of truth for this guard, deliberately decoupled
// from data/views.json so regenerating that file can never self-approve a phantom.
const BASELINE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'duel-baseline.json'), 'utf8'));
const duels = computeDuels(posts);
const key = d => pk(d) + '#' + spn(d);
const find = k => duels.find(d => key(d) === k);

// The owner's three newly-required duels land with the exact required outcomes.
test('Duel #1 (OLD luxtorpeda<->bluedragon9) is ended outcome=no-contest, distinct from #4', () => {
  const d = find('bluedragon9|luxtorpeda#2037');
  assert.ok(d, 'old duel keyed at start post #2037 exists');
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(d.outcome, 'no-contest');
  assert.strictEqual(d.winner, null);
  assert.strictEqual(d.endEvent.patternId, 'P13', 'cancelled by a supersede (no points)');
  assert.ok(d.duration >= 0);
});

test('Duel #2 (luxtorpeda<->ZenMode) is ended outcome=win winner=luxtorpeda, ended at the silence accusation #2065', () => {
  const d = find('ZenMode|luxtorpeda#2050');
  assert.ok(d, 'duel exists');
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(d.outcome, 'win');
  assert.strictEqual(d.winner, 'luxtorpeda');
  assert.strictEqual(spn(d), 2050);
  assert.strictEqual(epn(d), 2065, 'ends AT the mid-stream "@ZenMode silent for a week" post, not end-of-data');
  assert.strictEqual(d.endEvent.patternId, 'P9');
});

test('Duel #3 (timonk<->Chrispl) is ended outcome=win winner=Chrispl, ended at the grace-expiry #2062', () => {
  const d = find('Chrispl|timonk#2047');
  assert.ok(d, 'duel exists');
  assert.strictEqual(d.status, 'ended');
  assert.strictEqual(d.outcome, 'win');
  assert.strictEqual(d.winner, 'Chrispl');
  assert.strictEqual(epn(d), 2062, 'ends AT the explicit "the 3 Days are over" post');
  assert.strictEqual(d.endEvent.patternId, 'P17', 'grace-expiry loss');
});

test('Duel #4 (luxtorpeda<->bluedragon9) is the re-formed ACTIVE duel at start #2068', () => {
  const d = find('bluedragon9|luxtorpeda#2068');
  assert.ok(d, 'new luxtorpeda<->bluedragon9 duel exists');
  assert.ok(d.status === 'active' || d.status === 'stale');
  assert.strictEqual(d.outcome, null);
  assert.strictEqual(spn(d), 2068);
  assert.strictEqual(d.detectionMethod, 'same-pair-re-formation');
});

test('#4 and #5 are the ONLY active duels, unchanged', () => {
  const actives = duels.filter(d => d.status === 'active' || d.status === 'stale')
    .map(d => pk(d) + '#' + spn(d)).sort();
  assert.deepStrictEqual(actives, ['Chrispl|ZenMode#2075', 'bluedragon9|luxtorpeda#2068'],
    'exactly the two owner-required active duels');
});

// ZERO phantoms + ZERO regressions vs the human-reviewed fixture (test/fixtures/duel-baseline.json).
// A computed duel missing from the fixture is a PHANTOM; a fixture pair missing from the detector is
// a REGRESSION. Either fails until a human edits the fixture - the deliberate-approval gate.
const bkey = d => [...d.pair].slice().sort().join('|') + '#' + d.start;
const fixtureKeySet = new Set(BASELINE.duels.map(d => [...d.participants].sort().join('|') + '#' + d.start));
const fixtureByKey = new Map(BASELINE.duels.map(d => [[...d.participants].sort().join('|') + '#' + d.start, d]));

test('ZERO phantom duels: every computed pair is an APPROVED pair in the reviewed fixture', () => {
  const phantoms = duels.filter(d => !fixtureKeySet.has(key(d))).map(d => key(d));
  assert.deepStrictEqual(phantoms, [], 'pair not in the reviewed baseline (a new phantom?): ' + JSON.stringify(phantoms));
});

test('ZERO regressions: every reviewed-fixture pair is still produced by the detector', () => {
  const computed = new Set(duels.map(key));
  const missing = BASELINE.duels.map(d => [...d.participants].sort().join('|') + '#' + d.start).filter(k => !computed.has(k));
  assert.deepStrictEqual(missing, [], 'approved duel lost by the detector: ' + JSON.stringify(missing));
});

test('every duel matches the reviewed fixture in pair/status/outcome/winner/start', () => {
  const sigF = x => JSON.stringify([[...x.participants].sort().join('|'), x.status, x.outcome, x.winner, x.start]);
  const sigD = x => JSON.stringify([pk(x), x.status, x.outcome, x.winner, spn(x)]);
  const drift = [];
  for (const d of duels) {
    const b = fixtureByKey.get(key(d));
    if (!b) { drift.push(key(d) + ' (no approved baseline)'); continue; }
    if (sigF(b) !== sigD(d)) drift.push(key(d) + ': ' + sigF(b) + ' -> ' + sigD(d));
  }
  assert.deepStrictEqual(drift, [], 'no duel drifted from the reviewed baseline: ' + JSON.stringify(drift));
});

test('no author is ever substituted as their own opponent, and no duel self-pairs', () => {
  for (const d of duels) {
    assert.notStrictEqual(d.participants[0], d.participants[1], 'duel ' + d.id + ' is not self-paired');
    assert.strictEqual(new Set(d.participants).size, 2, 'duel ' + d.id + ' has two distinct participants');
  }
});

console.log(`\nProposal-duels tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
