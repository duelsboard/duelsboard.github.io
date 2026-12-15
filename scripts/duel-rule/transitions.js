'use strict';

// The five named Duel-rule transitions. Each MUTATES the Duel it is handed (status,
// outcome, winner, dates, and its endEvent / restartEvents record) and RETURNS a small
// registry effect saying who leaves the active set — the caller (the duel state machine
// in scripts/duels.js) applies that effect to userActiveDuel / activeDuels. The verbs
// stay free of that ambient state so a lone Duel can be tested in isolation.
//
// The verbs do NOT re-derive detection: the caller classifies the post and passes in the
// pattern id / reason / trace / post ref / timestamp it decided on (or, for the two
// confession transitions, the confession keyword the caller extracted from the post text).
//
// Byte-exact note: the event objects and every Reason / Trace string here are reproduced
// character-for-character from the branches that used to live inline in duels.js. The two
// known micro-drifts are preserved deliberately:
//   * the third-confession trace carries the caller-supplied `endDetail`, whose value
//     differs between the end-detection path and the non-end path;
//   * the winner fallback `|| participants[0]` is applied by the CALLER (endDuel receives
//     an already-resolved winner), so it stays present where it is and absent where it is.

const { RULES } = require('./rules.js');

// Reason line for a grace-period restart event. `days` = days since (re)start,
// `n` = which restart this is (1 or 2). The grace window and restart limit come from RULES.
function restartReason(post, days, n) {
  const d = Math.max(0, Math.floor(days));
  return '@' + post.author + ' confessed within grace period (day ' + d +
    ' \u2264 ' + RULES.graceWindowDays + '). Restart ' + n + ' of ' + RULES.maxRestarts + '.';
}

// End a duel: the shared end transition behind concession / draw / default-win / the
// silence endings. The caller supplies the outcome, an already-resolved winner, the
// Reason / Trace, the pattern id, the end post ref and the end dates. `detectionMethod`
// is set only when passed (the one-sided-silence path), matching the branches this replaced.
function endDuel(duel, { outcome, winner, reason, trace, patternId, postRef, endDate, endEpoch, detectionMethod }) {
  duel.status = 'ended';
  duel.outcome = outcome;
  duel.winner = winner;
  duel.endDate = endDate;
  duel.endEpoch = endEpoch;
  if (detectionMethod !== undefined) duel.detectionMethod = detectionMethod;
  duel.endPost = postRef;
  duel.endEvent = { kind: 'end', patternId, reason, trace: trace || [], post: postRef };
  return { removeParticipants: duel.participants.slice(), removeDuel: true };
}

// A new duel supersedes a participant's still-active one: it ends with no contest, and
// only the superseded participant leaves the active set (the opponent keeps their slot
// until they too start a new duel). No endEpoch is set — matching the branch this replaced.
function supersedeDuel(duel, { supersededParticipant, newP1, newP2, triggerPostNumber, triggerPostAuthor, postRef, endDate }) {
  duel.status = 'ended';
  duel.outcome = 'no-contest';
  duel.endDate = endDate;
  duel.winner = null;
  duel.endPost = postRef;
  duel.endEvent = {
    kind: 'end',
    patternId: 'P13',
    reason: 'Superseded by a new duel for @' + supersededParticipant,
    trace: [
      { postNumber: triggerPostNumber, author: triggerPostAuthor, matched: 'new duel @' + newP1 + ' vs @' + newP2, detail: 'supersedes active duel for @' + supersededParticipant + ' (strong detection)' },
    ],
    post: postRef,
  };
  return { removeParticipants: [supersededParticipant], removeDuel: true };
}

// A confession inside the grace window restarts the duel: bump its restart counter, reset
// the (re)start clock and append the P10 restart event. Nobody leaves the active set.
function graceRestart(duel, post, { postRef, days, kw }) {
  duel.restarts++;
  duel.startEpoch = post.epoch;
  duel.startDate = post.timestamp;
  duel.restartEvents.push({
    kind: 'restart',
    patternId: 'P10',
    reason: restartReason(post, days, duel.restarts),
    trace: [
      { postNumber: post.number, author: post.author, matched: kw, detail: 'confession by participant' },
      { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : post.number, author: duel.participants[0], matched: '(start)', detail: 'day ' + Math.max(0, Math.floor(days)) + ' \u2264 ' + RULES.graceWindowDays + ', restart ' + duel.restarts + ' of ' + RULES.maxRestarts },
    ],
    post: postRef,
    restartNumber: duel.restarts,
  });
  return { removeParticipants: [], removeDuel: false };
}

// A third confession inside the grace window: the confessor loses, so the opponent wins.
// The winner carries no fallback (matching both confession branches); `endDetail` is the
// caller-supplied first-trace detail that differs between the end-detection and non-end paths.
function thirdConfessionLoss(duel, post, { postRef, daysSinceStart, kw, endDetail }) {
  const winner = duel.participants.find(p => p !== post.author);
  duel.status = 'ended';
  duel.outcome = 'win';
  duel.winner = winner;
  duel.endDate = post.timestamp;
  duel.endEpoch = post.epoch;
  duel.endPost = postRef;
  duel.endEvent = {
    kind: 'end',
    patternId: 'P12',
    reason: '@' + post.author + ' used all ' + RULES.maxRestarts + ' grace restarts',
    trace: [
      { postNumber: post.number, author: post.author, matched: kw, detail: endDetail },
      { postNumber: post.number, author: post.author, matched: 'restarts=' + RULES.maxRestarts, detail: 'day ' + Math.max(0, Math.floor(daysSinceStart)) + ' \u2264 ' + RULES.graceWindowDays + ' with both restarts used \u2192 confessor loses' },
    ],
    post: postRef,
  };
  return { removeParticipants: duel.participants.slice(), removeDuel: true };
}

// Record a Participant's check-in against the duel: bump the running counts and the
// last-check-in clock. Nobody leaves the active set.
function recordCheckIn(duel, post) {
  const author = post.author;
  duel.checkInCount++;
  duel.checkInsByUser[author] = (duel.checkInsByUser[author] || 0) + 1;
  if (duel.checkInDates[author]) duel.checkInDates[author].push(post.epoch);
  duel.lastCheckIn = post.timestamp;
  duel.lastCheckInEpoch = post.epoch;
  duel.lastCheckInBy = author;
  duel.lastCheckInByUser[author] = post.timestamp;
  duel.lastCheckInEpochByUser[author] = post.epoch;
  return { removeParticipants: [], removeDuel: false };
}

module.exports = {
  endDuel,
  supersedeDuel,
  graceRestart,
  thirdConfessionLoss,
  recordCheckIn,
  restartReason,
};
