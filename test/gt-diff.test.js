#!/usr/bin/env node
'use strict';

// Tests for scripts/gt-diff.js — the classifier that aligns curated GT events with detector events.
//
// These are UNIT tests: every detector document is built BY HAND with the fixture builders, so each case
// pins exactly one classification rule without depending on what computeDuels happens to detect today.
// A join helper mirrors gt-window's resolved-event shape (gtId + src + the corpus postNumber/epoch), because
// gt-diff reads that join off `window.gtEvents` rather than re-joining by id.
//
// One case per class in the closed enum (CLASSES):
//   match, match+status tag, conflict:status, match+anchor,
//   missing, missing:checkin, extra, extra:checkin,
//   conflict:kind, conflict:duel (the alias identity alarm), unmapped:duel-gt, unmapped:duel-det,
// plus a summary-consistency case that reproduces the check-in-leak regression (synthesized check-ins must
// not enter the precision denominator).

const assert = require('assert');
const {
  buildDiff, CLASSES, pairKey, detPairFromKey, kindEquiv,
} = require('../scripts/gt-diff');
const { canonicalName } = require('../scripts/identities');
const { mk, gt, gtEvent, detDuel, detEvent, detDoc, BASE, DAY } = require('./gt-harness-fixture');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name); console.error('    ' + e.message); }
}

// A corpus of posts 1..upto. gt-diff only needs the CITED post ids to resolve to a post number/epoch; the
// authors here are irrelevant to the join (the join is by post id), so they are placeholders. The range is
// generous (60) so a synthetic case may cite any post up to #60 without tripping the join.
function posts(upto = 60) {
  const a = [];
  for (let n = 1; n <= upto; n++) a.push(mk(n, 'x', 'post ' + n));
  return a;
}

// The minimal `window` gt-diff consumes: it reads the GT join (gtEvents), the stale-date/post guards and the
// page coordinates — never the detector. This mirrors scripts/gt-window.js's resolved-event shape exactly.
function joinWindow(gtDoc, corpus, pageCount = 1) {
  const byId = new Map(corpus.map(p => [p.id, p]));
  const gtEvents = gtDoc.events.map((e) => {
    const post = byId.get(Number(e.post));
    return { gtId: e.id, src: e, post, postNumber: post.number, epoch: post.epoch, timestamp: post.timestamp, page: e.page, kind: e.kind };
  });
  return {
    pageCount,
    mode: 'derived-formula',
    windowEnd: { number: Math.max(...gtEvents.map(e => e.postNumber)) },
    gtEvents,
    gtDateMismatches: [],
    unresolvedGtPosts: [],
  };
}

function run(gtDoc, detDocument) {
  const window = joinWindow(gtDoc, posts());
  return buildDiff({ gt: gtDoc, det: detDocument, window });
}
const byGt = diff => new Map(diff.records.filter(r => r.gtId).map(r => [r.gtId, r]));
const one = (diff, gtId) => byGt(diff).get(gtId);
const classCount = (diff, cls) => diff.records.filter(r => r.class === cls).length;

console.log('gt-diff tests:\n');

// ===== match =====

test('match: crosswalk kind + same pair + same post is a clean match', () => {
  // GT accept of Alpha on p5, the detector records it as the P3 start on the same post.
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 5, 'accept', 'Alpha', 1, { opens: true, counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'Alpha', postNumber: 5, patternId: 'P3', opens: true })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'match');
  assert.strictEqual(rec.detId, 'det:p5:start');
  assert.deepStrictEqual(rec.tags, [], 'opens agree, closes agree, same post: no caveat tags');
});

test('match keeps the match class but tags match+status when a proposal opens differ', () => {
  // GT proposal opens a duel in the curation; the detector's matching proposal event does not. A proposal
  // status disagreement is reported as a TAG, never promoted to conflict:status (the kind stays the point).
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 5, 'proposal', 'Alpha', 1, { opens: true }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'proposal', actor: 'Alpha', postNumber: 5, patternId: 'P14', opens: false })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'match', 'a proposal status gap is a tag, not a conflict');
  assert.ok(rec.tags.includes('match+status'), 'the opens disagreement is still visible');
});

