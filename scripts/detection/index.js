'use strict';

// Detection module interface: one classifier per post-detectable Duel event kind.
// Each returns a verdict record (or null when its event kind does not apply); the
// caller in scripts/duels.js projects null -> false for its isX predicates and reads
// the record's patternId / reason / trace / endType / matched. Restart / Cancel(no-
// contest) / Silence have no classifier — they are state-machine-produced, never
// detected from post text. It also re-exports the corroboration / re-engagement
// signals the state machine uses to gate quote-header pairings and the silence sweep.

const { classifyStart } = require('./classify-start.js');
const { classifyEnd } = require('./classify-end.js');
const { classifyCheckIn } = require('./classify-checkin.js');
const {
  classifyConfession, classifyStartEligibility,
  genuinelyMentions, hasCorroboratingEngagement, hasReengagement, directedInvitationToAuthor,
} = require('./classify-signal.js');
const { classifyGraceExpiry, classifySilenceAccusation } = require('./classify-endextra.js');

module.exports = {
  classifyStart,
  classifyEnd,
  classifyCheckIn,
  classifyConfession,
  classifyStartEligibility,
  genuinelyMentions,
  hasCorroboratingEngagement,
  hasReengagement,
  directedInvitationToAuthor,
  classifyGraceExpiry,
  classifySilenceAccusation,
};
