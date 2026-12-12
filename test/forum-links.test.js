'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeDuels, processDuels, buildPostRef, THREAD_PERMALINK_BASE } = require('../scripts/duels');
const { computeUsers } = require('../scripts/pipeline');

const PROFILE_BASE = 'https://forum.nofap.com/members/.';

// ===== forumProfileUrl =====

test('forumProfileUrl constructed correctly for userId 339631', () => {
  const posts = [
    { id: 1, number: 1, author: 'Alice', userId: 339631, timestamp: '2024-01-01T00:00:00-0400', epoch: 1704067200, body: 'check in day 1', quotes: [], mentions: [] },
  ];
  const users = computeUsers(posts);
  assert.equal(users[0].forumProfileUrl, 'https://forum.nofap.com/members/.339631/');
});

test('forumProfileUrl is null for userId 0 (deleted accounts)', () => {
  const posts = [
    { id: 2, number: 2, author: 'Deleted Account', userId: 0, timestamp: '2024-01-01T00:00:00-0400', epoch: 1704067200, body: 'check in day 1', quotes: [], mentions: [] },
  ];
  const users = computeUsers(posts);
  assert.equal(users[0].forumProfileUrl, null);
});

// ===== buildPostRef =====

test('buildPostRef produces correct structure', () => {
  const post = { id: 3782900, number: 1, author: 'ZenMode', body: 'hello world', timestamp: '2024-04-28T13:52:55-0400' };
  const ref = buildPostRef(post);
  assert.equal(ref.postId, 3782900);
  assert.equal(ref.postNumber, 1);
  assert.equal(ref.author, 'ZenMode');
  assert.equal(ref.text, 'hello world');
  assert.equal(ref.permalink, THREAD_PERMALINK_BASE + '3782900');
  assert.equal(ref.timestamp, '2024-04-28T13:52:55-0400');
});

test('buildPostRef returns null for null input', () => {
  assert.equal(buildPostRef(null), null);
});

// ===== startPost and endPost on duels =====

test('duel has startPost from triggering post', () => {
  const posts = [
    { id: 100, number: 10, author: 'ZenMode', userId: 1, timestamp: '2024-05-01T12:00:00-0400', epoch: 1714608000,
      body: 'Alice vs Bob begins. Game on!', quotes: [], mentions: [{ userId: 2, name: 'Alice' }, { userId: 3, name: 'Bob' }] },
    { id: 101, number: 11, author: 'Alice', userId: 2, timestamp: '2024-05-01T13:00:00-0400', epoch: 1714611600,
      body: 'Check in day 1', quotes: [], mentions: [] },
    { id: 102, number: 12, author: 'Bob', userId: 3, timestamp: '2024-05-01T14:00:00-0400', epoch: 1714615200,
      body: 'Check in day 1', quotes: [], mentions: [] },
  ];
  const users = [
    { username: 'Alice', userId: 2 }, { username: 'Bob', userId: 3 }, { username: 'ZenMode', userId: 1 },
  ];
  const { duels } = processDuels(posts, users);
  const duel = duels[0];
  assert.ok(duel.startPost, 'duel should have startPost');
  assert.equal(duel.startPost.postId, 100);
  assert.equal(duel.startPost.author, 'ZenMode');
  assert.equal(duel.startPost.postNumber, 10);
  assert.equal(duel.startPost.permalink, THREAD_PERMALINK_BASE + '100');
});

test('duel ended by concession has endPost', () => {
  const posts = [
    { id: 200, number: 20, author: 'ZenMode', userId: 1, timestamp: '2024-06-01T12:00:00-0400', epoch: 1717286400,
      body: 'Alice vs Bob begins. Game on!', quotes: [], mentions: [{ userId: 2, name: 'Alice' }, { userId: 3, name: 'Bob' }] },
    { id: 201, number: 21, author: 'Alice', userId: 2, timestamp: '2024-06-02T12:00:00-0400', epoch: 1717372800,
      body: 'Check in day 1', quotes: [], mentions: [] },
    { id: 202, number: 22, author: 'Bob', userId: 3, timestamp: '2024-06-03T12:00:00-0400', epoch: 1717459200,
      body: 'You win, I relapsed and lost the duel', quotes: [], mentions: [] },
  ];
  const users = [
    { username: 'Alice', userId: 2 }, { username: 'Bob', userId: 3 }, { username: 'ZenMode', userId: 1 },
  ];
  const { duels } = processDuels(posts, users);
  const duel = duels[0];
  assert.equal(duel.status, 'ended');
  assert.ok(duel.endPost, 'ended duel should have endPost');
  assert.equal(duel.endPost.postId, 202);
  assert.equal(duel.endPost.author, 'Bob');
  assert.equal(duel.endPost.permalink, THREAD_PERMALINK_BASE + '202');
});

