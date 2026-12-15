# Cadence

**Purpose**: Compute the calendar bucket ranges that a cadence strip is counted and labelled against.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md).
**Dual-load**: this file is loaded as a browser `<script>` (sets `window.CadenceCore`) **and**
`require`'d by Node. `index.html` includes `scripts/cadence/index.js` **before** `app.js`;
`scripts/duels.js` requires `./cadence`. Keep the global name `CadenceCore` stable.

## Interface (`window.CadenceCore` / `module.exports`)
- `decompose(startSec, endSec)` → `{ yearRanges, monthRanges, weekRanges, dayRanges }` —
  contiguous `[start,end)` ms ranges per scale, oldest→newest, for a **duel-anchored** window.
- `todayRanges(nowSec)` → the same `{ yearRanges, monthRanges, weekRanges, dayRanges }` shape,
  **today-anchored** and capped: last **7** day-ranges, last **4** week-ranges, last **12**
  month-ranges, plus year-ranges for anything older.
- `midnight(sec)` — local-midnight epoch-ms for an epoch-seconds value.
- `DAY_SEC` — 86400.

## Who consumes what
- `scripts/duels.js` `bucketizeEpochs` bins post epochs into `todayRanges` ranges (server → the
  counts stored in `data/views.json`).
- `app.js` `cadenceZone` labels each bucket from the **same** `todayRanges` ranges (browser →
  tooltip dates); duel-window strips label from `decompose` ranges.

**Needs**: epoch-seconds values only. **Does not**: count events into buckets (that is
`bucketizeEpochs`), render the cadence strip (`app.js`), or select which scale to show.

## Map
```mermaid
flowchart LR
  tr[todayRanges] --> bin[bucketizeEpochs · server counts]
  tr --> lab[cadenceZone labels · browser]
  dec[decompose] --> lab
  bin --> V[views.json]
  lab --> UI[cadence strip]
```
