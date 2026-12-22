'use strict';

// Shared fixture for the detector-vs-ground-truth harness tests.
//
// A SYNTHETIC thread shaped exactly like data/posts.json — a flat array, `id` the forum post id and
// deliberately NOT equal to the 1-based thread post `number`. That gap is the point: the GT<->post join goes
// by post ID while every harness matching key is a post NUMBER, so a fixture where id === number would let a
// wrong join pass unnoticed.
//
// THE DAY RULE, shared by mk(), gtEvent(), detDuel() and detEvent() so the four can never disagree:
//
//     dayIndex = floor((postNumber - 1) / daySpacing)
//
// `daySpacing` defaults to 1 (one post per forum day), which makes a post number a strictly increasing proxy
// for time — a test can then say "the window stops at #70" and know no day boundary is moving the cut.
// `daySpacing: 5` clusters five posts into one forum day the way a real XenForo thread does; that is what
// makes an EPOCH cut and a post-NUMBER cut land in different places, the distinction the corpus/window tiers
// exist to express. Pass the SAME `daySpacing` to every builder in a test and a cited post id, its stamped
// date and the corpus post stay one coherent triple.
//
// The bodies are plausible for the shipped detection classifiers, so a test can hand these posts to
// computeDuels and exercise the real detector; everything else builds exact inputs, so a harness bug cannot
// hide behind a detector change.

const DAY = 86400;
const BASE = 1700000000; // fixed epoch: no test may depend on the wall clock

// Forum-local timestamp, matching data/posts.json's shape. The literal +0000 offset keeps a host TZ from
// shifting a calendar day, so `timestamp.slice(0,10)` is stable wherever the tests run.
function stamp(dayIndex) {
  return new Date((BASE + dayIndex * DAY) * 1000).toISOString().slice(0, 19) + ' +0000';
}

const dayOf = dayIndex => stamp(dayIndex).slice(0, 10);
// This fixture's post-id convention: id = 3000000 + number.
const idOf = number => 3000000 + number;
// THE DAY RULE — see the header. Every builder below routes through it.
//
// Both knobs only ever move a post FORWARD relative to a lower number, so the day sequence stays monotonically
// non-decreasing in post order. That is load-bearing, not cosmetic: computeDuels sorts the corpus by EPOCH, so
// a post whose epoch lands before its predecessor's is processed before the posts it depends on. (An earlier
// draft spaced posts with "one day every N numbers" taken from a shared counter, which made #7 two days newer
// than #4 while sitting one slot later in the array — and the fixture's commission duel vanished without a
// trace. Do not add a knob that can order a post before its own past.)
const dayFor = (number, opts = {}) => opts.dayIndex != null ? opts.dayIndex
  : Math.floor((number - 1) / (opts.daySpacing || 1));
// `number` is the harness's own coordinate and the classifier branches hard-code two thread positions
// (scripts/detection/classify-start.js excludes post #1 as the announcement and #1683 as a re-post), so a
// synthetic commission must be numbered out of their way. Default 10 is free of both.
const SYNTHETIC_NUMBER_EXCLUSIONS = new Set([1, 1683]);

// One corpus post. The detection layer reads `text` (scripts/util.js) while the viewer and GT documents use
// `body`, so a post carries both — the same string, no second source of truth.
//
// `mentions` is what the classifiers actually read: data/posts.json carries [{name, userId, starts, ends}] and
// scripts/util.js takes the first `name` variant, so `name` must be the first key.
function mk(number, author, text, opts = {}) {
  const dayIndex = dayFor(number, opts);
  const mentions = (opts.mentions || []).map(name => ({ name, userId: opts.mentionUserIds
    ? opts.mentionUserIds[name] || 1 : 1, starts: [], ends: [] }));
  return {
    id: opts.id != null ? opts.id : idOf(number),
    number,
    author,
    userId: opts.userId != null ? opts.userId : 100 + number,
    timestamp: stamp(dayIndex),
    epoch: BASE + dayIndex * DAY,
    body: text,
    text,
    quotes: opts.quotes || [],
    mentions,
  };
}

