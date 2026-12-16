/**
 * Cadence strip renderer — browser module.
 *
 * Renders the cadence strip (the dot-row UI element): the scale order, each
 * bucket's intensity, and the tooltip labels (today-anchored for a post cadence,
 * duel-window-derived for a duel cadence). It is the BROWSER half of the cadence
 * feature; the calendar truth it labels against comes from the CadenceCore
 * geometry in scripts/cadence/index.js.
 *
 * Wiring: loaded as a <script> in index.html AFTER scripts/cadence/index.js (so
 * window.CadenceCore exists) and BEFORE app.js (which calls renderCadenceStrip).
 * Its top-level function declarations land on the global object for app.js and
 * modals.js to call. A Node export seam (module.exports) mirrors app.js so the
 * pure renderer can be unit-tested without a DOM.
 */

'use strict';

const CADENCE_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const CADENCE_DAY_MS = 86400000;
// Reference "now" the buckets are aligned to. Defaults to the live clock; the
// browser sets it to the pipeline's refEpoch (views.meta.refEpoch) so tooltip
// dates match exactly how the data was bucketed server-side.
let CADENCE_REF_TS = null;
function setCadenceRef(ms) { CADENCE_REF_TS = (ms == null ? null : Number(ms)); }

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Opacity (intensity) per scale, §4. 0 → var(--empty).
function cadenceOpacity(v, scale) {
  if (!v) return null;
  let a;
  if (scale === 'd') a = v >= 3 ? 1 : v === 2 ? 0.85 : 0.55;
  else if (scale === 'w') a = v >= 4 ? 1 : v === 3 ? 0.75 : v === 2 ? 0.55 : 0.35;
  else if (scale === 'm') a = v >= 13 ? 1 : v >= 8 ? 0.8 : v >= 4 ? 0.6 : 0.4;
  else a = v >= 30 ? 1 : v >= 20 ? 0.8 : v >= 10 ? 0.6 : 0.4; // 'y'
  return a;
}

function cadenceBucketStyle(v, scale, color) {
  const a = cadenceOpacity(v, scale);
  if (a === null) return 'var(--empty)';
  return `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)`;
}

// Bucket label per §6.
function cadenceLabel(date, scale) {
  const M = CADENCE_MONTHS;
  if (scale === 'y') return String(date.getFullYear());
  if (scale === 'd') return `${date.getDate()} ${M[date.getMonth()]} ${date.getFullYear()}`;
  if (scale === 'w') {
    const e = new Date(date.getTime() + 6 * CADENCE_DAY_MS);
    if (date.getFullYear() === e.getFullYear() && date.getMonth() === e.getMonth()) {
      return `${date.getDate()}\u2013${e.getDate()} ${M[e.getMonth()]} ${e.getFullYear()}`;
    }
    if (date.getFullYear() === e.getFullYear()) {
      return `${date.getDate()} ${M[date.getMonth()]} \u2013 ${e.getDate()} ${M[e.getMonth()]} ${e.getFullYear()}`;
    }
    return `${date.getDate()} ${M[date.getMonth()]} ${date.getFullYear()} \u2013 ${e.getDate()} ${M[e.getMonth()]} ${e.getFullYear()}`;
  }
  // month
  return `${M[date.getMonth()]} ${date.getFullYear()}`;
}

// ===== Shared calendar geometry (v10 §3/§10) =====
// Both label paths below consume [startMs,endMs) range lists from the cadence
// module (scripts/cadence/index.js) — a window.CadenceCore global in the
// browser, require()'d here in Node. The server counts against the same ranges,
// so counts and labels can never drift.
var _cadenceCore = (typeof window !== 'undefined' && window.CadenceCore)
  ? window.CadenceCore
  : (typeof require !== 'undefined' ? require('./index.js') : null);
var decompose = _cadenceCore ? _cadenceCore.decompose : null;
var todayRanges = _cadenceCore ? _cadenceCore.todayRanges : null;

// Precompute the per-scale [startMs,endMs) range lists for a stored duel window.
// Returns null when the series carries no window; the windowless path then
// labels from the today-anchored cascade below.
function cadenceWindowRanges(window) {
  if (!window || !window.startIso || !window.endIso) return null;
  const startSec = new Date(window.startIso).getTime() / 1000;
  const endSec = new Date(window.endIso).getTime() / 1000;
  if (!isFinite(startSec) || !isFinite(endSec)) return null;
  const R = decompose(startSec, endSec);
  return { years: R.yearRanges, months: R.monthRanges, weeks: R.weekRanges, recentDays: R.dayRanges };
}

