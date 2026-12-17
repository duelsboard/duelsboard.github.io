'use strict';
// Guards the parse-drift detector (messageBodyCount must count post bodies on
// BOTH the old <div class="message-body"> markup and the current
// <article class="message-body ..."> markup) and the canonical post permalink.
const assert = require('assert');
const { messageBodyCount, postPermalink, THREAD_BASE } = require('../scripts/scrape.js');

// Old XenForo markup
const OLD = '<div class="message-body"><div class="bbWrapper">hi</div></div>';
// Current XenForo markup (class drifted to message-body js-selectToQuote, tag to article)
const NEW = '<article class="message-body js-selectToQuote"><div itemprop="text"><div class="bbWrapper">check in</div></div></article>';
// Attribute order / extra attrs must still be counted by the message-body class.
const DRIFTED = '<article data-content="post-9" class="message js-selectToQuote message-body foo">x</article>';

assert.strictEqual(messageBodyCount(OLD), 1, 'old div markup counted');
assert.strictEqual(messageBodyCount(NEW), 1, 'new article markup counted');
assert.strictEqual(messageBodyCount(DRIFTED), 1, 'class-anywhere counted');
assert.strictEqual(messageBodyCount(OLD + NEW + DRIFTED), 3, 'counts every body');
assert.strictEqual(messageBodyCount('<div class="message">no body here</div>'), 0, 'no false count');
assert.strictEqual(messageBodyCount(''), 0, 'empty page not flagged');

assert.strictEqual(postPermalink(500), `${THREAD_BASE}/post-500`);

// The parse-drift tripwire must PROPAGATE out of scrape() (not be swallowed by
// the per-page catch) so a markup change fails the run. A fake fetch returns
// markup that has a message-body container but no post anchors → 0 parsed, >0
// bodies. scrape() throws before any write, so this never touches posts.json.
const { scrape } = require('../scripts/scrape.js');
const DRIFT = '<article class="message-body js-selectToQuote"><div class="bbWrapper">hi</div></article>';
(async () => {
  await assert.rejects(
    () => scrape(1, async () => DRIFT),
    /post bodies but 0 parsed/,
    'drifted markup must make scrape() reject so the run fails'
  );
  console.log('  scrape-health: all assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });
