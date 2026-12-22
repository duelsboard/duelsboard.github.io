# Duels Board memory

## Aims
- **Trustworthy view of the forum's duels**
  - Gives the dueling community's members a live read on standings, each duel's history, and the reason behind every outcome.

## Terms
- **Duel**:
  - A two-person accountability pairing detected from the forum thread, tracked to a **duel outcome**.
- **Duel outcome**:
  - How a duel ends, stored on the duel — win, draw, no-contest, or both-loss. A loss is a participant-level view in their record, not a value on the duel.
- **Duel event**:
  - A duel's start, restart or end, stored with its **pattern**, **reason** and **trace**.
- **Duel rule**:
  - One of the rules every duellist plays by, applied uniformly — weekly check-in, a 3-day grace (max 2 restarts), win +3 / draw +1 / loss −1.
- **Pattern**:
  - A thing the detector recognises in the thread — a challenge, concession, draw, silence — that stamps a **duel event**; the set is P1–P16.
- **Reason**:
  - The plain-language line shown for a **duel event**, e.g. "Challenge issued by @X".
- **Check-in**:
  - A **participant**'s **pattern**-recognised post asserting they've kept to their **duel**'s terms.
- **Trace**:
  - The deterministic, per-event record of which detection conditions matched.
- **Participant**:
  - A pseudonymous community member in the duels, identified by their forum username.
  - _Avoid_: user (the code/DB name).
- **Cadence**:
  - A duel's or a **participant**'s activity over time, qualified by what it counts — post cadence, check-in cadence. The dot-row UI element that visualises it is the **cadence strip**.

- **Identity alias**:
  - A raw forum spelling (a renamed or deleted account) that resolves to one member's **canonical** display name via `data/identities.json`.
  - _Avoid_: username (the raw forum string).

## Decisions
- **Accept missed duels over phantoms**
  - When a pairing is uncertain the detector creates no duel; false negatives are tolerated because a wrong result damages trust more than a gap.
- **No LLM in detection or attribution**
  - Outcomes, reasons and traces are deterministic scripts run by cron; chosen for reproducibility and auditability, accepting lower recall on messy text.
- **One shared ruleset, no per-duel terms**
  - Detection assumes the single ruleset duellists actually follow; individually negotiated terms are out of scope, trading fidelity for no per-duel state.

## Caveats
- **A Duel may open with a plain check-in, not a challenge**
  - Two members can begin a Duel by trading terse directed check-ins ("Checking in, @X" / reciprocated),
    with no challenge / accept / duel word. The detector recovers such a pairing with a WEAK-ONLY
    start (mutual opening check-in): it fires only on a fresh, both-free pair, never supersedes, and
    never re-mints a pair that has already dueled — so it adds recall without minting phantoms.
- **Scheduled Actions run only from the default branch**
  - The daily cron silently stops if the repo default branch ever moves off `main`; keep `main` default.
- **GitHub Pages caches deployed assets ~10 minutes**
  - Branch-deployed HTML/JS/CSS ship with `Cache-Control: max-age=600`, so a browser won't re-check them for ~10 min after loading — hard-refresh to see a fresh code deploy sooner.
- **`data/identities.json` is hand-authored, cron-protected input**
  - The detector canonicalizes every post author through it (`scripts/identities.js`), so a renamed/deleted account is one person, not noise. The daily cron (`scrape.js` + `pipeline.js`) writes only `posts.json`/`views.json`/scrape state and NEVER rewrites `identities.json` — a human curates it. Editing it shifts detector output, so re-run the pipeline and deliberately update `data/views.json` + the reviewed `test/fixtures/duel-baseline.json`.
