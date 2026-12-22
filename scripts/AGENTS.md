# Data pipeline (scripts/)

**Purpose**: scrape the forum thread incrementally, detect duels from raw posts, attribute every outcome to a pattern, and emit the `data/` files the site renders. Runs on the daily cron; also runnable by hand.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md) here, and the shared data contract + decisions in the [root MEMORY.md](../.agents/MEMORY.md).
**Parent**: [root](../AGENTS.md)
**Children**: [duel-rule](duel-rule/AGENTS.md) (rule + transitions) · [detection](detection/AGENTS.md) (post → verdict) · [cadence](cadence/AGENTS.md) (calendar + counting + browser strip)

## Interface
- **Offers**: regenerates [data/posts.json](../data/posts.json) (scraped posts), [data/views.json](../data/views.json) (users, duels, lifecycle events with `patternId`/`reason`/`trace`, duel-anchored `cadence`), and [data/scrape-status.json](../data/scrape-status.json) (`{ runAt, outcome, total, newPosts, lastPost }` — the run's own result for the site footer).
- **Needs**: [patterns.json](../patterns.json) (`require('../patterns.json')`), [data/identities.json](../data/identities.json) (the hand-authored alias map `require`d by `identities.js`, canonicalized over every post author before detection), the forum thread reachable, and Node 20.
- **Run**: `node scripts/pipeline.js data/posts.json data/views.json` (compute only) · `node scripts/scrape.js [lastPage]` (fetch only, incremental). `scrape.js` then `pipeline.js` together is the cron body. The cron writes `data/scrape-state.json` (`lastPage` cursor) between the two steps, and `node scripts/scrape-status.js ok|error` records the run outcome + newest post to `data/scrape-status.json` (the cron runs it on success, and on any failure with `outcome=error`, which the site footer reports).
- **Offers (evaluation, cron-excluded)**: `node scripts/gt-harness.js` scores the shipped detector against the curated ground truth, writing [../ground-truth/detector.json](../ground-truth/detector.json) (detector output in GT shape) and [../ground-truth/gt-diff.json](../ground-truth/gt-diff.json) (one classified record per disagreement). `--stdout` prints without writing; `--timestamp` adds a build stamp (omit it, or the artifacts stop being byte-comparable). It is **not** in the cron: it changes no `data/` file, and its output is a measurement to be read and reviewed, not published to readers.

## Map
```mermaid
flowchart TD
  S[scrape.js] -->|new pages, dedup by id| P[posts.json]
  P --> D[duels.js computeDuels]
  DET[detection/ classify*] -->|verdict records| D
  U[util.js] --> DET
  U --> D
  CAD[scripts/cadence/ geometry + computeCadence] -->|decompose / count| D
  CAD -->|count| A
  DET -->|classifyCheckIn| CAD
  D -->|applies the Duel rule via verbs| DR[duel-rule/]
  R[patterns.json] --> D
  ID[data/identities.json] -->|canonicalize authors| D
  ID -->|merge deleted aliases| A
  D --> V[views.json]
  P --> A[cadence computeUserPostCadence]
  A --> V
```
`scrape.js` appends new posts (re-scraping the still-filling last page and deduping by post id). `duels.js` is the state machine: each post's verdict comes from the [detection](detection/AGENTS.md) module's `classify*` classifiers (shared post-text helpers in [util.js](util.js)), `isCheckIn`/`isStart`/`isEnd`/`isConfession` are one-line projections over them, `computeDuels` builds duels + lifecycle events from the verdict records (delegating every end / supersede / restart / check-in transition and the rule numbers to the [duel-rule](duel-rule/AGENTS.md) module), calendar geometry + counting are delegated to the [cadence](cadence/AGENTS.md) module (`scripts/cadence/`): `computeCadenceFromPosts` sizes each duel's `cadence` to its own **duel window** via `decompose()`, and `computeUserPostCadence` builds the today-anchored per-user strip — both re-exported from `duels.js`. `pipeline.js` wires them and writes `views.json`.

The ground-truth harness (`gt-window.js` → `gt-emit.js` → `gt-diff.js`, wired by `gt-harness.js`) is the same pipeline's measurement side and reuses it rather than reimplementing it: `computeDuels` and `classifyCheckIn` are called, never edited, so the byte-exactness guards on the detector stay intact. `gt-window.js` splits the corpus into two tiers on purpose — an EPOCH prefix for `computeDuels` (which takes no reference time and reads the last element of its array as "now") and a post-NUMBER range for reporting — because one forum day carries several posts, so the two cuts genuinely differ. One crosswalk nuance is worth naming: GT models an OPENING as a `hard-checkin` with `opens=true`, while
the detector records that same moment as a lifecycle `start`. gt-diff maps a curated opening `hard-checkin`
to the detector `start` (and a non-opening one to a synthesized check-in), and gt-emit suppresses the
duplicate synthesized check-in on a start post, so a start that is itself a check-in is not double-counted
— the check-in side still never moves the lifecycle recall/precision basis. The convention below holds.
Two conventions hold the whole thing together: a GT event cites a post **id** while every matching key is a post **number** (they are different coordinate systems — E06 cites an id whose corpus number differs), and a post's forum day must never precede a lower-numbered post's, because `computeDuels` sorts by epoch.

## Caveats
- **`data/identities.json` is hand-authored detector input — cron must not clobber it.**
  `scrape.js` only writes `posts.json` / `scrape-state.json` / `scrape-status.json`, and `pipeline.js` only writes `views.json`; neither ever writes `identities.json`, so it survives the daily cron untouched. When a member renames or a raw account is deleted, a human adds the mapping there; the detector canonicalizes it everywhere (`identities.js`), so a renamed/deleted account stops creating noisy duplicate users and dropped duels. Adding or changing an entry shifts detector output, so re-run the pipeline and update `data/views.json` and the human-reviewed `test/fixtures/duel-baseline.json` deliberately.

- **Ground-truth artifacts are reviewed, not auto-published.** `ground-truth/detector.json` and `ground-truth/gt-diff.json` are regenerated by hand (`node scripts/gt-harness.js`) and committed with no `generatedAt`, so they are byte-comparable and `test/gt-corpus.test.js` can pin them against `test/fixtures/gt-diff-golden.json` with no normalization. When a detector or curation change moves any number in that golden fixture, the movement is the review surface: re-approve the golden deliberately, never re-baseline it to make a test green.
