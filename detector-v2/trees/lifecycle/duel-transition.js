'use strict';

/* ============================================================================
 * detector-v2 :: trees/lifecycle/duel-transition.js
 * ----------------------------------------------------------------------------
 * The STATEFUL decision tree: given ONE projected signal event and the current
 * duel state, it decides the transition. The tree DECIDES (publishes an `action`
 * + the target duel on ctx.facts); only the runner MUTATES the state, so a trace
 * can be replayed to the same outcome without a mutable tree.
 *
 * Root is first-match, so the dispatch order is the precedence:
 *   start  → create (both free) | supersede (strong, one busy) | reject-weak | reject
 *   checkin→ update the author's duel's last check-in
 *   end    → close the author's duel with the signalled end subtype
 *   confession → grace-restart | grace-exhaustion | grace-expiry-loss
 *
 * A start is WEAK (a mutual opening check-in) and may NEVER supersede: it is only
 * honoured when BOTH fighters are free, else it is dropped (reject-weak). A strong
 * start that finds one fighter in a DIFFERENT active duel supersedes that duel to
 * a no-contest (P13 behaviour) and creates the new one.
 *
 * Grace uses thresholdRef nodes so the trace records the actual days-since-start
 * and restart count against RULES.graceWindowDays / RULES.maxRestarts.
 * ========================================================================== */

const N = require('../../core/nodes');

// --- start dispatch --------------------------------------------------------
const startGroup = N.branch('lc.start', 'START transition', [
  N.all('lc.start.create', 'create — both fighters free', [
    N.pred('lc.start.create.kind', 'is a start event', 'eventKindIs', { kind: 'start' }),
    N.pred('lc.start.create.free', 'both fighters free', 'bothParticipantsFree'),
  ], { action: 'create', ruleId: 'L-create', reason: 'a fresh pairing forms a duel' }),

  N.all('lc.start.supersede', 'supersede — strong start, one fighter busy elsewhere', [
    N.pred('lc.start.sup.kind', 'is a start event', 'eventKindIs', { kind: 'start' }),
    N.pred('lc.start.sup.strong', 'a strong start', 'startIsStrong'),
    N.ctx('lc.start.sup.candidate', 'find the duel to supersede', 'supersedeCandidate'),
  ], { action: 'supersede', patternId: 'P13', ruleId: 'L-supersede', reason: 'a strong start supersedes a prior duel to a no-contest' }),

  N.all('lc.start.reject-weak', 'reject-weak — weak start while a fighter is busy', [
    N.pred('lc.start.rw.kind', 'is a start event', 'eventKindIs', { kind: 'start' }),
    N.pred('lc.start.rw.weak', 'a weak-only start', 'startIsWeak'),
    N.pred('lc.start.rw.busy', 'one side already holds an active duel', 'rejectWeakWhenBusy'),
  ], { action: 'reject-weak', ruleId: 'L-reject-weak', reason: 'a weak start may not displace an active duel' }),

  N.all('lc.start.reject', 'reject — no valid transition for this start', [
    N.pred('lc.start.rej.kind', 'is a start event', 'eventKindIs', { kind: 'start' }),
  ], { action: 'reject', ruleId: 'L-reject', reason: 'start does not change the board (already paired, or nothing to supersede)' }),
]);

// --- checkin dispatch ------------------------------------------------------
const checkinGroup = N.all('lc.checkin', 'CHECK-IN transition', [
  N.pred('lc.checkin.kind', 'is a check-in event', 'eventKindIs', { kind: 'checkin' }),
  N.ctx('lc.checkin.duel', 'attach the author\'s active duel', 'attachAuthorDuel'),
], { action: 'checkin-update', ruleId: 'L-checkin', reason: 'update the duel\'s last check-in for this fighter' });

// --- end dispatch ----------------------------------------------------------
const endGroup = N.all('lc.end', 'END transition', [
  N.pred('lc.end.kind', 'is an end event', 'eventKindIs', { kind: 'end' }),
  N.ctx('lc.end.duel', 'attach the author\'s active duel', 'attachAuthorDuel'),
  // A named opponent must be the attached duel's OTHER fighter. When the end event
  // names NO opponent (a bare "I concede"), attach already chose the author's own
  // duel, so the counterpart check is vacuous and the `not` branch carries it. This
  // blocks a mis-attributed "@stranger you win" from closing the wrong duel.
  N.any('lc.end.counterpart', 'a named opponent must be the counterpart', [
    N.all('lc.end.counterpart.check', 'opponent named and matches the duel', [
      N.pred('lc.end.names-opp', 'event names an opponent', 'namesOpponent'),
      N.pred('lc.end.counter', 'named opponent is the duel counterpart', 'opponentIsCounterpart'),
    ]),
    N.not('lc.end.counterpart.none', 'event names no opponent', N.pred('lc.end.names-opp2', 'event names an opponent', 'namesOpponent')),
  ]),
], { action: 'end', ruleId: 'L-end', reason: 'close the duel with the signalled outcome' });

// --- confession / grace dispatch --------------------------------------------
const graceRestart = N.all('lc.conf.grace', 'grace-restart — relapse inside the grace window, restarts left', [
  N.pred('lc.conf.grace.kind', 'is a confession event', 'eventKindIs', { kind: 'confession' }),
  N.ctx('lc.conf.grace.duel', 'attach the author\'s active duel', 'attachAuthorDuel'),
  N.thr('lc.conf.grace.within', 'within the grace window', 'graceWindowDays', '<=', 'daysSinceStart'),
  N.thr('lc.conf.grace.left', 'a restart is still owed', 'maxRestarts', '<', 'restartsUsed'),
], { action: 'grace-restart', patternId: 'P10', ruleId: 'L-grace', reason: 'grace restart: the day counter resets, the duel continues' });

const graceExhaustion = N.all('lc.conf.exhaust', 'grace-exhaustion — relapse inside the window, no restarts left', [
  N.pred('lc.conf.ex.kind', 'is a confession event', 'eventKindIs', { kind: 'confession' }),
  N.ctx('lc.conf.ex.duel', 'attach the author\'s active duel', 'attachAuthorDuel'),
  N.thr('lc.conf.ex.within', 'within the grace window', 'graceWindowDays', '<=', 'daysSinceStart'),
  N.thr('lc.conf.ex.none', 'all restarts used', 'maxRestarts', '<=', 'restartsUsed'),
], { action: 'grace-exhaustion', endType: 'restart-exhaustion', patternId: 'P12', ruleId: 'L-exhaustion', reason: 'restart exhaustion: the confessor loses' });

const graceExpiry = N.all('lc.conf.expiry', 'grace-expiry-loss — relapse declared after the grace window', [
  N.pred('lc.conf.exp.kind', 'is a confession event', 'eventKindIs', { kind: 'confession' }),
  N.ctx('lc.conf.exp.duel', 'attach the author\'s active duel', 'attachAuthorDuel'),
  N.thr('lc.conf.exp.past', 'past the grace window', 'graceWindowDays', '>', 'daysSinceStart'),
], { action: 'grace-expiry-loss', endType: 'grace-expiry', patternId: 'P17', ruleId: 'L-expiry', reason: 'grace window closed: the declaring fighter concedes' });

const confessionGroup = N.branch('lc.confession', 'CONFESSION transition', [graceRestart, graceExhaustion, graceExpiry]);

const tree = N.root('lc.root', 'DUEL LIFECYCLE', 'firstMatch', [
  startGroup, checkinGroup, endGroup, confessionGroup,
]);

module.exports = { tree, meta: { name: 'duel-transition', group: 'lifecycle', label: 'DUEL LIFECYCLE' } };
