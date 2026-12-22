'use strict';

/* ============================================================================
 * detector-v2 :: core/predicates-lifecycle.js
 * ----------------------------------------------------------------------------
 * Named predicates for the STATEFUL layer: the lifecycle tree and the silence
 * sweep. Two context shapes:
 *
 *   LIFECYCLE ctx = { event, state, aliasToCanonical, organizer, facts }
 *       event  — a signal verdict projected to { kind, author, opponent,
 *                participants, endType, strong, weakOnly, postNumber, epoch }
 *       state  — { duels:[Duel], seq } with Duel = { id, participants:[a,b],
 *                status, startedEpoch, startedPost, restarts, lastCheckin:{},
 *                winner, endType, endPost }
 *
 *   SILENCE ctx = { duel, edgeEpoch, aliasToCanonical, facts }
 *
 * Predicates here only DECIDE (and stash the relevant duel on ctx.facts so the
 * runner knows which duel an action targets); the runner is the only thing that
 * MUTATES state, keeping the tree layer pure and its traces reproducible.
 * ========================================================================== */

const U = require('./util');

// ---- small read-only helpers over `state` ----------------------------------

function duelsOf(state, name) {
  return state.duels.filter(d => d.status === 'active' && d.participants.includes(name));
}
function duelHas(d, names) {
  const s = new Set(d.participants);
  return names.every(n => s.has(n));
}
function findActiveForAuthor(state, author, opponent) {
  const mine = duelsOf(state, author);
  if (!mine.length) return null;
  if (opponent) { const hit = mine.find(d => d.participants.includes(opponent)); if (hit) return hit; }
  return mine[0];
}
function findOtherActiveDuel(state, name, pair) {
  return duelsOf(state, name).find(d => !duelHas(d, pair)) || null;
}

// ---- dispatch -------------------------------------------------------------

function eventKindIs(ctx, args) {
  return ctx.event.kind === args.kind
    ? { pass: true, reason: `event kind is "${args.kind}"` }
    : { pass: false, reason: `event kind is "${ctx.event.kind}", not "${args.kind}"` };
}

// ---- start branch gating --------------------------------------------------

function startIsStrong(ctx) {
  return ctx.event.strong
    ? { pass: true, reason: 'a strong start may create or supersede a duel' }
    : { pass: false, reason: 'not a strong start' };
}

function startIsWeak(ctx) {
  return ctx.event.weakOnly
    ? { pass: true, reason: 'a weak (mutual check-in) start may only form on a fresh, both-free pair' }
    : { pass: false, reason: 'not a weak-only start' };
}

// Both fighters free (no active duel for either) → a start may CREATE.
function bothParticipantsFree(ctx) {
  const [a, b] = ctx.event.participants || [];
  const busyA = duelsOf(ctx.state, a);
  const busyB = duelsOf(ctx.state, b);
  if (busyA.length === 0 && busyB.length === 0) return { pass: true, reason: `${a} and ${b} both have no active duel` };
  return { pass: false, reason: `${busyA.length ? a + ' busy' : ''}${busyA.length && busyB.length ? '; ' : ''}${busyB.length ? b + ' busy' : ''}` };
}

// Exactly one fighter already holds a DIFFERENT active duel, and the start is
// strong → SUPERSEDE that duel (no-contest) and create the new one.
function supersedeCandidate(ctx) {
  const pair = ctx.event.participants || [];
  const [a, b] = pair;
  const duelA = findOtherActiveDuel(ctx.state, a, pair);
  const duelB = findOtherActiveDuel(ctx.state, b, pair);
  if (duelA || duelB) {
    ctx.facts.supersedeDuel = duelA || duelB;
    const owner = duelA ? a : b;
    return { pass: true, reason: `${owner} is still in duel ${ctx.facts.supersedeDuel.id}; a strong start supersedes it (no-contest)` };
  }
  return { pass: false, reason: 'no superseded active duel (either both free or already paired together)' };
}

// A start that is neither both-free nor a supersede — e.g. a WEAK start while one
// side is busy — must be REJECTED (a weak start never cancels an active duel).
function rejectWeakWhenBusy(ctx) {
  const pair = ctx.event.participants || [];
  const busy = pair.some(n => duelsOf(ctx.state, n).length > 0);
  return busy
    ? { pass: true, reason: 'weak start dropped: one side already holds an active duel (weak starts never supersede)' }
    : { pass: false, reason: 'not the busy+weak case' };
}

