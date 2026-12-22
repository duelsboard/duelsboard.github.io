'use strict';

// ===== Detector-vs-ground-truth harness: the analyzed page window =====
//
// The curated ground truth (ground-truth/ground-truth.json) covers only the FIRST FEW PAGES of the
// thread — the pages a human actually analyzed. Running the detector over the WHOLE corpus is not
// comparable to it: every GT event would read as a miss. This module is the single home for the join
// between GT and the scraped corpus, for the page model, and for the TWO-TIER split the harness runs
// the detector on:
//
//   tier 1  corpus — the thread PREFIX every detector context lookup may read: the posts with
//                    `epoch <= windowEnd.epoch`, i.e. nothing after the last GT post. computeDuels
//                    takes no reference-time parameter: its silence sweep anchors to the LAST POST OF
//                    THE ARRAY IT IS GIVEN (scripts/duels.js Phase 3), so truncating the array at the
//                    last GT post is what makes "now" the window edge. Feeding it page membership
//                    instead would silently invent a later "now" (the last analyzed page can run past
//                    the last GT post) and end GT-open duels on silence.
//   tier 2  window — the posts INSIDE the analyzed pages (page <= meta.pages), which bound what may be
//                    REPORTED: a duel is reportable only when its start lies inside the window, since
//                    GT could never have curated a start it did not analyze. Today the two tiers are the
//                    same 80 posts — the scrape's page 4 ends exactly on GT's last cited post — and they
//                    separate as soon as a scrape grows past the analyzed pages. Events the detector
//                    attributes to a post outside the window stay in the artifacts, TAGGED
//                    `outsideWindow`/`windowEdge`, so the diff can report edge effects apart from real
//                    detection gaps.
//
// Page model. `data/posts.json` carries NO page field, so membership is derived: XenForo serves 20
// posts per page and the stored corpus `number` is dense from 1, so
// `derivedPage(post) = floor((number - 1) / 20) + 1`. That formula is CHECKED against GT, which
// stores an explicit `page` per event: for every GT event, `derivedPage(post) === event.page`. On
// ANY mismatch the harness switches to GT-ANCHORED boundaries — the page flips exactly where two
// consecutive GT events (chronological E01..En) change page — so a XenForo repagination or a deleted
// post makes itself loud instead of silently shifting the window. The mode used, the mismatches and
// the anchor list all land in the emitted metadata.
//
// The anchored rule is the viewer's own `pageBoundaryList()` (ground-truth/viewer.template.html)
// expressed on POST NUMBERS instead of dates: a page boundary can fall inside a single forum day (the
// page 3→4 flip happens within 2024-05-10), which the viewer's date-keyed boundary list cannot
// represent, while post numbers can — and numbers are the join key the detector already carries.
//
// Anchored coverage is inclusive of the pages GT names, and page 1 is anchored at GT's OLDEST cited
// post: today GT opens on page 1 at post #2, so posts before it are unanalyzed by definition and the
// window starts at #2. The corpus still begins at #1, because a duel's proposal can predate GT's first
// citation and the detector's backward lookups need it.
//
// Pure: no fs, no clock, no network. The CLI (scripts/gt-harness.js) owns file I/O, so the artifacts
// are reproducible byte-for-byte from the committed data.

// XenForo posts per page; the stored corpus `number` is dense from 1.
const POSTS_PER_PAGE = 20;

// The derived page of a post, from its 1-based thread post number.
function derivedPage(post) {
  return Math.floor((post.number - 1) / POSTS_PER_PAGE) + 1;
}

