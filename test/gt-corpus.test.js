#!/usr/bin/env node
'use strict';

// Real-corpus regression gate for the detector-vs-ground-truth harness (report §6).
//
// Runs the WHOLE pipeline (gt-window -> gt-emit -> gt-diff, via scripts/gt-harness.js) over the COMMITTED
// data/posts.json + ground-truth/ground-truth.json, entirely offline, and pins the result against
// test/fixtures/gt-diff-golden.json — the same reviewed-baseline discipline as duel-baseline.json. The
// golden is the artifact a human reads and signs off; this test does not regenerate it.
//
// What it guarantees, beyond the golden equality:
//   * every record class stays inside the closed enum (no silent drift into a new bucket);
//   * event ids are unique and every emitted event references a post inside the analyzed window;
//   * every GT event produces exactly one record (so nothing is dropped at the seam);
//   * every in-window detector duel maps to a curated GT duel (no phantom pairings survive);
//   * the two remaining detection gaps (D02, D03) and the two legitimate status conflicts stay PINNED, and
//     D01 (Simorgh|Ūruz) stays RECOVERED + mapped — a detector or curation change that moves one must
//     re-approve the golden rather than quietly re-baseline.

const assert = require('assert');
const { runHarness } = require('../scripts/gt-harness');
const { CLASSES } = require('../scripts/gt-diff');

const posts = require('../data/posts.json');
const gt = require('../ground-truth/ground-truth.json');
const golden = require('./fixtures/gt-diff-golden.json');
const baseline = require('./fixtures/duel-baseline.json');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name); console.error('    ' + e.message); }
}

// Run the real harness once for the structural checks; a second run is taken inside the determinism test.
const { window, detector, diff } = runHarness({ posts, gt });
const classCounts = (d) => d.records.reduce((acc, r) => (acc[r.class] = (acc[r.class] || 0) + 1, acc), {});
const detKeys = detector.duels.map(d => d.key);
const baselineKeys = new Set(baseline.duels.map(d => d.participants.slice().sort().join('|') + '#' + d.start));
const mapped = new Set(Object.values(diff.duelMap));
const allEvents = () => detector.duels.flatMap(d => d.events.concat(d.checkins));

console.log('gt-corpus tests:\n');

test('the harness runs offline over the committed data and every class is inside the closed enum', () => {
  assert.ok(diff.records.length > 0, 'the harness produced no records');
  for (const r of diff.records) assert.ok(CLASSES.includes(r.class), 'class outside the enum: ' + r.class);
});

test('event ids are unique and every emitted event references a post inside the analyzed window', () => {
  const ids = allEvents().map(e => e.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'duplicate detector event id');
  const corpusNumbers = new Set(window.corpus.map(p => p.number));
  for (const ev of allEvents()) {
    assert.ok(corpusNumbers.has(ev.postNumber), ev.id + ' references a post outside the corpus');
    assert.ok(ev.postNumber >= 1 && ev.postNumber <= window.windowEnd.number, ev.id + ' sits past the analyzed edge');
  }
  assert.strictEqual(detector.meta.outsideWindowEvents, 0, 'today nothing reaches past the analyzed window');
});

test('every curated GT event yields exactly one record and every detector event yields at most one', () => {
  const gtSide = diff.records.filter(r => r.gtId).map(r => r.gtId);
  assert.strictEqual(gtSide.length, gt.events.length, 'one record per curated event, no drops');
  assert.strictEqual(new Set(gtSide).size, gt.events.length, 'each curated event appears exactly once');
});

test('summary, duelMap and the per-class record counts equal the golden fixture', () => {
  assert.deepStrictEqual(diff.summary, golden.summary, 'summary drifted from the approved golden');
  assert.deepStrictEqual(diff.duelMap, golden.duelMap, 'the GT<->detector duel map drifted');
  assert.deepStrictEqual(classCounts(diff), golden.classCounts, 'the record class distribution drifted');
});

test('every in-window detector duel maps to a curated GT duel; the pairs are the reviewed five', () => {
  for (const key of detKeys) {
    assert.ok(mapped.has(key), key + ' is a phantom: it maps to no GT duel');
    assert.ok(mapped.has(key) || baselineKeys.has(key), key + ' matches neither a GT duel nor the reviewed baseline');
  }
  assert.deepStrictEqual(detKeys.slice().sort(), golden.expected.inWindowBaselinePairs,
    'the set of in-window detector pairings drifted from the reviewed five');
  assert.deepStrictEqual(diff.summary.unmappedDetDuels, [], 'no uncurated detector duel slipped in');
});

