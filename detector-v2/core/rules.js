'use strict';

/* ============================================================================
 * detector-v2 :: core/rules.js
 * ----------------------------------------------------------------------------
 * The single home for the numeric + named constants the v2 trees reference.
 * Trees NEVER hardcode a number: a thresholdRef node names a key here, and the
 * engine records the compared value in the trace. Independent of v1
 * scripts/duel-rule — v2 owns its own rule table so the two can diverge.
 * ========================================================================== */

const RULES = {
  organizer: 'ZenMode',

  // Duel lifecycle numbers.
  graceWindowDays: 3,   // a relapse inside this window is a grace restart, not a loss
  maxRestarts: 2,       // grace restarts allowed per duel before exhaustion
  silenceOneSidedDays: 7,  // one participant silent this long (other active) -> loss
  silenceBothDays: 14,     // both silent this long -> no contest

  // Text-shape thresholds the signal trees gate on.
  shortPostChars: 150,     // a "terse" post ceiling for contextual starts + check-ins
  contextLookback: 5,      // how many prior posts a contextual start may look back
  checkinLookback: 6,      // how many prior posts a mutual check-in accepts as reciprocation
  checkinRecipHours: 72,   // a mutual check-in reciprocation must be within this span
};

module.exports = { RULES };
