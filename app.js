// Fetch rules.json cache-busted + no-store (never stale). Injectable fetch for
// tests; defaults to the global fetch. Returns the parsed object {version,rules}.
async function loadRules(fetchImpl) {
  const f = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (!f) return { version: 0, rules: [] };
  const res = await f('rules.json?t=' + Date.now(), { cache: 'no-store' });
  return await res.json();
}

async function init() {
  const footer = document.getElementById('last-updated');
  try {
    const res = await fetch('data/views.json?t=' + Date.now(), { cache: 'no-store' });
    const data = await res.json();
    if (data.meta && data.meta.lastUpdated) {
      const ts = new Date(data.meta.lastUpdated);
      if (data.meta.refEpoch != null && typeof setTempoRef === 'function') {
        setTempoRef(Number(data.meta.refEpoch) * 1000);
      }
      footer.textContent = `Updated ${timeAgo(ts)}`;
      if (typeof isStale === 'function' && isStale(data.meta.lastUpdated)) {
        const banner = document.getElementById('stale-banner');
        banner.textContent = `\u26A0\uFE0F Data may be stale \u2014 last updated ${staleAge(data.meta.lastUpdated)}`;
        banner.hidden = false;
      }
    } else {
      footer.textContent = 'Data unavailable';
    }

    if (data.activeDuels && data.activeDuels.length > 0) {
      renderActiveDuels(data.activeDuels);
    }
    if (data.users && data.users.length > 0) {
      renderParticipants(data.users);
    }
    if (data.duels && data.duels.length > 0) {
      renderAllDuels(data.duels);
    }
    renderEmptyStates(data);

    if (typeof wireTempoInteractions === 'function') wireTempoInteractions();

    // Load rules.json (cache-busted) and hand the lookup to the modal layer
    // (rule chips + "Learn more" popovers) and the FAQ (Rules reference), then
    // give the duel data to the router so hash routes resolve. Skipped in Node.
    let rules = null;
    try { rules = await loadRules(); } catch (e) { rules = null; }
    if (typeof window !== 'undefined' && rules) {
      if (window.DuelsModals && window.DuelsModals.setRules) window.DuelsModals.setRules(rules.rules || rules);
      if (window.Faq && window.Faq.setRules) window.Faq.setRules(rules.rules || rules);
    }
    // Hand data to the modal/router module so hash routes (#user/.., #duel/..)
    // can resolve and open on load. Skipped in Node tests.
    if (typeof window !== 'undefined' && window.DuelsModals && window.DuelsModals.setData) {
      window.DuelsModals.setData(data);
    }
  } catch (e) {
    footer.textContent = 'Failed to load data';
  }
}

function renderActiveDuels(duels) {
  const grid = document.getElementById('active-duels-grid');
  grid.innerHTML = '';

  for (const duel of duels) {
    const card = document.createElement('div');
    card.className = 'duel-card' + (duel.status === 'stale' ? ' duel-card--stale' : '');

    const dayCount = duel.duration;
    const lastCI = duel.lastCheckIn ? timeAgoShort(new Date(duel.lastCheckIn)) : '—';
    const restartHtml = duel.restarts > 0
      ? `<span class="duel-card__restart">Restart ${duel.restarts}/2</span>`
      : '';
    const staleDot = duel.status === 'stale'
      ? '<span class="duel-card__status-dot duel-card__status-dot--stale" title="Stale: no check-in for 7+ days"></span>'
      : '<span class="duel-card__status-dot duel-card__status-dot--active" title="Active"></span>';

    card.innerHTML = `
      <div class="duel-card__header">
        <a href="#duel/${duel.id}" class="duel-card__id">#${duel.id}</a>
        ${staleDot}
        ${restartHtml}
      </div>
      <div class="duel-card__pair">
        ${duel.participants.map(p => `<a href="#user/${encodeURIComponent(p)}" class="duel-card__user">@${escapeHtml(p)}</a>`).join(' vs ')}
      </div>
      <div class="duel-card__day">
        <span class="duel-card__day-num">${dayCount}</span>
        <span class="duel-card__day-label">${dayCount === 1 ? 'day' : 'days'}</span>
      </div>
      <div class="duel-card__tempo">${renderTempoStrip(duel.sparkline, { variant: 'compact', unit: 'check-in', names: duel.participants })}</div>
      <div class="duel-card__last">Last check-in: ${lastCI}</div>
    `;

    grid.appendChild(card);
  }
}

// ===== Tempo strip (v9) =====
// Replaces the old merged binary sparkline. One component, two render modes
// (compact = one summed row, single hue; rich = one row per person + legend).
// See spec §2/§4/§5/§6. Pure string builder (runs under Node for tests); the
// tooltip + responsive-fit behaviours wire up in the browser section below.

const TEMPO_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const TEMPO_DAY_MS = 86400000;
// Reference "now" the buckets are aligned to. Defaults to the live clock; the
// browser sets it to the pipeline's refEpoch (views.meta.refEpoch) so tooltip
// dates match exactly how the data was bucketed server-side.
let TEMPO_REF_TS = null;
function setTempoRef(ms) { TEMPO_REF_TS = (ms == null ? null : Number(ms)); }

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Opacity (intensity) per scale, §4. 0 → var(--empty).
function tempoOpacity(v, scale) {
  if (!v) return null;
  let a;
  if (scale === 'd') a = v >= 3 ? 1 : v === 2 ? 0.85 : 0.55;
  else if (scale === 'w') a = v >= 4 ? 1 : v === 3 ? 0.75 : v === 2 ? 0.55 : 0.35;
  else if (scale === 'm') a = v >= 13 ? 1 : v >= 8 ? 0.8 : v >= 4 ? 0.6 : 0.4;
  else a = v >= 30 ? 1 : v >= 20 ? 0.8 : v >= 10 ? 0.6 : 0.4; // 'y'
  return a;
}