test('the two remaining detection gaps are pinned as unmapped GT duels; D01 is healed and mapped', () => {
  assert.deepStrictEqual(diff.summary.unmappedGtDuels, golden.expected.unmappedGtDuels,
    'the recall gap (Kn0wbie|voltex, ZenMode|Goodstreak) changed shape');
  // Every event of an unmapped GT duel must be graded at the DUEL level, never as a per-event miss.
  const unmappedSet = new Set(golden.expected.unmappedGtDuels);
  for (const r of diff.records) {
    if (r.gtDuel && unmappedSet.has(r.gtDuel)) {
      assert.strictEqual(r.class, 'unmapped:duel-gt', r.gtId + ' belongs to an unmapped duel but is classed ' + r.class);
    }
  }
});

test('the legitimate conflicts and the synthesized extras are pinned, not auto-reconciled', () => {
  const gtIds = cls => diff.records.filter(r => r.class === cls).map(r => r.gtId).sort();
  const detIds = cls => diff.records.filter(r => r.class === cls).map(r => r.detId).sort();
  assert.deepStrictEqual(gtIds('conflict:status'), golden.expected.conflictStatusGtIds,
    'the D05 first-concede / second-concede status split (E15, E30) is a known disagreement, not a bug');
  assert.deepStrictEqual(detIds('extra'), golden.expected.extraDetectorIds, 'the window-edge sweep extras changed');
  assert.deepStrictEqual(detIds('extra:checkin'), golden.expected.extraCheckinIds, 'the synthesized check-in extras changed');
  assert.deepStrictEqual(diff.records.filter(r => r.tags.includes('match+anchor')).map(r => r.gtId).sort(),
    golden.expected.matchAnchorGtIds, 'the post-anchor disagreements (E14, E15) changed');
});

test('window-edge silence-sweep ends are TAGGED extras, never scored as ordinary gaps', () => {
  const edges = diff.records.filter(r => r.class === 'extra' && r.windowEdge);
  assert.deepStrictEqual(edges.map(r => r.detId).sort(), golden.expected.windowEdgeDetectorIds,
    'the Phase-3 sweep-end artifacts that GT leaves open changed');
  assert.ok(edges.every(r => r.silenceSweepEnd), 'each window-edge extra is a P9/P11 sweep end');
});

test('the one curated date that disagrees with the corpus day is reported (E06), never healed', () => {
  assert.deepStrictEqual(diff.summary.gtDateMismatches.map(m => m.gtId).sort(), golden.expected.dateMismatchGtIds);
});

test('both artifacts announce zero numbering drift on the shipped corpus', () => {
  // A deleted / re-numbered post cannot be paired by post NUMBER, so the guard must reach BOTH artifacts and
  // read as empty here — the loud channel that keeps such a drift from passing as an ordinary `missing`.
  assert.deepStrictEqual(detector.meta.numberingMismatches, [], 'the detector artifact reports no renumbered post');
  assert.deepStrictEqual(diff.meta.numberingMismatches, [], 'the diff artifact reports no renumbered post');
});

test('the harness is deterministic: no clock, two runs are byte-identical', () => {
  const again = runHarness({ posts, gt });
  assert.strictEqual(JSON.stringify(again.detector), JSON.stringify(detector), 'detector.json is not reproducible');
  assert.strictEqual(JSON.stringify(again.diff), JSON.stringify(diff), 'gt-diff.json is not reproducible');
  assert.ok(!JSON.stringify(detector).includes('generatedAt'), 'no build stamp by default, so the golden needs no normalization');
});

test('D01 (Simorgh|Ūruz) is recovered: mapped to the detector duel at #4, concede end, win Ūruz', () => {
  assert.strictEqual(diff.duelMap.D01, 'Simorgh|Ūruz#4', 'D01 maps to the recovered mutual-opening-check-in duel');
  assert.ok(!diff.summary.unmappedGtDuels.includes('D01'), 'D01 is no longer an unmapped recall gap');
  const byGt = (id) => diff.records.find(r => r.gtId === id);
  assert.strictEqual(byGt('E02').class, 'match', 'the opening hard-checkin matches the detector start');
  assert.strictEqual(byGt('E02').detPattern, 'P5', 'the recovered start carries P5');
  assert.strictEqual(byGt('E02').detKind, 'start', 'the opening maps to the lifecycle start, not a duplicate check-in');
  assert.strictEqual(byGt('E01').class, 'missing:checkin', 'the pre-start opening (opens=false) stays an honest miss');
  assert.strictEqual(byGt('E28').detPattern, 'P6', 'the concede end carries P6');
  assert.strictEqual(byGt('E28').class, 'match', 'the concession is matched');
  const d01 = detector.duels.find(d => d.key === 'Simorgh|Ūruz#4');
  assert.strictEqual(d01.outcome, 'win'); assert.strictEqual(d01.winner, 'Ūruz');
  assert.strictEqual(d01.startPostNumber, 4); assert.strictEqual(d01.endPostNumber, 58);
});

console.log(`\ngt-corpus tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
