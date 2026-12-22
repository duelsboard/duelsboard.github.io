#!/usr/bin/env node
'use strict';

// Tests for scripts/gt-emit.js — the emitter that re-expresses detector output in ground-truth shape.
//
// The synthetic thread below makes the REAL shipped classifiers fire, so every shape assertion here is an
// assertion about live detector output rather than a stub. Two details of the shipped detector shape this
// thread and must respect, and both are pinned below rather than worked around:
//   * an organizer commission may NOT sit at post #1 or #1683 — scripts/detection/classify-start.js
//     branchOrganizerCommission hard-excludes those thread positions, so the commission lives at #2 here;
//   * a silence sweep (P9/P11) needs a real break in the check-in rhythm, so the sweep case lets one side go
//     quiet instead of assuming that truncation alone ends a duel.
//
// Real-corpus assertions close the file: they pin the in-window pairings, so a detector change that
// invents or drops a duel trips here as well as in the reviewed baseline.

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { emitDetector, duelKeyOf, SCHEMA_VERSION, KEY_FORMULA } = require('../scripts/gt-emit');
const { buildWindow } = require('../scripts/gt-window');
const { mk, gtEvent, gt } = require('./gt-harness-fixture');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name); console.error('    ' + e.message); }
}

const p = (...seg) => path.join(__dirname, '..', ...seg);

// A 9-post thread whose FORUM DAYS CLUSTER (two posts per day) without clustering its PAGES: that way the
// window's EPOCH cut and its post-NUMBER cut land in different places, which is the whole reason gt-window
// keeps two tiers. The clustering is applied uniformly, so post order still equals time order — the fixture's
// one hard requirement, because computeDuels SORTS BY EPOCH and a commission whose epoch lands after the
// events that depend on it is simply never seen. (With an uneven `daySpacing` like 2, post #7 jumps two days
// ahead of #4 while sitting one position later in the array; the acceptance then sorts before the commission
// and Alpha|Bravo disappears. daySpacing 2 over posts 1..9 is not a legal fixture, and this comment is the
// reason the thread uses a layout that is.)
//
//   #1 announcement (#1 is excluded from the commission branch)   #2 commission: Alpha vs Bravo
//   #3 Alpha check-in                                             #4 Alpha forfeits -> Bravo wins
//   #5 Bravo check-in                                             #6 Gamma's open invitation
//   #7 Delta accepts -> a second duel, still open at the edge     #8/#9 past the GT edge, in the corpus
// GT cites #2/#3/#4/#7, so the window edge is #7.
const SPACING = 3;
const opt = extra => Object.assign({ daySpacing: SPACING }, extra);
function thread() {
  return [
    mk(1, 'ZenMode', 'Welcome to the duel thread, good luck everyone', opt({})),
    mk(2, 'ZenMode', 'Alpha vs Bravo begins', opt({})),
    mk(3, 'Alpha', 'Checking in, day 1 @Bravo', opt({ mentions: ['Bravo'] })),
    mk(4, 'Alpha', 'I forfeit, @Bravo wins this one', opt({ mentions: ['Bravo'] })),
    mk(5, 'Bravo', 'Checking in, day 2', opt({})),
    mk(6, 'Gamma', 'I am open for a duel, anyone up for a match?', opt({})),
    mk(7, 'Delta', '@Gamma I accept, let us duel', opt({ mentions: ['Gamma'] })),
    mk(8, 'Gamma', 'Checking in, day 1', opt({})),
    mk(9, 'Gamma', 'Still here', opt({})),
  ];
}
// GT over the same thread. E05 cites a post that never existed: the harness must report it as unresolved
// drift and keep the edge on #7 rather than guessing a later "now".
function truth() {
  return gt(1, { D01: ['Alpha', 'Bravo'], D02: ['Gamma', 'Delta'] }, [
    gtEvent('E01', 'D01', 2, 'commission', 'ZenMode', 1, opt({ opens: true, counterpart: 'Alpha + Bravo' })),
    gtEvent('E02', 'D01', 3, 'checkin', 'Alpha', 1, opt({ counterpart: 'Bravo' })),
    gtEvent('E03', 'D01', 4, 'concede', 'Alpha', 1, opt({ closes: true, counterpart: 'Bravo' })),
    gtEvent('E04', 'D02', 7, 'accept', 'Delta', 1, opt({ opens: true, counterpart: 'Gamma' })),
    gtEvent('E05', 'D02', 9, 'checkin', 'Gamma', 1, opt({ postId: 9999999 })),
  ]);
}
function emit(posts = thread(), document = truth()) {
  const window = buildWindow({ gt: document, posts });
  return { det: emitDetector({ posts: window.corpus.slice(), window }), window };
}
const lifecycles = det => det.duels.flatMap(d => d.events);
const checkins = det => det.duels.flatMap(d => d.checkins);