test('conflict:status: accept matches a start by kind but only the opens flag differs', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 5, 'accept', 'Alpha', 1, { opens: false, counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'Alpha', postNumber: 5, patternId: 'P3', opens: true })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'conflict:status');
  assert.ok(rec.tags.includes('match+status'));
  assert.strictEqual(rec.gtOpens, false, 'the curated flag is kept beside the detector one');
  assert.strictEqual(rec.detOpens, true);
});

test('match+anchor: the state machine acted one post away from where the curator filed it', () => {
  // GT files the accept on the offer post #7; the detector folded the offer into a start on #8 and records
  // #7 as the duel's proposal post. The pair matches, the post does not => match+anchor, both posts kept.
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 7, 'accept', 'Alpha', 1, { opens: true, counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#8', ['Alpha', 'Bravo'], {
    proposalPostNumber: 7,
    // The start post is #8, but its span opens at #7's epoch so the curated proposal (filed on #7) overlaps
    // it — the re-formation/overlap rule requires >=1 curated epoch inside the span before the pair maps.
    startEpoch: BASE + 6 * DAY,
    events: [detEvent('Alpha|Bravo#8', { kind: 'start', actor: 'Alpha', postNumber: 8, patternId: 'P3', opens: true })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'match');
  assert.ok(rec.tags.includes('match+anchor'));
  assert.strictEqual(rec.anchorGtPostNumber, 7, 'GT filed it on #7');
  assert.strictEqual(rec.anchorDetPostNumber, 8, 'the detector acted on #8');
});

// ===== missing =====

test('missing: a mapped duel whose curated lifecycle event has no detector record', () => {
  // The detector formed the duel (it maps by pair) but never emitted a start on the post GT curated.
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 9, 'commission', 'Alpha', 1, { opens: true, counterpart: 'Alpha + Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#2', ['Alpha', 'Bravo'], { events: [] })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'missing');
  assert.strictEqual(rec.detDuelKey, 'Alpha|Bravo#2', 'the mapped duel is named even though the event is absent');
});

test('missing:checkin: a GT check-in with no synthesized detector check-in is counted separately', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 9, 'checkin', 'Alpha', 1, { counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#2', ['Alpha', 'Bravo'], { events: [] })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'missing:checkin', 'GT check-ins ride their own counter (design R1)');
});

// ===== extra =====

test('extra and extra:checkin: detector records a mapped duel never curated', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 2, 'accept', 'Alpha', 1, { opens: true, counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#2', ['Alpha', 'Bravo'], {
    events: [
      detEvent('Alpha|Bravo#2', { kind: 'start', actor: 'Alpha', postNumber: 2, patternId: 'P3', opens: true }),
      detEvent('Alpha|Bravo#2', { kind: 'end', actor: 'Alpha', postNumber: 8, patternId: 'P6', closes: true }),
    ],
    checkins: [detEvent('Alpha|Bravo#2', { kind: 'checkin', actor: 'Alpha', postNumber: 5 })],
  })]);
  const diff = run(gtDoc, det);
  assert.strictEqual(classCount(diff, 'match'), 1, 'the curated accept matches');
  const extras = diff.records.filter(r => r.class === 'extra');
  assert.deepStrictEqual(extras.map(r => r.detId), ['det:p8:end'], 'the uncurated end is the extra');
  assert.strictEqual(classCount(diff, 'extra:checkin'), 1, 'the uncurated check-in is its own extra class');
});

// ===== conflict:kind =====

test('conflict:kind: same post + actor + pair, kinds incompatible (a proposal the detector folded into a start)', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 5, 'proposal', 'Alpha', 1),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'Alpha', postNumber: 5, patternId: 'P3' })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'conflict:kind');
  assert.strictEqual(rec.gtKind, 'proposal');
  assert.strictEqual(rec.detKind, 'start');
  assert.strictEqual(rec.detPattern, 'P3', 'the pattern that carried the detector verdict is recorded');
});

