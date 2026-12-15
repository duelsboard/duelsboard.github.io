# Data pipeline (scripts/)

**Purpose**: scrape the forum thread incrementally, detect duels from raw posts, attribute every outcome to a pattern, and emit the `data/` files the site renders. Runs on the daily cron; also runnable by hand.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md) here, and the shared data contract + decisions in the [root MEMORY.md](../.agents/MEMORY.md).
**Parent**: [root](../AGENTS.md)

## Interface
- **Offers**: regenerates [data/posts.json](../data/posts.json) (scraped posts), [data/views.json](../data/views.json) (users, duels, lifecycle events with `patternId`/`reason`/`trace`, duel-anchored `cadence`), and `data/scrape-state.json` (lastPage cursor).
- **Needs**: [patterns.json](../patterns.json) (`require('../patterns.json')`), the forum thread reachable, and Node 20.
- **Run**: `node scripts/pipeline.js data/posts.json data/views.json` (compute only) · `node scripts/scrape.js [lastPage]` (fetch only, incremental). `scrape.js` then `pipeline.js` together is the cron body.

## Map
```mermaid
flowchart TD
  S[scrape.js] -->|new pages, dedup by id| P[posts.json]
  P --> D[duels.js computeDuels]
  D -->|applies the Duel rule via verbs| DR[duel-rule/]
  R[patterns.json] --> D
  D --> V[views.json]
  P --> A[duels.js computeUserActivity]
  A --> V
```
`scrape.js` appends new posts (re-scraping the still-filling last page and deduping by post id). `duels.js` is the state machine: `isCheckIn` classifies posts, `computeDuels` builds duels + lifecycle events (delegating every end / supersede / restart / check-in transition and the rule numbers to the [duel-rule](duel-rule/AGENTS.md) module), `computeCadenceFromPosts` sizes each duel's `cadence` to its own **duel window** via `decompose()`, and `computeUserActivity` builds the today-anchored per-user strip. `pipeline.js` wires them and writes `views.json`.
