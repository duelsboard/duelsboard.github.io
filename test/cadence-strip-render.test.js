#!/usr/bin/env node
'use strict';

// Render-pin — byte-identical snapshot of scripts/cadence/strip.js output.
// These fixtures freeze the EXACT HTML the cadence-strip renderer emits for a
// compact duel, a rich duel, and a flat post-cadence strip. If any edit to the
// renderer changes even one character of output, this test fails. The renderer
// was extracted from app.js into scripts/cadence/strip.js as a pure refactor, so
// this is the byte-for-byte contract that extraction must preserve.

const assert = require('assert');
const { renderCadenceStrip } = require('../scripts/cadence/strip.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\\n    ${e.message}`); }
}

const REF = 1796994059;         // fixed "now" (epoch seconds)
const REF_MS = REF * 1000;

const COMPACT_SERIES = {
  recentDays: { Alice: [0, 0, 0, 0, 0, 0, 3], Bob: [0, 0, 0, 0, 0, 0, 1] },
  weeks: { Alice: [1, 0, 2], Bob: [0, 1, 1] },
};
const COMPACT_OPTS = { variant: 'compact', unit: 'check-in', names: ['Alice', 'Bob'], nowTs: REF_MS };
const COMPACT_HTML = "<span class=\"t\"><span class=\"t__zone\"><span class=\"t__b t--w\" data-tip=\"14–20 Nov 2026 · combined 1 check-in\" style=\"background:color-mix(in srgb, var(--cadence) 35%, transparent)\"></span><span class=\"t__b t--w\" data-tip=\"21–27 Nov 2026 · combined 1 check-in\" style=\"background:color-mix(in srgb, var(--cadence) 35%, transparent)\"></span><span class=\"t__b t--w\" data-tip=\"28 Nov – 4 Dec 2026 · combined 3 check-ins\" style=\"background:color-mix(in srgb, var(--cadence) 75%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--d\" data-tip=\"5 Dec 2026 · combined 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"6 Dec 2026 · combined 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"7 Dec 2026 · combined 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"8 Dec 2026 · combined 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"9 Dec 2026 · combined 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"10 Dec 2026 · combined 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"11 Dec 2026 · combined 4 check-ins\" style=\"background:color-mix(in srgb, var(--cadence) 100%, transparent)\"></span></span></span>";

const RICH_SERIES = {
  recentDays: { KOmega: [0, 0, 1, 0, 2, 0, 0], timonk: [1, 0, 0, 0, 0, 3, 0] },
  weeks: { KOmega: [1, 1], timonk: [0, 2] },
};
const RICH_OPTS = { variant: 'rich', unit: 'check-in', names: ['KOmega', 'timonk'], nowTs: REF_MS };
const RICH_HTML = "<div class=\"t__rows\"><div class=\"t__row\"><span class=\"t__who\">@KOmega</span><span class=\"t__fit\"><span class=\"t\"><span class=\"t__zone\"><span class=\"t__b t--w\" data-tip=\"21–27 Nov 2026 · @KOmega 1 check-in\" style=\"background:color-mix(in srgb, var(--chart-1) 35%, transparent)\"></span><span class=\"t__b t--w\" data-tip=\"28 Nov – 4 Dec 2026 · @KOmega 1 check-in\" style=\"background:color-mix(in srgb, var(--chart-1) 35%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--d\" data-tip=\"5 Dec 2026 · @KOmega 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"6 Dec 2026 · @KOmega 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"7 Dec 2026 · @KOmega 1 check-in\" style=\"background:color-mix(in srgb, var(--chart-1) 55%, transparent)\"></span><span class=\"t__b t--d\" data-tip=\"8 Dec 2026 · @KOmega 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"9 Dec 2026 · @KOmega 2 check-ins\" style=\"background:color-mix(in srgb, var(--chart-1) 85%, transparent)\"></span><span class=\"t__b t--d\" data-tip=\"10 Dec 2026 · @KOmega 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"11 Dec 2026 · @KOmega 0 check-ins\" style=\"background:var(--empty)\"></span></span></span></span></div><div class=\"t__row\"><span class=\"t__who\">@timonk</span><span class=\"t__fit\"><span class=\"t\"><span class=\"t__zone\"><span class=\"t__b t--w\" data-tip=\"21–27 Nov 2026 · @timonk 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--w\" data-tip=\"28 Nov – 4 Dec 2026 · @timonk 2 check-ins\" style=\"background:color-mix(in srgb, var(--chart-2) 55%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--d\" data-tip=\"5 Dec 2026 · @timonk 1 check-in\" style=\"background:color-mix(in srgb, var(--chart-2) 55%, transparent)\"></span><span class=\"t__b t--d\" data-tip=\"6 Dec 2026 · @timonk 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"7 Dec 2026 · @timonk 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"8 Dec 2026 · @timonk 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"9 Dec 2026 · @timonk 0 check-ins\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"10 Dec 2026 · @timonk 3 check-ins\" style=\"background:color-mix(in srgb, var(--chart-2) 100%, transparent)\"></span><span class=\"t__b t--d\" data-tip=\"11 Dec 2026 · @timonk 0 check-ins\" style=\"background:var(--empty)\"></span></span></span></span></div><div class=\"t__legend\"><span><i class=\"t__b t--y\" style=\"background:var(--muted)\"></i>year</span><span><i class=\"t__b t--m\" style=\"background:var(--muted)\"></i>month</span><span><i class=\"t__b t--w\" style=\"background:var(--muted)\"></i>week</span><span><i class=\"t__b t--d\" style=\"background:var(--muted)\"></i>day</span></div></div>";