// One curated GT event. GT stores post IDS, never numbers, so the caller passes a post NUMBER and gets an
// event citing that post's id — unless it passes `postId`, which is how a test cites a foreign post. The
// default `date` follows the day rule for that post, so the harness date guard fires only on deliberate drift.
function gtEvent(id, duel, number, kind, actor, page, opts = {}) {
  return {
    id,
    duel,
    date: opts.date || dayOf(dayFor(number, opts)),
    post: String(opts.postId != null ? opts.postId : idOf(number)),
    page,
    actor,
    kind,
    counterpart: opts.counterpart != null ? opts.counterpart : '',
    opens: opts.opens === true,
    closes: opts.closes === true,
    excerpt: opts.excerpt || ('excerpt ' + id),
  };
}

// A ground-truth document.
function gt(pages, duels, events) {
  return { meta: { title: 'Synthetic duel thread', base: 'https://example.test/post-', pages }, duels, events };
}

// A minimal detector-duel record as scripts/gt-emit.js produces it, for building gt-diff inputs by hand.
// `over` overrides anything, including the event/checkin arrays; `startPostNumber` defaults to the `#n` anchor
// of the key.
//
// Participant names pass through canonicalName, which is what gt-emit does before building a key: the
// detector reports a post author verbatim, and data/identities.json maps deleted/renamed accounts to one
// canonical spelling. Hand-built duels therefore name participants with the CANONICAL name and may pass a raw
// alias in `participants` to prove the alias is resolved rather than matched literally.
function detDuel(key, participants, over = {}) {
  const canonical = participants.map(n => canonicalName(n));
  const startPostNumber = over.startPostNumber != null ? over.startPostNumber
    : Number(String(key).split('#').pop());
  return Object.assign({
    key,
    participants: canonical,
    status: 'ended',
    outcome: 'win',
    winner: canonical[0],
    startPostNumber,
    endPostNumber: null,
    detectionMethod: 'start-detected',
    startEpoch: BASE + dayFor(startPostNumber, over) * DAY,
    endEpoch: null,
    proposalPostNumber: null,
    events: [],
    checkins: [],
  }, over);
}

// A detector event record, in the shape gt-emit writes and gt-diff consumes. Every derived field (id, post id,
// date, epoch) follows the day rule from the single `postNumber` argument. `actor` is canonicalized for the
// same reason detDuel participants are: gt-emit copies the author as the detector reports it.
function detEvent(duelKey, fields = {}) {
  const postNumber = fields.postNumber != null ? fields.postNumber : 1;
  const dayIndex = dayFor(postNumber, fields);
  const kind = fields.kind || 'start';
  return Object.assign({
    id: 'det:p' + postNumber + ':' + kind,
    kind,
    actor: 'Alpha',
    post: String(idOf(postNumber)),
    postNumber,
    date: dayOf(dayIndex),
    epoch: BASE + dayIndex * DAY,
    page: 1,
    patternId: null,
    reason: null,
    trace: [],
    opens: false,
    closes: false,
    excerpt: '',
    duelKey,
    outsideWindow: false,
    windowEdge: false,
    silenceSweepEnd: false,
  }, fields, { actor: canonicalName(fields.actor || 'Alpha') });
}

// A detector document wrapper. gt-diff reads meta.schemaVersion / keyFormula / pages and the check-in note, so
// those are present even for hand-built duels.
function detDoc(duels, meta = {}) {
  return {
    meta: Object.assign({
      schemaVersion: 1,
      keyFormula: "participants.sort().join('|')+'#'+startPostNumber",
      pages: 1,
      pageMapMode: 'derived-formula',
      detectorEvents: duels.reduce((n, d) => n + d.events.length, 0),
      detectorCheckins: duels.reduce((n, d) => n + d.checkins.length, 0),
      checkinNote: 'test fixture: check-ins are harness-synthesized.',
    }, meta),
    duels,
  };
}

const { canonicalName } = require('../scripts/identities');

module.exports = { mk, gtEvent, gt, detDuel, detEvent, detDoc, idOf, dayOf, dayFor, stamp, BASE, DAY };
