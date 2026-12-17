'use strict';
// Tests for the pure status-composition logic (scripts/scrape-status.js).
const assert = require('assert');
const { composeStatus, newestPost } = require('../scripts/scrape-status.js');

const posts = [
  { id: 1, number: 10, epoch: 100 },
  { id: 2, number: 12, epoch: 120 },
  { id: 3, number: 11, epoch: 110 },
]; // 3 posts total, newest number = 12

// newestPost picks the max NUMBER (not last array element).
assert.strictEqual(newestPost(posts).number, 12);
assert.strictEqual(newestPost([]), null);
assert.strictEqual(newestPost(null), null);

// ok run: prev total 1 → newPosts delta = 3 - 1 = 2. lastPost permalink is canonical.
let s = composeStatus('ok', posts, { total: 1 }, 'TS');
assert.strictEqual(s.outcome, 'ok');
assert.strictEqual(s.total, 3);
assert.strictEqual(s.newPosts, 2);
assert.strictEqual(s.runAt, 'TS');
assert.strictEqual(s.lastPost.number, 12);
assert.ok(/\/post-2$/.test(s.lastPost.url), s.lastPost.url);

// first ever run (no previous status) → newPosts 0, never a bogus claim.
s = composeStatus('ok', posts, null, 'TS');
assert.strictEqual(s.newPosts, 0);

// error run → outcome error, newPosts 0, still reports the newest post we have.
s = composeStatus('error', posts, { total: 1 }, 'TS');
assert.strictEqual(s.outcome, 'error');
assert.strictEqual(s.newPosts, 0);
assert.strictEqual(s.lastPost.number, 12);

// shrink guard: total below previous total never yields negative newPosts.
s = composeStatus('ok', posts, { total: 5 }, 'TS');
assert.strictEqual(s.newPosts, 0);

// empty posts → no lastPost (footer omits the link).
s = composeStatus('ok', [], null, 'TS');
assert.strictEqual(s.lastPost, null);

console.log('  scrape-status: all assertions passed');