// Join GT to the corpus. GT stores `post` as a STRING forum post id while detector refs carry a
// numeric `postId`, so the join normalizes with Number(). It also checks the GT date convention: a GT
// `date` is the FORUM-LOCAL calendar day, exactly `post.timestamp.slice(0,10)` — never a UTC-converted
// day (post 3788335 is 2024-05-09 in UTC, 2024-05-10 forum-local, GT records 2024-05-10). A GT event
// whose post id is missing from a newer scrape, or whose date no longer matches, is reported instead
// of guessed at: that is GT staleness against new scrapes, not a detection gap.
function indexGroundTruth(gt, posts) {
  const byId = new Map(posts.map(p => [p.id, p]));
  // GT stores the forum post ID, never the thread post NUMBER, and all harness keys are post numbers.
  // The only bridge is the corpus itself: the cited post id resolves to a post whose `number` is exactly
  // what the detector sees. GT's `page` is the curator's own coordinate and is calibrated separately
  // (formulaMismatches), so a post whose corpus number disagrees with its page is a renumber/drift signal
  // rather than a second opinion on numbering.
  const events = [];
  const unresolved = [];
  const dateMismatches = [];
  for (const e of gt.events) {
    const post = byId.get(Number(e.post));
    if (!post) {
      unresolved.push({ gtId: e.id, post: e.post });
      continue;
    }
    if (post.timestamp.slice(0, 10) !== e.date) {
      dateMismatches.push({ gtId: e.id, post: e.post, postNumber: post.number, gtDate: e.date, postDate: post.timestamp.slice(0, 10) });
    }
    // `src` is the curated event verbatim: a joined event carries the GT fields (duel, actor, kind,
    // counterpart, opens/closes, the string post id) next to the corpus-resolved postNumber/epoch, so
    // the diff never has to re-join by id.
    // The joined record carries the curated event verbatim (`src`) next to the corpus-resolved post
    // fields, so the diff never re-joins by id: `postNumber`/`epoch`/`timestamp` come from the corpus,
    // everything else stays exactly as curated.
    events.push({
      gtId: e.id,
      src: e,
      post,
      postNumber: post.number,
      epoch: post.epoch,
      timestamp: post.timestamp,
      page: e.page,
      kind: e.kind,
    });
  }
  // Numbering drift (GT re-anchoring). GT is chronologically curated (E01..En) and each event carries
  // both a post ID and a forum-local `date`. If the resolved post numbers ever run BACKWARDS against that
  // chronology, the corpus the curator read and the corpus on disk disagree about which post is which
  // number — a deleted or re-numbered post. Every harness key is a post NUMBER, so those events cannot be
  // paired by number; they are reported here (and propagated by buildWindow to both artifacts) instead of
  // passing as ordinary `missing`.
  const numberingMismatches = [];
  for (let i = 1; i < events.length; i++) {
    if (events[i].postNumber < events[i - 1].postNumber) {
      numberingMismatches.push({
        gtId: events[i].gtId,
        afterGtId: events[i - 1].gtId,
        postNumber: events[i].postNumber,
        afterPostNumber: events[i - 1].postNumber,
      });
    }
  }

  return { events, unresolved, dateMismatches, numberingMismatches };
}

// Page boundaries derived from GT: "page `toPage` starts at post number `startNumber`". GT events are
// chronological, so a page change between consecutive events brackets the boundary between those two
// posts. The anchor is inclusive and pages do not overlap (the earlier page ends at startNumber - 1).
function gtAnchoredBoundaries(joinedEvents) {
  const out = [];
  for (let i = 1; i < joinedEvents.length; i++) {
    const prev = joinedEvents[i - 1];
    const cur = joinedEvents[i];
    if (cur.page === prev.page) continue;
    out.push({
      fromPage: prev.page,
      toPage: cur.page,
      startNumber: cur.postNumber,
      startPost: String(cur.post.id),
      afterPost: String(prev.post.id),
      afterNumber: prev.postNumber,
      sameForumDay: prev.post.timestamp.slice(0, 10) === cur.post.timestamp.slice(0, 10),
    });
  }
  return out;
}

// Where the derived formula disagrees with the pages GT recorded: one entry per disagreeing event.
function formulaMismatches(joinedEvents) {
  return joinedEvents
    .map(ev => ({
      gtId: ev.gtId,
      post: String(ev.post.id),
      postNumber: ev.postNumber,
      gtPage: ev.page,
      derivedPage: derivedPage(ev.post),
    }))
    .filter(m => m.gtPage !== m.derivedPage);
}