// ===== conflict:duel (the identity alarm) =====

test('conflict:duel: post + actor resolve to the SAME name, but the pair differs (alias identity alarm)', () => {
  // "Deleted Account" canonicalizes to "Lou Bloom" (data/identities.json), so the post + actor MATCH.
  // But the detector record belongs to a DIFFERENT pair ("Lou Bloom|Bravo") than GT's D04 ("Lou Bloom|Toni7")
  // — exactly the alias regression the harness exists to catch. The mapped duel itself carries no same-pair
  // event, so nothing shadows the cross-pair collision.
  const gtDoc = gt(1, { D04: ['Lou Bloom', 'Toni7'] }, [
    gtEvent('E1', 'D04', 6, 'checkin', 'Lou Bloom', 1, { counterpart: 'Toni7' }),
  ]);
  const det = detDoc([
    detDuel('Lou Bloom|Toni7#3', ['Lou Bloom', 'Toni7'], { events: [] }),            // maps D04, offers nothing
    detDuel('Lou Bloom|Bravo#6', ['Lou Bloom', 'Bravo'], {                            // a different pair
      events: [detEvent('Lou Bloom|Bravo#6', { kind: 'checkin', actor: 'Deleted Account', postNumber: 6 })],
    }),
  ]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(canonicalName('Deleted Account'), 'Lou Bloom', 'the alias resolution the test relies on');
  assert.strictEqual(rec.class, 'conflict:duel');
  assert.strictEqual(rec.gtPairKey, 'Lou Bloom|Toni7');
  assert.strictEqual(rec.detPairKey, 'Bravo|Lou Bloom', 'the detector record belongs to a different (sorted) pair — the alarm fires');
});

test('conflict:duel positive control: the same alias on the SAME pair is a clean match, not a conflict', () => {
  // Same alias resolution, but this time the detector record belongs to GT's own pair => match. Proves the
  // conflict above comes from the PAIR, not from alias handling.
  const gtDoc = gt(1, { D04: ['Lou Bloom', 'Toni7'] }, [
    gtEvent('E1', 'D04', 5, 'accept', 'Lou Bloom', 1, { opens: true, counterpart: 'Toni7' }),
  ]);
  const det = detDoc([detDuel('Lou Bloom|Toni7#5', ['Lou Bloom', 'Toni7'], {
    events: [detEvent('Lou Bloom|Toni7#5', { kind: 'start', actor: 'Deleted Account', postNumber: 5, patternId: 'P3', opens: true })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'match');
  assert.strictEqual(rec.actor, 'Lou Bloom', 'both sides canonicalized to one name');
});

// ===== unmapped duels =====

test('unmapped:duel-gt: a GT duel with no detector pair surfaces its events as unmapped, not missing', () => {
  const gtDoc = gt(1, { D03: ['Echo', 'Foxtrot'] }, [
    gtEvent('E1', 'D03', 30, 'checkin', 'Echo', 1),
    gtEvent('E2', 'D03', 31, 'accept', 'Echo', 1),
  ]);
  const det = detDoc([]);
  const diff = run(gtDoc, det);
  assert.deepStrictEqual(diff.summary.unmappedGtDuels, ['D03']);
  assert.ok(diff.records.every(r => r.gtId === null || r.class !== 'missing'), 'duel gaps are not double-counted as misses');
  assert.strictEqual(classCount(diff, 'unmapped:duel-gt'), 2);
});

test('unmapped:duel-det: a detector duel no GT duel claims surfaces its events as unmapped', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, []);
  const det = detDoc([detDuel('Golf|Hotel#20', ['Golf', 'Hotel'], {
    events: [detEvent('Golf|Hotel#20', { kind: 'start', actor: 'Golf', postNumber: 20, patternId: 'P3' })],
  })]);
  const diff = run(gtDoc, det);
  assert.deepStrictEqual(diff.summary.unmappedDetDuels, ['Golf|Hotel#20']);
  assert.strictEqual(classCount(diff, 'unmapped:duel-det'), 1);
});

// ===== the closed enum + summary consistency =====

test('every emitted record class is inside the closed CLASSES enum', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'], D03: ['Echo', 'Foxtrot'] }, [
    gtEvent('E1', 'D01', 5, 'accept', 'Alpha', 1, { opens: true }),
    gtEvent('E2', 'D01', 9, 'checkin', 'Alpha', 1),
    gtEvent('E3', 'D03', 30, 'checkin', 'Echo', 1),
  ]);
  const det = detDoc([
    detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
      events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'Alpha', postNumber: 5, patternId: 'P3', opens: true })],
      checkins: [detEvent('Alpha|Bravo#5', { kind: 'checkin', actor: 'Alpha', postNumber: 5 })],
    }),
  ]);
  const diff = run(gtDoc, det);
  for (const r of diff.records) assert.ok(CLASSES.includes(r.class), 'class outside the enum: ' + r.class);
});

