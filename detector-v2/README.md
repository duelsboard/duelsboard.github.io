# detector-v2 — decision-forest slice (standalone, read-only over the corpus)

A ground-up rewrite of the post→duel detector built on a **decision forest of
executable, pure-data trees** with full-path traces and a self-contained offline
visualisation. It is a vertical slice: clean, deterministic, and independent of
`scripts/`. It reads `data/` and `ground-truth/` but writes nothing outside
`detector-v2/out/`.

> This is **additive**. No file under `scripts/`, `data/`, `patterns.json`,
> `index.html`, `style.css`, or any other existing path is edited. Existing
> detectors may be read as reference only.

## Run

```bash
# 1. detect + write the three deterministic artifacts under detector-v2/out/
node detector-v2/runner/run-corpus.js            # default window = ground-truth.json meta.pages (4 pages)
node detector-v2/runner/run-corpus.js --pages 3  # or an explicit page window
node detector-v2/runner/run-corpus.js --stdout   # print instead of writing files

# 2. build the offline visualisation (reads out/*.json, writes self-contained index.html)
node detector-v2/visualization/build.js

# 3. tests (auto-discovered by the repo runner)
node run-tests.js
```

**Artifact to review:** `detector-v2/visualization/index.html` — open it directly
(`file://`), no server, no network, no CDN. `detector-v2/out/` is committed so the
page is reviewable without a rebuild.

## Architecture

```
core/
  engine.js              deterministic tree evaluator: node kinds, modes, ABORT veto,
                         full trace, threshold recording, shape export. NO eval/new Function.
  nodes.js               tiny builders that emit the pure-DATA node objects.
  registry.js            the ONE { name -> fn } map; trees reference predicates by NAME.
  predicates-post.js     named predicates for the per-post signal trees.
  predicates-lifecycle.js named predicates for the stateful lifecycle + silence.
  rules.js               v2 threshold table (grace, restarts, silence, text shape) — independent of v1.
  util.js                self-contained post-text + identity helpers (no scripts/ import).
trees/
  post/{start,end,checkin,confession,proposal,silence}.js   the signal trees.
  lifecycle/duel-transition.js                             the stateful lifecycle tree.
  index.js                                                  assembles the forest + builds the ruleset.
runner/run-corpus.js     window model, forest run, lifecycle mutation, silence sweep, writes out/.
visualization/build.js   inlines out/*.json + CSS/JS into one offline index.html.
out/                     ruleset.json · traces.json · events.json (deterministic).
```

### Engine model
- **Node kinds:** `root, branch, all, any, not, predicate, context, thresholdRef, leaf`.
  Predicates are named functions in the registry; a node only carries the predicate's
  string name, so a whole tree is JSON and there is no `eval`.
- **Modes:** `firstMatch` (first passing branch wins; later siblings are recorded
  `skipped` = "not evaluated") and `collect` (gather every match).
- **ABORT / veto:** a predicate can return `abort(reason)` to declare "this post is
  definitively NOT this event kind" — it short-circuits the tree and is recorded as
  `aborted`, never swallowed.
- **Traces:** every node is recorded with `evaluated / pass / fail / not-evaluated /
  aborted`, plus reasons, evidence, and the numeric `threshold` values a
  `thresholdRef` compared. Trace node ids match the rule-tree node ids, so the
  visualiser overlays a post's trace onto the rule tree.

### Signal trees (per post)
`start` (S1 commission → S2 accept → S3 contextual "I'm in" → S4 directed challenge →
S5 weak mutual-opening check-in, first-match so the strongest evidence wins and the
weak opener sits last), `end` (S7 draw / S8 default-win / S6 concede, with negation
guards), `checkin` (S16), `confession` (S10 signal only — grace is decided by the
lifecycle), `proposal` (S15 open offer: recognised, creates no duel), and `silence`
(S9 one-sided / S11 mutual, evaluated in a **duel** context at the window edge).
Pattern ids (P1…) are carried purely as a cross-reference/search key against
`patterns.json`; the v2 logic is its own.

