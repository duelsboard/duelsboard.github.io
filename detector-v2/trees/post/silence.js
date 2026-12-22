'use strict';

/* ============================================================================
 * detector-v2 :: trees/post/silence.js
 * ----------------------------------------------------------------------------
 * SILENCE signal — evaluated in a DUEL context at the analyzed window edge (not
 * per post): it asks, for an open duel, whether a participant has gone silent
 * past a RULES threshold. Two outcomes, tried strongest-no-contest last:
 *   S11 · mutual silence  -> both silent past silenceBothDays  -> no contest
 *   S9  · one-sided       -> exactly one silent past silenceOneSidedDays -> loss
 * The numeric comparisons are thresholdRef nodes so the trace records the exact
 * day counts and thresholds compared, and the winning/losing side is published to
 * ctx.facts by the silenceWinner predicate.
 * ========================================================================== */

const N = require('../../core/nodes');

// Build a thresholdRef that names the concrete RULES key.
const dgt = (id, side, ref) => N.thr(id, `days since ${side === 'a' ? 'first' : 'second'} fighter silent > ${ref}`, ref, '>', 'silenceDays', { side });
const dlte = (id, side, ref) => N.thr(id, `days since ${side === 'a' ? 'first' : 'second'} fighter still active (<= ${ref})`, ref, '<=', 'silenceDays', { side });

const tree = N.root('silence.root', 'SILENCE (duel context)', 'firstMatch', [
  // Guard (B1): a precondition, NOT a match candidate. It gates every outcome below,
  // so a duel that is not active at the edge can never be silence-closed. As a plain
  // `pred` child it used to BE the firstMatch root's match, which marked the root
  // `pass`/matched and recorded the S11/S9 outcome nodes as `skipped` — so silence
  // never fired. The dedicated `guard` kind makes the guard satisfy nothing.
  N.guard('silence.guard', 'duel is active at the edge',
    N.pred('silence.active', 'activeDuel', 'activeDuel')),

  // S11 · mutual silence (checked first: both silent is the stronger no-contest).
  N.all('silence.s11', 'S11 · Mutual silence no-contest', [
    dgt('silence.s11.a-silent', 'a', 'silenceBothDays'),
    dgt('silence.s11.b-silent', 'b', 'silenceBothDays'),
  ], { endType: 'mutual-silence', patternId: 'P11', ruleId: 'S11', reason: 'both fighters silent past the no-contest window' }),

  // S9 · one-sided silence (either direction).
  N.any('silence.s9', 'S9 · One-sided silence loss', [
    N.all('silence.s9.a-silent', 'first fighter silent, second active', [
      dgt('silence.s9.a-gt', 'a', 'silenceOneSidedDays'),
      dlte('silence.s9.a-active', 'b', 'silenceOneSidedDays'),
      N.ctx('silence.s9.a-winner', 'second fighter wins', 'silenceWinner', { silentSide: 'a' }),
    ]),
    N.all('silence.s9.b-silent', 'second fighter silent, first active', [
      dgt('silence.s9.b-gt', 'b', 'silenceOneSidedDays'),
      dlte('silence.s9.b-active', 'a', 'silenceOneSidedDays'),
      N.ctx('silence.s9.b-winner', 'first fighter wins', 'silenceWinner', { silentSide: 'b' }),
    ]),
  ], { endType: 'one-sided-silence', patternId: 'P9', ruleId: 'S9', reason: 'one fighter went silent; the other wins by silence' }),
]);

module.exports = { tree, meta: { name: 'silence', group: 'post', label: 'SILENCE', eventKind: 'silence', context: 'duel' } };