test('summary counts are derived from the records and check-ins never enter the precision basis', () => {
  // One lifecycle match plus one synthesized check-in extra. The check-in is apparatus (design R1): it must
  // not move precision. If it leaked into the denominator this would read 1/2 = 0.5 instead of 1/1 = 1.
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 2, 'accept', 'Alpha', 1, { opens: true, counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#2', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#2', { kind: 'start', actor: 'Alpha', postNumber: 2, patternId: 'P3', opens: true })],
    checkins: [detEvent('Alpha|Bravo#2', { kind: 'checkin', actor: 'Alpha', postNumber: 5 })],
  })]);
  const diff = run(gtDoc, det);
  const s = diff.summary;

  // The record-count identities the artifact relies on.
  assert.strictEqual(s.match, classCount(diff, 'match'));
  assert.strictEqual(s.missing, classCount(diff, 'missing'));
  assert.strictEqual(s.extra, classCount(diff, 'extra'));
  assert.strictEqual(s.extraCheckin, classCount(diff, 'extra:checkin'));
  assert.strictEqual(s.detRecords, diff.records.filter(r => r.detId).length, 'detRecords is the whole detector inventory');
  assert.strictEqual(s.detLifecycleRecords + s.detCheckinRecords, s.detRecords, 'the lifecycle/check-in split sums to detRecords');

  // The regression guard: a single matched lifecycle event, precision over lifecycle only.
  assert.strictEqual(s.matchCheckin, 0);
  assert.strictEqual(s.extraCheckin, 1);
  assert.strictEqual(s.precision, 1, 'lifecycle precision ignores the synthesized check-in extra');
});

test('a same-pair duel whose span does NOT overlap the curated epochs is refused, not forced', () => {
  // GT curates one Alpha/Bravo duel and the detector offers an Alpha/Bravo duel that starts long AFTER every
  // curated event. Pairing them would assert an agreement that does not exist and would then grade every event
  // of both sides against the wrong opponent, so mapDuels leaves both sides unmapped.
  const document = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 2, 'commission', 'ZenMode', 1, { opens: true, counterpart: 'Alpha + Bravo' }),
  ]);
  // The detector duel starts a full day AFTER the last curated event, so no curated epoch falls in its span.
  const corpus = posts(20);
  const window = joinWindow(document, corpus);
  const det = detDoc([detDuel('Alpha|Bravo#12', ['Alpha', 'Bravo'], {
    startEpoch: corpus[11].epoch + DAY, events: [],
  })]);
  const diff = buildDiff({ gt: document, det, window });
  assert.deepStrictEqual(diff.duelMap, {}, 'no match is forced');
  assert.deepStrictEqual(diff.unmappedGtDuels.map(u => u.gtDuel), ['D01'], 'the GT side is named');
  assert.deepStrictEqual(diff.unmappedDetDuels.map(u => u.key), ['Alpha|Bravo#12'], 'and the detector side');
});

