'use strict';

// ===== Detector-vs-ground-truth harness: detector events in ground-truth shape =====
//
// Runs the real detector over a bounded corpus and re-expresses what it found using the SAME field
// names the curated ground truth uses (`date`, `page`, `post`, `actor`, `kind`, `opens`, `closes`,
// `excerpt`), so the GT viewer can render a detector event through the same layout code as a curated
// one, and so scripts/gt-diff.js can compare the two sides field by field.
//
// It REUSES the detector rather than reimplementing it: `computeDuels` (scripts/duels.js) for the
// state machine's verdicts, and the `scripts/detection` classifiers for the check-in inventory the
// state machine never emits. It NEVER mutates the detector and never writes data/ — computeDuels
// output is read here and reformatted, which is what keeps the byte-exactness guards intact.
//
// Two things the shape needs that computeDuels does not hand over directly:
//
//   * Check-ins (design R1). The state machine only mutates counters; `checkInDates` survives on the
//     raw duel but holds one EPOCH per accepted check-in, which cannot name the post or survive an
//     epoch collision. So check-ins are SYNTHESIZED here from the same primitive the state machine
//     routes on: classifyCheckIn(post) for each corpus post, gated by the state machine's own
//     conditions — the author must be a Participant of the routed duel, and a check-in stamped on
//     the START post by the organizer 'ZenMode' is skipped (duels.js:754/609). Routing mirrors
//     findDuelForPost (duels.js:319): among the duels open at that instant that the author
//     participates in, prefer the one whose opponent the post genuinely @mentions, else the most
//     recently started. This is an APPARATUS, not detector output: the diff keeps detector check-ins
//     in their own counters (`extraCheckin` / `missingCheckin`) so they can never inflate or deflate
//     the lifecycle recall/precision numbers.
//   * `duelKey`. `participants.sort().join('|') + '#' + startPostNumber`, the same canonical key the
//     reviewed baseline and test/detection-proposal-duels.test.js use. Re-formations of one pair stay
//     distinct, and a key never moves when a duel is re-numbered.
//
// Event ids are `det:p<postNumber>:<kind>` (kind ∈ start|proposal|restart|end) and check-ins
// `det:p<postNumber>:checkin:<canonicalAuthor>`. Post NUMBER, not forum post id: it keeps ids short
// and matches the numbering GT itself displays. A post can legitimately carry two same-kind events of
// TWO DIFFERENT duels (a supersede `end` for duel A is another duel's `start`, different kinds ⇒ no
// clash; a silence-sweep ref via findLastPostInDuel/findLastPostBy can land the same post in several
// duels). On a same-id clash the loser deterministically gains `#<duelKey>` and the pair is surfaced
// in `meta.collisions` instead of silently overwriting.
//
// Window semantics (mirrors scripts/gt-window.js): every event whose post ref falls outside the
// analyzed window is TAGGED `outsideWindow`, and an event landing on the window's last post is tagged
// `windowEdge`. A Phase-3 silence-sweep end (P9/P11) is additionally tagged `windowEdge`, because that
// verdict is produced by the corpus edge rather than by any post declaring an outcome — GT simply
// leaves such a duel open. Tagging, not dropping, is deliberate: dropping would hide state-machine
// drift near the edge inside the same bucket as a genuine detection miss.
//
// Deterministic: no clock. `meta.generatedAt` is only present when the CALLER passes one.

const { computeDuels, buildPostRef } = require('./duels');
const { classifyCheckIn } = require('./detection');
const { canonicalName, normalizePosts } = require('./identities');
const { bodyMentionNames } = require('./util');

const SCHEMA_VERSION = 1;
const KEY_FORMULA = "participants.sort().join('|')+'#'+startPostNumber";

// The canonical duel key (see the header comment).
function duelKeyOf(duel) {
  const start = duel.startEvent && duel.startEvent.post ? duel.startEvent.post.postNumber : null;
  return duel.participants.slice().sort().join('|') + '#' + start;
}

