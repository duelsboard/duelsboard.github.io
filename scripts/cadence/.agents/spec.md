# C3 — Cadence geometry module (`scripts/cadence/`)

## Problem
The **today-anchored** bucket cascade (last 7 days / 4 weeks / 12 months / years-older,
right-aligned) is implemented **twice**: `scripts/duels.js` `bucketizeEpochs` produces the server
**counts**, and `app.js` `cadenceBucketDate` / `cadenceZone` recompute the same boundaries to
produce browser **tooltip labels** — self-declared "mirror" the comments admit it. Two
implementations of one invariant ("where does bucket *i* of scale *s* begin") can drift, and only
a whole-pipeline diff catches it. The **duel-anchored** twin was already hoisted into
`cadence-core.js` (`decompose`, a SINGLE SOURCE); the today-anchored half was never unified.

## Solution
Move the shared calendar truth into a proper module `scripts/cadence/` (dual-load, global
`CadenceCore`) and add `todayRanges(nowSec)` returning the same per-scale range-list shape
`decompose` already returns. `bucketizeEpochs` bins epochs against `todayRanges`; `app.js` labels
buckets from `todayRanges`. One calendar truth, two consumers (server counts + browser labels).

## User stories
1. As the board I want the server bucket counts and the browser tooltip dates to come from the same ranges so a strip can never be labelled with dates that don't match its dots.
2. As a maintainer I want the 7/4/12/years cascade edited in one place, not mirrored in Node and browser.
3. As a maintainer I want the cadence calendar math in a named module (like duel-rule and detection), not a loose root file.

## Implementation decisions
- New module `scripts/cadence/index.js`, single file, dual-load (`module.exports` + `window.CadenceCore`, name kept).
- Move `decompose`, `midnight`, `DAY_SEC` out of root `cadence-core.js` into it. **Delete** root `cadence-core.js`.
- Add `todayRanges(nowSec)` → `{ yearRanges, monthRanges, weekRanges, dayRanges }`, capped 7 day / 4 week / 12 month ranges + older year-ranges, right-aligned to today. Reuse `decompose`'s range math where the spans line up; apply the caps/trim/omission rules that `bucketizeEpochs` uses today so counts are identical.
- `scripts/duels.js`: `bucketizeEpochs` calls `todayRanges(ref)` and bins epochs into the returned ranges; requires `./cadence` (was `../cadence-core.js`).
- `app.js`: `cadenceZone` label fallback reads `todayRanges` ranges; delete the `cadenceBucketDate` mirror; resolve `window.CadenceCore` (unchanged global) / `require('./scripts/cadence')` under Node.
- Update the ONE `<script src>` in `index.html` (`cadence-core.js` → `scripts/cadence/index.js`) and every test `require('../cadence-core.js')` to the new path.
- **Byte-exact, pure refactor**: server counts identical, browser tooltip labels identical, `views.json` regenerates identical (only `meta.lastUpdated`).

## Testing
- Keep green: `test/duel-window.test.js` (duel-anchored `decompose` + window tooltip dates), `test/cadence.test.js`, `test/cadence-geometry.test.js`, `test/mobile.test.js` cadence assertions. Re-point their `require` paths; behavior assertions must pass unchanged.
- ADD `todayRanges` unit tests: day/week/month/year boundaries, the 7/4/12 caps, right-alignment to `nowSec`, and empty/short inputs.
- Byte-exact gate: `node scripts/pipeline.js data/posts.json /tmp/views-c3.json` → diff vs `data/views.json` must be `meta.lastUpdated` only.

## Out of scope
- `staleness.js` (stays a root dual-load file — not cadence).
- Any change to `decompose`'s existing behavior, the bucket counts, the cascade values, or cadence display styling.
