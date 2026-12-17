'use strict';
// Guards the quote-led body fix: a post whose bbWrapper opens with a
// blockquote ("X said:") followed by the author's own reply must yield the
// FULL reply, not just the quote attribution. Regression that hid the
// ZenMode<->Chrispl duel offer because the duel words lived in the reply that
// the old non-greedy capture dropped.
const assert = require('assert');
const { extractPosts, bodyVariants } = require('../scripts/scrape.js');

// Number/timestamp/username anchors mirror live XenForo so extractPosts accepts
// the post (number regex needs the literal \n<TAB>#N\n<TAB></a> shape).
function post({ author, id, number, uid, epoch, bodyInner }) {
  const datetime = '2026-12-14T06:04:45-0500';
  return [
    `<article class="message message--post js-post" data-author="${author}" data-content="post-${id}">`,
    `  <a href="/p/${id}" rel="nofollow">\n\t\t\t\t#${number}\n\t\t\t</a>`,
    `  <time datetime="${datetime}" data-timestamp="${epoch}">t</time>`,
    `  <a class="username " dir="auto" data-user-id="${uid}">${author}</a>`,
    `  <article class="message-body js-selectToQuote"><div itemprop="text">`,
    `    <div class="bbWrapper">${bodyInner}</div>`,
    `    <div class="js-selectToQuoteEnd">&nbsp;</div>`,
    `  </div></article>`,
    `  <footer class="message-footer">You must log in or register to reply here. Prev Next Share Reactions</footer>`,
    `</article>`,
  ].join('\n');
}

const QUOTE_LED = post({
  author: 'ZenMode', id: 4180050, number: 2074, uid: 339631, epoch: 1797246285,
  bodyInner:
    '<blockquote data-attributes="member: 118213" data-quote="Chrispl" data-source="post: 4179776" ' +
    'class="bbCodeBlock bbCodeBlock--quote"><div class="bbCodeBlock-title">' +
    '<a href="/q" class="bbCodeBlock-sourceJump">Chrispl said:</a></div>' +
    '<div class="bbCodeBlock-content"><div class="bbCodeBlock-expandContent">I relapsed, day 0.</div>' +
    '<div class="bbCodeBlock-expandLink">Click to expand...</div></div></blockquote>' +
    'Sorry to hear that. Im also on day 0, shall we duel',
});

const PLAIN = post({
  author: 'luxtorpeda', id: 4179738, number: 2071, uid: 482902, epoch: 1797146033,
  bodyInner: '@bluedragon9 check in',
});

const html = QUOTE_LED + '\n' + PLAIN;
const posts = extractPosts(html);
assert.strictEqual(posts.length, 2, 'both posts parsed');
const byId = new Map(posts.map(p => [p.id, p]));

const quote = byId.get(4180050);
// The reply that follows the blockquote must survive — this is the fix.
assert.strictEqual(quote.body, 'Sorry to hear that. Im also on day 0, shall we duel',
  'quote-led post must return the full author reply');
assert.ok(!/said:/.test(quote.body), 'quote attribution must not remain in the body');
// Footer/nav must never be swallowed into the body.
assert.ok(!/log in|Prev|Next|Share|Reactions/.test(quote.body), 'trailing nav must not leak into body');
assert.deepStrictEqual(quote.quotes, [{ userId: 118213, author: 'Chrispl', postId: 4179776 }],
  'the leading blockquote is still recorded as a quote');

// Plain posts are unchanged by the fix.
assert.strictEqual(byId.get(4179738).body, '@bluedragon9 check in', 'plain post body unchanged');

// bodyVariants shows the fix directly: legacy (first inner </div>) truncated to
// the attribution, the corrected capture recovered the reply.
const v = bodyVariants(QUOTE_LED.slice(QUOTE_LED.indexOf('<article class="message message--post')));
assert.strictEqual(v.legacyBody, 'Chrispl said:', 'legacy capture reproduces the truncation');
assert.strictEqual(v.body, 'Sorry to hear that. Im also on day 0, shall we duel', 'fixed capture yields the full reply');

console.log('  scrape-quote-body: all assertions passed');
