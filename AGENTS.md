# Duels Board

**Purpose**: a static GitHub-Pages site that tracks accountability "duels" scraped from a forum thread, so members can see standings, duel history and why each outcome was decided. No server, no build, no LLM.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md).
**Children**: [scripts](scripts/AGENTS.md) (the data pipeline that produces `data/views.json`).

## Interface
- **Offers**: the live site (`index.html` + `app.js` + `modals.js` + `faq.js` + `style.css`), rendering the data contract below; a daily auto-refresh via [cron.yml](.github/workflows/cron.yml).
- **Needs**: [data/views.json](data/views.json) (stats + duels), [data/posts.json](data/posts.json) (source posts), [rules.json](rules.json) (rule text) — all produced/owned by `scripts/`; the forum thread reachable for scraping.

### The data contract (shared with scripts/, single source of truth)
- `data/views.json`: `{ meta, users[], duels[], activeDuels[] }`. Each duel carries lifecycle events (`startEvent`/`restartEvents`/`endEvent`) with `{ kind, ruleId, reason, trace[], post }`, a `sparkline` (per-author `years`/`months`/`weeks`/`recentDays` counts) and a duel-anchored `sparkline.window = { startIso, endIso, live }`. Each user carries `activity` (today-anchored). Bump `meta.schemaVersion` when the shape changes.
- `rules.json`: `{ version, rules:[{ id, group, name, shortDesc, longDesc }] }`, immutable `R#` ids. Pipeline imports it (`require('../rules.json')`); the frontend fetches `/rules.json` for the modal chips + FAQ reference.

## Map
```mermaid
flowchart TD
  T[Forum thread HTML] -->|scrape.js incremental| P[posts.json]
  P -->|duels.js detect + attribute| V[views.json]
  R[rules.json] -->|ids + text| D[duels.js]
  D --> V
  V -->|app.js createTable / renderTempoStrip| UI[Tables + tempo strips]
  V --> M[modals.js duel/user modals + rule popovers]
  R --> F[faq.js rules reference]
  W[cron.yml daily 06:00 UTC] -->|scrape + pipeline, commit to main| V
  V -.-> G[GitHub Pages serves main]
```
Pipeline (`scripts/`) regenerates `data/` on a daily cron that commits only data to `main`; the frontend reads that data and never mutates it. The shared calendar math (`decompose`) lives once in `tempo-core.js`, loaded by both `app.js` (a browser `<script>`) and `scripts/duels.js` (`require`) — no bundler, one source.