// ===== Today-anchored ranges (windowless series: the post cadence) =====
// cadenceTodayLabelRanges right-aligns the capped CadenceCore.todayRanges
// cascade — the SAME boundaries the server's bucketizeEpochs bins counts into —
// to each scale's count-array length, mirroring the trailing trim the server
// applied when it emitted the data. No cascade math here: suffix alignment plus,
// for the year scale, the one bucket todayRanges' caps leave out.
function cadenceTodayLabelRanges(T, arrays) {
  const out = {};
  if (!T) return out;
  const lists = {
    years: cadenceYearLabelRanges(T),
    months: T.monthRanges,
    weeks: T.weekRanges,
    recentDays: T.dayRanges,
  };
  // Back-steps pad the alignment past the caps (7 / 4 / 12 + whole years).
  // Server data never exceeds them; hand-made fixtures might.
  const back = {
    years: function (s) { return new Date(new Date(s).getFullYear() - 1, 0, 1).getTime(); },
    months: function (s) { const d = new Date(s); return new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime(); },
    weeks: function (s) { return s - 7 * CADENCE_DAY_MS; },
    recentDays: function (s) { return s - CADENCE_DAY_MS; },
  };
  for (const key of Object.keys(lists)) {
    const list = lists[key];
    const len = Array.isArray(arrays[key]) ? arrays[key].length : 0;
    if (len && list && list.length) out[key] = cadenceRightAlign(list, len, back[key]);
  }
  return out;
}

// The server bins every epoch older than the month window by calendar year, so
// its newest year bucket may be the INCOMPLETE year touching the month-window
// start — a bucket todayRanges.yearRanges (whole years only) never lists. It is
// re-derived from the shared month-window boundary, not from new calendar math.
function cadenceYearLabelRanges(T) {
  const list = (T.yearRanges || []).slice();
  const months = T.monthRanges;
  if (months && months.length) {
    const monthWindowStart = months[0][0];
    const start = new Date(new Date(monthWindowStart - 1).getFullYear(), 0, 1).getTime();
    // Equal start with the newest whole year means the month window begins at
    // Jan 1 and that whole year IS the bucket touching it (already listed).
    if (!list.length || start > list[list.length - 1][0]) list.push([start, monthWindowStart]);
  }
  return list;
}

// The newest `len` ranges of a right-aligned list, oldest side padded by the
// scale's back-step when the counts array runs past the capped list.
function cadenceRightAlign(list, len, backStep) {
  const out = list.slice(Math.max(0, list.length - len));
  while (out.length < len) {
    const older = backStep(out.length ? out[0][0] : list[list.length - 1][0]);
    out.unshift([older, out.length ? out[0][0] : list[0][0]]);
  }
  return out;
}

// Sum two right-aligned arrays element-wise (§5 compact), anchored at the newest
// (right) edge so differing lengths still line up.
function cadenceSum(a, b) {
  a = a || []; b = b || [];
  const n = Math.max(a.length, b.length);
  const out = [];
  for (let i = 0; i < n; i++) out.push((a[a.length - n + i] || 0) + (b[b.length - n + i] || 0));
  return out;
}

const CADENCE_SCALE_ORDER = [['years', 'y'], ['months', 'm'], ['weeks', 'w'], ['recentDays', 'd']];

// ranges: this scale's [startMs,endMs) list aligned 1:1 with counts — duel-
// window-derived or today-anchored, both from the shared CadenceCore ranges.
function cadenceZone(counts, scale, color, who, unit, ranges) {
  if (!counts || !counts.length) return '';
  let html = '<span class="t__zone">';
  const len = counts.length;
  for (let i = 0; i < len; i++) {
    const v = counts[i] || 0;
    if (!ranges || !ranges[i]) continue; // counts longer than ranges: unreachable from both aligned paths
    const date = new Date(ranges[i][0]);
    const cnt = v || 0;
    const tip = `${cadenceLabel(date, scale)} \u00b7 ${who}${cnt} ${unit}${cnt === 1 ? '' : 's'}`;
    html += `<span class="t__b t--${scale}" data-tip="${escapeAttr(tip)}" style="background:${cadenceBucketStyle(v, scale, color)}"></span>`;
  }
  return html + '</span>';
}

// Build the track (row of zones) for one set of scale→counts arrays.
function cadenceTrack(arrays, color, who, unit, winRanges, todayCascade) {
  const parts = [];
  const todayRangesByScale = winRanges ? null : cadenceTodayLabelRanges(todayCascade, arrays);
  for (const [key, scale] of CADENCE_SCALE_ORDER) {
    const ranges = winRanges ? winRanges[key] : todayRangesByScale[key];
    const zone = cadenceZone(arrays[key], scale, color, who, unit, ranges);
    if (zone) parts.push(zone);
  }
  return `<span class="t">${parts.join('<span class="t__sep"></span>')}</span>`;
}

function cadenceLegendHTML() {
  const items = [['y', 'year'], ['m', 'month'], ['w', 'week'], ['d', 'day']];
  const spans = items.map(([s, label]) =>
    `<span><i class="t__b t--${s}" style="background:var(--muted)"></i>${label}</span>`).join('');
  return `<div class="t__legend">${spans}</div>`;
}

function cadenceIsFlat(series) {
  return !!series && Array.isArray(series.recentDays);
}

// Collect the per-scale count arrays for a single row from a series.
function cadenceScaleArrays(series) {
  return {
    years: Array.isArray(series.years) ? series.years : null,
    months: Array.isArray(series.months) ? series.months : null,
    weeks: Array.isArray(series.weeks) ? series.weeks : null,
    recentDays: Array.isArray(series.recentDays) ? series.recentDays : null,
  };
}

