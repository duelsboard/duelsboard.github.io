'use strict';
// Tests for the run-status footer wording (staleness.js runStatusText /
// updateFooterHTML): the four quiet states + the last-parsed-post link.
const assert = require('assert');
const { runStatusText, updateFooterHTML } = require('../staleness.js');

const now = new Date('2026-12-17T12:00:00Z');
const link = { id: 4179312, number: 2068, epoch: 1796994059, url: 'https://x/post-4179312' };

// ok + new posts
let s = { runAt: '2026-12-17T06:00:00Z', outcome: 'ok', newPosts: 14, lastPost: link };
assert.strictEqual(runStatusText(s, now).kind, 'ok');
assert.strictEqual(runStatusText(s, now).text, 'Updated 6h ago · 14 new posts');
let html = updateFooterHTML(s, now);
assert.ok(html.startsWith('Updated 6h ago · 14 new posts · last post: '), html);
assert.ok(html.includes('<a href="https://x/post-4179312" target="_blank" rel="noopener">Dec 11, 2026</a>'), html);

// ok + no new posts (a quiet day is ok, not an error)
s = { runAt: '2026-12-17T06:00:00Z', outcome: 'ok', newPosts: 0, lastPost: link };
assert.strictEqual(runStatusText(s, now).text, 'Updated 6h ago · no new posts');

// failed run (reason intentionally omitted)
s = { runAt: '2026-12-17T06:00:00Z', outcome: 'error', newPosts: 0, lastPost: link };
assert.strictEqual(runStatusText(s, now).kind, 'error');
assert.strictEqual(runStatusText(s, now).text, 'Ran 6h ago · update failed');
assert.ok(updateFooterHTML(s, now).includes('last post:'), 'error state still links the last post');

// cron itself not running (runAt older than the 48h job-stale cutoff)
s = { runAt: '2026-12-14T06:00:00Z', outcome: 'ok', newPosts: 0, lastPost: link }; // 3 days ago
assert.strictEqual(runStatusText(s, now).kind, 'notrun');
assert.strictEqual(runStatusText(s, now).text, 'No update since Dec 14');

// missing / unreadable status
assert.strictEqual(runStatusText(null, now).kind, 'unavailable');
assert.strictEqual(runStatusText({ outcome: 'ok' }, now).kind, 'unavailable');

// link only appears when lastPost exists
assert.ok(!updateFooterHTML({ runAt: '2026-12-17T06:00:00Z', outcome: 'ok', newPosts: 1, lastPost: null }, now).includes('last post:'));

console.log('  footer-status: all assertions passed');
