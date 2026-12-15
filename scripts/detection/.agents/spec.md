# C2 — Detection module (`classify*` per event kind)

## Problem
The same detection knowledge is encoded in parallel functions that have **diverged**:
`isStart` vs `classifyStart` (an exclusion guard exists only in `isStart`; `classifyStart` can
return `null` and the caller silently stamps **P5**); `isEnd` / `classifyEnd` /
`matchedEndKeyword` re-encode the end keyword groups **3×**; `isDraw` is a dead byte-for-byte
duplicate; `endPatternId` is dead; the P14 'Challenge issued' relabel is smuggled into
`computeDuels` by string-matching the human Reason. Attribution and verdict can therefore
disagree, silently — and only a whole-corpus re-run catches it, late and coarsely.

## Solution
One `classify*` per post-detectable event kind, delegating to a shared `classify-core` (record +
Trace + ordered branch-table runner). Move shared post-text helpers to `scripts/util.js` (shared
with the untouched attribution code). Keep `isX` projections in `duels.js`. Fold P14 into
`classifyStart`. Restart / Cancel(no-contest) / Silence stay state-machine-only (no classifier).

## User stories
1. As the board I want a single source for each event-kind's regexes so a verdict and its Reason/Trace never disagree.
2. As a maintainer I want the P14 label produced where the mentions live, not by reading a Reason string.
3. As a maintainer I want one authoritative end classifier so the end keyword groups stop drifting.
4. As a maintainer I want the shared text helpers in one file, not copied into every detector.
5. As a maintainer I want the strong/weak start gate named and testable, not buried in the state machine.
6. As a maintainer I want the dead matchers (`isDraw`, `endPatternId`) gone.

## Implementation decisions
- Module `scripts/detection/`; `index.js` re-exports the 5 classifiers only (`classifyStart`, `classifyEnd`, `classifyConfession`, `classifyCheckIn`, `classifyStartEligibility`).
- `classify-core.js`: the `{verdict, patternId, reason, trace}` record, Trace assembly, and the ordered first-match-wins branch-table runner.
- Files: `classify-start.js`, `classify-end.js`, `classify-checkin.js`, `classify-signal.js` (confession + start eligibility).
- `scripts/util.js`: `norm` / `firstLine` / `bodyMentionNames` / `stripAtMentions` / `parseMentionsFromBody` / `editDistance` — required by detection AND the unchanged attribution code.
- **UNIFY fixes** (intentional behavior change — this refactor is *not* byte-exact, unlike C1):
  (a) `isStart`/`classifyStart` merged but **keep the stricter veto** — never loosen start detection (no new/phantom duels); the label follows the veto.
  (b) drop the `null → P5` default; label an unlabelable start honestly.
  (c) the end Trace `matched` names the literal that actually fired.
  (d) one canonical grace-restart Trace string across the end and non-end paths.
  (e) delete dead `isDraw` + `endPatternId`.
- Deterministic, no LLM; `duels.js` `module.exports` surface stays stable.

## Testing
- The whole-corpus re-run (`patterns-attribution.test.js`) is the interface test and the **review artifact**: run it and review the diff. Invariants that MUST hold: no new duels created, no loosened veto, same set of created/ended duels, same Duel outcomes (the residual→P6 policy is unchanged). Expected, reviewable changes: Pattern labels on the previously-divergent posts, and Trace `matched`/detail canonicalization.
- Replace the shallow `isStart`/`isEnd`/`classifyEnd` unit tests with `classify*`-level tests (input post → record); test the `isX` projections lightly.
- Keep the `duel-rule` source-guard green; add a detection source-guard if a rule-like constant needs pinning.

## Out of scope
- The residual `unknown` end → forced concession win (P6): an OUTCOME policy, left unchanged here.
- Participant extraction / name-resolution / attribution.
- Making `patterns.json` the source of detection predicates (its own later candidate).
- Browser files, cadence geometry.
