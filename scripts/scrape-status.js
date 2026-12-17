#!/usr/bin/env node
'use strict';

/*
 * scrape-status.js — record the pipeline's own run outcome so the site footer can
 * report it truthfully. Written by the cron on EVERY run, success or failure:
 *
 *   node scripts/scrape-status.js ok       # after scrape + pipeline succeed
 *   node scripts/scrape-status.js error    # on any failure (cron `if: failure()`)
 *
 * It reads the CURRENT data/posts.json (which on a failed run is simply the last
 * good scrape, so the footer still shows the newest post we actually have) and
 * the previous data/scrape-status.json (to compute the new-posts delta), then
 * writes data/scrape-status.json:
 *
 *   { runAt, outcome: "ok"|"error", total, newPosts,
 *     lastPost: { id, number, epoch, url } }
 *
 * A quiet day is { outcome:"ok", newPosts:0 } — NOT an error. A broken scrape now
 * throws (see scrape.js parse-drift tripwire) so the cron records outcome:"error".
 */

const fs = require('fs');
const path = require('path');
const { postPermalink } = require('./scrape.js');

const DATA_DIR = path.join(__dirname, '..', 'data');
const POSTS_PATH = path.join(DATA_DIR, 'posts.json');
const STATUS_PATH = path.join(DATA_DIR, 'scrape-status.json');

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; }
}

function newestPost(posts) {
  if (!Array.isArray(posts) || posts.length === 0) return null;
  let best = posts[0];
  for (const p of posts) if (p && p.number > best.number) best = p;
  return best || null;
}

// Pure: given outcome, the posts array, the previous status (or null), and a run
// timestamp, produce the status object. No I/O — unit-testable in isolation.
function composeStatus(outcome, posts, prev, nowIso) {
  const total = Array.isArray(posts) ? posts.length : 0;
  const last = newestPost(posts);
  // Delta is only meaningful for a successful run that changed posts.json.
  const newPosts = outcome === 'ok' && prev && typeof prev.total === 'number'
    ? Math.max(0, total - prev.total)
    : 0;
  return {
    runAt: nowIso,
    outcome: outcome === 'error' ? 'error' : 'ok',
    total,
    newPosts,
    lastPost: last
      ? { id: last.id, number: last.number, epoch: last.epoch, url: postPermalink(last.id) }
      : null,
  };
}

function buildStatus(outcome) {
  const posts = readJsonSafe(POSTS_PATH) || [];
  const prev = readJsonSafe(STATUS_PATH);
  return composeStatus(outcome, posts, prev, new Date().toISOString());
}

function writeStatus(outcome) {
  const status = buildStatus(outcome);
  fs.writeFileSync(STATUS_PATH, JSON.stringify(status, null, 2) + '\n');
  console.log(`scrape-status: ${status.outcome} (total ${status.total}, new ${status.newPosts}, last #${status.lastPost ? status.lastPost.number : 'none'}) → ${STATUS_PATH}`);
  return status;
}

// CLI
if (require.main === module) {
  const outcome = (process.argv[2] || 'ok').toLowerCase() === 'error' ? 'error' : 'ok';
  try {
    writeStatus(outcome);
  } catch (err) {
    // Never let status recording itself crash the deploy path.
    console.error('scrape-status failed to write:', err.message);
  }
}

module.exports = { composeStatus, buildStatus, writeStatus, newestPost };
