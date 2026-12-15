# Duel rule

**Purpose**: Decide each Participant's Duel outcome consistently from the single shared Duel rule, so standings and history are correct and reproducible.
**Before using/editing**: read [.agents/MEMORY.md](.agents/MEMORY.md).
**Parent**: [scripts](../AGENTS.md)

## Interface
- **Offers**: the shared **Duel rule** constants (`RULES`), the lifecycle transitions `endDuel`, `supersedeDuel`, `graceRestart`, `thirdConfessionLoss`, `recordCheckIn` (each mutates a **Duel** in place and returns a registry effect — who leaves the active set; the caller applies it), and `restartReason(post, days, n)`, the pure P10-restart Reason builder (owned here; its text embeds the rule numbers).
- **Needs**: a Duel in the shape `computeDuels` maintains — `status`, `outcome`, `winner`, dates, `startEvent` / `restartEvents` / `endEvent` — plus the event timestamp the transition keys on.

## Map
Leaf module. `index.js` re-exports `rules.js` (the shared `RULES`) and `transitions.js` (the verbs).