test('a collision-suffixed record id still yields its pair (two key coordinate systems)', () => {
  // detPairFromKey is fed BOTH a duel key (`Alpha|Bravo#2`) and a document-wide id collision resolved as
  // `<id>#<duelKey>` (`det:p4:end#Alpha|Bravo#2`), where the pair sits between two `#`s. Splitting on the
  // first `#` returns "det:p4:end", which would silently turn a real match into conflict:duel.
  assert.strictEqual(pairKey(['Bravo', 'Alpha']), 'Alpha|Bravo', 'pairKey is sorted and canonical');
  assert.strictEqual(detPairFromKey('Alpha|Bravo#2'), 'Alpha|Bravo', 'a plain duel key');
  assert.strictEqual(detPairFromKey('Alpha|Bravo'), 'Alpha|Bravo', 'a key with no anchor is its own pair');
  assert.strictEqual(detPairFromKey('det:p4:end#Alpha|Bravo#2'), 'Alpha|Bravo', 'a collision-suffixed id');
});

test('the pattern rows of the crosswalk exclude verdicts the corpus EDGE produces', () => {
  // A curated concede must never be paired with a silence sweep: P9/P11 are decided by the truncation, not by
  // the post the curator filed, so matching them would invent an agreement out of the harness\'s own window.
  assert.strictEqual(kindEquiv('concede', { kind: 'end', patternId: 'P6' }), true, 'a declared concession counts');
  assert.strictEqual(kindEquiv('concede', { kind: 'end', patternId: 'P9' }), false, 'a one-sided sweep does not');
  assert.strictEqual(kindEquiv('concede', { kind: 'end', patternId: 'P11' }), false, 'nor a mutual-silence sweep');
  assert.strictEqual(kindEquiv('commission', { kind: 'start', patternId: 'P1' }), true, 'a commission is P1');
  assert.strictEqual(kindEquiv('commission', { kind: 'start', patternId: 'P3' }), false, 'any other start is not');
  assert.strictEqual(kindEquiv('checkin', { kind: 'checkin' }), true, 'the check-in row needs no pattern');
  assert.strictEqual(kindEquiv('checkin', null), false, 'no event is never an equivalent one');
});

test('summary recall/precision are lifecycle-only ratios and never divide by zero', () => {
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'], D03: ['Echo', 'Foxtrot'] }, [
    gtEvent('E1', 'D01', 5, 'accept', 'Alpha', 1, { opens: true, counterpart: 'Bravo' }),
    gtEvent('E2', 'D03', 30, 'checkin', 'Echo', 1),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'Alpha', postNumber: 5, patternId: 'P3', opens: true })],
  })]);
  const s = run(gtDoc, det).summary;
  assert.strictEqual(s.recall, 1, 'the one mapped-duel lifecycle event matched');
  assert.ok(s.unmappedGtDuels.includes('D03'), 'the unmapped duel is a duel-level gap, not a recall denominator');
});

// ===== counterpartSet consumed: the commission identity alarm (design §4) =====

test('conflict:duel: a commission whose named counterpart is NOT the mapped pair is the commission alarm', () => {
  // The commission matches the detector P1 start on post + actor + pair, so nothing shadows it — but the
  // organizer's counterpart names a THIRD name ("Alpha + Echo"), so the named set cannot equal the pair.
  // The curated counterpart is an INDEPENDENT identity claim, so the mismatch is graded conflict:duel.
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 5, 'commission', 'ZenMode', 1, { opens: true, counterpart: 'Alpha + Echo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'ZenMode', postNumber: 5, patternId: 'P1', opens: true })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'conflict:duel', 'the counterpart set disagreed with the mapped pair');
  assert.deepStrictEqual(rec.gtCounterpartSet, ['Alpha', 'Echo'], 'the two spellings that disagreed are recorded');
  assert.strictEqual(rec.gtPairKey, 'Alpha|Bravo');
  assert.strictEqual(rec.detPairKey, 'Alpha|Bravo', 'the pair itself matched — only the named counterpart differed');
});

test('commission positive control: a counterpart set that EQUALS the pair is a clean match, not a conflict', () => {
  // Same commission, same start, but the organizer names exactly the pair => no alarm. Proves the guard above
  // fires on the counterpart MISMATCH, not on commissions in general (this is what E12/E22 look like today).
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 5, 'commission', 'ZenMode', 1, { opens: true, counterpart: 'Alpha + Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#5', ['Alpha', 'Bravo'], {
    events: [detEvent('Alpha|Bravo#5', { kind: 'start', actor: 'ZenMode', postNumber: 5, patternId: 'P1', opens: true })],
  })]);
  const rec = one(run(gtDoc, det), 'E1');
  assert.strictEqual(rec.class, 'match', 'a counterpart that names the real pair is just a commission match');
});