function tempoBucketStyle(v, scale, color) {
  const a = tempoOpacity(v, scale);
  if (a === null) return 'var(--empty)';
  return `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)`;
}

// Start date (Date) of bucket at array index i for a right-aligned trailing
// window of the given scale. Mirrors the server cascade in scripts/duels.js so
// tooltip labels line up with how the data was bucketed.
function tempoBucketDate(scale, i, len, ref) {
  const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
  if (scale === 'd') return new Date(refDay.getTime() - (len - 1 - i) * TEMPO_DAY_MS);
  if (scale === 'w') {
    const slot = len - 1 - i;
    const dayWindowStart = refDay.getTime() - 6 * TEMPO_DAY_MS;
    return new Date(dayWindowStart - (slot + 1) * 7 * TEMPO_DAY_MS);
  }
  if (scale === 'm') {
    const back = len - 1 - i;
    const regionEnd = new Date(refDay.getTime() - 6 * TEMPO_DAY_MS - 28 * TEMPO_DAY_MS);
    const regionIdx = regionEnd.getFullYear() * 12 + regionEnd.getMonth();
    const idx = regionIdx - back;
    const y = Math.floor(idx / 12);
    const m = idx - y * 12;
    return new Date(y, m, 1);
  }
  // 'y': contiguous older calendar years, ending the year just before the
  // 12-month month window. Derived from the same reference the server used.
  const regionEnd2 = new Date(refDay.getTime() - 6 * TEMPO_DAY_MS - 28 * TEMPO_DAY_MS);
  const regionIdx2 = regionEnd2.getFullYear() * 12 + regionEnd2.getMonth();
  const maxYear = Math.floor((regionIdx2 - 12) / 12);
  return new Date(maxYear - (len - 1 - i), 0, 1);
}

