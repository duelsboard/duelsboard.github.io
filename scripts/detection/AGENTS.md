# Detection

**Purpose**: Turn each forum post into one authoritative verdict for a Duel event — which
Pattern, the Reason, the Trace — so a verdict and its explanation never come from two copies
of the same rule.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md). Shared post-text helpers
live in [../util.js](../util.js). The lifecycle verbs that ACT on a verdict live in
[../duel-rule/](../duel-rule/).

## Interface
`index.js` re-exports one classifier per post-detectable Duel event kind. Each returns `null`
when its event kind does not apply (the caller projects `null → false`):
- `classifyStart(post, idx, posts)` → `{ verdict:'start', patternId (P1–P5 | P14), reason, trace[] }`
  — the weakest branch `stE` (a mutual opening check-in) also carries `weakOnly:true` so the state
  machine may only form the pairing on a fresh, both-free pair and may never supersede an active Duel
- `classifyEnd(post)` → `{ verdict:'end', endType ('draw'|'concession'|'default-win'|'unknown'), patternId (P7|P8|P6), matched, trace[] }`
- `classifyConfession(post)` → `{ matched }` — a signal only; P10 vs P12 is decided by the state machine
- `classifyCheckIn(post)` → `{ matched, trace[] }` — feeds check-in cadence + silence
- `classifyStartEligibility(post)` → `{ strong }` — a strong start may supersede a prior Duel (→ P13); a weak start never cancels

Restart, Cancel/no-contest, and Silence have **no classifier** — they are state-machine-produced,
never detected from post text. `scripts/duels.js` keeps `isStart/isEnd/isCheckIn` as one-line
projections over these.

## Implementation
`classify-core.js` owns the record shape, Trace assembly, and the ordered branch-table runner
(first match wins — branch order IS behavior). `classify-start.js` / `classify-end.js` /
`classify-checkin.js` supply branch tables + pattern mapping and delegate to core. `classify-start.js`
carries `stE` (mutual opening check-in → P5, `weakOnly`) LAST in the table — first-match order makes it the
weakest start, reusing only `classifyCheckIn` + `genuinelyMentions`: a terse (<150, day-less) check-in
genuinely @mentioning exactly one opponent, reciprocated by the opponent's own genuine mention-check-in
(quoted, or within 6 posts / 72h). No duel vocabulary, so it needs no new Pattern.
`classify-signal.js` holds `classifyConfession` + `classifyStartEligibility`. The branch modules reuse
`scripts/util.js` (classify-core imports none of it); `classify-start.js` also exports
`deriveStartReason(post)`, kept on the `duels.js` surface by a direct submodule require.

## Map
```mermaid
flowchart LR
  P[post] --> core[classify-core]
  s[classify-start] --> core
  e[classify-end] --> core
  c[classify-checkin] --> core
  sig[classify-signal] --> core
  u[util.js] --> s & e & c & sig
  core --> V[verdict record] --> D[duels.js state machine] --> DR[duel-rule/]
```
**Needs**: post objects; `scripts/util.js`. **Consumed by**: `scripts/duels.js`. **Does not**:
apply the Duel rule (`duel-rule/`), resolve Participant identity, or compute cadence.
