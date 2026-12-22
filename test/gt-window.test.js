#!/usr/bin/env node
'use strict';

// Tests for scripts/gt-window.js — the GT<->corpus join, the derived page formula with its GT-anchored
// fallback, the two-tier corpus/window split, and the window-edge/ref tagging.
//
// All synthetic cases run on test/gt-harness-fixture.js with daySpacing = 5, i.e. FIVE POSTS PER FORUM DAY.
// That decouples the forum day from the post number on purpose: #61..#65 then share one epoch, so an EPOCH cut
// and a post-NUMBER cut land in different places and the corpus/window tiers are two genuinely different sets
// rather than one cut written twice. The last test covers the real files.
//
// Fixture convention: post id = 3_000_000 + post number. Ids and numbers are different coordinate systems on
// purpose — the GT join goes by post ID while every matching key is a post NUMBER, so a fixture where they
// were equal would let a wrong join pass unnoticed.

const assert = require('assert');
const {
  buildWindow, derivedPage, gtAnchoredBoundaries, formulaMismatches, POSTS_PER_PAGE,
} = require('../scripts/gt-window');
const { mk, gtEvent, gt, BASE, DAY, idOf } = require('./gt-harness-fixture');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name); console.error('    ' + e.message); }
}

const SPACING = 5;
const post = number => mk(number, 'Alpha', 'post ' + number, { daySpacing: SPACING });
// A GT check-in citing post `number` on page `page`. daySpacing is passed through so the event's stamped date
// follows the same day rule as the cited corpus post: the two cannot drift apart by construction.
const checkIn = (id, number, page) =>
  gtEvent(id, 'D1', number, 'checkin', 'Alpha', page, { daySpacing: SPACING });

console.log('gt-window tests:\n');

// ===== the derived page formula =====

test('derivedPage is XenForo 20-per-page over the 1-based post number', () => {
  assert.strictEqual(derivedPage(post(1)), 1, 'post 1 is on page 1');
  assert.strictEqual(derivedPage(post(20)), 1, 'the 20th post is still page 1');
  assert.strictEqual(derivedPage(post(21)), 2, 'post 21 opens page 2');
  assert.strictEqual(derivedPage(post(41)), 3);
  assert.strictEqual(derivedPage(post(61)), 4);
  assert.strictEqual(POSTS_PER_PAGE, 20, 'the page size the formula assumes is recorded');
});

// ===== GT calibration + the anchored fallback =====

// 90 posts; GT cites one post per page and labels it.
function fixture(overrides = {}) {
  const posts = [];
  for (let n = 1; n <= 90; n++) posts.push(post(n));
  const events = overrides.events || [
    checkIn('E1', 2, 1), checkIn('E2', 22, 2), checkIn('E3', 42, 3), checkIn('E4', 61, 4),
  ];
  return { gt: gt(overrides.pages || 4, { D1: ['Alpha', 'Bravo'] }, events), posts };
}

test('calibrated data keeps the derived-formula mode and reports no mismatch', () => {
  const { gt: document, posts } = fixture();
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.mode, 'derived-formula', 'the formula agrees with the curated pages');
  assert.deepStrictEqual(w.formulaMismatches, [], 'nothing to report');
  assert.strictEqual(w.pageOf(post(22)), 2);
});

test('a page drift flips the model to gt-anchored and names the disagreeing event', () => {
  // GT claims post #22 is on page 3 — the forum repaginated, or a post was deleted.
  const { gt: document, posts } = fixture({ events: [
    checkIn('E1', 2, 1), gtEvent('E2', 'D1', 22, 'checkin', 'Alpha', 3, { daySpacing: SPACING }),
    checkIn('E3', 61, 4),
  ] });
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.mode, 'gt-anchored', 'a mismatch makes the drift loud instead of silent');
  assert.deepStrictEqual(w.formulaMismatches.map(m => m.gtId), ['E2']);
  assert.strictEqual(w.formulaMismatches[0].gtPage, 3);
  assert.strictEqual(w.formulaMismatches[0].derivedPage, 2);
  // Anchored page 2 has no anchor, so it does not exist; page 3 opens at #22.
  assert.strictEqual(w.pageOf(post(21)), 1, 'below the page-3 anchor the page is still 1');
  assert.strictEqual(w.pageOf(post(22)), 3, 'the anchor itself opens page 3');
});