// Bucket label per §6.
function tempoLabel(date, scale) {
  const M = TEMPO_MONTHS;
  if (scale === 'y') return String(date.getFullYear());
  if (scale === 'd') return `${date.getDate()} ${M[date.getMonth()]} ${date.getFullYear()}`;
  if (scale === 'w') {
    const e = new Date(date.getTime() + 6 * TEMPO_DAY_MS);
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

// ===== Duel-window geometry (v10 §3/§10) =====
// Byte-identical twin of the pipeline copy in scripts/duels.js. The pipeline
// computes COUNTS with decompose(); the client rebuilds tooltip DATES with the
// SAME ranges so they can never drift. test/duel-window.test.js locks them.
const TEMPO_DAY_SEC = 86400;
const tempoMidnight = sec => {
  const d = new Date(sec * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

function decompose(startSec, endSec) {
  const dayMs = TEMPO_DAY_SEC * 1000, startD = tempoMidnight(startSec), endD = tempoMidnight(endSec);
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

// Precompute the per-scale [startMs,endMs) range lists for a stored duel window.
// Returns null when the series carries no window (the user-activity path keeps
// its today-anchored labelling untouched).
function tempoWindowRanges(window) {
  if (!window || !window.startIso || !window.endIso) return null;
  const startSec = new Date(window.startIso).getTime() / 1000;
  const endSec = new Date(window.endIso).getTime() / 1000;
  if (!isFinite(startSec) || !isFinite(endSec)) return null;
  const R = decompose(startSec, endSec);
  return { years: R.yearRanges, months: R.monthRanges, weeks: R.weekRanges, recentDays: R.dayRanges };
}

// Sum two right-aligned arrays element-wise (§5 compact), anchored at the newest
// (right) edge so differing lengths still line up.
function tempoSum(a, b) {
  a = a || []; b = b || [];
  const n = Math.max(a.length, b.length);
  const out = [];
  for (let i = 0; i < n; i++) out.push((a[a.length - n + i] || 0) + (b[b.length - n + i] || 0));
  return out;
}

const TEMPO_SCALE_ORDER = [['years', 'y'], ['months', 'm'], ['weeks', 'w'], ['recentDays', 'd']];

// ranges: this scale's [startMs,endMs) list (from the duel window), or null to
// fall back to today-anchored tempoBucketDate (user-activity path).
function tempoZone(counts, scale, color, who, unit, ref, ranges) {
  if (!counts || !counts.length) return '';
  let html = '<span class="t__zone">';
  const len = counts.length;
  for (let i = 0; i < len; i++) {
    const v = counts[i] || 0;
    const date = (ranges && ranges[i]) ? new Date(ranges[i][0]) : tempoBucketDate(scale, i, len, ref);
    const cnt = v || 0;
    const tip = `${tempoLabel(date, scale)} \u00b7 ${who}${cnt} ${unit}${cnt === 1 ? '' : 's'}`;
    html += `<span class="t__b t--${scale}" data-tip="${escapeAttr(tip)}" style="background:${tempoBucketStyle(v, scale, color)}"></span>`;
  }
  return html + '</span>';
}

// Build the track (row of zones) for one set of scale→counts arrays.
function tempoTrack(arrays, color, who, unit, ref, winRanges) {
  const parts = [];
  for (const [key, scale] of TEMPO_SCALE_ORDER) {
    const ranges = winRanges ? winRanges[key] : null;
    const zone = tempoZone(arrays[key], scale, color, who, unit, ref, ranges);
    if (zone) parts.push(zone);
  }
  return `<span class="t">${parts.join('<span class="t__sep"></span>')}</span>`;
}

function tempoLegendHTML() {
  const items = [['y', 'year'], ['m', 'month'], ['w', 'week'], ['d', 'day']];
  const spans = items.map(([s, label]) =>
    `<span><i class="t__b t--${s}" style="background:var(--muted)"></i>${label}</span>`).join('');
  return `<div class="t__legend">${spans}</div>`;
}

function tempoIsFlat(series) {
  return !!series && Array.isArray(series.recentDays);
}

// Collect the per-scale count arrays for a single row from a series.
function tempoScaleArrays(series) {
  return {
    years: Array.isArray(series.years) ? series.years : null,
    months: Array.isArray(series.months) ? series.months : null,
    weeks: Array.isArray(series.weeks) ? series.weeks : null,
    recentDays: Array.isArray(series.recentDays) ? series.recentDays : null,
  };
}

// Sum two authors' scale objects element-wise (compact duel view).
function tempoSumScales(a, b) {
  const out = {};
  for (const key of ['years', 'months', 'weeks', 'recentDays']) {
    const av = a && Array.isArray(a[key]) ? a[key] : null;
    const bv = b && Array.isArray(b[key]) ? b[key] : null;
    out[key] = av && bv ? tempoSum(av, bv) : (av || bv || null);
  }
  return out;
}

function tempoHasAny(arrays) {
  return TEMPO_SCALE_ORDER.some(([k]) => {
    const v = arrays[k];
    return v && v.some(x => x > 0);
  });
}

/**
 * renderTempoStrip(series, opts)
 *  series: EITHER a per-author object { recentDays:{u:[..]}, weeks:{..}, ... }
 *          (duel tempo) OR a flat single-user object { recentDays:[..], weeks:[..], ... }
 *          (a user's thread `activity`).
 *  opts:  { variant:'compact'|'rich', unit:'check-in'|'post',
 *           names:[usernames], colorMap:{user:cssColor}, who?:string, nowTs?:number }
 */
function renderTempoStrip(series, opts) {
  opts = opts || {};
  if (!series) return '';
  const variant = opts.variant === 'rich' ? 'rich' : 'compact';
  const unit = opts.unit || 'check-in';
  const ref = new Date(opts.nowTs != null ? opts.nowTs
    : (TEMPO_REF_TS != null ? TEMPO_REF_TS : Date.now()));
  const names = opts.names || [];
  const colorMap = opts.colorMap || {};

  const flat = tempoIsFlat(series);
  // Duel windows rebuild tooltip dates from the duel's own span; a series with
  // no window (user activity) keeps the today-anchored labels untouched.
  const winRanges = tempoWindowRanges(series.window);

  if (flat) {
    // Single person (user activity).
    const arrays = tempoScaleArrays(series);
    if (!tempoHasAny(arrays)) return '';
    const name = names[0] || '';
    const who = opts.who != null ? opts.who : (name ? '@' + name + ' ' : '');
    const color = colorMap[name] || 'var(--tempo)';
    const track = tempoTrack(arrays, color, who, unit, ref, winRanges);
    if (variant === 'rich') {
      return '<div class="t__rows">' +
        `<div class="t__row"><span class="t__who">@${name}</span><span class="t__fit">${track}</span></div>` +
        tempoLegendHTML() + '</div>';
    }
    return track;
  }

  // Multi-author (duel). Determine names from the series if not provided.
  const people = names.length ? names.slice()
    : Object.keys(series.recentDays || {});

  if (variant === 'compact') {
    // Sum every author per scale, single hue.
    let summed = {};
    for (const p of people) summed = tempoSumScales(summed, seriesToFlat(series, p));
    if (!tempoHasAny(summed)) return '';
    return tempoTrack(summed, 'var(--tempo)', opts.who != null ? opts.who : 'combined ', unit, ref, winRanges);
  }

  // rich: one row per person, own colour, legend.
  const rows = people.map((p, idx) => {
    const arrays = tempoScaleArrays(seriesToFlat(series, p));
    if (!tempoHasAny(arrays)) return '';
    const color = colorMap[p] || (idx === 0 ? 'var(--chart-1)' : 'var(--chart-2)');
    return `<div class="t__row"><span class="t__who">@${p}</span><span class="t__fit">` +
      tempoTrack(arrays, color, '@' + p + ' ', unit, ref, winRanges) + '</span></div>';
  }).join('');
  if (!rows) return '';
  return '<div class="t__rows">' + rows + tempoLegendHTML() + '</div>';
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

function renderEmptyStates(data) {
  const activeGrid = document.getElementById('active-duels-grid');
  if (activeGrid && (!data.activeDuels || data.activeDuels.length === 0)) {
    activeGrid.innerHTML = '<p class="empty-state">No active duels yet. Start one by posting in the thread!</p>';
  }
  const allContainer = document.getElementById('all-duels-container');
  if (allContainer && (!data.duels || data.duels.length === 0)) {
    allContainer.innerHTML = '<p class="empty-state">No duels recorded yet.</p>';
  }
}

/* ============================================================
 * createTable: reusable row-based table (divs in CSS grid)
 * with client-side search, sort, and pagination.
 *
 * columns: [{
 *   key,             property used for default sort/search value
 *   label,           header text
 *   cls,             CSS class applied to header + every cell (for grid folding)
 *   sortable,        default true; false hides sort control
 *   value(row),      primitive used for sort + default cell text
 *   sortValue(row),  override for sort comparison (e.g. epoch for dates)
 *   searchText(row), string used for search matching (default value)
 *   render(row,ctx), HTML string for the cell (default escaped value)
 *   hero,            when expandable: this column's cell is the mobile hero
 *                    (always visible) and renders a .cell-label + .cell-value
 *   band,            when expandable: this column renders as an always-visible,
 *                    full-width .row-tempo band (never a hero/aux/detail cell)
 * }]
 * options: { pageSize, pageSizes, defaultSort:{key,dir}, searchable:[keys],
 *            searchPlaceholder, tableClass, expandable }
 *            expandable: on <520px rows collapse to chevron + labeled hero cells
 *            and expand (accordion) to reveal every column as a label/value list;
 *            a band column renders an always-visible full-width strip.
 * Returns a controller exposing state + imperative API (see below).
 * ============================================================ */
function createTable(container, columns, data, options) {
  options = options || {};
  const expandable = options.expandable === true;
  const tableClass = options.tableClass ? ' ' + options.tableClass : '';
  const pageSizes = options.pageSizes || [10, 25, 50, 'all'];
  const searchableKeys = options.searchable ||
    columns.filter(c => c.searchable !== false).map(c => c.key);

  const colByKey = {};
  columns.forEach(c => { colByKey[c.key] = c; });

  const state = {
    page: 1,
    pageSize: options.pageSize || 10,
    sortKey: options.defaultSort ? options.defaultSort.key : null,
    sortDir: options.defaultSort ? (options.defaultSort.dir || 'desc') : 'asc',
    search: '',
  };
  let allData = Array.isArray(data) ? data.slice() : [];

  // ---- element factory ----
  function h(tag, cls) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  }

  // ---- value helpers ----
  function cellValue(col, row) {
    if (col.value) return col.value(row);
    return row[col.key];
  }
  function sortValue(col, row) {
    if (col.sortValue) return col.sortValue(row);
    if (col.value) return col.value(row);
    return row[col.key];
  }
  function searchText(col, row) {
    if (col.searchText) return String(col.searchText(row));
    const v = cellValue(col, row);
    return v == null ? '' : String(v);
  }
  function haystack(row) {
    return searchableKeys
      .map(k => colByKey[k] ? searchText(colByKey[k], row) : '')
      .join(' ')
      .toLowerCase();
  }

  function cmp(a, b) {
    const an = a == null || a === '';
    const bn = b == null || b === '';
    if (an && bn) return 0;
    if (an) return 1;   // empty sorts last
    if (bn) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).toLowerCase().localeCompare(String(b).toLowerCase());
  }

  // ---- data pipeline ----
  function filterRows() {
    if (!state.search) return allData.slice();
    const q = state.search.toLowerCase();
    return allData.filter(r => haystack(r).indexOf(q) !== -1);
  }
  function sortRows(rows) {
    const col = colByKey[state.sortKey];
    if (!col) return rows;
    const dir = state.sortDir === 'asc' ? 1 : -1;
    return rows.slice().sort((a, b) => dir * cmp(sortValue(col, a), sortValue(col, b)));
  }
  function pageSizeNum() {
    return state.pageSize === 'all' ? Infinity : state.pageSize;
  }

  function getView() {
    const filtered = filterRows();
    const sorted = sortRows(filtered);
    const matchCount = sorted.length;
    const size = pageSizeNum();
    const totalPages = size === Infinity ? 1 : Math.max(1, Math.ceil(matchCount / size));
    if (state.page > totalPages) state.page = totalPages;
    if (state.page < 1) state.page = 1;
    const start = size === Infinity ? 0 : (state.page - 1) * size;
    const pageItems = size === Infinity ? sorted.slice() : sorted.slice(start, start + size);
    return { filtered, sorted, matchCount, totalPages, pageItems, start };
  }

  // ---- build controls bar ----
  const controls = h('div', 'table-controls');

  const searchWrap = h('div', 'table-search-wrap');
  const searchInput = h('input', 'table-search');
  searchInput.type = 'search';
  searchInput.placeholder = options.searchPlaceholder || 'Search…';
  const clearBtn = h('button', 'table-search-clear');
  clearBtn.type = 'button';
  clearBtn.setAttribute('aria-label', 'Clear search');
  clearBtn.textContent = '×';
  clearBtn.hidden = true;
  const chip = h('span', 'table-count-chip');
  chip.hidden = true;
  searchWrap.append(searchInput, chip, clearBtn);

  const sortWrap = h('div', 'table-sort-wrap');
  const sortLabel = h('span', 'table-sort-label');
  sortLabel.textContent = 'Sort';
  const sortSel = h('select', 'table-sort-select');
  columns.filter(c => c.sortable !== false).forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.key;
    opt.textContent = c.label;
    sortSel.appendChild(opt);
  });
  const dirBtn = h('button', 'table-sort-dir');
  dirBtn.type = 'button';
  dirBtn.setAttribute('aria-label', 'Toggle sort direction');
  sortWrap.append(sortLabel, sortSel, dirBtn);

  controls.append(searchWrap, sortWrap);

  const table = h('div', 'table' + tableClass + (expandable ? ' js-expandable' : ''));
  // General narrow-column mechanism: any hero column may carry `track` (an
  // explicit CSS width, e.g. '2.5rem') or `narrow: true` (a default tight
  // width). createTable composes the <520px hero grid from the hero columns so
  // those cells get a snug fixed track while the rest stay equal (1fr) and keep
  // their vertical alignment down the table. Drop the flag on any column to use
  // it; the rest of the table needs no change.
  if (expandable) {
    const NARROW_W = '2.5rem';
    const heroTrack = columns
      .filter(c => c.hero && !c.band && !c.cellless)
      .map(c => c.track || (c.narrow ? NARROW_W : 'minmax(0, 1fr)'))
      .join(' ');
    if (heroTrack) table.style.setProperty('--hero-track', heroTrack);
  }
  const header = h('div', 'table-header');
  table.appendChild(header);

  const body = h('div', 'table-body');
  table.appendChild(body);

  const pag = h('div', 'table-pagination');

  container.innerHTML = '';
  container.append(controls, table, pag);

  // ---- render header ----
  function renderHeader() {
    header.innerHTML = '';
    columns.forEach(col => {
      if (col.cellless) return; // sort/search-only column: no header cell in any mode
      const cell = h('span', (col.cls ? col.cls + ' ' : '') + 'table-head-cell');
      cell.innerHTML = escapeHtml(col.label);
      if (col.sortable !== false) {
        cell.classList.add('is-sortable');
        if (state.sortKey === col.key) {
          cell.classList.add('is-sorted');
          const ind = h('span', 'sort-indicator');
          ind.textContent = state.sortDir === 'asc' ? '\u25B2' : '\u25BC';
          cell.appendChild(ind);
          cell.title = 'Sorted ' + (state.sortDir === 'asc' ? 'ascending' : 'descending');
        }
        cell.addEventListener('click', () => toggleSort(col.key));
      }
      header.appendChild(cell);
    });
  }

  // ---- render rows ----
  function cellHtml(col, row, ctx) {
    return col.render
      ? col.render(row, ctx)
      : escapeHtml(String(cellValue(col, row)));
  }

  // Accordion: only one expanded row per table at a time.
  function toggleExpand(rowEl) {
    const willExpand = !rowEl.classList.contains('expanded');
    body.querySelectorAll('.table-row.expanded').forEach(r => {
      if (r !== rowEl) {
        r.classList.remove('expanded');
        r.setAttribute('aria-expanded', 'false');
      }
    });
    rowEl.classList.toggle('expanded', willExpand);
    rowEl.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
  }

  function renderBody() {
    body.innerHTML = '';
    const view = getView();
    if (view.pageItems.length === 0) {
      const empty = h('div', 'table-empty');
      empty.textContent = allData.length === 0
        ? (options.emptyText || 'No records.')
        : 'No matches found.';
      body.appendChild(empty);
      return;
    }
    view.pageItems.forEach((row, i) => {
      const ctx = { index: view.start + i };
      const rowEl = h('div', 'table-row');

      if (!expandable) {
        columns.forEach(col => {
          if (col.cellless) return; // sort/search-only column: no row cell
          const cell = h('span', col.cls || '');
          cell.innerHTML = cellHtml(col, row, ctx);
          rowEl.appendChild(cell);
        });
        body.appendChild(rowEl);
        return;
      }

      // ---- expandable row: summary (chevron + labeled hero cells + aux cells)
      //      + an always-visible full-width tempo band + collapsible detail ----
      rowEl.setAttribute('aria-expanded', 'false');

      const summary = h('div', 'row-summary');

      // Hero cells: always-visible columns. On mobile each shows its column NAME
      // (.cell-label, hidden on desktop where the header already names it) above
      // the value (.cell-value). No chips.
      const hero = h('div', 'row-hero');
      columns.forEach((col, idx) => {
        if (!col.hero || col.band || col.cellless) return;
        const cell = h('span', col.cls || '');
        cell.style.order = idx; // pin grid position to column-array order (display:contents flattens hero before aux on desktop)
        cell.innerHTML =
          `<span class="cell-label">${escapeHtml(col.label)}</span>` +
          `<span class="cell-value">${cellHtml(col, row, ctx)}</span>`;
        hero.appendChild(cell);
      });

      const chevron = h('span', 'row-chevron');
      chevron.setAttribute('aria-hidden', 'true');
      // Glyph (▸ collapsed / ▾ expanded) is swapped via CSS ::before content.

      // Mobile order: chevron | hero (labeled value cells) | aux cells (hidden).
      summary.appendChild(chevron);
      summary.appendChild(hero);
      columns.forEach((col, idx) => {
        if (col.hero || col.band || col.cellless) return;
        const cell = h('span', col.cls || '');
        cell.classList.add('cell-aux');
        cell.style.order = idx; // pin grid position to column-array order (display:contents flattens hero before aux on desktop)
        cell.innerHTML = cellHtml(col, row, ctx);
        summary.appendChild(cell);
      });

      // Always-visible, full-width tempo band: its OWN row element — never inside
      // .row-hero / .row-detail. Spans the grid on desktop (grid-column: 1 / -1,
      // so it is not a track) and sits full-width below the cells on mobile.
      const bandCol = columns.find(c => c.band);
      let bandEl = null;
      if (bandCol) {
        bandEl = h('div', 'row-tempo' + (bandCol.cls ? ' ' + bandCol.cls : ''));
        bandEl.style.order = columns.indexOf(bandCol); // last item in the row grid
        bandEl.innerHTML = cellHtml(bandCol, row, ctx);
      }

      const detail = h('div', 'row-detail');
      columns.forEach(col => {
        if (col.band || col.cellless) return; // tempo shows in the band; cellless columns render nothing (sort/search only)
        const item = h('div', 'detail-item');
        const lab = h('span', 'detail-label');
        lab.textContent = col.label || '';
        const val = h('span', 'detail-value');
        val.innerHTML = cellHtml(col, row, ctx);
        item.appendChild(lab);
        item.appendChild(val);
        detail.appendChild(item);
      });

      rowEl.appendChild(summary);
      if (bandEl) rowEl.appendChild(bandEl);
      rowEl.appendChild(detail);

      rowEl.addEventListener('click', e => {
        // Let taps on real links (usernames, duel ids) navigate normally.
        if (e.target && e.target.closest && e.target.closest('a')) return;
        // A tap that lands on the timeline band (.row-tempo strip or any bucket /
        // tooltip trigger inside it) shows only the shared hover/tap tooltip and
        // must NOT toggle the accordion. The band is a direct child of the row, so
        // its click otherwise bubbles up here and expands the row on mobile.
        if (e.target && e.target.closest && e.target.closest('.row-tempo')) return;
        toggleExpand(rowEl);
      });

      body.appendChild(rowEl);
    });
  }

  // ---- render pagination ----
  function renderPagination() {
    pag.innerHTML = '';
    const view = getView();
    if (view.totalPages <= 1 && allData.length === 0) return;

    const first = h('button', 'page-btn');
    first.type = 'button'; first.textContent = '\u00AB'; first.title = 'First page';
    first.disabled = state.page <= 1;
    first.addEventListener('click', () => setPage(1));

    const prev = h('button', 'page-btn');
    prev.type = 'button'; prev.textContent = '\u2039'; prev.title = 'Previous page';
    prev.disabled = state.page <= 1;
    prev.addEventListener('click', () => setPage(state.page - 1));

    const info = h('span', 'page-info');
    info.textContent = `Page ${state.page} of ${view.totalPages}`;

    const next = h('button', 'page-btn');
    next.type = 'button'; next.textContent = '\u203A'; next.title = 'Next page';
    next.disabled = state.page >= view.totalPages;
    next.addEventListener('click', () => setPage(state.page + 1));

    const last = h('button', 'page-btn');
    last.type = 'button'; last.textContent = '\u00BB'; last.title = 'Last page';
    last.disabled = state.page >= view.totalPages;
    last.addEventListener('click', () => setPage(view.totalPages));

    const sizeWrap = h('span', 'page-size');
    const sizeSel = h('select', 'page-size-select');
    pageSizes.forEach(s => {
      const o = document.createElement('option');
      o.value = String(s);
      o.textContent = s === 'all' ? 'All' : s + ' / page';
      if (String(s) === String(state.pageSize)) o.selected = true;
      sizeSel.appendChild(o);
    });
    sizeSel.addEventListener('change', () => setPageSize(sizeSel.value));

    pag.append(first, prev, info, next, last, sizeWrap);
    sizeWrap.appendChild(sizeSel);
  }

  // ---- sync control widgets with state ----
  function syncControls() {
    const view = getView();
    if (searchInput.value !== state.search) searchInput.value = state.search;
    clearBtn.hidden = state.search === '';
    if (state.search !== '') {
      chip.hidden = false;
      chip.textContent = `${view.matchCount} of ${allData.length} results`;
    } else {
      chip.hidden = true;
    }
    sortSel.value = state.sortKey || (sortSel.firstChild ? sortSel.firstChild.value : '');
    dirBtn.textContent = state.sortDir === 'asc' ? '\u25B2' : '\u25BC';
  }

  // ---- full refresh ----
  function refresh() {
    renderHeader();
    renderBody();
    renderPagination();
    syncControls();
  }

  // ---- imperative API (each resets to page 1 where appropriate) ----
  function resetPage() { state.page = 1; }

  function setSearch(q) {
    state.search = q || '';
    resetPage();
    refresh();
  }
  function toggleSort(key) {
    if (state.sortKey === key) {
      // click again flips direction: desc -> asc -> desc ...
      state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
    } else {
      state.sortKey = key;
      state.sortDir = 'desc';
    }
    resetPage();
    refresh();
  }
  function setSort(key, dir) {
    state.sortKey = key;
    if (dir) state.sortDir = dir;
    resetPage();
    refresh();
  }
  function setSortDir(dir) {
    state.sortDir = dir;
    refresh();
  }
  function setPage(n) {
    const view = getView();
    state.page = Math.min(Math.max(1, n), view.totalPages);
    refresh();
  }
  function setPageSize(size) {
    state.pageSize = (size === 'all' || size === 'All') ? 'all' : parseInt(size, 10);
    resetPage();
    refresh();
  }

  // wire control events
  searchInput.addEventListener('input', () => setSearch(searchInput.value));
  clearBtn.addEventListener('click', () => { searchInput.value = ''; setSearch(''); searchInput.focus(); });
  sortSel.addEventListener('change', () => { state.sortKey = sortSel.value; resetPage(); refresh(); });
  dirBtn.addEventListener('click', () => setSortDir(state.sortDir === 'asc' ? 'desc' : 'asc'));

  refresh();

  return {
    container,
    controls, table, pagination: pag,
    state,
    refresh, setSearch, toggleSort, setSort, setSortDir, setPage, setPageSize,
    getView,
    filterRows, sortRows,
    getRowEls: () => Array.from(body.querySelectorAll('.table-row')),
  };
}

/* ---------- Participants table ----------
 * Column order (leading heroes first, always visible incl. mobile; the rest
 * fold into the mobile accordion detail but stay inline on desktop):
 *   rank, username, points, wld (W-L-D), posts | currentStreak,
 *   checkIns, lastSeen, firstSeen, tempo (tempo spans its own full-width line).
 * Desktop and mobile render the leading columns in this same left→right order
 * (per-cell style.order pin in createTable). */
function renderParticipants(users) {
  const container = document.getElementById('participants-container');
  const columns = [
    { key: 'rank', label: '#', cls: 'col-rank', hero: true, track: '1.5rem', sortable: false, searchable: false,
      render: (row, ctx) => String(ctx.index + 1) },
    { key: 'username', label: 'User', cls: 'col-name', hero: true,
      value: u => u.username,
      render: u => `<a href="#user/${encodeURIComponent(u.username)}" class="duel-card__user">@${escapeHtml(u.username)}</a>` },
    { key: 'points', label: 'Points', cls: 'col-points', hero: true,
      value: u => u.points || 0,
      render: u => `<span class="points-num">${u.points || 0}</span>` },
    { key: 'wld', label: 'W-L-D', cls: 'col-wld', hero: true,
      value: u => u.wins || 0, // sort by wins (dominant stat); desc shows best
      render: u => `${u.wins || 0}-${u.losses || 0}-${u.draws || 0}` },
    { key: 'totalPosts', label: 'Posts', cls: 'col-posts', hero: true,
      value: u => u.totalPosts },
    // ---- rest: expandable on mobile, inline on desktop ----
    { key: 'currentStreak', label: 'Streak', cls: 'col-streak',
      value: u => u.currentStreak || 0,
      render: u => `<span class="streak-num">${u.currentStreak || 0}</span>` },
    { key: 'checkIns', label: 'Check-ins', cls: 'col-checkins',
      value: u => u.checkIns },
    { key: 'lastSeen', label: 'Last seen', cls: 'col-last-seen',
      value: u => u.lastSeen, sortValue: u => dateMs(u.lastSeen), render: u => formatDate(u.lastSeen) },
    { key: 'firstSeen', label: 'First seen', cls: 'col-first-seen',
      value: u => u.firstSeen, sortValue: u => dateMs(u.firstSeen), render: u => formatDate(u.firstSeen) },
    // tempo: always-visible, full-width band (grid span on desktop, full-width
    // scrollable strip on mobile) — never a hero/aux/detail cell.
    { key: 'tempo', label: 'Timeline', cls: 'col-tempo', sortable: false, searchable: false, band: true,
      render: u => renderTempoStrip(u.activity, { variant: 'compact', unit: 'post', names: [u.username] }) },
  ];
  return createTable(container, columns, users, {
    pageSize: 10,
    defaultSort: { key: 'currentStreak', dir: 'desc' },
    searchable: ['username'],
    searchPlaceholder: 'Search username…',
    tableClass: 'table--users',
    expandable: true,
    emptyText: 'No participants.',
  });
}

/* ---------- Shared duels table builder ----------
 * ONE definition of the duels table — columns, order, hero flags, the tempo
 * strip on its own always-visible line, the .table--duels grid (see style.css)
 * and the createTable options. Both the main "All Duels" table (renderAllDuels)
 * and the user-modal "Past duels" table (modals.js) call this, so they cannot
 * diverge. The modal variant differs ONLY by passing rows already filtered to
 * the selected user; columns/order/behavior are identical (the participants
 * column is kept — every row shows who was in the duel).
 * The tempo/sparkline column is flagged band: it renders as an always-visible
 * full-width .row-tempo band (CSS grid-column: 1 / -1, scrollable) on desktop and
 * a full-width strip on mobile — not a hero/inline cell. */
function mountDuelsTable(container, rows, optionsOverride) {
  const columns = [
    { key: 'id', label: 'ID', cls: 'col-duel-id', hero: true, track: '2.25rem',
      value: d => d.id, searchText: d => '#' + d.id,
      render: d => `<a href="#duel/${d.id}" class="duel-link">#${d.id}</a>` },
    { key: 'participants', label: 'Participants', cls: 'col-participants', hero: true,
      value: d => d.participants.join(', '),
      searchText: d => d.participants.join(' '),
      sortValue: d => d.participants[0] || '',
      render: d => d.participants.map(p =>
        `<a href="#user/${encodeURIComponent(p)}" class="duel-user">@${escapeHtml(p)}</a>`).join(' vs ') },
    { key: 'result', label: 'Result', cls: 'col-result', hero: true,
      value: d => d.outcome || '', // sort by outcome
      searchText: d => (d.outcome || '') + ' ' + (d.winner || ''),
      render: d => {
        const out = d.outcome
          ? `<span class="outcome outcome--${escapeHtml(d.outcome)}">${escapeHtml(d.outcome)}</span>`
          : '';
        const win = d.winner
          ? ` <a href="#user/${encodeURIComponent(d.winner)}" class="duel-user">@${escapeHtml(d.winner)}</a>`
          : '';
        return (out + win) || '<span class="dash">\u2014</span>';
      } },
    // outcome + winner are cellless: they render NO header cell / row cell in any
    // mode and live ONLY as sort-dropdown + search sources for the merged Result.
    { key: 'outcome', label: 'Outcome', cls: 'col-outcome', cellless: true,
      value: d => d.outcome || '' },
    { key: 'winner', label: 'Winner', cls: 'col-winner', cellless: true,
      value: d => d.winner || '' },
    { key: 'duration', label: 'Days', cls: 'col-duration', hero: true, track: '2.5rem',
      value: d => d.duration },
    // ---- rest: expandable on mobile, inline on desktop ----
    { key: 'status', label: 'Status', cls: 'col-status',
      value: d => d.status,
      render: d => `<span class="status-badge status-badge--${escapeHtml(d.status)}">${escapeHtml(capitalize(d.status))}</span>` },
    { key: 'startDate', label: 'Start', cls: 'col-start',
      value: d => d.startDate, sortValue: d => dateMs(d.startDate),
      render: d => formatDate(d.startDate) },
    { key: 'endDate', label: 'End', cls: 'col-end',
      value: d => d.endDate, sortValue: d => dateMs(d.endDate),
      render: d => formatDate(d.endDate) },
    { key: 'checkInCount', label: 'Checks', cls: 'col-duel-checkins',
      value: d => d.checkInCount },
    // tempo/sparkline: always-visible, full-width band (grid span on desktop,
    // full-width scrollable strip on mobile) — never a hero/aux/detail cell.
    { key: 'sparkline', label: 'Timeline', cls: 'col-spark',
      sortable: false, searchable: false, band: true,
      render: d => renderTempoStrip(d.sparkline, { variant: 'compact', unit: 'check-in', names: d.participants }) },
  ];
  const options = Object.assign({
    pageSize: 10,
    defaultSort: { key: 'startDate', dir: 'desc' },
    searchable: ['id', 'participants'],
    searchPlaceholder: 'Search @user or #N…',
    tableClass: 'table--duels',
    expandable: true,
    emptyText: 'No duels recorded yet.',
  }, optionsOverride || {});
  return createTable(container, columns, rows, options);
}

/* ---------- All Duels table (main page) ---------- */
function renderAllDuels(duels) {
  return mountDuelsTable(document.getElementById('all-duels-container'), duels);
}

/* ---------- helpers ---------- */
function dateMs(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return isNaN(t) ? null : t;
}

function capitalize(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function formatDate(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function timeAgo(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function timeAgoShort(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return '<1m';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

// ===== Tempo tooltip (browser only) =====
// A single shared tooltip node; hover shows it, tap pins it, tap-elsewhere
// dismisses. Over-wide strips are handled in CSS (the strip wrapper scrolls
// horizontally), so there is no JS scaling pass.

let __tempoTip = null;
let __tempoTipPinned = false;

function tempoTipEl() {
  if (__tempoTip && document.body.contains(__tempoTip)) return __tempoTip;
  __tempoTip = document.createElement('div');
  __tempoTip.className = 'tempo-tip';
  __tempoTip.id = 'tempo-tip';
  document.body.appendChild(__tempoTip);
  return __tempoTip;
}

function tempoTipShow(el) {
  const tip = tempoTipEl();
  tip.textContent = el.getAttribute('data-tip') || '';
  tip.classList.add('is-visible');
  const r = el.getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = r.left + r.width / 2 - tw / 2;
  left = Math.max(4, Math.min(left, window.innerWidth - tw - 4)); // clamp x in viewport
  let top = r.top - th - 6;
  if (top < 4) top = r.bottom + 6;
  tip.style.left = left + 'px';
  tip.style.top = Math.max(4, top) + 'px';
}

function tempoTipHide() {
  if (__tempoTip) __tempoTip.classList.remove('is-visible');
  const pinned = document.querySelectorAll('.t__b.is-pinned');
  for (let i = 0; i < pinned.length; i++) pinned[i].classList.remove('is-pinned');
  __tempoTipPinned = false;
}

// Recompute responsive scaling for every tempo track inside (or = ) root.
// (Removed: over-wide strips now scroll via CSS overflow-x on their wrapper,
// so no JS measure/scale pass is needed. fitTempoStrips is gone.)

function wireTempoInteractions() {
  if (typeof document === 'undefined' || wireTempoInteractions._done) return;
  wireTempoInteractions._done = true;

  document.body.addEventListener('mouseover', (e) => {
    const el = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (el) tempoTipShow(el);
  });
  document.body.addEventListener('mouseout', (e) => {
    if (__tempoTipPinned) return;
    const el = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (el) tempoTipHide();
  });
  document.body.addEventListener('click', (e) => {
    const el = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (el) {
      __tempoTipPinned = true;
      const pinned = document.querySelectorAll('.t__b.is-pinned');
      for (let i = 0; i < pinned.length; i++) pinned[i].classList.remove('is-pinned');
      el.classList.add('is-pinned');
      tempoTipShow(el);
    } else {
      tempoTipHide();
    }
  });
}

// Export pure logic for Node testing; browser gets window globals.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createTable, renderAllDuels, renderParticipants, renderTempoStrip, setTempoRef,
    mountDuelsTable, loadRules,
    tempoSum, tempoSumScales, tempoOpacity, tempoBucketStyle, tempoLabel,
    tempoBucketDate, formatDate, escapeHtml, dateMs, capitalize, timeAgoShort,
    decompose, tempoWindowRanges,
  };
}
if (typeof window !== 'undefined') {
  window.createTable = createTable;
  window.renderTempoStrip = renderTempoStrip;
  window.mountDuelsTable = mountDuelsTable;
  window.setTempoRef = setTempoRef;
}

// Browser entry point: run when DOM ready. Skipped under Node test harness.
if (typeof document !== 'undefined' && typeof module === 'undefined') {
  init();
}