// GT excerpt convention: display-only, never diffed (GT truncates with `…` and keeps `:emoji_*:`).
function excerptOf(post) {
  if (!post) return '';
  const flat = String(post.body || '').replace(/\n+/g, ' ').trim();
  return flat.length > 140 ? flat.slice(0, 140) + '\u2026' : flat;
}

// Detector events for one duel, in lifecycle order, each already carrying the GT-mirrored fields.
// `opens`/`closes` are the detector's own lifecycle derivation: a start opens, an end closes,
// a proposal or restart does neither.
function lifecycleEvents(duel, ctx) {
  const out = [];
  const push = (event, kind) => {
    if (!event || !event.post) return;
    out.push(ctx.eventFrom(event, kind));
  };
  push(duel.startEvent, 'start');
  push(duel.proposalEvent, 'proposal');
  for (const r of duel.restartEvents || []) push(r, 'restart');
  push(duel.endEvent, 'end');
  return out;
}

// The check-in inventory for the whole corpus, routed to duels exactly the way the state machine
// routes them. Returns a Map duelKey -> synthesized check-in events.
function synthesizeCheckIns(duels, corpusPosts, ctx) {
  // normalizePosts canonicalizes authors and leaves the corpus untouched; a FRESH array every call,
  // since nothing here may inherit another run's author-map cache.
  const posts = normalizePosts(corpusPosts);
  const openAt = (duel, epoch) => epoch >= duel.startEpoch && (duel.endEpoch == null || epoch <= duel.endEpoch);
  const routed = new Map();

  for (const post of posts) {
    if (classifyCheckIn(post) == null) continue;
    // The state machine's own gate: a check-in counts only for a duel the AUTHOR belongs to.
    const candidates = duels.filter(d => d.participants.includes(post.author) && openAt(d, post.epoch));
    if (candidates.length === 0) continue;
    // A post that IS a participant's own Duel START post is never ALSO emitted as a synthesized
    // check-in: the start lifecycle event already carries that post + author (duels.js stamps the
    // start, and the organizer's start-post check-in is skipped at 754 / 609). Without this, a start
    // that is itself a check-in (D01's "Checking in, @Simorgh." at #4) would emit BOTH a start and a
    // check-in for one post — double-representing the opening and polluting gt-diff's candidate set
    // (the same-actor start check-in shadowed every other check-in on that pair).
    if (candidates.some(d => d.startEvent && d.startEvent.post &&
        d.startEvent.post.postId === post.id)) continue;
    // findDuelForPost: prefer the duel whose opponent this post genuinely @mentions, else the most
    // recently started. Tie-break by key so an equal startDate can never make output order depend on
    // the input order.
    const tokens = bodyMentionNames(post.body);
    const mentioned = candidates.filter(d => {
      const other = d.participants.find(p => p !== post.author);
      return (other && tokens.some(t => t === other)) ||
        (other && (post.mentions || []).some(m => m.name === other && post.body.includes('@' + other)));
    });
    const pool = (mentioned.length ? mentioned : candidates)
      .slice()
      .sort((a, b) => (b.startEpoch - a.startEpoch) || duelKeyOf(a).localeCompare(duelKeyOf(b)));
    const duel = pool[0];
    const key = duelKeyOf(duel);
    if (!routed.has(key)) routed.set(key, []);
    routed.get(key).push(ctx.checkInEvent(duel, post));
  }
  return routed;
}

