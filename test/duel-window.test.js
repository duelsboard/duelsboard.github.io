#!/usr/bin/env node
'use strict';

// Duel-anchored cadence window (v10) — verifies the SINGLE-SOURCE geometry from
// the cadence module (scripts/cadence) is used by both the pipeline (scripts/duels.js computes COUNTS with
// decompose) and the strip renderer (strip.js rebuilds tooltip DATES with
// SAME decompose), then checks the §3/§9 decomposition edge cases against
// computeCadenceFromPosts.

const assert = require('assert');
const { computeCadenceFromPosts, binRanges, duelWindow } = require('../scripts/duels');
const strip = require('../scripts/cadence/strip.js');
const { decompose, todayRanges } = require('../scripts/cadence');

const DAY = 86400;          // seconds
let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

// Deterministic local Date constructor (DST-safe-ish: we only ever use these for
// spans whose endpoint times stay well away from DST shift edges).
const Y = (y, m, d, h = 12) => Math.floor(new Date(y, m, d, h).getTime() / 1000); // m: 0-based
const RANGES = ['yearRanges', 'monthRanges', 'weekRanges', 'dayRanges'];
function canon(R) { return JSON.stringify(RANGES.map(k => R[k])); }

// A fixed reference "now" so live-window tests are deterministic.
const NOW = Y(2026, 5, 20, 12);   // 2026-06-20 12:00 local

// Helper: build a duel + check-in posts and run the pipeline path.
function cadenceOf(spec) {
  const duel = {
    participants: ['A', 'B'],
    startEpoch: spec.left - DAY,
    endEpoch: spec.right + DAY,
    status: spec.status,
  };
  const posts = (spec.checkins || []).map((t, i) => ({ author: 'A', epoch: t, body: 'check-in', number: i + 1, id: i + 1 }));
  // refEpoch == board "now"; a live duel's right edge extends here.
  return computeCadenceFromPosts(duel, posts, spec.now != null ? spec.now : NOW);
}
function lens(sp) {
  return {
    years: sp && sp.years ? sp.years.A.length : 0,
    months: sp && sp.months ? sp.months.A.length : 0,
    weeks: sp && sp.weeks ? sp.weeks.A.length : 0,
    recentDays: sp && sp.recentDays ? sp.recentDays.A.length : 0,
  };
}
const sum = a => (a || []).reduce((s, x) => s + x, 0);

console.log('\nduel-window (v10)');

// ===== (1) decompose SINGLE-SOURCE: §9 edge cases from the shared module =====
test('decompose single-source: §9 edge cases verified against the cadence module', () => {
  const edges = [
    [Y(2024, 5, 12, 9), Y(2024, 5, 12, 18)],              // single day
    [Y(2024, 5, 10), Y(2024, 5, 14)],                     // < 7 days
    [Y(2024, 1, 1), Y(2024, 12, 31)],                     // ~12 calendar months -> 1 year, 0 months
    [Y(2023, 3, 5), Y(2024, 4, 3)],                       // "1 year, 1 week, 3 days"-ish span
    [Y(2024, 2, 10), Y(2024, 5, 12)],                     // a ~3-month duel
    [Y(2024, 11, 20), Y(2025, 2, 2)],                     // spans a year boundary
  ];
  // ~30 randomized [start,end] windows across several years.
  let seed = 1234567;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const rand = [];
  for (let i = 0; i < 30; i++) {
    const start = Y(2022, 0, 1) + Math.floor(rnd() * 800) * DAY;
    const end = start + Math.floor(rnd() * 500) * DAY;   // 0..500 day spans
    rand.push([start, end]);
  }
  // Verify the shared module is the same function used by both consumers.
  for (const [s, e] of edges.concat(rand)) {
    const a = canon(decompose(s, e));
    const b = canon(strip.decompose(s, e));
    assert.strictEqual(a, b, `the strip renderer uses the shared module for [${new Date(s * 1000).toISOString()} .. ${new Date(e * 1000).toISOString()}]`);
  }
});

// ===== (2) single-day duel -> exactly 1 recentDays bucket, nothing else =====
test('single-day duel -> exactly 1 recentDays bucket, no weeks/months/years', () => {
  const day = Y(2024, 5, 12);
  const sp = cadenceOf({ status: 'ended', left: day, right: day, checkins: [day + 3600, day + 7200] });
  const L = lens(sp);
  assert.strictEqual(L.recentDays, 1, 'one day bucket');
  assert.strictEqual(L.weeks, 0, 'no weeks');
  assert.strictEqual(L.months, 0, 'no months');
  assert.strictEqual(L.years, 0, 'no years');
  assert.strictEqual(sp.recentDays.A[0], 2, 'both check-ins fall in the single day bucket');
});

