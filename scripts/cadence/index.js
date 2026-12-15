/**
 * Cadence (server + shared geometry) — one module for the calendar truth a
 * cadence strip is counted against.
 *
 * Dual-load, like staleness.js:
 *   - Node: require('./cadence') (scripts/duels.js, scripts/pipeline.js).
 *   - Browser: loaded as a <script> (index.html) BEFORE the cadence-strip
 *     renderer, setting window.CadenceCore = the geometry (decompose,
 *     todayRanges, midnight, DAY_SEC). The server COUNTING below is Node-only
 *     (it reads detection verdicts), so it is NOT published to window.
 *
 * Two halves, one calendar:
 *   GEOMETRY (dual):   decompose (duel-anchored), todayRanges (today-anchored),
 *                      midnight, DAY_SEC, and the shared todayAnchors boundary math.
 *   COUNTING (node):   computeCadence -> bucketizeEpochs / computeCadenceFromPosts /
 *                      computeUserPostCadence, which bin epochs into those ranges.
 */

'use strict';

const DAY_SEC = 86400;

/** Local-midnight epoch-ms for a given epoch-seconds value. */
function midnight(sec) {
  const d = new Date(sec * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Contiguous [start,end) ms ranges per scale, oldest->newest, for span
 * [startSec, endSec] (epoch SECONDS in). Returns { yearRanges, monthRanges,
 * weekRanges, dayRanges }.
 */
function decompose(startSec, endSec) {
  const dayMs = DAY_SEC * 1000, startD = midnight(startSec), endD = midnight(endSec);
  let monthsCal = 0;
  for (let n = 1; n < 10000; n++) { const t = new Date(startD); t.setMonth(t.getMonth() + n);
    if (t.getTime() <= endD) monthsCal = n; else break; }
  const years = Math.floor(monthsCal / 12), months = monthsCal % 12;
  const startAfter = new Date(startD); startAfter.setMonth(startAfter.getMonth() + monthsCal);
  let remDays = 0; if (startAfter.getTime() <= endD)
    remDays = Math.round((endD - startAfter.getTime()) / dayMs) + 1;
  const weeks = Math.floor(remDays / 7), days = remDays - weeks * 7;

  const wRS = startAfter.getTime(), dRS = wRS + weeks * 7 * dayMs;
  const dayRanges = [], weekRanges = [];
  for (let i = 0; i < days; i++) dayRanges.push([dRS + i * dayMs, dRS + (i + 1) * dayMs]);
  for (let i = 0; i < weeks; i++) weekRanges.push([wRS + i * 7 * dayMs, wRS + (i + 1) * 7 * dayMs]);

  const mRS = new Date(startAfter); mRS.setMonth(mRS.getMonth() - months);
  const monthRanges = []; { let c = new Date(mRS);
    for (let i = 0; i < months; i++) { const a = c.getTime(); const n = new Date(c); n.setMonth(n.getMonth() + 1);
      monthRanges.push([a, n.getTime()]); c = n; } }

  const yearRanges = []; { const y0 = new Date(startD).getFullYear(),
      yE = new Date(mRS.getTime()).getFullYear(), mrs = mRS.getTime();
    for (let yy = y0; yy <= yE; yy++) { const a = Math.max(startD, new Date(yy, 0, 1).getTime());
      const b = Math.min(mrs, new Date(yy + 1, 0, 1).getTime()); if (b > a) yearRanges.push([a, b]); } }
  return { yearRanges, monthRanges, weekRanges, dayRanges };
}

// ===== Today-anchored bucket cascade (the "cap-and-roll") =====
// Adaptive trailing windows, most-recent at the finest scale; older time rolls up
// one level and is never dropped:
//   days   : last 7 calendar days
//   weeks  : last 4 full 7-day weeks before the day window
//   months : last 12 calendar months before the week window
//   years  : all remaining older calendar years
// todayAnchors is the SINGLE source for those boundaries: bucketizeEpochs (server
// counts) and todayRanges (range lists for labels/inspection) both read it, so a
// bucket can never be counted against one boundary and labelled against another.

/**
 * Shared boundary math for the today-anchored cascade, from a reference
 * "now" (epoch SECONDS). Returns the calendar-aligned window edges (ms) the
 * cascade and its consumers need. nowSec anchors day/week bins to local midnight.
 */
function todayAnchors(nowSec) {
  const DAY = DAY_SEC * 1000;                       // ms in a day
  const ref = new Date(nowSec * 1000);
  const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate()).getTime();
  const dayWindowStart = refDay - 6 * DAY;          // start of the last-7-days window
  const weekWindowStart = dayWindowStart - 4 * 7 * DAY;
  const regionEnd = new Date(weekWindowStart);      // month window's newest anchor month
  const regionMonthIdx = regionEnd.getFullYear() * 12 + regionEnd.getMonth();
  return { DAY, refDay, dayWindowStart, weekWindowStart, regionMonthIdx };
}

/**
 * todayRanges(nowSec) -> the SAME { yearRanges, monthRanges, weekRanges,
 * dayRanges } shape decompose returns, but TODAY-anchored and capped: the last
 * 7 day-ranges, last 4 week-ranges, last 12 month-ranges, plus older year-ranges,
 * each oldest->newest, right-aligned to nowSec. Pure calendar (data-independent);
 * it enumerates the CANDIDATE buckets, it does not bin events into them.
 */
function todayRanges(nowSec) {
  const A = todayAnchors(nowSec), DAY = A.DAY;

  const dayRanges = [];
  for (let i = 0; i < 7; i++) dayRanges.push([A.dayWindowStart + i * DAY, A.dayWindowStart + (i + 1) * DAY]);

  const weekRanges = [];
  for (let i = 0; i < 4; i++) weekRanges.push([A.weekWindowStart + i * 7 * DAY, A.weekWindowStart + (i + 1) * 7 * DAY]);

  const monthRanges = [];
  for (let back = 11; back >= 0; back--) {
    const idx = A.regionMonthIdx - back;
    const y = Math.floor(idx / 12), m = idx - y * 12;
    monthRanges.push([new Date(y, m, 1).getTime(), new Date(y, m + 1, 1).getTime()]);
  }

  // Year ranges: whole calendar years strictly older than the month window,
  // oldest->newest, right-aligned to the newest fully-older year. Bounded at a
  // fixed lookback floor (the strip never renders more than a couple of year
  // dots; anything older than the floor is off the board).
  const YEAR_FLOOR = 2000;
  const monthWindowStart = monthRanges[0][0];       // first-of-month of the oldest month bucket
  const yearRanges = [];
  for (let y = YEAR_FLOOR; new Date(y + 1, 0, 1).getTime() <= monthWindowStart; y++) {
    yearRanges.push([new Date(y, 0, 1).getTime(), new Date(y + 1, 0, 1).getTime()]);
  }
  return { yearRanges, monthRanges, weekRanges, dayRanges };
}

// ===== Server counting (Node-only): bins epochs into the ranges above =====

// Bound to detection in the Node export branch (see below). Never called in the
// browser (which only uses the CadenceCore geometry), so it stays null there.
let isCheckIn = null;

// ISO string for the LOCAL-midnight instant of sec (epoch seconds). Round-trips
// exactly through new Date(iso).getTime()/1000 for the client's decompose().
function isoMidnight(sec) {
  return new Date(midnight(sec)).toISOString();
}

// Count each check-in epoch (seconds) into the [start,end) range (ms) that holds it.
function binRanges(checkinSecs, ranges) {
  return ranges.map(([a, b]) => checkinSecs.reduce((n, t) => n + (t * 1000 >= a && t * 1000 < b ? 1 : 0), 0));
}

// The duel's own check-in window: bounds are the first/last check-in of the
// participants, aligned to local midnight. live duels extend the right edge to
// board now (a grey trail to today); ended duels stop at the last check-in.
// checkinSecs is the caller's already-range-filtered list of check-in epochs.
function duelWindow(checkinSecs, status, nowSec) {
  if (!checkinSecs.length) return null;          // -> render nothing
  let first = Infinity, last = -Infinity;
  for (const t of checkinSecs) { if (t < first) first = t; if (t > last) last = t; }
  const live = status === 'active' || status === 'stale';
  return { left: first, right: live ? nowSec : last, live };
}

// Count epoch MILLISECONDS into the today-anchored cascade (see todayAnchors).
// refEpoch is epoch SECONDS used as "now". Returns right-aligned integer-count
// arrays (newest last): always a length-7 recentDays, then weeks / months /
// years trimmed to the oldest populated bucket, coarser scales omitted entirely
// when there is no data to fill them. Result: { recentDays, weeks?, months?,
// years?, hasData }.
function bucketizeEpochs(epochs, refEpoch) {
  const A = todayAnchors(refEpoch);
  const DAY = A.DAY;
  const dayWindowStart = A.dayWindowStart;

  const days = new Array(7).fill(0);
  const subDay = [];   // epochs older than the day window
  for (const ms of epochs) {
    if (ms >= dayWindowStart) {
      const idx = Math.min(6, Math.max(0, Math.floor((ms - dayWindowStart) / DAY)));
      days[idx]++;
    } else {
      subDay.push(ms);
    }
  }

  // Weeks: 7-day slots tiled backwards, slot 0 = [dayWindowStart-7d, dayWindowStart).
  const weekHist = {};        // slot -> count (slot 0..3)
  const preWeek = [];         // epochs older than the week window (roll to months)
  let maxWeekSlot = -1;
  for (const ms of subDay) {
    const slot = Math.floor((dayWindowStart - ms - 1) / (7 * DAY));
    if (slot >= 0 && slot < 4) {
      weekHist[slot] = (weekHist[slot] || 0) + 1;
      if (slot > maxWeekSlot) maxWeekSlot = slot;
    } else {
      preWeek.push(ms);
    }
  }
  // weeks array: length = oldest populated slot + 1 (trailing-leading-empty trim),
  // right-aligned so index (len-1) is slot 0.
  const weeks = [];
  for (let s = maxWeekSlot; s >= 0; s--) weeks.push(weekHist[s] || 0);

  // Months: calendar-month bins for epochs older than the week window, capped at
  // 12 months back from the week-window boundary. Older rolls to years.
  const regionMonthIdx = A.regionMonthIdx;
  const monthHist = {};       // back(0..) -> count
  const preMonth = [];        // epochs older than the 12-month window (roll to years)
  let maxMonthBack = -1;
  for (const ms of preWeek) {
    const d = new Date(ms);
    const back = regionMonthIdx - (d.getFullYear() * 12 + d.getMonth());
    if (back >= 0 && back < 12) {
      monthHist[back] = (monthHist[back] || 0) + 1;
      if (back > maxMonthBack) maxMonthBack = back;
    } else {
      preMonth.push(ms);
    }
  }
  const months = [];
  for (let b = maxMonthBack; b >= 0; b--) months.push(monthHist[b] || 0);

  // Years: all remaining older calendar years.
  const yearHist = {};
  for (const ms of preMonth) {
    const y = new Date(ms).getFullYear();
    yearHist[y] = (yearHist[y] || 0) + 1;
  }
  const years = [];
  if (preMonth.length) {
    let minYear = Infinity;
    for (const ms of preMonth) { const y = new Date(ms).getFullYear(); if (y < minYear) minYear = y; }
    const maxYear = Math.max(...preMonth.map(ms => new Date(ms).getFullYear()));
    for (let y = minYear; y <= maxYear; y++) years.push(yearHist[y] || 0);
  }

  const out = { recentDays: days };
  if (weeks.length) out.weeks = weeks;
  if (months.length) out.months = months;
  if (years.length) out.years = years;
  out.hasData = epochs.length > 0;
  return out;
}

// Build the per-duel, per-author check-in cadence: the DUEL-anchored window +
// per-author integer count arrays whose LENGTHS already encode the decompose()
// breakdown. Every row shares one bucket layout; only intensities differ.
// Returns null when the duel has no check-ins (renderer draws nothing).
function computeCadenceFromPosts(duel, posts, refEpoch) {
  const D = 86400;
  const duelStart = duel.startEpoch || new Date(duel.startDate).getTime() / 1000;
  const duelEnd = duel.endEpoch || (duel.endDate ? new Date(duel.endDate).getTime() / 1000 : refEpoch);

  // Range-filtered check-in epochs per author (within the duel, author in P).
  const byAuthor = {};
  for (const p of duel.participants) byAuthor[p] = [];
  const allSecs = [];
  for (const post of posts) {
    if (post.epoch < duelStart) continue;
    if (post.epoch > duelEnd + D) continue;
    if (!duel.participants.includes(post.author)) continue;
    if (!isCheckIn(post)) continue;
    if (!byAuthor[post.author]) byAuthor[post.author] = [];
    byAuthor[post.author].push(post.epoch);
    allSecs.push(post.epoch);
  }

  const win = duelWindow(allSecs, duel.status, refEpoch);
  if (!win) return null;

  const R = decompose(win.left, win.right);
  const authors = duel.participants.slice();
  for (const a of Object.keys(byAuthor)) if (!authors.includes(a)) authors.push(a);

  const result = { window: { startIso: isoMidnight(win.left), endIso: isoMidnight(win.right), live: win.live } };
  const scales = [['years', 'yearRanges'], ['months', 'monthRanges'], ['weeks', 'weekRanges'], ['recentDays', 'dayRanges']];
  for (const [key, rangesKey] of scales) {
    const ranges = R[rangesKey];
    if (!ranges.length) continue;                 // scale present only when length>0
    const byUser = {};
    for (const a of authors) byUser[a] = binRanges(byAuthor[a] || [], ranges);
    result[key] = byUser;
  }
  return result;
}

// Build the per-participant post cadence: that user's ALL posts in the thread
// (not only check-ins) from their first post -> now, bucketed by the same cascade.
// Returns { firstPostDate, recentDays, weeks?, months?, years? }.
function computeUserPostCadence(username, posts, refEpoch) {
  const epochs = [];
  let first = null;
  for (const post of posts) {
    if (post.author !== username) continue;
    if (first === null || post.epoch < first) first = post.epoch;
    epochs.push(post.epoch * 1000);
  }
  if (first === null) return null;
  const b = bucketizeEpochs(epochs, refEpoch);
  const postCadence = { firstPostDate: new Date(first * 1000).toISOString() };
  postCadence.recentDays = b.recentDays;
  if (b.weeks) postCadence.weeks = b.weeks;
  if (b.months) postCadence.months = b.months;
  if (b.years) postCadence.years = b.years;
  return postCadence;
}

// The counting surface, grouped behind one name. duels.js re-exports these on its
// own surface (pipeline + tests require them there), so the module owns the logic.
const computeCadence = { bucketizeEpochs, computeCadenceFromPosts, computeUserPostCadence };

// Export for Node.js testing / pipeline, attach geometry to window for browser.
if (typeof module !== 'undefined' && module.exports) {
  // The duel cadence counter needs to know which posts are check-ins; that truth
  // lives in the detection module, injected here so the cadence module never
  // depends back on duels.js (which requires this module).
  const { classifyCheckIn } = require('../detection');
  isCheckIn = (post) => classifyCheckIn(post) != null;
  module.exports = {
    decompose, todayRanges, midnight, DAY_SEC,
    computeCadence, bucketizeEpochs, computeCadenceFromPosts, computeUserPostCadence,
    isoMidnight, binRanges, duelWindow,
  };
}
if (typeof window !== 'undefined') {
  window.CadenceCore = {
    decompose: decompose, todayRanges: todayRanges, midnight: midnight, DAY_SEC: DAY_SEC,
  };
}
