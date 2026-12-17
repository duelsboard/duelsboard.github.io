# Detection — MEMORY

## Aims

Turn each forum post into one authoritative verdict for a Duel event — which Pattern, the
Reason, the Trace — so a verdict and its explanation never come from two copies of the same rule.

_Not for_: applying the Duel rule or any duel-state transition (owned by `duel-rule/`), resolving
Participant identity / attribution, or computing cadence.

## Terms

**End vs Confession** — An **End** settles a Duel's outcome now (concession / default-win / draw)
and ends it with a **Duel outcome**. A **Confession** is a Participant admitting a break inside the
grace window; it sets no outcome — the state machine turns it into a grace **Restart** (the Duel
stays active) up to the restart limit, and only the limit+1th becomes a loss. The same post text
can be an End or a Confession depending on Duel state (is there an active Duel, and is this within
grace?).

**Quote-header attribution needs corroboration** — A pairing lifted ONLY from the quoted-post
header (the replied-to author, never named in the poster's own text) may resolve to a Duel ONLY
when the same author later genuinely @mentions that opponent TOGETHER with a check-in phrase, on
a directed 1:1 invitation (not a room-wide "anyone?" broadcast, not a reply addressed to a third
party). No corroboration → no duel: quote-header attribution alone is never enough to pair.