### Lifecycle tree (stateful, `duel-transition`)
Dispatched first-match on the projected signal kind: `create` (both fighters free),
`supersede` (a strong start finds a fighter in a different active duel → no-contest it),
`reject-weak` (a weak start may never displace an active duel), plus `checkin-update`,
`end`, and the grace ladder `grace-restart` / `grace-exhaustion` / `grace-expiry-loss`
(thresholdRef nodes record the days-since-start / restart count compared). The **tree
only decides**; `runner/applyAction` is the single mutator, which is what keeps a
trace replayable.

### Determinism
No clock is read, output is written with a fixed key order, and identities resolve
only through `data/identities.json`. Re-running reproduces `out/*.json` byte-for-byte
(asserted by `test/detector-v2.test.js`).

## Visualisation views (five tabs, one shared search)
- **Trees** — SVG node boxes + edges, expand/collapse, click → detail panel
  (id, kind, predicate + args, rule id, pattern id, action, reason). Every rule tree,
  the silence sweep, and the lifecycle tree are all browsable here.
- **Rules** — a flat table of every rule (rule id · tree · pattern · predicate chain
  · action/leaf · thresholds · description). Clicking a row selects that node in its
  tree, and jumps to a trace that actually reached it when one exists.
- **Traces** — overlay a recorded trace onto its tree, in three modes: **Post** (a
  per-post signal tree), **Lifecycle** (a stateful transition trace for a post+kind),
  or **Silence** (a duel's edge sweep). Signal and transition rows on the Lifecycle tab
  link straight to their trace.
- **Lifecycle & events** — duel cards with their ordered transitions (each row links
  to its trace) plus a signal table.
- **Ground truth** — the curated `ground-truth/ground-truth.json` pairings (D01-D07)
  mapped to the detector's duels (V01-V07) by normalised participant pairs, with
  **match / missing / phantom** verdicts. The lane reads the file but embeds only the
  duel pairings + page meta (no forum URL, no post excerpts), so the page stays offline.
- **Search** — one box filters the trees, the rules table, the events, and the ground
  truth by rule id (`S3`, `L-grace`, `S-noorg`), pattern id (`P9`), node id, predicate,
  or a pairing (`D01`, `V06`).

## Limitations / honest divergences
The v2 rules are a fresh, deliberately simple take, not a port of v1 — the slice's
goal is the architecture + a reviewable visualisation. On the 4-page GT window it
forms **7 duels** that line up with 6 of GT's curated pairings (D01, D02, D04, D05,
D06, D07); it is knowingly not GT-exact:

- **D03 (Goodstreak vs the organizer)** is *not* formed: v2 has a rule that a member
  may not pair against the organizer, so the organizer-as-fighter case is dropped. The
  rule is now a named, browsable tree node — `notOrganizerOpponent` (`S-noorg`) on every
  member start branch — so it shows in the tree, the rules table, and the GT lane's
  MISSING note instead of hiding in a predicate reason. The GT lane reports it as
  `D03 → MISSING (organizer-as-fighter)`.
- It forms one **phantom** duel (a contextual "I'm up for it" that resolves to a
  nearby opponent) and closes it as a draw. Phantoms are expected from a from-scratch
  heuristic and are visible in the artefact rather than hidden.
- Silence thresholds fire only where a fighter is silent past the window edge inside
  the analyzed pages; several duels are legitimately left open (matching GT).
- Opponent resolution is heuristic (genuine @mentions, a `vs`-line, or nearby duel
  language); it is intentionally simple and the trace shows which resolver won.

The visualisation always renders regardless of these rule gaps — every tree, every
post trace, every lifecycle transition trace, every silence sweep, and the curated-vs-
detector ground-truth diff are all browsable, offline and deterministically.
