#!/usr/bin/env node
'use strict';

// todayRanges (scripts/cadence) — the TODAY-anchored, capped range cascade. It
// enumerates the candidate buckets a cadence strip is counted/labelled against:
// last 7 day-ranges, 4 week-ranges, 12 month-ranges, plus older year-ranges,
// right-aligned to "now". These tests pin the shape, the caps, the right-
// alignment, and (importantly) that bucketizeEpochs counts against the SAME day
// boundaries todayRanges reports — the single-source invariant.

const assert = require('assert');
const { todayRanges, bucketizeEpochs, decompose } = require('../scripts/cadence');

const DAY = 86400;          // seconds
const DAY_MS = 86400000;
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

function refDayMidnight(nowSec) {
  const d = new Date(nowSec * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
const rangesOf = R => ['yearRanges', 'monthRanges', 'weekRanges', 'dayRanges'].every(k => Array.isArray(R[k]));

console.log('\ntodayRanges (today-anchored cascade)');

const REF = 1796994059;   // fixed "now" (epoch seconds)

test('returns the same four-range shape as decompose', () => {
  assert.ok(rangesOf(todayRanges(REF)), 'all four range arrays present');
});

test('day ranges: exactly 7, calendar-day aligned, right-aligned to today', () => {
  const R = todayRanges(REF);
  const refDay = refDayMidnight(REF);
  assert.strictEqual(R.dayRanges.length, 7, 'cap = 7 day ranges');
  const [a0] = R.dayRanges[0], [, b6] = R.dayRanges[6];
  assert.strictEqual(a0, refDay - 6 * DAY_MS, 'oldest day range starts 6 days before today');
  assert.strictEqual(b6, refDay + DAY_MS, 'newest day range ends at tomorrow midnight (today bucket)');
  assert.strictEqual(R.dayRanges[6][0], refDay, 'newest day range starts at today midnight');
  // contiguous & uniform one-day spans
  for (let i = 0; i < 7; i++) {
    const [a, b] = R.dayRanges[i];
    assert.strictEqual(b - a, DAY_MS, `day ${i} spans exactly one day`);
    if (i) assert.strictEqual(a, R.dayRanges[i - 1][1], `day ${i} is contiguous with ${i - 1}`);
  }
});

test('week ranges: exactly 4, tiled backwards from the day window', () => {
  const R = todayRanges(REF);
  const refDay = refDayMidnight(REF);
  const dayWindowStart = refDay - 6 * DAY_MS;
  assert.strictEqual(R.weekRanges.length, 4, 'cap = 4 week ranges');
  assert.strictEqual(R.weekRanges[3][1], dayWindowStart, 'newest week range ends where the day window begins');
  assert.strictEqual(R.weekRanges[0][0], dayWindowStart - 4 * 7 * DAY_MS, 'oldest week range starts 4 weeks before the day window');
  for (let i = 0; i < 4; i++) {
    const [a, b] = R.weekRanges[i];
    assert.strictEqual(b - a, 7 * DAY_MS, `week ${i} spans exactly 7 days`);
    if (i) assert.strictEqual(a, R.weekRanges[i - 1][1], `week ${i} contiguous with ${i - 1}`);
  }
});

test('month ranges: exactly 12 calendar months, right-aligned to the week window', () => {
  const R = todayRanges(REF);
  assert.strictEqual(R.monthRanges.length, 12, 'cap = 12 month ranges');
  // The newest month range is the calendar month that holds the week-window edge.
  const weekWindowStart = R.weekRanges[0][0];
  const edge = new Date(weekWindowStart);
  const [na, nb] = R.monthRanges[11];
  const nd = new Date(na);
  assert.strictEqual(nd.getFullYear(), edge.getFullYear(), 'newest month range year = week-window month year');
  assert.strictEqual(nd.getMonth(), edge.getMonth(), 'newest month range month = week-window month');
  assert.strictEqual(nb, new Date(nd.getFullYear(), nd.getMonth() + 1, 1).getTime(), 'newest month range spans one calendar month');
  // oldest month range is 11 months before the newest; contiguous month tiles.
  const od = new Date(R.monthRanges[0][0]);
  const monthsAcross = (nd.getFullYear() * 12 + nd.getMonth()) - (od.getFullYear() * 12 + od.getMonth());
  assert.strictEqual(monthsAcross, 11, '12 ranges span 11 months across (oldest..newest)');
  for (let i = 1; i < 12; i++) assert.strictEqual(R.monthRanges[i][0], R.monthRanges[i - 1][1], `month ${i} contiguous with ${i - 1}`);
});

test('year ranges: whole older calendar years, right-aligned, all fully older than the month window', () => {
  const R = todayRanges(REF);
  const monthWindowStart = R.monthRanges[0][0];
  assert.ok(Array.isArray(R.yearRanges));
  assert.ok(R.yearRanges.length > 0, 'at least one older year range for real-world "now"');
  for (const [a, b] of R.yearRanges) {
    const ad = new Date(a);
    assert.strictEqual(ad.getMonth(), 0, 'year range starts in January');
    assert.strictEqual(ad.getDate(), 1, 'year range starts on the 1st');
    assert.strictEqual(b, new Date(ad.getFullYear() + 1, 0, 1).getTime(), 'year range spans a full calendar year');
    assert.ok(b <= monthWindowStart, 'year range is fully older than the month window');
  }
  // newest year range ends at the first whole year before the month window.
  const [, lastEnd] = R.yearRanges[R.yearRanges.length - 1];
  assert.ok(lastEnd <= monthWindowStart && monthWindowStart < lastEnd + DAY_MS * 366,
    'newest year range is the last whole year before the month window');
  for (let i = 1; i < R.yearRanges.length; i++) assert.strictEqual(R.yearRanges[i][0], R.yearRanges[i - 1][1], `year ${i} contiguous with ${i - 1}`);
});

test('single source: bucketizeEpochs counts each recentDays bin against the same day boundary todayRanges reports', () => {
  // One epoch in the middle of each of the 7 day ranges -> recentDays all 1, and
  // no other scale, proving dayWindowStart / DAY agree between the two functions.
  const R = todayRanges(REF);
  const epochs = R.dayRanges.map(([a, b]) => (a + b) / 2);
  const b = bucketizeEpochs(epochs, REF);
  assert.deepStrictEqual(b.recentDays, [1, 1, 1, 1, 1, 1, 1], 'each of the 7 day buckets gets exactly one');
  assert.strictEqual(b.weeks, undefined, 'nothing older than the day window');
  assert.strictEqual(b.months, undefined);
  assert.strictEqual(b.years, undefined);
});

test('single source: an epoch at each week-range mid lands in the weeks scale (right-aligned)', () => {
  const R = todayRanges(REF);
  const epochs = R.weekRanges.map(([a, b]) => (a + b) / 2);
  const b = bucketizeEpochs(epochs, REF);
  assert.deepStrictEqual(b.recentDays, [0, 0, 0, 0, 0, 0, 0], 'no day buckets touched');
  assert.ok(Array.isArray(b.weeks) && b.weeks.length === 4, 'four week buckets populated (oldest..newest)');
  assert.deepStrictEqual(b.weeks, [1, 1, 1, 1], 'each of the 4 week bins gets exactly one, newest last');
});

test('short window near a year boundary still right-aligns the day ranges', () => {
  // Dec 31 2025 local noon -> the 7 day ranges cross the year boundary cleanly.
  const now = Math.floor(new Date(2025, 11, 31, 12).getTime() / 1000);
  const R = todayRanges(now);
  const refDay = refDayMidnight(now);
  assert.strictEqual(R.dayRanges.length, 7);
  assert.strictEqual(R.dayRanges[6][0], refDay, 'newest day range = today midnight');
  assert.strictEqual(R.dayRanges[0][0], refDay - 6 * DAY_MS, 'oldest day range = 6 days before today');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