// Emit the detector artifact: { meta, duels:[{ key, participants, status, outcome, winner, events,
// checkins }] } for the duels whose START lies inside the analyzed window.
//
//   window       — the model from gt-window.buildWindow() (supplies pageOf / window tags / windowEnd, AND
//                  the resolved GT join — which is why the emitter takes no `gt`: the window already carries it)
//   generatedAt  — optional ISO stamp; omit it for golden-comparable output
function emitDetector({ posts, window, generatedAt }) {
  const corpusPosts = posts;
  if (!window) throw new Error('emitDetector requires a window (gt-window.buildWindow output)');
  // computeDuels caches its author map ON the array it is given, so hand it a fresh copy per run.
  const duels = computeDuels(corpusPosts.slice());

  const ctx = {
    // One event record, GT-mirrored, from a detector lifecycle event.
    eventFrom(event, kind) {
      const post = event.post;
      // buildPostRef (scripts/duels.js) exposes text/author/postId/postNumber/permalink/timestamp but NO
      // epoch, so reading it off the ref yields undefined: every window verdict and sweep tag would then lose
      // its epoch half without saying so. Resolve the ref against the corpus by post id instead.
      const epoch = post.epoch != null ? post.epoch
        : (window.postById.get(post.postId) || {}).epoch;
      const edge = window.classifyRef(post.postNumber, epoch);
      const sweepEnd = kind === 'end' && window.isSilenceSweepEnd(event);
      const rec = {
        id: 'det:p' + post.postNumber + ':' + kind,
        kind,
        actor: post.author,
        post: String(post.postId),
        postNumber: post.postNumber,
        // GT date convention: the forum-local day, sliced — never UTC-converted.
        date: post.timestamp.slice(0, 10),
        // The ref post's epoch, carried so the window model can judge a ref by BOTH coordinates: a
        // supersede or sweep endRef can point at a post whose NUMBER sits outside the reported window
        // while its EPOCH is inside the corpus, and the two must not be conflated.
        epoch,
        page: window.pageOf ? window.pageOf({ number: post.postNumber, id: post.postId }) : null,
        patternId: event.patternId || null,
        reason: event.reason || null,
        trace: event.trace || [],
        opens: kind === 'start',
        closes: kind === 'end',
        excerpt: excerptOf({ body: post.text }),
        duelKey: null, // filled by the caller, which owns the key
        // --- harness annotations, outside the GT field set ---
        outsideWindow: edge.outsideWindow,
        windowEdge: edge.windowEdge || sweepEnd,
        silenceSweepEnd: sweepEnd,
      };
      if (kind === 'restart') rec.restartNumber = event.restartNumber;
      return rec;
    },
    checkInEvent(duel, post) {
      const edge = window.classifyRef(post.number, post.epoch);
      return {
        id: 'det:p' + post.number + ':checkin:' + canonicalName(post.author),
        kind: 'checkin',
        actor: canonicalName(post.author),
        post: String(post.id),
        postNumber: post.number,
        date: post.timestamp.slice(0, 10),
        epoch: post.epoch,
        page: window.pageOf ? window.pageOf({ number: post.number, id: post.id }) : null,
        opens: false,
        closes: false,
        excerpt: excerptOf(post),
        duelKey: null,
        outsideWindow: edge.outsideWindow,
        windowEdge: edge.windowEdge,
        synthesized: true,
      };
    },
  };

  // Reported duels: the START lies inside the analyzed window. A duel that started before the window
  // is not reportable (GT could never have curated its start), so its events would all read as
  // phantoms; it is listed in meta.preWindowDuels instead.
  const reported = duels
    .filter(d => d.startEvent && d.startEvent.post && window.windowNumbers.has(d.startEvent.post.postNumber))
    .slice()
    .sort((a, b) => (a.startEpoch - b.startEpoch) || duelKeyOf(a).localeCompare(duelKeyOf(b)));

  const checkinsByKey = synthesizeCheckIns(reported, corpusPosts, ctx);
  const collisions = [];
  const usedIds = new Map();

  // Disambiguate ids after assembly so the FIRST occurrence of an id keeps the clean form and only
  // later duplicates gain the `#<duelKey>` suffix; sort order makes "first" deterministic.
  const finalize = (recs) => {
    for (const rec of recs) {
      if (usedIds.has(rec.id)) {
        const suffixed = rec.id + '#' + rec.duelKey;
        collisions.push({ id: rec.id, kept: usedIds.get(rec.id), disambiguated: suffixed });
        rec.id = suffixed;
        usedIds.set(suffixed, rec.duelKey);
      } else {
        usedIds.set(rec.id, rec.duelKey);
      }
    }
    return recs;
  };

  const out = reported.map(d => {
    const key = duelKeyOf(d);
    const events = lifecycleEvents(d, ctx).map(e => Object.assign(e, { duelKey: key }));
    const checkins = (checkinsByKey.get(key) || []).map(c => Object.assign(c, { duelKey: key }));
    return {
      key,
      participants: d.participants.slice(),
      status: d.status,
      outcome: d.outcome,
      winner: d.winner,
      startPostNumber: d.startEvent && d.startEvent.post ? d.startEvent.post.postNumber : null,
      endPostNumber: d.endEvent && d.endEvent.post ? d.endEvent.post.postNumber : null,
      detectionMethod: d.detectionMethod || null,
      // The duel's epoch span, carried through so the diff's re-formation containment test (report §4)
      // reads the artifact alone. `endEpoch` stays null while the duel is open.
      startEpoch: d.startEpoch,
      endEpoch: d.endEpoch,
      // The offer post the state machine attributed, when it is a DISTINCT earlier post. GT curates
      // that post as `proposal`/`accept`, so the diff anchors a start against it as well.
      proposalPostNumber: d.proposalEvent && d.proposalEvent.post ? d.proposalEvent.post.postNumber : null,
      events,
      checkins,
    };
  });

  for (const d of out) finalize(d.events.concat(d.checkins));

  const allEvents = out.reduce((n, d) => n + d.events.length, 0);
  const allCheckins = out.reduce((n, d) => n + d.checkins.length, 0);
  const outside = out.reduce((acc, d) => acc + d.events.concat(d.checkins).filter(r => r.outsideWindow).length, 0);

  return {
    meta: {
      schemaVersion: SCHEMA_VERSION,
      keyFormula: KEY_FORMULA,
      pages: window.pageCount,
      pageMapMode: window.mode,
      corpusPosts: corpusPosts.length,
      windowPosts: window.windowPosts,
      corpusPostsUsed: corpusPosts.length,
      windowEndPost: window.windowEnd,
      preWindowDuels: duels
        .filter(d => !(d.startEvent && d.startEvent.post && window.windowNumbers.has(d.startEvent.post.postNumber)))
        .map(d => duelKeyOf(d)),
      detectorDuels: out.length,
      detectorEvents: allEvents,
      detectorCheckins: allCheckins,
      outsideWindowEvents: outside,
      // GT staleness against this scrape, surfaced here so an artifact reader sees it first.
      gtEventCount: window.gtEventCount,
      unresolvedGtPosts: window.unresolvedGtPosts,
      gtDateMismatches: window.gtDateMismatches,
      pageMapMismatch: window.formulaMismatches,
      pageBoundaries: window.boundaries,
      // Numbering drift from the GT join (see gt-window). Empty = every cited post id resolved to a number
      // that ran forward against GT's chronology; a non-empty list is a deleted / re-numbered post the diff
      // cannot pair by number, so it is surfaced here rather than absorbed into the record classes.
      numberingMismatches: window.numberingMismatches || [],
      collisions,
      // GT collapses hard-checkin into checkin (the detector has one check-in classifier, design R1).
      // Names the COLLAPSE explicitly, with GT's own spelling, so a reader counts the curated kinds they see in
      // ground-truth.json and lands on the same number: 18 `checkin` + 2 `hard-checkin` are 20 GT check-ins read
      // as one kind here, because the detector has a single check-in classifier (design R1).
      checkinNote: 'checkins are harness-synthesized from classifyCheckIn + findDuelForPost routing; the detector emits no check-in events. A curated opening hard-checkin (opens=true, the "first" check-in) pairs with that duel\'s detector START — the opening check-in IS the start — and a check-in stamped on a start post is not double-emitted. The detector has one check-in classifier, so it never splits hard vs soft: a non-opening hard-checkin collapses with a plain checkin here.',
      ...(generatedAt ? { generatedAt } : {}),
    },
    duels: out,
  };
}

module.exports = { emitDetector, synthesizeCheckIns, lifecycleEvents, duelKeyOf, excerptOf, SCHEMA_VERSION, KEY_FORMULA };
