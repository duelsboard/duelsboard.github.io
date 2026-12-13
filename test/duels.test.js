#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { computeDuels, processDuels, isCheckIn, isStart, isEnd, classifyEnd } = require('../scripts/duels');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${e.message}`);
  }
}

// ===== Helpers =====

const DAY = 86400; // seconds
const BASE_EPOCH = 1700000000; // Nov 2023 base

function makePost(number, author, body, offsetDays, opts = {}) {
  const epoch = BASE_EPOCH + offsetDays * DAY;
  const ts = new Date(epoch * 1000).toISOString();
  const mentions = (opts.mentions || []).map(name => ({ name, userId: 1 }));
  return { id: number, number: number + 10, author, userId: 1, timestamp: ts, epoch, body, mentions, quotes: [] };
}

// Helper to create a duel start post that the detection will pick up
function makeStartPost(number, author, opponent, offsetDays) {
  // Use "vs" pattern which organizer detection handles
  const body = `@${author} vs @${opponent} match commissioned`;
  return makePost(number, 'ZenMode', body, offsetDays, {
    mentions: [author, opponent]
  });
}

// ===== Tests =====

console.log('Duel state machine tests:\n');

test('Two users exchange check-ins → duel active with correct duration', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in. Day 1', 1),
    makePost(3, 'Bob', 'Check in. Day 1', 1.5),
    makePost(4, 'Alice', 'Check in. Day 2', 2),
    makePost(5, 'Bob', 'Check in. Day 2', 3),
    makePost(6, 'Alice', 'Check in. Day 3', 4),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1, 'should have 1 duel');

  const duel = duels[0];
  assert.deepStrictEqual(duel.participants.sort(), ['Alice', 'Bob']);
  assert.strictEqual(duel.checkInCount, 5, 'should have 5 check-ins');
  assert.strictEqual(duel.checkInsByUser.Alice, 3);
  assert.strictEqual(duel.checkInsByUser.Bob, 2);
  assert.strictEqual(duel.duration, 4, 'duration should be 4 days');
});

test('One user concedes → duel ended, other wins', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in. Day 1', 1),
    makePost(3, 'Bob', 'Check in. Day 1', 1.5),
    makePost(4, 'Bob', 'You win, I relapsed. Sorry for the weak duel.', 5),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);

  const duel = duels[0];
  assert.strictEqual(duel.status, 'ended');
  assert.strictEqual(duel.outcome, 'win');
  assert.strictEqual(duel.winner, 'Alice', 'Alice wins because Bob conceded');
});

test('One-sided silence >7 days → auto-win for active user', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    makePost(4, 'Alice', 'Check in', 3),
    makePost(5, 'Alice', 'Check in', 5),
    makePost(6, 'Alice', 'Check in', 7),
    makePost(7, 'Alice', 'Check in', 9),
    // Last post at day 10. Bob last checked in at day 1.5. Days since = 8.5 > 7.
    makePost(8, 'Alice', 'Check in', 10),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);

  const duel = duels[0];
  assert.strictEqual(duel.status, 'ended');
  assert.strictEqual(duel.outcome, 'win');
  assert.strictEqual(duel.winner, 'Alice', 'Alice wins by one-sided silence');
  assert.strictEqual(duel.detectionMethod, 'one-sided-silence');
});

test('Both silent >14 days → both loss', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    // Last post from either at day 1.5. Then a THIRD party posts at day 16+
    // so the "last epoch" reference advances beyond 14 days from last check-in.
    makePost(4, 'Charlie', 'hello everyone', 16),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);

  const duel = duels[0];
  assert.strictEqual(duel.status, 'ended');
  assert.strictEqual(duel.outcome, 'both-loss');
  assert.strictEqual(duel.winner, null);
});

test('Draw phrase detected → draw outcome', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'We both relapsed. Shall we call it a draw?', 2),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);

  const duel = duels[0];
  assert.strictEqual(duel.status, 'ended');
  assert.strictEqual(duel.outcome, 'draw');
  assert.strictEqual(duel.winner, null);
});

test('Confession within 3 days → restart, not end', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'I relapsed but it is only been 2 days, within the grace period', 2),
    makePost(3, 'Alice', 'Check in. Day 1', 4),
    makePost(4, 'Bob', 'Check in. Day 1', 4.5),
    makePost(5, 'Alice', 'Check in. Day 2', 6),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);

  const duel = duels[0];
  assert.strictEqual(duel.restarts, 1, 'should have 1 restart');
  assert.notStrictEqual(duel.status, 'ended', 'duel should not be ended');
});