test('gtAnchoredBoundaries puts each page start on the first GT event of that page', () => {
  const b = gtAnchoredBoundaries(buildWindow(fixture()).gtEvents);
  assert.deepStrictEqual(b.map(x => [x.fromPage, x.toPage, x.startNumber]), [[1, 2, 22], [2, 3, 42], [3, 4, 61]]);
  assert.strictEqual(b[0].startPost, String(idOf(22)), 'the anchor records the forum post id too');
});

test('formulaMismatches is empty when every curated page equals the formula', () => {
  assert.deepStrictEqual(formulaMismatches(buildWindow(fixture()).gtEvents), []);
});

// ===== GT join freshness guards =====

test('an unresolvable GT post is reported and never drags the window edge past it', () => {
  const { gt: document, posts } = fixture({ events: [
    checkIn('E1', 2, 1),
    { id: 'E2', duel: 'D1', date: '2023-01-01', post: '99999999', page: 2, actor: 'Alpha', kind: 'checkin' },
  ] });
  const w = buildWindow({ gt: document, posts });
  assert.deepStrictEqual(w.unresolvedGtPosts, [{ gtId: 'E2', post: '99999999' }]);
  assert.strictEqual(w.windowEnd.number, 2, 'the edge stays on the last RESOLVED GT post');
  assert.strictEqual(w.gtEventCount, 2, 'the inventory counts curated events, resolved or not');
});

test('a curated date that disagrees with the corpus day is reported, never healed', () => {
  // `src` keeps the curation verbatim while postNumber/epoch/timestamp come from the corpus, so the diff can
  // show BOTH readings instead of silently adopting one.
  const { gt: document, posts } = fixture({ events: [
    gtEvent('E1', 'D1', 5, 'checkin', 'Alpha', 1, { date: '1999-12-31', daySpacing: SPACING }),
  ] });
  const w = buildWindow({ gt: document, posts });
  const ev = w.gtEvents[0];
  assert.strictEqual(ev.src.date, '1999-12-31', 'the curated date is never rewritten');
  assert.strictEqual(ev.postNumber, 5, 'the post number comes from the corpus');
  assert.strictEqual(ev.epoch, BASE, 'the epoch is the corpus post epoch');
  assert.strictEqual(ev.page, 1, 'the page label stays as curated');
  assert.strictEqual(ev.timestamp.slice(0, 10), posts_day0(), 'the corpus day travels with the join');
  assert.deepStrictEqual(w.gtDateMismatches.map(d => [d.gtId, d.gtDate, d.postDate]),
    [['E1', '1999-12-31', posts_day0()]], 'the drift is reported on both sides');
});
// The fixture's forum day 0, spelled once so the two assertions above cannot disagree with each other.
function posts_day0() { return mk(1, 'x', 'y', { dayIndex: 0 }).timestamp.slice(0, 10); }

test('a resolved post number that runs BACKWARDS against GT chronology is reported as numbering drift', () => {
  // E01 cites #40, E02 cites #10: the corpus on disk and the corpus the curator read disagree about which
  // post is which number — a deleted / re-numbered post. Every harness key is a post NUMBER, so these events
  // cannot be paired by number. buildWindow must surface the drift (the guard was previously computed and
  // dropped); otherwise a renumbered corpus would pass silently as an ordinary `missing`.
  const posts = [];
  for (let n = 1; n <= 40; n++) posts.push(post(n));
  const document = gt(2, { D1: ['Alpha', 'Bravo'] }, [
    checkIn('E1', 40, 2), checkIn('E2', 10, 1),
  ]);
  const w = buildWindow({ gt: document, posts });
  assert.deepStrictEqual(w.numberingMismatches.map(m => m.gtId), ['E2'], 'the backwards-resolved post is named');
  assert.strictEqual(w.numberingMismatches[0].afterGtId, 'E1', 'and the event it ran behind');
  assert.strictEqual(w.numberingMismatches[0].postNumber, 10, 'its corpus number and the earlier number both travel');
  assert.strictEqual(w.numberingMismatches[0].afterPostNumber, 40);
});

// ===== the two tiers =====

