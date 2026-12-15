#!/usr/bin/env node
'use strict';

// Cadence strip (v9) — covers the compute cascade, per-author split, intensity
// mapping, per-user cadence, and both render modes. Pure Node, mirrors the
// style of the other test/*.test.js files.

const assert = require('assert');
const path = require('path');
const {
  bucketizeEpochs,
  computeCadenceFromPosts,
  computeUserPostCadence,
} = require('../scripts/duels');
const strip = require('../scripts/cadence/strip.js');

const DAY = 86400;          // seconds
const DAY_MS = 86400000;
// Fixed reference so date math is deterministic (2026-12-11 local-ish, but only
// the offset from it matters).
const REF = 1796994059;     // seconds
const REF_MS = REF * 1000;

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (e) {
    failed++;
    console.error(`  \u2717 ${name}`);
    console.error(`    ${e.message}`);
  }
}

function sum(arr) { return arr.reduce((s, x) => s + x, 0); }

// Helper: a check-in post (body "check-in" trips isCheckIn).
function checkIn(author, offsetDays, extra) {
  return Object.assign({ author, epoch: REF - offsetDays * DAY, body: 'check-in' }, extra || {});
}

console.log('\ncadence strip');

// ---- (a) per-author split (duel-anchored window, v10) --------------------
test('per-author split: duel-anchored window -> one bucket per span day, A>0 / B all-zero', () => {
  const duel = {
    participants: ['Alice', 'Bob'],
    startEpoch: REF - 3 * DAY,
    endEpoch: REF,
    // No status -> treated as ended -> window right edge = last check-in (§2),
    // so no trailing grey to "now".
  };
  const posts = [
    checkIn('Alice', 1),
    checkIn('Alice', 2),
    checkIn('Alice', 2),   // two on the same (earlier) day -> count of 2
  ];
  const spark = computeCadenceFromPosts(duel, posts, REF);

  assert.ok(spark.window, 'duel-anchored window present');
  assert.strictEqual(spark.window.live, false, 'ended duel -> not live');
  assert.ok(spark.recentDays, 'recentDays present');
  const a = spark.recentDays.Alice;
  const b = spark.recentDays.Bob;
  // Check-ins span first-check-in day .. last-check-in day = 2 calendar days.
  assert.ok(Array.isArray(a) && a.length === 2, 'Alice has one bucket per span day (2 here)');
  assert.ok(Array.isArray(b) && b.length === 2, 'Bob shares the identical bucket layout');
  assert.deepStrictEqual(a, [2, 1], 'oldest->newest: two check-ins on first day, one on last');
  assert.strictEqual(sum(b), 0, 'Bob is all zeros');
  assert.strictEqual(sum(a), 3, 'Alice total = 3');
  assert.strictEqual(spark.weeks, undefined, 'no weeks (span < 7 days)');
  assert.strictEqual(spark.months, undefined, 'no months (span < 7 days)');
  assert.strictEqual(spark.years, undefined, 'no years (span < 7 days)');
});

test('no check-ins -> duel cadence is null (renders nothing)', () => {
  const duel = { participants: ['Alice', 'Bob'], startEpoch: REF - 3 * DAY, endEpoch: REF, status: 'ended' };
  const posts = [
    { author: 'Alice', epoch: REF - 1 * DAY, body: 'a long ordinary reply about duel strategy with plenty of unrelated words here and no marker at all whatsoever' },
  ];
  const spark = computeCadenceFromPosts(duel, posts, REF);
  assert.strictEqual(spark, null, 'duel with no check-ins yields null cadence');
});

