# Duels Board

**Purpose**: a static GitHub-Pages site that tracks accountability "duels" scraped from a forum thread, so members can see standings, duel history and why each outcome was decided. No server, no build, no LLM.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md).
**Children**: [scripts](scripts/AGENTS.md) (the data pipeline that produces `data/views.json`).

## Interface
- **Offers**: the live site (`index.html` + `staleness.js` + `scripts/cadence/index.js` + `scripts/cadence/strip.js` + `faq.js` + `app.js` + `modals.js` + `style.css`), rendering the data contract below; a daily auto-refresh via [cron.yml](.github/workflows/cron.yml).
- **Needs**: [data/views.json](data/views.json) (stats + duels), [data/posts.json](data/posts.json) (source posts), [data/scrape-status.json](data/scrape-status.json) (last cron run + newest post, shown in the footer), [patterns.json](patterns.json) (detection-pattern text) — all produced/owned by `scripts/`; the forum thread reachable for scraping.
- **Measures** (not published, not on cron): [ground-truth/gt-diff.json](ground-truth/gt-diff.json) — how the shipped detector scores against the hand-curated [ground-truth/ground-truth.json](ground-truth/ground-truth.json), one classified record per disagreement — plus [ground-truth/detector.json](ground-truth/detector.json) (detector output in GT shape). Regenerate with `node scripts/gt-harness.js`; the numbers are reviewed by a human, and `test/gt-corpus.test.js` pins them. See [scripts](scripts/AGENTS.md) for the harness conventions. `ground-truth/build.py` additionally embeds both files into the self-contained [ground-truth/viewer.html](ground-truth/viewer.html) as an opt-in detector overlay (off by default; degrade to a disabled "no data" button when either file is absent) — so rebuilding the viewer depends on them. See [ground-truth/DESIGN.md](ground-truth/DESIGN.md) and `test/gt-viewer.test.js`.

### The data contract (shared with scripts/, single source of truth)
- `data/views.json`: `{ meta, users[], duels[], activeDuels[] }`. Each duel carries lifecycle events (`startEvent`/`restartEvents`/`endEvent`) with `{ kind, patternId, reason, trace[], post }`, a `cadence` (per-author `years`/`months`/`weeks`/`recentDays` counts) and a duel-anchored `cadence.window = { startIso, endIso, live }`. Each user carries `postCadence` (today-anchored). Bump `meta.schemaVersion` when the shape changes.
- `patterns.json`: `{ version, patterns:[{ id, group, name, shortDesc, longDesc }] }`, immutable `P#` ids. Pipeline imports it (`require('../patterns.json')`); the frontend fetches `/patterns.json` for the modal chips + FAQ reference.

## Map
```mermaid
flowchart TD
  T[Forum thread HTML] -->|scrape.js incremental| P[posts.json]
  P --> D[duels.js state machine]
  DET[detection/ classify*] -->|verdicts| D
  DR[duel-rule/ RULES + verbs] --> D
  CAD[scripts/cadence/ geometry + counting] --> D
  R[patterns.json] -->|ids + text| D
  D --> V[views.json]
  V -->|app.js createTable / renderCadenceStrip| UI[Tables + cadence strips]
  V --> M[modals.js duel/user modals + pattern popovers]
  R --> F[faq.js detection patterns]
  W[cron.yml daily 06:00 UTC] -->|scrape + pipeline, commit to main| V
  V -.-> G[GitHub Pages serves main]
```
Pipeline (`scripts/`) regenerates `data/` on a daily cron that commits only data to `main`; the frontend reads that data and never mutates it. The shared cadence code — calendar geometry (`decompose`/`todayRanges`), server bucketing, and the browser strip renderer — lives once under `scripts/cadence/`, dual-loaded: the browser reads the `window.CadenceCore` geometry global (and loads `strip.js` as a `<script>`), and `scripts/duels.js` `require`s it — no bundler, one source. `duels.js` keeps only the state machine: verdicts from `scripts/detection/`, rule numbers + lifecycle verbs from `scripts/duel-rule/`, shared post-text helpers from `scripts/util.js`.
