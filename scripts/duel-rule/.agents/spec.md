# Spec — Duel rule module (`duel-rule`)

Status: designed, not yet built. Seam plan below; see the `duel-rule` module `AGENTS.md` / `.agents/MEMORY.md` for the charter and Aim.

## Problem Statement

A forum member opens the board and reads three things about any duel: the **Duel outcome**, the history of how it got there, and the **Reason** behind the result. Today those come from deep inside one large duel engine where the same end/restart/supervene rules are written out by hand in about ten places, and the numbers behind the shared **Duel rule** (grace window, restart limit, silence thresholds, points) are re-typed in several spots. When two of those hand-copied paths drift apart, a member sees a wrong outcome, or a **Reason** that contradicts the outcome it explains. Missing duels are an accepted trade-off; an outcome and its stated reason disagreeing is not. From the member's side the need is simple: every outcome and the reason shown for it must be correct, and must read and behave identically on every daily refresh.

## Solution

One deep module — the **duel-rule** module — applies the single shared **Duel rule** exactly once and produces every lifecycle transition (**Duel event**: end by concession/draw/default-win/silence, supersede, grace restart, third-confession loss, check-in). The duel state machine classifies a post, routes to the matching transition, and lets the module update the **Duel** and emit its **Reason** and **Trace**. Because the rule and every transition now live in one place, an outcome and its **Reason** cannot disagree by construction, and the board reproduces identically run to run. There is no visible change to the site — the win is correctness and consistency that can no longer silently drift, plus a single edit point for any future rule change.

## User Stories

1. As a forum member, I want each duel's outcome to follow from one consistent set of rules, so that the standings I read are trustworthy.
2. As a forum member, I want the reason shown for an outcome to always agree with that outcome, so that I am never shown a result the explanation contradicts.
3. As a forum member, I want the board to look and read the same on every day it refreshes, so that nothing changes except new posts.
4. As a forum member, I want a grace-restart to count the same way as it did last week, so that my streak history stays stable.
5. As a forum member, I want a new duel to cancel my previous one the same way every time, so that I always know why an old duel shows as no-contest.
6. As a forum member, I want my points and weekly accrual computed from one published ruleset, so that the totals match the stated scoring.
7. As a site maintainer, I want to change a rule value (grace window, restart limit, silence threshold, points) in exactly one place, so that a rule tweak can't miss a copy and desync.
8. As a site maintainer, I want every "end a duel" transition to share one implementation, so that a fix to how a duel ends applies to all the ways a duel can end.
9. As a site maintainer, I want the scoring numbers owned by the same module that applies the rule, so that scoring and outcomes can't drift apart.
10. As a future developer, I want one module whose interface is a small set of named transitions, so that I can reason about outcomes without reading the whole engine.
11. As a future developer, I want the rule constants and the transitions that use them kept together, so that understanding one requires reading the other in the same place (locality).
12. As a reviewer, I want this change to be a pure refactor that produces byte-identical output, so that I can confirm no behavior changed by diffing the produced data.
13. As a reviewer, I want the known small inconsistencies in today's code left exactly as they are during this refactor, so that the "no behavior change" claim is provable and the actual fixes get their own reviewed change.
14. As the daily pipeline, I want to apply the rule through one interface, so that the published data is produced the same way every run.
15. As a maintainer, I want the deterministic, non-ML nature of detection preserved, so that results stay reproducible and auditable.
16. As a maintainer, I want the conservative "prefer a missed duel over a phantom one" behavior untouched, so that trust is not traded for recall.
17. As a maintainer, I want tests that exercise outcomes through the module's interface rather than its internals, so that they survive later refactors of the internals.
18. As a maintainer, I want per-transition tests that need no full post timeline, so that covering a rule change is cheap.
19. As a maintainer, I want a guard that the rule numbers never reappear hardcoded outside the owning module, so that single-sourcing cannot quietly regress.
20. As a maintainer, I want the new module documented with its own purpose and memory, so that future work finds the seam without reading the engine.
21. As a browser app, I want to be unaffected by this change, so that no front-end loading order or data contract shifts.
22. As the owner of the codebase conventions, I want this module to be the first of the node pipeline pieces given its own folder and docs, so that the pattern exists for the rest to follow — without anything else moving in this change.

## Implementation Decisions

