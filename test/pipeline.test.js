#!/usr/bin/env node
'use strict';

const assert = require('assert');
const { isCheckIn, computeUsers } = require('../scripts/pipeline');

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

console.log('Pipeline tests:\n');

// ===== isCheckIn tests =====

test('Post starting with "Check in" is detected as check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'Check in' }), true);
});

test('Post starting with "Check in." is detected as check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'Check in. Day 5 clean.' }), true);
});

test('Post starting with "Checking in" is detected as check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'Checking in @opponent' }), true);
});

test('Post starting with "hello" is NOT a check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'hello everyone how are you' }), false);
});

test('Post starting with "Re: Check in" is detected as check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'Re: Check in day 10' }), true);
});

test('Post starting with "@user check in" is detected as check-in', () => {
  assert.strictEqual(isCheckIn({ body: '@opponent Check in. All good.' }), true);
});

test('Post starting with "Day 5" is detected as check-in', () => {
  assert.strictEqual(isCheckIn({ body: 'Day 5 no PMO. Feeling strong.' }), true);
});

test('Longer post with "will be checking in" excluded by future-plan guard', () => {
  // Must be 100-200 chars to bypass ciB and hit ciC exclusion
  const body = 'I will be checking in tomorrow since I am traveling today and will not have access to the forum until the evening when I get back to my hotel room.';
  assert.ok(body.length >= 100 && body.length < 200, `body length=${body.length} must be 100-200`);
  assert.strictEqual(isCheckIn({ body }), false);
});

test('Longer post with "going to check in" excluded by future-plan guard', () => {
  const body = 'I am going to check in later after I finish the work that I need to do tonight, so please do not worry about my streak as I am still clean and active.';
  assert.ok(body.length >= 100 && body.length < 200, `body length=${body.length} must be 100-200`);
  assert.strictEqual(isCheckIn({ body }), false);
});

test('Longer post with "check in if" excluded by future-plan guard', () => {
  const body = 'Could you let me know if you want to check in if we are still doing this duel? I am not sure whether you are still active or whether I should move on.';
  assert.ok(body.length >= 100 && body.length < 200, `body length=${body.length} must be 100-200`);
  assert.strictEqual(isCheckIn({ body }), false);
});

test('Short post with "check in" embedded is detected', () => {
  assert.strictEqual(isCheckIn({ body: 'Time to check in, day 14' }), true);
});

test('Long post without check-in markers is NOT a check-in', () => {
  const longBody = 'I have been thinking a lot about the duel rules and wanted to share my thoughts with everyone. The system we have works well for most people but there are edge cases that could be improved. Perhaps we should consider adding more flexibility to the grace period rules and also think about how to handle the situation where both fighters are inactive.';
  assert.strictEqual(isCheckIn({ body: longBody }), false);
});

// ===== computeUsers tests =====

test('computeUsers produces correct stats for known posts', () => {
  const posts = [
    { id: 1, number: 1, author: 'Alice', timestamp: '2024-01-01T10:00:00-0500', epoch: 1704124800, body: 'Welcome everyone!', quotes: [], mentions: [] },
    { id: 2, number: 2, author: 'Bob', timestamp: '2024-01-02T10:00:00-0500', epoch: 1704211200, body: 'Check in', quotes: [], mentions: [] },
    { id: 3, number: 3, author: 'Alice', timestamp: '2024-01-03T10:00:00-0500', epoch: 1704297600, body: 'Check in day 2', quotes: [], mentions: [] },
    { id: 4, number: 4, author: 'Bob', timestamp: '2024-01-04T10:00:00-0500', epoch: 1704384000, body: 'Check in day 2', quotes: [], mentions: [] },
    { id: 5, number: 5, author: 'Alice', timestamp: '2024-01-05T10:00:00-0500', epoch: 1704470400, body: 'hello everyone', quotes: [], mentions: [] },
  ];

  const users = computeUsers(posts);

  // Alice: 3 posts, 1 check-in (post 3), firstSeen 2024-01-01, lastSeen 2024-01-05
  const alice = users.find(u => u.username === 'Alice');
  assert.ok(alice, 'Alice exists in users');
  assert.strictEqual(alice.totalPosts, 3);
  assert.strictEqual(alice.checkIns, 1);
  assert.strictEqual(alice.firstSeen, '2024-01-01T10:00:00-0500');
  assert.strictEqual(alice.lastSeen, '2024-01-05T10:00:00-0500');

  // Bob: 2 posts, 2 check-ins
  const bob = users.find(u => u.username === 'Bob');
  assert.ok(bob, 'Bob exists in users');
  assert.strictEqual(bob.totalPosts, 2);
  assert.strictEqual(bob.checkIns, 2);
  assert.strictEqual(bob.firstSeen, '2024-01-02T10:00:00-0500');
  assert.strictEqual(bob.lastSeen, '2024-01-04T10:00:00-0500');
});

test('computeUsers sorts by checkIns descending', () => {
  const posts = [
    { id: 1, number: 1, author: 'LowPoster', timestamp: '2024-01-01T10:00:00-0500', epoch: 1704124800, body: 'hello', quotes: [], mentions: [] },
    { id: 2, number: 2, author: 'HighChecker', timestamp: '2024-01-01T10:00:00-0500', epoch: 1704124800, body: 'Check in', quotes: [], mentions: [] },
    { id: 3, number: 3, author: 'HighChecker', timestamp: '2024-01-02T10:00:00-0500', epoch: 1704211200, body: 'Check in', quotes: [], mentions: [] },
    { id: 4, number: 4, author: 'HighChecker', timestamp: '2024-01-03T10:00:00-0500', epoch: 1704297600, body: 'Check in', quotes: [], mentions: [] },
  ];

  const users = computeUsers(posts);
  assert.strictEqual(users[0].username, 'HighChecker');
  assert.strictEqual(users[1].username, 'LowPoster');
});

// ===== Summary =====

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
