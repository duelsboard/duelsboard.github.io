'use strict';

// The single shared Duel rule — every Duel-rule number the board plays by, in one
// place. The state machine (scripts/duels.js) reads the thresholds it decides on from
// here; the transitions (transitions.js) read them when they stamp a Duel event; and
// computeDuelStats reads the points from here. Change a rule value in exactly one spot.
//
// These are the EXACT numbers the end / restart / silence / scoring branches used before
// this module existed, moved verbatim. Change no value: the refactor that introduced this
// file is byte-exact.
const RULES = {
  graceWindowDays: 3,       // a confession counts as a grace restart within this many days of (re)start
  maxRestarts: 2,           // grace restarts allowed before the next in-window confession loses
  silenceOneSidedDays: 7,   // one Participant silent this long while the other is active -> win by silence
  silenceBothDays: 14,      // both Participants silent this long -> no contest for both
  weekDays: 7,              // days that make one week of accrued duration
  points: {
    win: 3,                 // a won Duel is worth this to the winner
    draw: 1,                // a drawn Duel is worth this to each Participant
    loss: -1,               // a lost Duel (or both-loss) is worth this to the loser
  },
};

module.exports = { RULES };
