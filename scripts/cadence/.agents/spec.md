# C3 — Cadence feature module (`scripts/cadence/`)

## Problem
The cadence calendar truth was smeared across three places:
- the **today-anchored** bucket cascade (last 7 days / 4 weeks / 12 months /
  years-older, right-aligned) was implemented **twice** — `scripts/duels.js`
  `bucketizeEpochs` for the server counts, and `app.js` `cadenceBucketDate` /
  `cadenceZone` for the browser tooltip labels — self-declared "mirror"s that
  could drift, caught only by a whole-pipeline diff;
- the calendar math lived in a loose root file `cadence-core.js` (`decompose`),
  not a named module like duel-rule and detection;
- the browser strip renderer (`renderCadenceStrip` + scale-order / tooltip /
  intensity helpers) was buried in the 1000-line `app.js`.

## Solution — one feature, two runtime-explicit modules under `scripts/cadence/`
- **`index.js`** (Node module + the `window.CadenceCore` geometry global):
  - GEOMETRY: `decompose` (duel-anchored), `midnight`, `DAY_SEC` moved out of the
    root `cadence-core.js` (deleted), plus `todayRanges(nowSec)` — the same
    per-scale range-list shape, today-anchored and capped (7 / 4 / 12 + older
    years), right-aligned. `todayAnchors` is the single boundary source shared by
    `todayRanges` and `bucketizeEpochs`, so the server counts and the `todayRanges`
    oracle can never drift. (Closed afterwards: browser today-anchored tooltip
    labels now right-align `todayRanges` ranges via `strip.js`
    `cadenceTodayLabelRanges` — the only adapter left is the partial-year bucket
    the server bins into but `todayRanges` caps off, derived from the shared
    month-window boundary.)
  - COUNTING (Node only): `bucketizeEpochs`, `computeCadenceFromPosts`,
    `computeUserPostCadence` moved out of `duels.js` behind a `computeCadence`
    API. `computeCadenceFromPosts` reads check-ins via the detection module
    (injected), so the cadence module never depends back on `duels.js`.
- **`strip.js`** (browser-only renderer): `renderCadenceStrip`, `cadenceZone`, the
  scale-order (`CADENCE_SCALE_ORDER`) and the tooltip-label / intensity helpers,
  extracted verbatim out of `app.js`.

## Wiring (`index.html` `<script>` order is load-bearing)
`index.js` → `strip.js` → `faq.js` → `app.js` → `modals.js`. `strip.js` reads
`window.CadenceCore` (set by `index.js`); `app.js` + `modals.js` call
`renderCadenceStrip` / `setCadenceRef`. `app.js` keeps a Node require fallback +
re-exports the two entry points so `modals.js`'s dependency-injection still
resolves them. A wrong order throws at `init()` — the trap this ordering avoids.

## Decisions
- Root `cadence-core.js` deleted; every `require('../cadence-core.js')` and the one
  `<script src>` re-pointed to `scripts/cadence`.
- `duels.js` re-exports the counting surface, so `pipeline.js` and the existing
  tests keep requiring it unchanged (public surface stable).
- `strip.js` exposes its renderer globally for the browser and a minimal
  `module.exports` purely as a Node test seam (same idiom as `app.js`/`modals.js`).
- `views.json` is NOT hand-edited.

## Testing
- Server gate: `node scripts/pipeline.js data/posts.json /tmp/out.json` is
  **byte-identical to pre-refactor** except `meta.lastUpdated` (the baseline, not
  the committed `data/views.json` — the committed file is stale vs current code by
  one C2 detection-trace change, unrelated to C3).
- `test/cadence-today.test.js`: `todayRanges` shape, the 7 / 4 / 12 caps,
  right-alignment, contiguity, and a single-source check that `bucketizeEpochs`
  counts against the same boundaries `todayRanges` reports.
- `test/cadence-strip-render.test.js`: byte-identical HTML snapshot for a compact
  duel, a rich duel, and a flat post-cadence strip — the contract the renderer
  extraction must preserve.
- `test/duel-window.test.js` and `test/cadence.test.js` re-pointed from `app.js` /
  `cadence-core.js` to `scripts/cadence` and `scripts/cadence/strip.js`.

## Out of scope
- `staleness.js` (stays a root dual-load file — not cadence).
- Any change to `decompose`'s behaviour, the bucket counts, the cascade values, or
  the strip's visual output.