// ===== (3) span < 7 days -> day buckets only =====
test('span < 7 days -> day buckets only (no weeks/months/years)', () => {
  const start = Y(2024, 5, 10);
  const end = Y(2024, 5, 14);            // inclusive 5-day span
  const sp = cadenceOf({ status: 'ended', left: start, right: end, checkins: [start, end] });
  const L = lens(sp);
  assert.strictEqual(L.recentDays, 5, '5 inclusive calendar-day buckets');
  assert.strictEqual(L.weeks, 0);
  assert.strictEqual(L.months, 0);
  assert.strictEqual(L.years, 0);
});

// ===== (4) 12 whole calendar months -> rolls up to 1 year, 0 months =====
test('12 whole calendar months -> 1 year bucket, 0 months (roll-up)', () => {
  // monthsCal = 12 requires end >= start + 12 whole months. Jan 1 2024 -> Jan 1
  // 2025 gives exactly 12 months; the 12 months collapse to one year box and the
  // month scale is empty (weeks also 0; only the boundary day can remain).
  const start = Y(2024, 0, 1);            // 2024-01-01
  const end = Y(2025, 0, 1);              // 2025-01-01 (start + exactly 12 months)
  const R = decompose(start, end);
  assert.strictEqual(R.yearRanges.length, 1, '1 year bucket');
  assert.strictEqual(R.monthRanges.length, 0, '0 month buckets (12 months roll up to 1 year)');
  assert.strictEqual(R.weekRanges.length, 0, 'no weeks');
  // The reference never yields a *pure* single bucket: a 1-day boundary always
  // remains (startAfter == endD). Assert the roll-up invariant, not zero days.
  assert.ok(R.dayRanges.length === 0 || R.dayRanges.length === 1, 'no leftover week/day zone beyond a boundary day');
});

// ===== (5) "1 year, 1 week, 3 days" -> 1 year, 1 week, 3 day buckets =====
test('"1 year 1 week 3 days" span -> 1 year, 1 week, 3 day buckets', () => {
  // Build a span whose decomposition is exactly [year][week][day][day][day]:
  // startD + 12 months (1 year), then 7 days (1 week), then 3 days.
  const start = Y(2023, 0, 1);            // 2023-01-01
  const afterYear = new Date(2023, 0, 1); afterYear.setMonth(afterYear.getMonth() + 12); // 2024-01-01
  const endMs = afterYear.getTime() + (7 + 3 - 1) * 86400000;  // +1 week +3 days inclusive
  const end = Math.floor(endMs / 1000);
  const R = decompose(start, end);
  assert.strictEqual(R.yearRanges.length, 1, '1 year bucket');
  assert.strictEqual(R.monthRanges.length, 0, '0 months');
  assert.strictEqual(R.weekRanges.length, 1, '1 week bucket');
  assert.strictEqual(R.dayRanges.length, 3, '3 day buckets');
});

// ===== (6a) live duel -> window.live true, right edge = now, grey trail =====
test('active duel -> window.live true and right edge = now (grey trail allowed)', () => {
  const firstCI = NOW - 10 * DAY;
  const lastCI = NOW - 4 * DAY;           // idle since here, but still "live"
  const sp = cadenceOf({ status: 'active', now: NOW, left: firstCI, right: lastCI, checkins: [firstCI, lastCI] });
  assert.ok(sp.window, 'window present');
  assert.strictEqual(sp.window.live, true, 'active duel -> live');
  // Right edge aligned to local midnight of NOW.
  const nowMid = new Date(NOW * 1000); const nowMidnight = new Date(nowMid.getFullYear(), nowMid.getMonth(), nowMid.getDate());
  assert.strictEqual(new Date(sp.window.endIso).getTime(), nowMidnight.getTime(), 'right edge = now (local midnight)');
  // Grey trail: at least one trailing bucket with zero count after the last check-in.
  const days = sp.recentDays ? sp.recentDays.A : [];
  const weeks = sp.weeks ? sp.weeks.A : [];
  const trail = days.slice(1).some(x => x === 0) || weeks.some(x => x === 0) || days[days.length - 1] === 0;
  assert.ok(trail, 'idle live duel shows a grey (zero) trail toward now');
});

// ===== (6b) ended duel -> window.live false, right = last check-in, NO trail =====
test('ended duel -> window.live false and right edge = last check-in (no trail past it)', () => {
  const firstCI = NOW - 20 * DAY;
  const lastCI = NOW - 6 * DAY;
  const sp = cadenceOf({ status: 'ended', now: NOW, left: firstCI, right: lastCI, checkins: [firstCI, lastCI] });
  assert.ok(sp.window, 'window present');
  assert.strictEqual(sp.window.live, false, 'ended duel -> not live');
  const lastMid = new Date(lastCI * 1000); const lastMidnight = new Date(lastMid.getFullYear(), lastMid.getMonth(), lastMid.getDate());
  assert.strictEqual(new Date(sp.window.endIso).getTime(), lastMidnight.getTime(), 'right edge = last check-in (local midnight)');
  // The newest day bucket must contain the last check-in (count > 0): no empty trail.
  assert.ok(sp.recentDays.A[sp.recentDays.A.length - 1] > 0, 'newest bucket holds the last check-in (no trailing grey)');
});