const POST_SERIES = { recentDays: [1, 0, 0, 0, 0, 0, 1], weeks: [0, 1, 1] };
const POST_OPTS = { variant: 'compact', unit: 'post', names: ['Carl'], nowTs: REF_MS };
const POST_HTML = "<span class=\"t\"><span class=\"t__zone\"><span class=\"t__b t--w\" data-tip=\"14–20 Nov 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--w\" data-tip=\"21–27 Nov 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 35%, transparent)\"></span><span class=\"t__b t--w\" data-tip=\"28 Nov – 4 Dec 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 35%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--d\" data-tip=\"5 Dec 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 55%, transparent)\"></span><span class=\"t__b t--d\" data-tip=\"6 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"7 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"8 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"9 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"10 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"11 Dec 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 55%, transparent)\"></span></span></span>";

console.log('\ncadence-strip render-pin (byte-identical)');


// Months+years fixtures — the today-anchored cascade path whose YEARS top bucket
// (regionEnd-year - 1) is the subtle one a naive todayRanges right-align would shift.
const MY_SERIES={recentDays:[0,0,0,0,0,0,1],weeks:[0,1,1,2],months:[1,0,1,2,0,1,1,0,1,2,1,1],years:[3,5]};
const MY_OPTS={variant:"compact",unit:"post",names:["Carl"],nowTs:REF*1000};
const MONTHS_YEARS_HTML="<span class=\"t\"><span class=\"t__zone\"><span class=\"t__b t--y\" data-tip=\"2024 · @Carl 3 posts\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--y\" data-tip=\"2025 · @Carl 5 posts\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--m\" data-tip=\"Dec 2025 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Jan 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--m\" data-tip=\"Feb 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Mar 2026 · @Carl 2 posts\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Apr 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--m\" data-tip=\"May 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Jun 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Jul 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--m\" data-tip=\"Aug 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Sep 2026 · @Carl 2 posts\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Oct 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span><span class=\"t__b t--m\" data-tip=\"Nov 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 40%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--w\" data-tip=\"7–13 Nov 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--w\" data-tip=\"14–20 Nov 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 35%, transparent)\"></span><span class=\"t__b t--w\" data-tip=\"21–27 Nov 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 35%, transparent)\"></span><span class=\"t__b t--w\" data-tip=\"28 Nov – 4 Dec 2026 · @Carl 2 posts\" style=\"background:color-mix(in srgb, var(--cadence) 55%, transparent)\"></span></span><span class=\"t__sep\"></span><span class=\"t__zone\"><span class=\"t__b t--d\" data-tip=\"5 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"6 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"7 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"8 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"9 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"10 Dec 2026 · @Carl 0 posts\" style=\"background:var(--empty)\"></span><span class=\"t__b t--d\" data-tip=\"11 Dec 2026 · @Carl 1 post\" style=\"background:color-mix(in srgb, var(--cadence) 55%, transparent)\"></span></span></span>";

test('compact duel strip renders byte-identical HTML', () => {
  assert.strictEqual(renderCadenceStrip(COMPACT_SERIES, COMPACT_OPTS), COMPACT_HTML);
});

test('rich duel strip renders byte-identical HTML', () => {
  assert.strictEqual(renderCadenceStrip(RICH_SERIES, RICH_OPTS), RICH_HTML);
});

test('flat post-cadence strip renders byte-identical HTML', () => {
  assert.strictEqual(renderCadenceStrip(POST_SERIES, POST_OPTS), POST_HTML);
});

test('today-anchored months+years strip renders byte-identical HTML', () => {
  assert.strictEqual(renderCadenceStrip(MY_SERIES, MY_OPTS), MONTHS_YEARS_HTML);
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