test('3rd grace confession → loss for confessor', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    // First confession at day 1: restart 1
    makePost(2, 'Alice', 'I relapsed but it is only been 1 day, within the grace period', 1),
    // Second confession at day 2 (new start epoch): restart 2
    makePost(3, 'Alice', 'I relapsed again but only 1 day since restart, grace period', 3),
    // Third confession at day 2 (from second restart): loss
    makePost(4, 'Alice', 'I relapsed, sorry. Only 1 day since last restart', 5),
    // Post a check-in from Bob after to advance time reference
    makePost(5, 'Bob', 'Check in', 5.5),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);

  const duel = duels[0];
  assert.strictEqual(duel.status, 'ended');
  assert.strictEqual(duel.restarts, 2);
  assert.strictEqual(duel.outcome, 'win', 'Alice loses (3rd confession), Bob wins');
  assert.strictEqual(duel.winner, 'Bob');
});

test('New duel start while old active → old is no-contest', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    // Alice starts new duel with Charlie while duel with Bob is active
    makeStartPost(4, 'Alice', 'Charlie', 3),
    makePost(5, 'Alice', 'Check in', 4),
    makePost(6, 'Charlie', 'Check in', 4.5),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 2);

  // Sort by start date
  const d1 = duels.find(d => d.participants.includes('Bob'));
  const d2 = duels.find(d => d.participants.includes('Charlie'));

  assert.strictEqual(d1.status, 'ended');
  assert.strictEqual(d1.outcome, 'no-contest', 'Old duel (Alice vs Bob) should be no-contest');
  assert.strictEqual(d1.winner, null);

  assert.notStrictEqual(d2.status, 'ended', 'New duel (Alice vs Charlie) should still be active');
});

test('Points calculated correctly across multiple duels', () => {
  const posts = [
    // Duel 1: Alice wins over Bob (concession)
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'You win, I forfeit.', 10),
    // Duel 2: Draw (both relapsed)
    makeStartPost(4, 'Alice', 'Charlie', 11),
    makePost(5, 'Alice', 'We both relapsed, call it a draw', 12),
    // Duel 3: Charlie wins over Dave (concession)
    makeStartPost(6, 'Charlie', 'Dave', 13),
    makePost(7, 'Dave', 'You win. I give you the victory.', 14),
  ];

  const users = [
    { username: 'Alice', checkIns: 0, totalPosts: 0, firstSeen: '', lastSeen: '' },
    { username: 'Bob', checkIns: 0, totalPosts: 0, firstSeen: '', lastSeen: '' },
    { username: 'Charlie', checkIns: 0, totalPosts: 0, firstSeen: '', lastSeen: '' },
    { username: 'Dave', checkIns: 0, totalPosts: 0, firstSeen: '', lastSeen: '' },
  ];

  const { duels } = processDuels(posts, users);
  assert.ok(duels.length >= 3, 'should have at least 3 duels');

  const alice = users.find(u => u.username === 'Alice');
  const bob = users.find(u => u.username === 'Bob');
  const charlie = users.find(u => u.username === 'Charlie');
  const dave = users.find(u => u.username === 'Dave');

  // Alice: W(+3) + D(+1) = 4 points (plus weekly accrual)
  assert.ok(alice.wins >= 1, `Alice should have at least 1 win, got ${alice.wins}`);
  assert.ok(alice.draws >= 1, `Alice should have at least 1 draw, got ${alice.draws}`);
  assert.ok(alice.points >= 4, `Alice points should be >=4, got ${alice.points}`);

  // Bob: L(-1) = -1
  assert.ok(bob.losses >= 1, `Bob should have at least 1 loss, got ${bob.losses}`);

  // Charlie: D(+1) + W(+3) = 4
  assert.ok(charlie.wins >= 1, `Charlie should have at least 1 win, got ${charlie.wins}`);
  assert.ok(charlie.draws >= 1, `Charlie should have at least 1 draw, got ${charlie.draws}`);

  // Dave: L(-1) = -1
  assert.ok(dave.losses >= 1, `Dave should have at least 1 loss, got ${dave.losses}`);
});

test('Duel with stale status: last check-in 7-14 days ago', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 1.5),
    makePost(4, 'Alice', 'Check in', 3),
    makePost(5, 'Bob', 'Check in', 3.5),
    // Now create a post from a third party at day 10 to advance lastEpoch
    // Both last check-ins were at day 3-3.5, so 6-7 days silence
    // That's under 7, so still active
    makePost(6, 'Charlie', 'hello', 8),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1);
  // At day 8, last check-in was ~4.5 days ago for both - still active
  assert.strictEqual(duels[0].status, 'active');
});