// Sum two authors' scale objects element-wise (compact duel view).
function cadenceSumScales(a, b) {
  const out = {};
  for (const key of ['years', 'months', 'weeks', 'recentDays']) {
    const av = a && Array.isArray(a[key]) ? a[key] : null;
    const bv = b && Array.isArray(b[key]) ? b[key] : null;
    out[key] = av && bv ? cadenceSum(av, bv) : (av || bv || null);
  }
  return out;
}

function cadenceHasAny(arrays) {
  return CADENCE_SCALE_ORDER.some(([k]) => {
    const v = arrays[k];
    return v && v.some(x => x > 0);
  });
}

/**
 * renderCadenceStrip(series, opts)
 *  series: EITHER a per-author object { recentDays:{u:[..]}, weeks:{..}, ... }
 *          (duel cadence) OR a flat single-user object { recentDays:[..], weeks:[..], ... }
 *          (a user's post cadence).
 *  opts:  { variant:'compact'|'rich', unit:'check-in'|'post',
 *           names:[usernames], colorMap:{user:cssColor}, who?:string, nowTs?:number }
 */
function renderCadenceStrip(series, opts) {
  opts = opts || {};
  if (!series) return '';
  const variant = opts.variant === 'rich' ? 'rich' : 'compact';
  const unit = opts.unit || 'check-in';
  const ref = new Date(opts.nowTs != null ? opts.nowTs
    : (CADENCE_REF_TS != null ? CADENCE_REF_TS : Date.now()));
  const names = opts.names || [];
  const colorMap = opts.colorMap || {};

  const flat = cadenceIsFlat(series);
  // Duel windows rebuild tooltip dates from the duel's own span; a series with
  // no window (post cadence) labels from the shared today-anchored cascade,
  // computed once per render (seconds — todayRanges' unit) and aligned per row.
  const winRanges = cadenceWindowRanges(series.window);
  const todayCascade = (winRanges || !todayRanges) ? null : todayRanges(Math.floor(ref.getTime() / 1000));

  if (flat) {
    // Single person (post cadence).
    const arrays = cadenceScaleArrays(series);
    if (!cadenceHasAny(arrays)) return '';
    const name = names[0] || '';
    const who = opts.who != null ? opts.who : (name ? '@' + name + ' ' : '');
    const color = colorMap[name] || 'var(--cadence)';
    const track = cadenceTrack(arrays, color, who, unit, winRanges, todayCascade);
    if (variant === 'rich') {
      return '<div class="t__rows">' +
        `<div class="t__row"><span class="t__who">@${name}</span><span class="t__fit">${track}</span></div>` +
        cadenceLegendHTML() + '</div>';
    }
    return track;
  }

  // Multi-author (duel). Determine names from the series if not provided.
  const people = names.length ? names.slice()
    : Object.keys(series.recentDays || {});

  if (variant === 'compact') {
    // Sum every author per scale, single hue.
    let summed = {};
    for (const p of people) summed = cadenceSumScales(summed, seriesToFlat(series, p));
    if (!cadenceHasAny(summed)) return '';
    return cadenceTrack(summed, 'var(--cadence)', opts.who != null ? opts.who : 'combined ', unit, winRanges, todayCascade);
  }

  // rich: one row per person, own colour, legend.
  const rows = people.map((p, idx) => {
    const arrays = cadenceScaleArrays(seriesToFlat(series, p));
    if (!cadenceHasAny(arrays)) return '';
    const color = colorMap[p] || (idx === 0 ? 'var(--chart-1)' : 'var(--chart-2)');
    return `<div class="t__row"><span class="t__who">@${p}</span><span class="t__fit">` +
      cadenceTrack(arrays, color, '@' + p + ' ', unit, winRanges, todayCascade) + '</span></div>';
  }).join('');
  if (!rows) return '';
  return '<div class="t__rows">' + rows + cadenceLegendHTML() + '</div>';
}

// Build a flat {scale:[..]} view of one author from a per-author series object.
function seriesToFlat(series, name) {
  const flat = {};
  for (const key of ['years', 'months', 'weeks', 'recentDays']) {
    const byUser = series[key];
    if (byUser && Array.isArray(byUser[name])) flat[key] = byUser[name];
  }
  return flat;
}

// ===== Exports =====
// Browser: the top-level function declarations above are already globals; these
// assignments make the two cross-file entry points (app.js init + modals.js DI
// use renderCadenceStrip / setCadenceRef) explicit. Node: a small test seam.
if (typeof window !== 'undefined') {
  window.renderCadenceStrip = renderCadenceStrip;
  window.setCadenceRef = setCadenceRef;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    renderCadenceStrip, setCadenceRef,
    cadenceWindowRanges, cadenceTodayLabelRanges, cadenceSum, cadenceSumScales,
    cadenceOpacity, cadenceBucketStyle, cadenceLabel, decompose, todayRanges,
  };
}
