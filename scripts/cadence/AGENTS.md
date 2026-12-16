# Cadence

**Purpose**: Own the cadence calendar — the bucket ranges a strip is counted and labelled against plus the server-side counting — and the browser renderer that draws the cadence strip.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md) and [.agents/spec.md](.agents/spec.md).

## Two files, one feature (each runtime-explicit)
- `index.js` — the Node module (`module.exports`) that is ALSO the browser geometry global `window.CadenceCore`.
- `strip.js` — browser-only renderer; its top-level declarations define the globals `renderCadenceStrip` / `setCadenceRef`. A small `module.exports` seam exists only so the pure renderer can be unit-tested without a DOM.

## Wiring — the `<script>` order matters
`index.html`: `index.js` → `strip.js` → `faq.js` → `app.js` → `modals.js`. `strip.js` needs the `window.CadenceCore` global that `index.js` sets, and must load **before** `app.js` (which calls `renderCadenceStrip`). `scripts/duels.js` / `scripts/pipeline.js` `require('./cadence')`.

## Interface
`index.js` — `module.exports` + `window.CadenceCore` (geometry only on the browser side):
- `decompose(startSec, endSec)` → per-scale contiguous `[start,end)` ms ranges, oldest→newest, for a **duel-anchored** window.
- `todayRanges(nowSec)` → the same shape, **today-anchored** + capped: last 7 days / 4 weeks / 12 months + older years, right-aligned to `nowSec`.
- `midnight(sec)`, `DAY_SEC` (86400).
- `computeCadence` = { `bucketizeEpochs`, `computeCadenceFromPosts`, `computeUserPostCadence` } — **Node only**: bins epochs into the ranges above; `computeCadenceFromPosts` reads check-ins via the detection module. `scripts/duels.js` re-exports these on its own surface.

`strip.js` — `window` globals + Node test seam:
- `renderCadenceStrip(series, opts)` renders the compact / rich dot-row strip; `setCadenceRef(ms)` pins the label reference to the pipeline's `refEpoch`. Internal tooltip-label and intensity helpers are exported under Node for tests.

**Needs**: epoch-seconds values; the check-in truth (detection) for the server counts.
**Does not**: decide which posts are check-ins, run the duel lifecycle, or restyle the strip.

## Map
```mermaid
flowchart LR
  A[todayAnchors] --> tr[todayRanges]
  A --> be[bucketizeEpochs]
  dec[decompose] --> cc[computeCadenceFromPosts]
  det[detection classifyCheckIn] --> cc
  be --> V[views.json counts]
  cc --> V
  tr --> tst[server + test boundary oracle]
  dec --> wr[cadenceWindowRanges: duel-window labels]
  tr --> clr[cadenceTodayLabelRanges: today-anchored labels]
  wr --> R[renderCadenceStrip in strip.js]
  clr --> R
  V --> R
  R --> UI[cadence strip]
```