test('active duel has endPost null', () => {
  const posts = [
    { id: 300, number: 30, author: 'ZenMode', userId: 1, timestamp: '2024-07-01T12:00:00-0400', epoch: 1719878400,
      body: 'Alice vs Bob begins. Game on!', quotes: [], mentions: [{ userId: 2, name: 'Alice' }, { userId: 3, name: 'Bob' }] },
    { id: 301, number: 31, author: 'Alice', userId: 2, timestamp: '2024-07-01T13:00:00-0400', epoch: 1719882000,
      body: 'Check in day 1', quotes: [], mentions: [] },
    { id: 302, number: 32, author: 'Bob', userId: 3, timestamp: '2024-07-01T14:00:00-0400', epoch: 1719885600,
      body: 'Check in day 1', quotes: [], mentions: [] },
    { id: 303, number: 33, author: 'Alice', userId: 2, timestamp: '2024-07-02T12:00:00-0400', epoch: 1719968400,
      body: 'Check in day 2', quotes: [], mentions: [] },
    { id: 304, number: 34, author: 'Bob', userId: 3, timestamp: '2024-07-02T13:00:00-0400', epoch: 1719972000,
      body: 'Check in day 2', quotes: [], mentions: [] },
  ];
  const users = [
    { username: 'Alice', userId: 2 }, { username: 'Bob', userId: 3 }, { username: 'ZenMode', userId: 1 },
  ];
  const { duels } = processDuels(posts, users);
  const duel = duels[0];
  // Should be active or stale (recent posts), not ended
  assert.ok(duel.status === 'active' || duel.status === 'stale', 'duel should be active/stale, got: ' + duel.status);
  assert.equal(duel.endPost, null);
  assert.ok(duel.startPost);
  assert.equal(duel.startPost.postId, 300);
});

test('silence-based end has endPost from winner last post', () => {
  // Alice keeps checking in, Bob goes silent for 8+ days → Alice wins by silence
  const base = 1720000000;
  const DAY = 86400;
  const posts = [
    { id: 400, number: 40, author: 'ZenMode', userId: 1, timestamp: '2024-07-03T12:00:00-0400', epoch: base,
      body: 'Alice vs Bob begins. Game on!', quotes: [], mentions: [{ userId: 2, name: 'Alice' }, { userId: 3, name: 'Bob' }] },
    { id: 401, number: 41, author: 'Alice', userId: 2, timestamp: '2024-07-03T13:00:00-0400', epoch: base + 3600,
      body: 'Check in day 1', quotes: [], mentions: [] },
    { id: 402, number: 42, author: 'Bob', userId: 3, timestamp: '2024-07-03T14:00:00-0400', epoch: base + 7200,
      body: 'Check in day 1', quotes: [], mentions: [] },
    // Alice keeps checking in for 10 days
    { id: 403, number: 43, author: 'Alice', userId: 2, timestamp: '2024-07-10T12:00:00-0400', epoch: base + 7 * DAY,
      body: 'Check in day 7', quotes: [], mentions: [] },
    { id: 404, number: 44, author: 'Alice', userId: 2, timestamp: '2024-07-14T12:00:00-0400', epoch: base + 11 * DAY,
      body: 'Check in day 11', quotes: [], mentions: [] },
  ];
  const users = [
    { username: 'Alice', userId: 2 }, { username: 'Bob', userId: 3 }, { username: 'ZenMode', userId: 1 },
  ];
  const { duels } = processDuels(posts, users);
  const duel = duels[0];
  assert.equal(duel.status, 'ended');
  assert.equal(duel.winner, 'Alice');
  assert.equal(duel.detectionMethod, 'one-sided-silence');
  assert.ok(duel.endPost, 'silence-end should have endPost');
  assert.equal(duel.endPost.author, 'Alice');
  assert.equal(duel.endPost.postId, 404);
  assert.equal(duel.endPost.permalink, THREAD_PERMALINK_BASE + '404');
});