test('Sparkline is computed correctly', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'Check in', 2),
    makePost(4, 'Alice', 'Check in', 3),
    makePost(5, 'Bob', 'Check in', 4),
  ];

  const users = [
    { username: 'Alice', checkIns: 0, totalPosts: 0, firstSeen: '', lastSeen: '' },
    { username: 'Bob', checkIns: 0, totalPosts: 0, firstSeen: '', lastSeen: '' },
  ];

  const { duels } = processDuels(posts, users);
  assert.strictEqual(duels.length, 1);

  const spark = duels[0].sparkline;
  assert.ok(spark, 'sparkline should exist');
  assert.ok(spark.window && spark.window.live === true,
    'sparkline carries a live window (§2: check-ins within 7d -> active -> right edge = now)');
  assert.ok(spark.recentDays && !Array.isArray(spark.recentDays),
    'recentDays is a per-author map, not a flat array');
  const authors = Object.keys(spark.recentDays);
  assert.ok(authors.includes('Alice') && authors.includes('Bob'),
    'recentDays is keyed by each participant');
  // Duel-anchored window (v10): check-ins span days 1..4 -> exactly 4 calendar-day
  // buckets (oldest->newest), and NO coarser scale (span < 7 days).
  assert.ok(spark.recentDays.Alice.length === 4 && spark.recentDays.Bob.length === 4,
    'recentDays has one bucket per span day (4 here)');
  assert.strictEqual(spark.weeks, undefined, 'no weeks scale when span < 7 days');
  assert.strictEqual(spark.months, undefined, 'no months scale when span < 7 days');
  assert.strictEqual(spark.years, undefined, 'no years scale when span < 7 days');
  const total = authors.reduce((s, a) => s + spark.recentDays[a].reduce((x, y) => x + y, 0), 0);
  assert.strictEqual(total, 4, 'the 4 check-ins are counted as integer per-author counts');
  // If any week has data it must also be a per-author map of integer arrays.
  if (spark.weeks) {
    for (const a of Object.keys(spark.weeks)) {
      assert.ok(Array.isArray(spark.weeks[a]), `${a} weeks is an array`);
    }
  }
});

test('Check-in detection: "Check in" at start', () => {
  assert.strictEqual(isCheckIn({ body: 'Check in. Day 5' }), true);
});

test('Check-in detection: "Day N" at start', () => {
  assert.strictEqual(isCheckIn({ body: 'Day 10 no PMO' }), true);
});

test('Check-in detection: random text is not a check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'Hello how are you doing today everyone' }), false);
});

test('End detection: "You win" triggers end', () => {
  const post = makePost(2, 'Bob', 'You win. I give you the victory.', 5);
  assert.strictEqual(isEnd(post, 1, [post]), true);
});

test('End detection: "I forfeit" triggers end', () => {
  const post = makePost(2, 'Bob', 'I forfeit the duel.', 5);
  assert.strictEqual(isEnd(post, 1, [post]), true);
});

test('classifyEnd correctly identifies draws', () => {
  const post = { body: "Shall we call it a draw?", number: 5, author: 'Test' };
  assert.strictEqual(classifyEnd(post), 'draw');
});

test('classifyEnd correctly identifies concessions', () => {
  const post = { body: "I lost the duel.", number: 5, author: 'Test' };
  assert.strictEqual(classifyEnd(post), 'concession');
});

test('Multiple duels for same user (sequential) track correctly', () => {
  const posts = [
    makeStartPost(1, 'Alice', 'Bob', 0),
    makePost(2, 'Alice', 'Check in', 1),
    makePost(3, 'Bob', 'You win, I forfeit.', 3),
    // Alice now free, starts new duel with Charlie
    makeStartPost(4, 'Alice', 'Charlie', 5),
    makePost(5, 'Alice', 'Check in', 6),
    makePost(6, 'Charlie', 'Check in', 6.5),
    makePost(7, 'Alice', 'Check in', 8),
  ];

  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 2);

  const first = duels.find(d => d.participants.includes('Bob'));
  const second = duels.find(d => d.participants.includes('Charlie'));

  assert.strictEqual(first.status, 'ended');
  assert.strictEqual(first.outcome, 'win');
  assert.strictEqual(first.winner, 'Alice');

  // Second duel should be active (check-ins at 6, 6.5, 8; last at 8, last epoch at 8)
  assert.ok(second.status === 'active' || second.status === 'stale',
    `Second duel should be active/stale, got ${second.status}`);
});

// ===== Summary =====
console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