// ---- (b) adaptive cascade -------------------------------------------------
test('adaptive cascade: a >28-day span yields a months bucket and the day window stays 7', () => {
  // Events at ~ref and ~90 days earlier: older ones must roll past weeks into months.
  const epochs = [
    REF_MS,                       // today
    REF_MS - 2 * DAY_MS,          // recent day
    REF_MS - 20 * DAY_MS,         // a week bucket
    REF_MS - 95 * DAY_MS,         // far older -> months (or years)
  ];
  const b = bucketizeEpochs(epochs, REF);

  assert.strictEqual(b.recentDays.length, 7, 'day window is exactly 7');
  assert.ok(Array.isArray(b.months) && b.months.length >= 1, 'a months bucket is produced');
  // day window must not have swallowed the 95-day-old event
  assert.strictEqual(sum(b.recentDays), 2, 'only the two recent events are in days');
  assert.ok(sum(b.months) >= 1, 'the old event is counted in months');
});

test('adaptive cascade: short (<7-day) cadence produces no weeks/months/years', () => {
  const epochs = [REF_MS, REF_MS - DAY_MS, REF_MS - 3 * DAY_MS];
  const b = bucketizeEpochs(epochs, REF);
  assert.strictEqual(b.recentDays.length, 7);
  assert.strictEqual(b.weeks, undefined, 'no weeks scale when nothing is that old');
  assert.strictEqual(b.months, undefined);
  assert.strictEqual(b.years, undefined);
});

// ---- (c) intensity mapping -----------------------------------------------
test('intensity: a day bucket with 3 check-ins is full opacity, with 1 is 55%', () => {
  const color = 'var(--cadence)';
  assert.strictEqual(
    strip.cadenceBucketStyle(3, 'd', color),
    'color-mix(in srgb, var(--cadence) 100%, transparent)',
    '3 day check-ins -> 100%');
  assert.strictEqual(
    strip.cadenceBucketStyle(1, 'd', color),
    'color-mix(in srgb, var(--cadence) 55%, transparent)',
    '1 day check-in -> 55%');
  assert.strictEqual(strip.cadenceBucketStyle(0, 'd', color), 'var(--empty)', 'empty -> --empty');
  // spot-check week tier boundary
  assert.strictEqual(
    strip.cadenceBucketStyle(4, 'w', color),
    'color-mix(in srgb, var(--cadence) 100%, transparent)');
});

// ---- (d) per-user cadence counts ALL posts ------------------------------
test('per-user cadence counts ALL posts, not only check-ins', () => {
  const posts = [
    { author: 'Carl', epoch: REF - 1 * DAY, body: 'check-in' },
    { author: 'Carl', epoch: REF - 1 * DAY, body: 'just a long discussion reply with lots of unrelated words here about the duel strategy and nothing else relevant at all whatsoever' },
    { author: 'Carl', epoch: REF - 12 * DAY, body: 'another ordinary comment that is clearly not a check in marker' },
    { author: 'Dana', epoch: REF - 1 * DAY, body: 'unrelated user post' },
  ];
  const cadence = computeUserPostCadence('Carl', posts, REF);
  assert.ok(cadence, 'cadence produced');
  assert.ok(cadence.firstPostDate, 'firstPostDate present');
  const total = (cadence.recentDays ? sum(cadence.recentDays) : 0)
    + (cadence.weeks ? sum(cadence.weeks) : 0)
    + (cadence.months ? sum(cadence.months) : 0)
    + (cadence.years ? sum(cadence.years) : 0);
  assert.strictEqual(total, 3, 'all three of Carl posts counted (2 recent-day + 1 in weeks)');
  // The 12-day-old post is outside the 7-day window, so recent-day buckets hold only 2.
  assert.ok(cadence.recentDays && sum(cadence.recentDays) === 2, 'two recent-day posts');
  assert.ok(cadence.weeks && sum(cadence.weeks) === 1, 'the older post lands in the weeks scale');
});