test('corpus is the epoch prefix, the window is a post-number range, and each call is fresh', () => {
  // The corpus is cut by EPOCH (`epoch <= edge.epoch`); the reported window by post NUMBER. With the GT edge
  // on #61 the epoch cut ALSO carries #62..#65, which share #61's forum day. That is deliberate: computeDuels
  // takes no reference-time parameter and Phase 3 reads the LAST element of the array it is given as "now".
  const { gt: document, posts } = fixture({ events: [checkIn('E1', 2, 1), checkIn('E4', 61, 4)] });
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.windowEnd.number, 61, 'the edge is the GT post itself');
  assert.strictEqual(w.windowEnd.epoch, posts[60].epoch, "the edge epoch is that post's epoch");
  assert.ok(w.corpus.every(x => x.epoch <= w.windowEnd.epoch), 'nothing in the corpus postdates the edge epoch');
  assert.strictEqual(w.corpusPosts, 65, 'the EPOCH cut carries the same-day posts #62..#65 too');
  assert.strictEqual(w.corpus[w.corpus.length - 1].number, 65, 'and stops where the edge DAY stops');
  assert.ok(w.corpusPosts < 90, 'the corpus stops there instead of running to the end of the thread');
  assert.strictEqual(w.windowPosts, 61, 'the reported window is a number range ending exactly at #61');
  assert.strictEqual(w.windowNumbers.has(62), false, 'in the corpus, but never reported');
  const epochs = w.corpus.map(x => x.epoch);
  assert.deepStrictEqual(epochs, [...epochs].sort((a, b) => a - b), 'the corpus is epoch-ordered');
  const again = buildWindow({ gt: document, posts });
  assert.notStrictEqual(w.corpus, again.corpus, 'each call returns a FRESH array (computeDuels caches on it)');
});

test('the reported window excludes posts past the last cited post', () => {
  const { gt: document, posts } = fixture({ events: [checkIn('E1', 2, 1), checkIn('E4', 70, 4)] });
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.windowNumbers.has(70), true, 'the edge post itself is reported');
  assert.strictEqual(w.windowNumbers.has(71), false, 'formula page 4, but past the last cited post');
  assert.strictEqual(w.windowStartNumber, 1);
});

test('corpus and window separate as soon as the two coordinates disagree', () => {
  // #61 shares its forum day with #62..#65, so the epoch cut carries FOUR posts the curation never saw while
  // the reported window stops at the last cited post. computeDuels needs those four to judge silence ("now" is
  // the last corpus element); reporting them would put unanalyzed posts on screen.
  const { gt: document, posts } = fixture({ events: [checkIn('E1', 2, 1), checkIn('E4', 61, 4)] });
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.mode, 'derived-formula', 'the page labels themselves still agree with the formula');
  assert.strictEqual(w.corpusPosts, 65, 'the corpus is the epoch prefix, edge day included');
  assert.strictEqual(w.windowPosts, 61, 'the window stops exactly at the last cited post');
  assert.strictEqual(w.windowNumbers.has(62), false, 'an edge-day sibling is never reported');
  assert.strictEqual(w.classifyRef(62).outsideWindow, true, 'and a ref on it reads as outside the window');
  assert.ok(w.corpus.some(x => !w.windowNumbers.has(x.number)),
    'so the corpus really does hold posts the window will not report');
});

// ===== ref tagging =====