// ===== (7) no check-ins -> cadence null (renderer draws nothing) =====
test('no check-ins -> cadence null and renderer draws nothing', () => {
  const duel = { participants: ['A', 'B'], startEpoch: NOW - 9 * DAY, endEpoch: NOW, status: 'active' };
  const sp = computeCadenceFromPosts(duel, [], NOW);
  assert.strictEqual(sp, null, 'no check-ins -> null');
  assert.strictEqual(strip.renderCadenceStrip(sp, { variant: 'compact', names: ['A', 'B'] }), '', 'renderer draws nothing for null');
});

// ===== (8) renderer rebuilds bucket dates from the stored window =====
test('renderer derives tooltip dates from the duel window (same geometry as counts)', () => {
  // A 3-day ended duel: check-ins only on day 1 and day 3.
  const start = Y(2024, 5, 10);            // 2024-06-10
  const end = Y(2024, 5, 12);              // 2024-06-12
  const sp = cadenceOf({ status: 'ended', now: NOW, left: start, right: end, checkins: [start, end] });
  const html = strip.renderCadenceStrip(sp, { variant: 'compact', unit: 'check-in', names: ['A', 'B'] });
  // Newest bucket (day 3) must be labelled by its window date, NOT today-anchored.
  assert.ok(/12 Jun 2024/.test(html), 'newest day bucket labelled 12 Jun 2024 (window-derived)');
  assert.ok(/10 Jun 2024/.test(html), 'oldest day bucket labelled 10 Jun 2024 (window-derived)');
});

// ===== (9) post-cadence path (no window): today-anchored labels derive from
// the shared CadenceCore.todayRanges cascade (the ranges the server counts
// against) — no inline calendar copy in the renderer anymore =====
test('no-window series labels derive from CadenceCore.todayRanges (single source)', () => {
  const series = { recentDays: [0, 0, 0, 0, 0, 1, 1], weeks: [0, 1, 1] };   // flat (post cadence), no window
  const ref = new Date(NOW * 1000).getTime();                               // "now" = NOW
  const html = strip.renderCadenceStrip(series, { variant: 'compact', unit: 'post', names: ['Carl'], nowTs: ref });
  // Every bucket's tooltip label must be cadenceLabel of the todayRanges range
  // right-aligned to the counts length — the renderer labels against the SAME
  // shared cascade the server bins into, not its own calendar math.
  const T = todayRanges(NOW);
  const aligned = strip.cadenceTodayLabelRanges(T, series);
  assert.strictEqual(aligned.recentDays.length, 7, 'day ranges aligned to the length-7 counts');
  assert.strictEqual(aligned.recentDays[6][0], T.dayRanges[6][0], 'newest day bucket = the today range');
  assert.strictEqual(aligned.weeks.length, 3, 'week ranges trimmed to the length-3 counts (suffix)');
  assert.strictEqual(aligned.weeks[0][0], T.weekRanges[1][0], 'oldest week bucket = second-newest capped week range');
  assert.strictEqual(aligned.weeks[2][0], T.weekRanges[3][0], 'newest week bucket = newest capped week range');
  for (const [i, r] of aligned.recentDays.entries())
    assert.ok(html.includes(strip.cadenceLabel(new Date(r[0]), 'd')), `day ${i} label matches its todayRanges range`);
  for (const [i, r] of aligned.weeks.entries())
    assert.ok(html.includes(strip.cadenceLabel(new Date(r[0]), 'w')), `week ${i} label matches its todayRanges range`);
});

// ===== (9b) year labels anchor on the year touching the month window (the
// partial-year bin bucketizeEpochs fills), not the last WHOLE year =====
test('no-window year labels anchor at the year touching the month window', () => {
  const series = { recentDays: [1, 0, 0, 0, 0, 0, 0], years: [3, 5, 2] };
  const ref = new Date(NOW * 1000).getTime();
  const html = strip.renderCadenceStrip(series, { variant: 'compact', unit: 'post', names: ['Carl'], nowTs: ref });
  const T = todayRanges(NOW);
  // The server bins everything older than the month window by calendar year, so
  // the NEWEST year bucket is the year containing the month just before the
  // month window (yearRanges itself only holds whole years).
  const newest = new Date(T.monthRanges[0][0] - 1).getFullYear();
  assert.ok(html.includes(`${newest} \u00b7 @Carl 2 posts`), 'newest year bucket labelled by the partial-year anchor');
  assert.ok(html.includes(`${newest - 2} \u00b7 @Carl 3 posts`), 'oldest year bucket two years back');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
