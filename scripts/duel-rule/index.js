'use strict';

// duel-rule module interface: the shared Duel rule constants and the five lifecycle
// transition verbs. restartReason is re-exported because it is the P10 restart event's
// Reason builder (owned here with the rule values its text embeds) and duels.js keeps
// exporting it on its stable surface.
const { RULES } = require('./rules.js');
const {
  endDuel,
  supersedeDuel,
  graceRestart,
  thirdConfessionLoss,
  recordCheckIn,
  restartReason,
} = require('./transitions.js');

module.exports = {
  RULES,
  endDuel,
  supersedeDuel,
  graceRestart,
  thirdConfessionLoss,
  recordCheckIn,
  restartReason,
};