// The page model: a `pageOf(post)` function plus the metadata describing how it was chosen.
function buildPageModel(gt, joinedEvents) {
  const pageCount = gt.meta.pages;
  const mismatches = formulaMismatches(joinedEvents);
  const boundaries = gtAnchoredBoundaries(joinedEvents);
  const mode = mismatches.length ? 'gt-anchored' : 'derived-formula';
  const anchorByPage = new Map();
  for (const b of boundaries) anchorByPage.set(b.toPage, b.startNumber);
  // GT's oldest cited post anchors page 1 in the anchored mode (its first event), so page 1 needs its
  // own anchor rather than an implicit "everything below page 2".
  const firstAnchor = joinedEvents.length ? joinedEvents[0].postNumber : 1;

  const pageOf = (post) => {
    if (mode === 'derived-formula') return derivedPage(post);
    if (post.number < firstAnchor) return 0; // before GT's analysis begins
    // Walk the GT anchors upward; the highest anchor at or below this post's number wins. The anchor
    // list is at most pageCount - 1 long and monotone, so the linear scan stays cheap.
    let page = 1;
    for (let p = 2; p <= pageCount; p++) {
      const anchor = anchorByPage.get(p);
      if (anchor != null && post.number >= anchor) page = p;
    }
    return page;
  };

  return {
    mode,
    pageCount,
    pageOf,
    meta: {
      mode,
      pageCount,
      postsPerPage: POSTS_PER_PAGE,
      page1AnchoredAt: mode === 'gt-anchored' ? firstAnchor : null,
      boundaries,
      formulaMismatches: mismatches,
    },
  };
}

