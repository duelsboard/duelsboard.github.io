/**
 * Cadence-core: shared calendar decomposition for duel-window cadence geometry.
 * SINGLE SOURCE used by both the Node pipeline (scripts/duels.js) and the
 * browser renderer (app.js). Loaded as a <script> before app.js for the
 * browser, and require()'d by scripts/duels.js for Node.
 *
 * Mirrors the dual-load idiom in staleness.js.
 */

'use strict';

const DAY_SEC = 86400;

/**
 * Local-midnight epoch-ms for a given epoch-seconds value.
 */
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

// Export for Node.js testing, attach to window for browser
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { decompose, midnight, DAY_SEC };
}
if (typeof window !== 'undefined') {
  window.CadenceCore = { decompose: decompose, midnight: midnight, DAY_SEC: DAY_SEC };
}
