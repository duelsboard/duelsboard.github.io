#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const THREAD_BASE = 'https://forum.nofap.com/index.php?threads/the-duels-of-nofap-championships.359161';
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const DELAY_MS = 2000; // Politeness delay between requests
const OUTPUT_PATH = path.join(__dirname, '..', 'data', 'posts.json');

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// XenForo pagination is `/page-N` (hyphen). Page 1 redirects to the bare thread
// URL, so request that directly. Follows up to 3 redirects for robustness.
function fetchPage(page, redirectsLeft = 3) {
  const url = page === 1 ? `${THREAD_BASE}/` : `${THREAD_BASE}/page-${page}`;
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': USER_AGENT } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume();
        const loc = res.headers.location;
        const next = loc.startsWith('http') ? loc : `https://forum.nofap.com${loc}`;
        https.get(next, { headers: { 'User-Agent': USER_AGENT } }, r2 => {
          if (r2.statusCode === 404) { r2.resume(); resolve(null); return; }
          if (r2.statusCode !== 200) { r2.resume(); reject(new Error(`HTTP ${r2.statusCode} for ${next}`)); return; }
          let d = '';
          r2.on('data', c => d += c);
          r2.on('end', () => resolve(d));
          r2.on('error', reject);
        }).on('error', reject);
        return;
      }
      if (res.statusCode === 404) {
        resolve(null);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} for page ${page}`));
        return;
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// Iterates each post on a page as { author, postId, articleHtml }, where
// articleHtml spans from this post's anchor to the next message article (or the
// end of the messages). Shared by extractPosts and backfillTruncatedBodies so
// both parse the identical article slice.
function* postSlices(html) {
  const postRe = /data-author="([^"]*)"[^>]*?data-content="post-(\d+)"/g;
  for (const match of html.matchAll(postRe)) {
    const startIdx = match.index;
    const nextArticle = html.indexOf('<article class="message message--post', startIdx + 10);
    yield {
      author: match[1],
      postId: parseInt(match[2], 10),
      articleHtml: html.slice(startIdx, nextArticle === -1 ? undefined : nextArticle),
    };
  }
}

function extractPosts(html) {
  const posts = [];

  for (const { author, postId, articleHtml } of postSlices(html)) {
    // Post number: #N with optional comma thousands separator
    const numMatch = articleHtml.match(/nofollow">\n(?:\t)+#([0-9,]+)\n(?:\t)*<\/a>/);
    const number = numMatch ? parseInt(numMatch[1].replace(/,/g, ''), 10) : null;

    // Timestamp
    const timeMatch = articleHtml.match(/datetime="([^"]+)"\s+data-timestamp="(\d+)"/);
    const timestamp = timeMatch ? timeMatch[1] : null;
    const epoch = timeMatch ? parseInt(timeMatch[2], 10) : null;

    // User ID
    const uidMatch = articleHtml.match(/class="username\s*" dir="auto" data-user-id="(\d+)"/);
    const userId = uidMatch ? parseInt(uidMatch[1], 10) : null;

    // Body: the complete bbWrapper content (author's reply after any leading
    // blockquote), cleaned by stripHtml. See bodyVariants() for the capture.
    const { body } = bodyVariants(articleHtml);

    // Quotes
    const quotes = [];
    const quoteRe = /data-attributes="member: (\d+)" data-quote="([^"]*)" data-source="post: (\d+)"/g;
    for (const qm of articleHtml.matchAll(quoteRe)) {
      quotes.push({ userId: parseInt(qm[1], 10), author: qm[2], postId: parseInt(qm[3], 10) });
    }

    // Mentions
    const mentions = [];
    const mentionRe = /data-user-id="(\d+)" data-username="@([^"]*)"/g;
    for (const mm of articleHtml.matchAll(mentionRe)) {
      mentions.push({ userId: parseInt(mm[1], 10), username: mm[2] });
    }

    if (number !== null && timestamp !== null && body) {
      posts.push({ id: postId, number, author, userId, timestamp, epoch, body, quotes, mentions });
    }
  }

  return posts;
}

function stripHtml(html) {
  let text = html;
  // Remove blockquotes/quoted content
  text = text.replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '');
  text = text.replace(/<div class="bbCodeBlock[\s\S]*?<\/div>\s*<\/div>/gi, '');
  // Replace <br /> with newline
  text = text.replace(/<br\s*\/?>/gi, '\n');
  // Replace smilies with their shortname
  text = text.replace(/<img class="smilie"[^>]*data-shortname="([^"]*)"[^>]*>/gi, '$1');
  // Strip remaining tags
  text = text.replace(/<[^>]+>/g, '');
  // Decode HTML entities
  text = text
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<');
  // Trim
  return text.trim();
}

// Two captures of the SAME message-body, both bounded at the END of the body.
//  - body:       the COMPLETE bbWrapper content. A post that opens with a
//                blockquote nests several </div>s (title, content, expand link)
//                BEFORE the author's reply, so the capture must run to the body
//                end — the post's js-selectToQuoteEnd marker (or, on older
//                markup, the triple-close) — not stop at the first inner </div>.
//                stripHtml then drops the quoted blockquote, leaving the reply.
//  - legacyBody: what the ORIGINAL (pre-fix) non-greedy capture produced, which
//                stopped at the first inner </div> and so kept only the quote
//                attribution ("X said:"), dropping the reply. Retained ONLY so
//                backfillTruncatedBodies() can prove a stored body was a
//                truncation of the old capture before repairing it; unused in
//                the scrape path.
// Both match the container by its message-body class on either tag, tolerant of
// attribute order — the parser drift that silently froze the scrape 2026-12-11.
function bodyVariants(articleHtml) {
  const full = /<(?:div|article)\b[^>]*class="[^"]*message-body[^"]*"[^>]*>[\s\S]*?<div class="bbWrapper">([\s\S]*?)(?:<div class="js-selectToQuoteEnd"|<\/div>\s*<\/div>\s*<\/div>)/;
  const legacy = /<(?:div|article)\b[^>]*class="[^"]*message-body[^"]*"[^>]*>[\s\S]*?<div class="bbWrapper">([\s\S]*?)<\/div>[\s\S]*?(?:<div class="js-selectToQuoteEnd"|<\/div>\s*<\/div>\s*<\/div>)/;
  const m = articleHtml.match(full);
  const lm = articleHtml.match(legacy);
  return {
    body: m ? stripHtml(m[1]) : '',
    legacyBody: lm ? stripHtml(lm[1]) : '',
  };
}

async function scrape(lastPage, fetchImpl) {
  // fetchImpl lets tests drive the crawl without network (defaults to the real
  // page fetch). The parse-drift tripwire must propagate out of this function to
  // fail the run, so tests assert it rejects on drifted markup.
  const _fetch = fetchImpl || fetchPage;
  // Re-scrape the last page (it may be a partial page still receiving new
  // posts) rather than skipping past it; dedup by post id handles overlap.
  const startPage = lastPage ? lastPage : 1;
  let allPosts = [];

  // Load existing posts if incremental
  if (lastPage && fs.existsSync(OUTPUT_PATH)) {
    allPosts = JSON.parse(fs.readFileSync(OUTPUT_PATH, 'utf8'));
  }

  console.log(`Scraping from page ${startPage}...`);
  let page = startPage;
  let consecutiveMisses = 0;
  // Ids we already hold. XenForo serves the LAST page's content for any over-range
  // /page-N request (it clamps instead of 404ing), so a page can parse posts that
  // are all duplicates. Progress is "new ids," not "any posts" — otherwise the
  // crawl never terminates once parsing works (the article-tag bug used to mask
  // this by parsing 0 and bumping misses).
  const knownIds = new Set(allPosts.map(p => p.id));

  while (consecutiveMisses < 2) {
    try {
      const html = await _fetch(page);
      if (html === null) {
        consecutiveMisses++;
        page++;
        continue;
      }
      const posts = extractPosts(html);
      if (posts.length === 0) {
        // A page that clearly contains post bodies but yields none means the
        // markup parser is broken — fail loudly so the run is marked FAILED
        // (and the footer reports it) instead of silently rewriting posts.json
        // unchanged, which is exactly how the scrape froze on 2026-12-11.
        const bodies = messageBodyCount(html);
        if (bodies > 0) {
          const drift = new Error(`scrape: page ${page} has ${bodies} post bodies but 0 parsed — page format may have changed`);
          drift.parseDrift = true; // must not be swallowed by the per-page catch below
          throw drift;
        }
        consecutiveMisses++;
      } else {
        const newPosts = posts.filter(p => !knownIds.has(p.id));
        if (newPosts.length === 0) {
          // Page parsed posts but added none new → we've walked into the clamped
          // tail beyond the last real page. Count it as a miss and stop.
          consecutiveMisses++;
        } else {
          consecutiveMisses = 0;
          for (const p of newPosts) knownIds.add(p.id);
          allPosts = allPosts.concat(newPosts);
          console.log(`Page ${page}: ${posts.length} parsed, ${newPosts.length} new (total: ${allPosts.length})`);
        }
      }
    } catch (err) {
      // A markup-drift failure is fatal (it means we'd silently freeze the data),
      // so let it propagate and fail the run. A genuine transient page/network
      // error just counts as a miss, as before.
      if (err && err.parseDrift) throw err;
      console.error(`Error on page ${page}: ${err.message}`);
      consecutiveMisses++;
    }
    page++;
    await sleep(DELAY_MS);
  }

  // Sort by number and deduplicate by id
  const seen = new Set();
  allPosts = allPosts.filter(p => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  }).sort((a, b) => a.number - b.number);

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(allPosts, null, 2) + '\n');
  console.log(`Scrape complete: ${allPosts.length} posts → ${OUTPUT_PATH}`);
  return { totalPosts: allPosts.length, lastPage: page - consecutiveMisses - 1 };
}

// One-time repair of bodies stored by the pre-fix (truncating) capture. A post
// that opened with a blockquote was stored with only the quote attribution
// ("X said:"); a normal incremental re-scrape cannot fix this, because dedup
// keeps the FIRST occurrence by id and existing posts load first. This fetches
// only [startPage..endPage] and, for each ALREADY-STORED post whose stored body
// is EXACTLY what the old capture produced from the same article, replaces ONLY
// that body with the corrected full text. Every other field of every post, and
// every post not affected by the bug, is left byte-identical — so a forum edit
// on an unrelated post (its mentions/text drifting since the stored scrape) is
// never silently overwritten. Writes posts.json in place.
async function backfillTruncatedBodies({ startPage, endPage, fetchImpl, outputPath } = {}) {
  const _fetch = fetchImpl || fetchPage;
  const outPath = outputPath || OUTPUT_PATH;
  const posts = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  const index = new Map(posts.map((p, i) => [p.id, i]));
  let checked = 0, repaired = 0;
  for (let page = startPage; page <= endPage; page++) {
    const html = await _fetch(page);
    if (html === null || html === undefined) continue;
    for (const { postId, articleHtml } of postSlices(html)) {
      const i = index.get(postId);
      if (i === undefined) continue;            // only repair already-stored posts
      checked++;
      const { body, legacyBody } = bodyVariants(articleHtml);
      const stored = posts[i];
      // stored.body === legacyBody proves the stored value came from the buggy
      // capture; body !== stored.body means the fix actually recovers text.
      if (body && body !== stored.body && stored.body === legacyBody) {
        stored.body = body;                      // body-only; keep every other field
        repaired++;
        console.log(`  repaired #${stored.number}: ${JSON.stringify(stored.body)}`);
      }
    }
    await sleep(DELAY_MS);
  }
  fs.writeFileSync(outPath, JSON.stringify(posts, null, 2) + '\n');
  console.log(`Backfill complete: checked ${checked}, repaired ${repaired} → ${outPath}`);
  return { checked, repaired };
}