// The whole analyzed-window description: the GT join, the page model, the window edge, the two tiers.
// `corpus` is the array to hand computeDuels; `windowNumbers` is the in-window post-number set.
function buildWindow({ gt, posts }) {
  const joined = indexGroundTruth(gt, posts);
  const pageModel = buildPageModel(gt, joined.events);

  // The window edge is the LAST GT-RESOLVED post: an unresolvable GT post must not drag the reference
  // time past what the detector can actually read.
  let edge = null;
  for (const ev of joined.events) {
    if (!edge || ev.epoch > edge.epoch) edge = ev;
  }

  const sorted = [...posts].sort((a, b) => a.epoch - b.epoch);
  const corpus = edge ? sorted.filter(p => p.epoch <= edge.epoch) : [];
  // Tier 2 is bounded by the edge's POST NUMBER, not by the edge's epoch. The forum day and the post number
  // are independent coordinates (a XenForo day spans several thread posts), so an epoch bound would let the
  // window run past the last analyzed post — the corpus needs the epoch bound because computeDuels Phase 3
  // reads the last array element as "now", but "what was analyzed" is a NUMBER range.
  const window = edge ? corpus.filter(p => {
    const page = pageModel.pageOf(p);
    return page >= 1 && page <= pageModel.pageCount && p.number <= edge.postNumber;
  }) : [];
  const windowNumbers = new Set(window.map(p => p.number));

  return {
    pageCount: pageModel.pageCount,
    mode: pageModel.mode,
    pageOf: pageModel.pageOf,
    boundaries: pageModel.meta.boundaries,
    formulaMismatches: pageModel.meta.formulaMismatches,
    pageMapMeta: pageModel.meta,
    // The last GT-cited post — the detector's "now", and the edge any sweep end is measured against.
    windowEnd: edge ? { id: edge.post.id, number: edge.postNumber, epoch: edge.epoch, timestamp: edge.post.timestamp } : null,
    windowEndGtEvents: joined.events.filter(ev => edge && ev.epoch === edge.epoch).map(ev => ev.gtId),
    gtEventCount: gt.events.length,
    // The GT events with the join resolved: each carries `postNumber`/`epoch`/`timestamp` from the
    // corpus next to its curated fields. The diff needs this because a GT event's cited post id and the
    // corpus post NUMBER can disagree (E06 cites id 3784412, which is post #19), and matching happens
    // on post numbers.
    gtEvents: joined.events,
    unresolvedGtPosts: joined.unresolved,
    gtDateMismatches: joined.dateMismatches,
    // Numbering drift (a deleted / re-numbered post) — the loud version of the guard `indexGroundTruth`
    // computes. Every harness key is a post NUMBER, so when a resolved number runs BACKWARDS against GT's
    // chronology the corpus on disk and the corpus the curator read disagree about which post is which, and
    // those events cannot be paired by number. Surfacing it here (not just returning it) is what keeps that
    // drift out of the ordinary `missing` bucket and into both artifacts and a test.
    numberingMismatches: joined.numberingMismatches,
    gtPostIds: new Set(joined.events.map(ev => ev.post.id)),
    // Corpus posts indexed by FORUM POST ID. A detector event's `buildPostRef` (scripts/duels.js) carries
    // postId/postNumber/timestamp but NO epoch, so a consumer that needs a ref's epoch resolves it here rather
    // than guessing from the number: ids and numbers are different coordinate systems in this thread, and an
    // undefined epoch silently disables the epoch half of every window verdict.
    postById: new Map(corpus.map(p => [p.id, p])),
    windowNumbers,
    windowStartNumber: window.length ? Math.min(...window.map(p => p.number)) : null,

    // Where a post REF sits relative to the analyzed window. A detector event's ref is not always the
    // post that produced the verdict: a supersede `endEvent.post` is findLastPostInDuel (an OLD post,
    // duels.js:695-699) and a Phase-3 sweep end refs the duel's last post, so refs can fall before the
    // window or land exactly on its last post. Tag them instead of dropping them, so the diff can
    // separate window-edge state-machine drift from a genuine detection gap.
    classifyRef(postNumber, epoch) {
      if (postNumber == null) return { inside: false, outsideWindow: true, windowEdge: false };
      // The edge tag is EPOCH-gated, not just number-matched. A detector ref can carry a number equal to the
      // edge while its epoch postdates it — a ref that belongs to a later scrape, or to a corpus whose numbers
      // were renumbered — and calling that "the instant a sweep resolves" would attribute a verdict to a post
      // the state machine never had. Out of the corpus by epoch, it is outsideWindow, which is the truth.
      if (edge && postNumber === edge.postNumber) {
        const atEdge = epoch == null || epoch <= edge.epoch;
        return atEdge
          ? { inside: true, outsideWindow: false, windowEdge: true }
          : { inside: false, outsideWindow: true, windowEdge: false };
      }
      if (windowNumbers.has(postNumber)) return { inside: true, outsideWindow: false, windowEdge: false };
      // A ref the page model cannot place. If it is inside the corpus by EPOCH it belongs to a page the
      // human analysis never annotated (the scrape grew past the analyzed pages); past the corpus edge
      // would mean the detector reached beyond its own truncation, which cannot happen.
      const inside = epoch != null && edge != null && epoch <= edge.epoch;
      return { inside, outsideWindow: !inside, windowEdge: false };
    },

    // A Phase-3 silence-sweep end (P9 one-sided / P11 both-silent) is decided by the corpus EDGE, not
    // by any post declaring an outcome; GT simply leaves such a duel open. Tagging these keeps the diff
    // from scoring an edge artifact as a plain `extra`.
    isSilenceSweepEnd(event) {
      return !!event && (event.patternId === 'P9' || event.patternId === 'P11');
    },

    // Tier 1: epoch-sorted (Phase 3 reads its last element as "now"); post `number`s are untouched, so
    // page membership stays derivable. A FRESH array per call: extractParticipants caches its author
    // map ON the passed array (posts._authorLowerMap in scripts/duels.js), so a reused array leaks the
    // previous run's author universe into the next.
    corpus,
    // Tier 2: the in-window posts.
    window,
    totalPosts: sorted.length,
    corpusPosts: corpus.length,
    windowPosts: window.length,
  };
}

module.exports = {
  POSTS_PER_PAGE,
  derivedPage,
  indexGroundTruth,
  gtAnchoredBoundaries,
  formulaMismatches,
  buildPageModel,
  buildWindow,
};