// ===== edge-excluded precision (report §7) =====

test('precision counts window-edge sweep ends; precisionEdgeExcluded drops them from both sides', () => {
  // One lifecycle match plus one UNPAIRED silence-sweep end on the corpus edge. The sweep end is a
  // truncation artifact, not a detection find, so it drags the raw precision down but is excluded from the
  // edge-excluded metric — while the raw counts (extra=1) stay put.
  const gtDoc = gt(1, { D01: ['Alpha', 'Bravo'] }, [
    gtEvent('E1', 'D01', 2, 'accept', 'Alpha', 1, { opens: true, counterpart: 'Bravo' }),
  ]);
  const det = detDoc([detDuel('Alpha|Bravo#2', ['Alpha', 'Bravo'], {
    events: [
      detEvent('Alpha|Bravo#2', { kind: 'start', actor: 'Alpha', postNumber: 2, patternId: 'P3', opens: true }),
      detEvent('Alpha|Bravo#2', { kind: 'end', actor: 'Alpha', postNumber: 8, patternId: 'P9', closes: true, silenceSweepEnd: true, windowEdge: true }),
    ],
  })]);
  const s = run(gtDoc, det).summary;
  assert.strictEqual(s.match, 1);
  assert.strictEqual(s.extra, 1, 'the sweep end is still a plain extra in the raw counts');
  assert.strictEqual(s.windowEdge, 1, 'and carries the window-edge tag');
  assert.strictEqual(s.precision, 0.5, 'raw precision counts the edge extra in the denominator (1/2)');
  assert.strictEqual(s.precisionEdgeExcluded, 1, 'dropping the edge record from BOTH sides reads 1/1: a real detection, not a miss');
});

// ===== a curated check-in on a conflict path never enters the recall denominator (#7) =====

test('a GT check-in that resolves to conflict:duel is excluded from recall, never counted as a miss', () => {
  // A curated check-in reaches a NON-checkin detector record on a DIFFERENT pair (pass 3), so the record is
  // conflict:duel with no `checkin` class and no `checkin` tag. Only its gtKind says "check-in"; without the
  // gtKind guard the apparatus would count it as a lifecycle GT record and report recall 0/1.
  const gtDoc = gt(1, { D04: ['Lou Bloom', 'Toni7'] }, [
    gtEvent('E1', 'D04', 6, 'checkin', 'Lou Bloom', 1, { counterpart: 'Toni7' }),
  ]);
  const det = detDoc([
    detDuel('Lou Bloom|Toni7#3', ['Lou Bloom', 'Toni7'], { events: [] }),
    detDuel('Lou Bloom|Bravo#6', ['Lou Bloom', 'Bravo'], {
      events: [detEvent('Lou Bloom|Bravo#6', { kind: 'start', actor: 'Deleted Account', postNumber: 6, patternId: 'P3' })],
    }),
  ]);
  const diff = run(gtDoc, det);
  const rec = one(diff, 'E1');
  assert.strictEqual(rec.class, 'conflict:duel', 'the check-in reached the cross-pair detector record');
  assert.strictEqual(rec.gtKind, 'checkin', 'its curated kind still says check-in');
  assert.strictEqual(diff.summary.conflictDuel, 1);
  assert.strictEqual(diff.summary.recall, null, 'no lifecycle GT record in the denominator: the check-in never leaked in (0/1 would be the leak)');
});

console.log(`\ngt-diff tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