// Counts post-body containers on a page, matching the message-body class on
// either a <div> or <article> (tolerant of attribute order). Used by the parse-
// drift tripwire: a page with bodies but zero parsed posts means the extractor
// broke. A genuinely empty/final page has 0 → not flagged.
function messageBodyCount(html) {
  return (html.match(/<(?:div|article)\b[^>]*class="[^"]*message-body[^"]*"/g) || []).length;
}

function postPermalink(postId) {
  // XenForo canonical permalink for a post id (redirects to the right page and
  // highlights the post). This is the same form the forum's own "#N" links use.
  return `${THREAD_BASE}/post-${postId}`;
}

// CLI
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] === '--backfill') {
    // node scrape.js --backfill <startPage> [endPage]   (endPage defaults to startPage)
    const startPage = parseInt(args[1], 10);
    const endPage = args[2] !== undefined ? parseInt(args[2], 10) : startPage;
    if (!Number.isFinite(startPage)) {
      console.error('Usage: node scrape.js --backfill <startPage> [endPage]');
      process.exit(2);
    }
    backfillTruncatedBodies({ startPage, endPage }).catch(err => {
      console.error('Backfill failed:', err.message);
      process.exit(1);
    });
  } else {
    const lastPageArg = args[0] ? parseInt(args[0], 10) : null;
    scrape(lastPageArg).catch(err => {
      console.error('Scrape failed:', err.message);
      process.exit(1);
    });
  }
}

module.exports = { scrape, extractPosts, stripHtml, postPermalink, messageBodyCount, bodyVariants, postSlices, backfillTruncatedBodies, THREAD_BASE };
