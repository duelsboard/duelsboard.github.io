#!/usr/bin/env node
'use strict';

// Regression tests for the two narrow detection changes that make the active-duel set
// correct: (1) CORROBORATED QUOTE-HEADER PAIRING -- a duel may start when the opponent is
// resolvable only from the quoted-post header IF AND ONLY IF a later post by the same author
// carries a genuine raw @mention of that opponent TOGETHER WITH a check-in phrase (mutual,
// directed invitation); and (2) the end-of-data RE-ENGAGEMENT VETO that keeps a duel active
// when a participant re-engaged after their last check-in. Plus the anti-phantom guards:
// quote-header-alone with no corroboration -> no pairing; @mention without a check-in -> none.

const assert = require('assert');
const { computeDuels } = require('../scripts/duels');
const {
  genuinelyMentions, hasCorroboratingEngagement, hasReengagement,
  directedInvitationToAuthor,
} = require('../scripts/detection');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name); console.error('    ' + e.message); }
}

const DAY = 86400, BASE = 1700000000;
// id === number so a quote can reference the quoted post by id; quotes default to [].
function mk(n, author, body, offsetDays, opts = {}) {
  const epoch = BASE + offsetDays * DAY;
  return {
    id: n, number: n, author, userId: 1,
    timestamp: new Date(epoch * 1000).toISOString(), epoch, body,
    mentions: (opts.mentions || []).map(name => ({ name, userId: 1 })),
    quotes: opts.quotes || [],
  };
}
function activeSet(duels) {
  return duels.filter(d => d.status === 'active' || d.status === 'stale')
    .map(d => d.participants.slice().sort().join('|')).sort();
}

console.log('Corroborated quote-header pairing + re-engagement veto tests:\n');

// ===== Detection primitives =====

test('genuinelyMentions: a raw @Name in the body is genuine; a bare check-in is not', () => {
  assert.strictEqual(genuinelyMentions('Bob', '@Bob checking in, day 2'), true);
  assert.strictEqual(genuinelyMentions('Bob', 'checking in, day 2'), false);
  assert.strictEqual(genuinelyMentions('Bob', 'no mention here'), false);
});

test('hasCorroboratingEngagement: later same-author @opponent + check-in is required', () => {
  const s = mk(10, 'Alice', 'yes, let\u2019s duel', 0);
  const withChain = [s, mk(11, 'Alice', '@Bob checking in, day 2.', 1)];
  assert.strictEqual(hasCorroboratingEngagement(withChain, 0, 'Alice', 'Bob'), true,
    'later @Bob + checking in corroborates');
  const mentionNoCheckin = [s, mk(11, 'Alice', '@Bob thanks for your message!', 1)];
  assert.strictEqual(hasCorroboratingEngagement(mentionNoCheckin, 0, 'Alice', 'Bob'), false,
    '@Bob with no check-in phrase does NOT corroborate');
  const otherAuthor = [s, mk(11, 'Cass', '@Bob checking in, day 2.', 1)];
  assert.strictEqual(hasCorroboratingEngagement(otherAuthor, 0, 'Alice', 'Bob'), false,
    'a DIFFERENT author\u2019s @Bob + check-in does NOT corroborate Alice');
});

test('directedInvitationToAuthor: a 1:1 invitation, not a broadcast or a 3rd-party reply', () => {
  assert.strictEqual(directedInvitationToAuthor({ body: 'Sorry to hear that. I am on day 0, shall we duel' }, 'Chrispl'), true,
    '"shall we duel" is a directed invitation');
  assert.strictEqual(directedInvitationToAuthor({ body: '@Chrispl want to duel me?' }, 'Chrispl'), true,
    'a personal @mention of the author is directed');
  assert.strictEqual(directedInvitationToAuthor({ body: 'Anyone open to duel? I am on day 0' }, 'Chrispl'), false,
    'a room-wide broadcast is not directed at the author');
  assert.strictEqual(directedInvitationToAuthor({ body: '@ZenMode, this round goes to you, the duel is over' }, 'Chrispl'), false,
    'a post addressed to a third party is not a directed invitation to the author');
});

test('hasReengagement: opponent @mention+check-in or continuation after lastCI, silence is not', () => {
  const start = mk(10, 'Alice', 'vs', 0);
  const duel = { participants: ['Alice', 'Bob'], startEpoch: start.epoch };
  const re = [start, mk(11, 'Bob', '@Alice still in the duel, let\u2019s continue', 3)];
  assert.strictEqual(hasReengagement(re, duel, 'Bob', 'Alice', start.epoch, re[1].epoch), true,
    'a duel-continuation re-engages');
  const mention = [start, mk(11, 'Bob', '@Alice checking in, day 4', 3)];
  assert.strictEqual(hasReengagement(mention, duel, 'Bob', 'Alice', start.epoch, mention[1].epoch), true,
    '@opponent + check-in re-engages');
  const silent = [start, mk(11, 'Bob', 'busy lately, rain here', 3)];
  assert.strictEqual(hasReengagement(silent, duel, 'Bob', 'Alice', start.epoch, silent[1].epoch), false,
    'a post unrelated to the duel is not re-engagement');
});