// ---- (e) compact sums two users per scale --------------------------------
test('renderCadenceStrip compact sums the two users per scale', () => {
  const series = {
    recentDays: { Alice: [0, 0, 0, 0, 0, 0, 3], Bob: [0, 0, 0, 0, 0, 0, 1] },
    weeks: { Alice: [1, 0, 2], Bob: [0, 1, 1] },
  };
  const html = strip.renderCadenceStrip(series, {
    variant: 'compact', unit: 'check-in', names: ['Alice', 'Bob'], nowTs: REF_MS,
  });
  assert.ok(html, 'compact html produced');
  assert.ok(!html.includes('t__rows'), 'compact is a single row (no rich rows)');
  assert.ok(html.includes('<span class="t">'), 'has a single .t track');
  // Alice last day 3 + Bob last day 1 = 4 check-ins combined -> tooltip "combined 4 check-ins"
  assert.ok(/combined 4 check-ins/.test(html), 'summed last-day bucket shows 4');
  // Summed intensity for 4 (>=3) -> full opacity.
  assert.ok(html.includes('color-mix(in srgb, var(--cadence) 100%, transparent)'),
    'summed bucket of 4 renders full opacity');
});

test('cadenceSumScales sums element-wise and right-anchors differing lengths', () => {
  const summed = strip.cadenceSumScales(
    { recentDays: [1, 2], weeks: [3] },
    { recentDays: [0, 0, 4, 5] });
  // recentDays right-anchored to length 4: [1,2] aligns to the two newest slots,
  // so [0,0,1,2] + [0,0,4,5] = [0,0,5,7]
  assert.deepStrictEqual(summed.recentDays, [0, 0, 5, 7]);
  assert.deepStrictEqual(summed.weeks, [3]);
});

// ---- (f) rich renders one row per participant + legend -------------------
test('renderCadenceStrip rich renders one row per participant with chart colors and a legend', () => {
  const series = {
    recentDays: { KOmega: [0, 0, 1, 0, 2, 0, 0], timonk: [1, 0, 0, 0, 0, 3, 0] },
    weeks: { KOmega: [1, 1], timonk: [0, 2] },
  };
  const html = strip.renderCadenceStrip(series, {
    variant: 'rich', unit: 'check-in', names: ['KOmega', 'timonk'], nowTs: REF_MS,
  });
  const rowMatches = html.match(/class="t__row"/g) || [];
  assert.strictEqual(rowMatches.length, 2, 'two rows (one per participant)');
  assert.ok(html.includes('var(--chart-1)'), 'first participant uses --chart-1');
  assert.ok(html.includes('var(--chart-2)'), 'second participant uses --chart-2');
  assert.ok(html.includes('t__legend'), 'legend rendered');
  assert.ok(html.includes('>@KOmega<'), 'who label for KOmega');
  assert.ok(html.includes('>@timonk<'), 'who label for timonk');
  // Rich tooltip text uses @user, not "combined".
  assert.ok(html.includes('@KOmega'), 'rich tooltips are per-user');
  assert.ok(!html.includes('combined'), 'rich never says combined');
});

// ---- extra: tooltip text + label formats ---------------------------------
test('tooltip label formats match spec (day / cross-month week / month / year)', () => {
  // 12 Jun 2024 (day)
  const d = new Date(2024, 5, 12);
  assert.strictEqual(strip.cadenceLabel(d, 'd'), '12 Jun 2024');
  assert.strictEqual(strip.cadenceLabel(new Date(2024, 5, 1), 'm'), 'Jun 2024');
  assert.strictEqual(strip.cadenceLabel(new Date(2024, 0, 1), 'y'), '2024');
  // same-month week range 3-9 Jun 2024
  assert.strictEqual(strip.cadenceLabel(new Date(2024, 5, 3), 'w'), '3\u20139 Jun 2024');
  // cross-month week range 28 May - 3 Jun 2024
  assert.strictEqual(strip.cadenceLabel(new Date(2024, 4, 28), 'w'), '28 May \u2013 3 Jun 2024');
});

test('renderCadenceStrip returns empty string for null/no-data series', () => {
  assert.strictEqual(strip.renderCadenceStrip(null, { variant: 'compact' }), '');
  const empty = { recentDays: { A: [0, 0, 0, 0, 0, 0, 0] }, weeks: { A: [0, 0] } };
  assert.strictEqual(strip.renderCadenceStrip(empty, { variant: 'compact', names: ['A'] }), '');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