console.log('gt-emit tests:\n');

// ===== the run is real =====

test('the fixture fires the shipped detector, so the shape checks below are live-output checks', () => {
  const { det } = emit();
  const commissioned = det.duels.find(d => d.participants.includes('Bravo'));
  assert.ok(commissioned, 'the commission was not detected: ' + det.duels.map(d => d.key).join(' '));
  assert.deepStrictEqual(commissioned.participants, ['Alpha', 'Bravo'], 'the named pair is the duel');
  assert.strictEqual(commissioned.startPostNumber, 2, 'the commission post is the start');
  assert.strictEqual(commissioned.status, 'ended', 'the forfeit ends it');
  assert.strictEqual(commissioned.winner, 'Bravo', 'and names the survivor');
});

// ===== the emitted shape =====

test('every emitted duel carries the GT-comparable field set', () => {
  const { det } = emit();
  assert.ok(det.duels.length > 0, 'nothing was emitted');
  for (const d of det.duels) {
    for (const f of ['key', 'participants', 'status', 'outcome', 'winner', 'startPostNumber', 'endPostNumber',
      'startEpoch', 'endEpoch', 'proposalPostNumber', 'events', 'checkins']) {
      assert.ok(f in d, d.key + ' is missing ' + f);
    }
    assert.match(d.key, /#\d+$/, 'the key is anchored on its start post number');
    assert.strictEqual(d.key.split('#')[0], d.participants.slice().sort().join('|'),
      'the pair half of the key is the sorted participants');
    assert.ok(Number.isFinite(d.startEpoch), 'startEpoch survives: the diff span-matches on it');
  }
});

test('every event mirrors the GT field names and adds the harness annotations beside them', () => {
  const byNumber = new Map(thread().map(p => [p.number, p]));
  const { det } = emit();
  const events = lifecycles(det).concat(checkins(det));
  assert.ok(events.length > 0, 'nothing was emitted');
  for (const ev of events) {
    // The GT names, so the viewer can render a detector event with the curated layout.
    for (const f of ['id', 'kind', 'actor', 'post', 'postNumber', 'date', 'page', 'opens', 'closes', 'excerpt', 'duelKey']) {
      assert.ok(f in ev, (ev.id || '?') + ' is missing the GT field ' + f);
    }
    // The harness annotations, outside the GT field set.
    for (const f of ['outsideWindow', 'windowEdge', 'epoch']) {
      assert.ok(f in ev, (ev.id || '?') + ' is missing the annotation ' + f);
    }
    assert.match(ev.id, /^det:p\d+:(start|proposal|restart|end)$|^det:p\d+:checkin:/, 'id shape: ' + ev.id);
    assert.match(ev.date, /^\d{4}-\d{2}-\d{2}$/, 'date is a forum-local DAY, never a full timestamp');
    assert.strictEqual(typeof ev.post, 'string', 'post is the forum post id as a string, exactly like GT');
    // Look the post up BY NUMBER, never by array position: a detector event NAMES a post, and a test that
    // recovered it positionally could pass while the emitter had read a neighbour.
    const src = byNumber.get(ev.postNumber);
    assert.ok(src, ev.id + ' cites a post that exists in the thread');
    // The epoch is the field that carries the ref's TIME, and every window verdict depends on it. It arrives
    // as `undefined` if it is read off buildPostRef, because that shape has no epoch key — and `undefined`
    // still satisfies the `in` check above, so the value has to be asserted, not just its presence.
    assert.strictEqual(ev.epoch, src.epoch, ev.id + ' carries its cited post\'s epoch');
    assert.strictEqual(ev.date, src.timestamp.slice(0, 10),
      ev.id + ' dates its cited post\'s forum day, sliced — never UTC-converted');
    assert.strictEqual(ev.page, 1, 'every event here is on the single analyzed page');
    assert.ok(ev.duelKey, 'every event names its duel');
  }
});

test('an end event keeps the epoch its ref post carries, so the window verdict cannot read it as timeless', () => {
  // A silence-sweep end is tagged `windowEdge` BECAUSE its ref epoch equals the corpus edge epoch. If the
  // epoch were absent the tag would silently stop firing and every sweep end would read as a plain extra.
  const { det, window } = emit();
  const ends = lifecycles(det).filter(e => e.kind === 'end');
  assert.ok(ends.length > 0, 'the thread ends at least one duel');
  for (const ev of ends) {
    const src = window.postById.get(Number(ev.post));
    assert.ok(src, ev.id + ' references a post the window index can resolve');
    assert.strictEqual(ev.epoch, src.epoch, 'the end event\'s epoch is its ref post\'s epoch');
    assert.ok(Number.isFinite(ev.epoch), ev.id + ' has a real epoch, not undefined');
  }
});

test('opens/closes derive from kind, and ids are unique document-wide', () => {
  const { det } = emit();
  for (const ev of lifecycles(det)) {
    assert.strictEqual(ev.opens, ev.kind === 'start', ev.id + ' opens only when it starts a duel');
    assert.strictEqual(ev.closes, ev.kind === 'end', ev.id + ' closes only when it ends a duel');
  }
  const ids = lifecycles(det).concat(checkins(det)).map(e => e.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'ids collide: ' + ids.join(' '));
  assert.deepStrictEqual(det.meta.collisions, [], 'no collision happened, so none is recorded');
});

test('check-ins are synthesized, routed to a duel their author belongs to, and announced in meta', () => {
  const { det } = emit();
  const list = checkins(det);
  assert.ok(list.length > 0, 'the thread contains check-in phrasing');
  assert.ok(list.every(c => c.kind === 'checkin'), 'synthesized check-ins all carry kind=checkin');
  assert.ok(/synthes/i.test(det.meta.checkinNote), 'meta says out loud that check-ins are synthesized');
  // And names the kind COLLAPSE, because a reader counting curated check-ins would otherwise find a number
  // that does not add up: ground-truth.json curates `checkin` AND `hard-checkin`, and the detector has one
  // check-in classifier, so the two arrive here as one kind.
  assert.ok(/hard-checkin/.test(det.meta.checkinNote),
    "the note spells out that GT's hard-checkin collapses into checkin");
  for (const c of list) {
    const duel = det.duels.find(d => d.key === c.duelKey);
    assert.ok(duel, c.id + ' routes to a duel that exists');
    assert.ok(duel.participants.includes(c.actor), c.id + "'s author belongs to " + duel.key);
    assert.strictEqual(c.opens, false, 'a check-in never opens');
    assert.strictEqual(c.closes, false, 'a check-in never closes');
  }
});

test('every detector lifecycle event resolves its ref post through the window index', () => {
  // The corpus post is the harness\'s own view of the referenced post, so a ref pointing anywhere else means
  // an event was attributed to the wrong post. `#27` is the commission post: if an event cited a phantom id
  // instead of 3784885, the post the reader clicks would not be the post the state machine read.
  const posts = JSON.parse(fs.readFileSync(p('data', 'posts.json'), 'utf8'));
  const document = JSON.parse(fs.readFileSync(p('ground-truth', 'ground-truth.json'), 'utf8'));
  const window = buildWindow({ gt: document, posts });
  const det = emitDetector({ posts: window.corpus.slice(), window });
  const real27 = posts.find(x => x.number === 27);
  assert.strictEqual(real27.id, 3784885, 'the corpus pins post #27 to forum id 3784885');
  for (const ev of det.duels.flatMap(d => d.events)) {
    const src = window.postById.get(Number(ev.post));
    assert.ok(src, ev.id + ' references a post the corpus contains');
    assert.strictEqual(src.number, ev.postNumber, ev.id + ': its post id and post number describe ONE post');
    assert.strictEqual(ev.epoch, src.epoch, ev.id + ': its epoch is that post\'s epoch');
    assert.strictEqual(ev.date, src.timestamp.slice(0, 10), ev.id + ': its date is that post\'s forum day');
  }
});

test('duels are ordered by start epoch, so record order never follows object-key order', () => {
  const { det } = emit();
  const epochs = det.duels.map(d => d.startEpoch);
  assert.deepStrictEqual(epochs, [...epochs].sort((a, b) => a - b), 'duels are start-chronological');
});

// ===== window discipline =====

test('an unresolvable GT post is reported and does not move the edge', () => {
  const { det, window } = emit();
  assert.deepStrictEqual(det.meta.unresolvedGtPosts, [{ gtId: 'E05', post: '9999999' }]);
  assert.strictEqual(window.windowEnd.number, 7, 'the edge stays on the last RESOLVED GT post');
});

// ===== meta and determinism =====

test('meta records the page model, both tiers and the whole inventory', () => {
  const { det, window } = emit();
  assert.strictEqual(det.meta.schemaVersion, SCHEMA_VERSION);
  assert.strictEqual(det.meta.keyFormula, KEY_FORMULA);
  assert.strictEqual(det.meta.pages, window.pageCount);
  assert.strictEqual(det.meta.pageMapMode, window.mode);
  assert.strictEqual(det.meta.corpusPosts, window.corpus.length);
  assert.strictEqual(det.meta.windowPosts, window.window.length);
  // The edge travels as the full coordinates object, because a number alone cannot say which forum day it
  // fell on — the very distinction the corpus/window tiers exist to express.
  assert.deepStrictEqual(det.meta.windowEndPost, window.windowEnd);
  assert.strictEqual(det.meta.windowEndPost.number, window.windowEnd.number);
  assert.strictEqual(det.meta.gtEventCount, window.gtEventCount);
  assert.strictEqual(det.meta.detectorEvents, lifecycles(det).length);
  assert.strictEqual(det.meta.detectorCheckins, checkins(det).length);
  assert.ok(Array.isArray(det.meta.preWindowDuels), 'preWindowDuels is always present');
  // The numbering-drift guard travels all the way to the artifact (empty for a clean thread); a deleted /
  // re-numbered post would show up HERE rather than being dropped between gt-window and the emitted files.
  assert.deepStrictEqual(det.meta.numberingMismatches, [], 'the numbering-drift guard reaches the artifact');
});

test('output is deterministic and carries no clock unless the caller supplies one', () => {
  assert.strictEqual(JSON.stringify(emit().det), JSON.stringify(emit().det),
    'the same inputs produce the same bytes');
  assert.ok(!JSON.stringify(emit().det).includes('generatedAt'),
    'no generatedAt by default, so a golden comparison needs no normalization');
  const window = buildWindow({ gt: truth(), posts: thread() });
  const stamped = emitDetector({
    posts: window.corpus.slice(), window, generatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.strictEqual(stamped.meta.generatedAt, '2026-01-01T00:00:00.000Z', 'an explicit stamp is honored');
});

// ===== the key formula =====

test('duelKeyOf reproduces a reviewed baseline key from its two inputs', () => {
  const baseline = JSON.parse(fs.readFileSync(p('test', 'fixtures', 'duel-baseline.json'), 'utf8'));
  const sample = baseline.duels[0];
  const key = sample.participants.slice().sort().join('|') + '#' + 27;
  assert.strictEqual(duelKeyOf({
    participants: sample.participants, startEvent: { post: { postNumber: 27 } },
  }), key, 'the same participants + start number rebuild the reviewed key');
});

// ===== the real corpus =====

test('the real corpus emits exactly the reviewed in-window pairings, with no phantoms', () => {
  const posts = JSON.parse(fs.readFileSync(p('data', 'posts.json'), 'utf8'));
  const document = JSON.parse(fs.readFileSync(p('ground-truth', 'ground-truth.json'), 'utf8'));
  const window = buildWindow({ gt: document, posts });
  const det = emitDetector({ posts: window.corpus.slice(), window });
  assert.deepStrictEqual(det.duels.map(d => d.key.split('#')[0]).sort(), [
    'Goodstreak|Simorgh', 'KOmega|timonk', 'KingPiece|Polemistes', 'Lou Bloom|Toni7', 'Simorgh|Ūruz',
  ].sort(), 'exactly the five in-window pairings survive (D01 recovered by the mutual-opening-check-in start)');
  assert.strictEqual(det.duels.filter(d => d.status === 'ended').length, 4, 'one duel (Goodstreak|Simorgh) is still active in the window');
  assert.strictEqual(det.meta.outsideWindowEvents, 0, 'nothing reaches past the analyzed window today');
  assert.deepStrictEqual(det.meta.collisions, [], 'no id needed a duel-key suffix');
  // The two silence-sweep ends are window-edge artifacts the diff must be able to tell apart from genuine
  // extras, so they have to arrive tagged.
  const sweeps = lifecycles(det).filter(e => e.kind === 'end' && e.silenceSweepEnd);
  assert.strictEqual(sweeps.length, 2, 'both sweep ends carry the silence-sweep annotation');
  assert.ok(sweeps.every(e => e.windowEdge), 'and each is tagged as a window-edge verdict');
});

console.log(`\ngt-emit tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