- **New module `duel-rule`** under the node pipeline home (`scripts/`), which remains the node module root. Node-only: no `<script>`/browser surface, so no front-end or data-contract impact.
- **Module composition:** a rules file holding the shared **Duel rule** constants, a transitions file holding the verbs, and an entry that re-exports both. The split is an internal seam used by the module's own tests; the module's **interface** is the exported verbs plus the rule constants.
- **Interface = five named transition verbs** (end, supersede, grace restart, third-confession loss, check-in). A dispatcher with an event-kind enum was rejected: named verbs keep the interface a small readable vocabulary that maps to real branches.
- **State ownership (caller-owned):** each verb mutates the passed **Duel** in place (status, outcome, winner, dates, and the duel's event records) and **returns a registry effect** (who leaves the active set). The duel state machine applies the active-registry bookkeeping. This keeps the verbs free of ambient state and unit-testable against a lone duel. (Decision, not just mechanics: "verbs also edit the active registry" was rejected to keep them pure.)
- **`RULES` owns all shared Duel-rule numbers, including points** (+3 / +1 / −1 and the weekly accrual). The stats computation imports `RULES` rather than hardcoding them, so the single-shared-ruleset decision is codified in one object rather than restated in several files.
- **The state machine (`computeDuels`) becomes** classify → route to a transition → apply the returned effect, instead of inlining the end/restart logic. It is the module's main production caller.
- **Depth rationale:** the deletion test — removing the inline transition blocks would scatter ~10 copies back across the call sites; concentrating them into one module concentrates complexity rather than relocating it, which is the deepening signal. Two adapters justify the seam: the state machine (production) and the per-transition tests.
- **Pure refactor, byte-exact:** produced duels, their events, and their **Reason**/**Trace** must be identical to today. Output diffing is the acceptance gate.
- **Reason/Trace sourcing unchanged:** a start's Reason/Trace still originate from the classifier; an end's from the transition. The transition sets the event object; it does not re-derive detection.
- **Module documentation:** each node module gets its own folder with `AGENTS.md` + `.agents/MEMORY.md`; this module's Aim lives in its own memory. Shared domain terms stay at the pipeline parent and are not duplicated in the child. No new domain terms and no convention entries are added to MEMORY (kept lean).

## Testing Decisions

- **What a good test is:** it asserts the observable outcome crossing a seam — a duel's resulting state, outcome, and emitted event — never internal bookkeeping. Such a test survives an internal refactor because it describes behavior, not implementation.
- **External seam (primary, reused, not new):** the existing state-machine-level tests remain the main interface for outcome correctness, including the conservative missed-over-phantom recall. **Prior art:** the duel-state and restart test files, and the whole-corpus attribution re-run.
- **New seam (the duel-rule verbs):** per-transition unit tests over synthetic **Duel** objects, with no post timelines, exercising each transition's mutation-plus-effect directly. **Prior art:** the pure cadence unit tests.
- **Byte-exact gate:** run the pipeline and diff the produced view data — it must be identical except the last-updated stamp. This is the reviewable proof the refactor changed no behavior.
- **Source-guard test:** assert the rule numbers (grace, restart, silence, points) do not appear hardcoded outside the owning module. **Prior art:** the table-grid guard, which similarly enforces an invariant by inspecting source.
- **No tests are deleted here:** the shallow per-classifier unit tests are not consolidated in this change (that belongs to the detection-consolidation candidate). They are neither the seam this spec introduces nor waste yet.

## Out of Scope

- Merging the detection classifier twins and the reason-string relabel (a separate "one classifier per event kind" candidate).
- Unifying the today-anchored cadence geometry across node and browser (separate candidate).
- The browser-side deepening candidates (the duel card, the table engine, the modal content seam).
- **Fixing the known drifts** (the end-card trace-string divergence and the inconsistent winner fallback) — deferred to their own behavior-change deploy so this one stays byte-exact.
- Removing dead code (a leftover outcome read and its now-unused style).
- Relocating browser files or restructuring any sibling module — only this one module folder is created here.
- Any change to detection recall or start detection.

## Further Notes

- **Seam count is kept to the minimum:** one new seam (the duel-rule interface) plus the already-existing state-machine seam; the `RULES` import is a light edge, not a new seam.
- Reproducibility and auditability remain the north star — deterministic rules only, no ML, consistent with existing memory.
- The accept-missed-duels trade-off and the one-shared-ruleset decision are respected, not re-opened.