// ===== State machine: quote-led start supersedes a BUSY author only when corroborated =====
// Author Alice already has a live duel with Old, so the ONLY way an Alice<->Bob duel can form
// is the corroborated quote-header re-pair -- isolating the feature from weak-create-when-free.

function inviteScenario(corroborate) {
  const posts = [
    mk(9, 'Old', 'I am on day 5 today', -0.2),
    mk(10, 'Alice', 'I relapsed, starting over at day 0', 0),
    mk(11, 'ZenMode', 'Alice vs Old match commissioned', 0.1, { mentions: ['Alice', 'Old'] }), // Alice busy with Old
    mk(12, 'Alice', 'Check in day 1', 1),
    mk(13, 'Bob', 'I am on day 0 too, shall we duel', 1.2, { quotes: [{ author: 'Alice', userId: 1, postId: 10 }] }), // Bob's directed invitation
    mk(14, 'Alice', 'yes, let\u2019s duel. Day 1, checking in.', 1.4, { quotes: [{ author: 'Bob', userId: 1, postId: 13 }] }), // weak, quote-header Bob
    // Corroborated: a later post pairs @Bob WITH a check-in. Not corroborated: @Bob appears
    // without a check-in AND a check-in appears without @Bob -- never the two together.
    ...(corroborate
      ? [mk(15, 'Alice', '@Bob checking in, day 2.', 2.4),
         mk(16, 'Alice', '@Bob checking in, day 3.', 3.4)]
      : [mk(15, 'Alice', '@Bob thanks for the encouragement!', 2.4),
         mk(16, 'Alice', 'day 3, still going here.', 3.4)]),
  ];
  return computeDuels(posts);
}

test('POSITIVE: a quote-led mutual start (corroborated) supersedes a busy prior duel and pairs', () => {
  const duels = inviteScenario(true);
  assert.ok(activeSet(duels).includes('Alice|Bob'), 'Alice<->Bob becomes the active duel');
  const ab = duels.find(d => d.participants.slice().sort().join('|') === 'Alice|Bob');
  assert.ok(ab && (ab.status === 'active' || ab.status === 'stale'), 'Alice<->Bob is active/stale');
  const old = duels.find(d => d.participants.slice().sort().join('|') === 'Alice|Old');
  assert.ok(old && old.status === 'ended', 'the superseded Alice<->Old duel is ended');
});

test('NEGATIVE: a quote-led start with NO corroborating check-in does NOT pair', () => {
  const duels = inviteScenario(false);
  assert.ok(!activeSet(duels).includes('Alice|Bob'),
    'Alice<->Bob must NOT form from the quote header alone (no @Bob + check-in)');
  const ab = duels.find(d => d.participants.slice().sort().join('|') === 'Alice|Bob');
  assert.strictEqual(ab, undefined, 'no Alice<->Bob duel at all');
});

// ===== State machine: end-of-data re-engagement veto =====

function silenceScenario(reengage) {
  const posts = [
    mk(10, 'ZenMode', 'Alice vs Bob match commissioned', 0, { mentions: ['Alice', 'Bob'] }),
    mk(11, 'Alice', 'Check in', 1),
    mk(12, 'Bob', 'Check in', 1.2),          // Bob's last genuine check-in
    mk(13, 'Alice', 'Check in', 3),
    mk(14, 'Alice', 'Check in', 12),          // Alice still active; Bob now long-silent
    reengage ? mk(15, 'Bob', '@Alice still in the duel, let\u2019s continue', 12.2) : null,
  ].filter(Boolean);
  return computeDuels(posts);
}

test('RE-ENGAGEMENT VETO keeps a duel active when a participant re-engages past the silence window', () => {
  const duel = silenceScenario(true)[0];
  assert.ok(duel.status === 'active' || duel.status === 'stale',
    'Bob\u2019s duel-continuation re-engagement vetoes the one-sided-silence end');
});

test('CONTROL: a genuinely silent duel is still silence-ended by the sweep', () => {
  const duel = silenceScenario(false)[0];
  assert.strictEqual(duel.status, 'ended', 'no re-engagement -> one-sided silence ends the duel');
  assert.strictEqual(duel.detectionMethod, 'one-sided-silence');
  assert.strictEqual(duel.winner, 'Alice', 'Bob silenced past the threshold -> Alice wins');
});

console.log(`\nActive-duels fix tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
console.log('  duels-active-fixes.test.js');
if (failed > 0) process.exit(1);