test('classifyRef tags the edge, inside refs, and refs the page model cannot place', () => {
  const { gt: document, posts } = fixture({ events: [checkIn('E1', 2, 1), checkIn('E4', 61, 4)] });
  const w = buildWindow({ gt: document, posts });
  assert.deepStrictEqual(w.classifyRef(40), { inside: true, outsideWindow: false, windowEdge: false },
    'an in-window ref is plain');
  assert.strictEqual(w.classifyRef(61).windowEdge, true, 'the edge post is the instant a sweep resolves');
  assert.strictEqual(w.classifyRef(12).outsideWindow, false, 'page 1 is inside the reported window');
  // A ref the page model cannot place is judged by EPOCH: inside the corpus means "a page the human analysis
  // never annotated", which is NOT the same thing as outside the window.
  assert.deepStrictEqual(w.classifyRef(999, BASE), { inside: true, outsideWindow: false, windowEdge: false },
    'an unplaceable ref inside the corpus by epoch is inside');
  // The edge tag is EPOCH-gated. A ref that carries the edge's NUMBER but an epoch AFTER it cannot be "the
  // instant a sweep resolves" — the sweep resolves at the edge's moment, and this ref is not in that moment or
  // anywhere inside the corpus. Without the gate, a renumbered corpus or a longer scrape would stamp a
  // windowEdge verdict onto a post the state machine never saw, and the diff would score it as edge drift.
  assert.deepStrictEqual(w.classifyRef(61, w.windowEnd.epoch + DAY),
    { inside: false, outsideWindow: true, windowEdge: false },
    'edge number + a later epoch is outside, never windowEdge');
  assert.deepStrictEqual(w.classifyRef(999, BASE + 99 * DAY),
    { inside: false, outsideWindow: true, windowEdge: false }, 'past the corpus edge is outside');
  assert.deepStrictEqual(w.classifyRef(null), { inside: false, outsideWindow: true, windowEdge: false },
    'a missing ref is outside, never guessed');
});

test('isSilenceSweepEnd recognizes only the Phase-3 patterns P9/P11', () => {
  const w = buildWindow(fixture());
  assert.strictEqual(w.isSilenceSweepEnd({ patternId: 'P9' }), true, 'one-sided silence sweep');
  assert.strictEqual(w.isSilenceSweepEnd({ patternId: 'P11' }), true, 'both-silent sweep');
  assert.strictEqual(w.isSilenceSweepEnd({ patternId: 'P6' }), false, 'a post-declared concession is not a sweep');
  assert.strictEqual(w.isSilenceSweepEnd(null), false, 'no event is no sweep');
});

// ===== window metadata =====

test('window metadata names the page model, the edge and the GT inventory', () => {
  const { gt: document, posts } = fixture();
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.pageCount, 4);
  assert.strictEqual(w.gtEventCount, 4);
  assert.strictEqual(w.gtEvents.length, 4, 'the joined inventory covers every curated event');
  assert.strictEqual(w.windowEnd.number, 61);
  assert.deepStrictEqual(w.windowEndGtEvents, ['E4']);
  assert.strictEqual(w.totalPosts, 90);
  assert.strictEqual(w.corpus[w.corpus.length - 1].number, 65,
    "the corpus is an EPOCH prefix, so it carries the edge day's posts past the number edge");
  assert.strictEqual(w.windowNumbers.has(62), false, 'the reported window is cut by number, not by day');
});

// ===== the real files =====

test('the shipped GT joins completely and the real page model calibrates clean', () => {
  const document = require('../ground-truth/ground-truth.json');
  const posts = require('../data/posts.json');
  const w = buildWindow({ gt: document, posts });
  assert.strictEqual(w.mode, 'derived-formula', 'the curated page labels agree with the 20-per-page formula');
  assert.deepStrictEqual(w.formulaMismatches, [], 'no curated page label disagrees');
  assert.deepStrictEqual(w.unresolvedGtPosts, [], 'every cited post id exists in the corpus');
  assert.strictEqual(w.gtEvents.length, document.events.length, 'every curated event joined');
  assert.strictEqual(w.corpusPosts, 80, 'the real scrape ends exactly on the GT edge post');
  assert.strictEqual(w.windowEnd.number, 80);
  assert.strictEqual(w.windowPosts, 80, 'the analyzed pages end on the same post, so both tiers agree today');
  // E06 is the ONE curated date that disagrees with the corpus forum-local day. Pinned, so any further drift —
  // in the curation or in the scrape — is caught instead of quietly moving a record's class.
  assert.deepStrictEqual(w.gtDateMismatches.map(d => [d.gtId, d.gtDate, d.postDate, d.postNumber]),
    [['E06', '2024-05-01', '2024-05-02', 19]]);
  // Numbering drift is empty on the shipped corpus: every cited post id resolved to a number that ran forward
  // against GT's chronology. A deleted / re-numbered post would land HERE, not hide inside a `missing`.
  assert.deepStrictEqual(w.numberingMismatches, [], 'the shipped corpus has no numbering drift');
});

console.log(`\ngt-window tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