// ---- checkin / end / confession gating (needs a matching active duel) ------

// Attach the author's active duel (optionally narrowed by the resolved opponent).
function attachAuthorDuel(ctx) {
  const duel = findActiveForAuthor(ctx.state, ctx.event.author, ctx.event.opponent);
  if (!duel) return { pass: false, reason: `${ctx.event.author} has no active duel to act on` };
  ctx.facts.duel = duel;
  return { pass: true, reason: `matched active duel ${duel.id} (${duel.participants.join(' vs ')})`, evidence: duel.id };
}

// The same match, but the event names an explicit opponent that must be the
// OTHER participant (guards a cross-attributed "you win" aimed at a stranger).
function opponentIsCounterpart(ctx) {
  const duel = ctx.facts.duel;
  if (!duel) return { pass: false, reason: 'no duel attached' };
  if (!ctx.event.opponent) return { pass: false, reason: 'event names no opponent to verify' };
  const counterpart = duel.participants.find(p => p !== ctx.event.author);
  return counterpart === ctx.event.opponent
    ? { pass: true, reason: `opponent ${ctx.event.opponent} is ${duel.id}'s other fighter` }
    : { pass: false, reason: `opponent ${ctx.event.opponent} is not ${duel.id}'s counterpart (${counterpart})` };
}

// True when the event names an explicit opponent at all. Gates the counterpart
// check in the END transition: a bare "I concede" with no named opponent attaches
// the author's own duel, but a post that DOES name an opponent must have that
// opponent be the duel's OTHER fighter (see opponentIsCounterpart), so a
// mis-attributed "@stranger you win" cannot silently close the wrong duel.
function namesOpponent(ctx) {
  return ctx.event.opponent
    ? { pass: true, reason: `event names opponent ${ctx.event.opponent}` }
    : { pass: false, reason: 'event names no opponent' };
}

// ---- grace (confession) gating ---------------------------------------------

// daysSinceStart: the numeric fed to a thresholdRef (<= graceWindowDays).
function daysSinceStart(ctx) {
  const duel = ctx.facts.duel;
  if (!duel) return { value: NaN };
  return { value: U.daysBetween(duel.startedEpoch, ctx.event.epoch) };
}

// restartsUsed: fed to a thresholdRef (< maxRestarts → a grace restart is still owed).
function restartsUsed(ctx) {
  const duel = ctx.facts.duel;
  return { value: duel ? duel.restarts : 0 };
}

// ---- silence sweep (duel context) ------------------------------------------

function activeDuel(ctx) {
  return ctx.duel.status === 'active'
    ? { pass: true, reason: 'duel is active and open at the window edge' }
    : { pass: false, reason: 'duel is already closed' };
}

// days since a participant's last check-in, measured to the window edge. The
// baseline for "never checked in" is the duel start, so an unopened duel ages out
// exactly like v1's sweep anchored to the corpus edge.
function silenceDays(ctx, args) {
  const d = ctx.duel;
  const side = d.participants[args.side === 'b' ? 1 : 0];
  const last = d.lastCheckin[side] != null ? d.lastCheckin[side] : d.startedEpoch;
  ctx.facts.silentSide = side;
  return { value: U.daysBetween(last, ctx.edgeEpoch) };
}

// Which side is silent drives the reported winner for a one-sided silence loss.
function silenceWinner(ctx, args) {
  const d = ctx.duel;
  const silent = d.participants[args.silentSide === 'b' ? 1 : 0];
  const winner = d.participants.find(p => p !== silent);
  ctx.facts.winner = winner;
  ctx.facts.loser = silent;
  return { pass: true, reason: `${silent} is silent; ${winner} wins by one-sided silence` };
}

module.exports = {
  eventKindIs,
  startIsStrong, startIsWeak, bothParticipantsFree, supersedeCandidate, rejectWeakWhenBusy,
  attachAuthorDuel, opponentIsCounterpart, namesOpponent,
  daysSinceStart, restartsUsed,
  activeDuel, silenceDays, silenceWinner,
  // read-only helpers exported for the runner's bookkeeping (not tree predicates):
  _helpers: { duelsOf, findActiveForAuthor, findOtherActiveDuel, duelHas },
};
