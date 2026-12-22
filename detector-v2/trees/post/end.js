'use strict';

/* ============================================================================
 * detector-v2 :: trees/post/end.js
 * ----------------------------------------------------------------------------
 * END signal — first-match over the three ways a duel closes from post text:
 * a DRAW, a WIN BY DEFAULT, or a CONCESSION. Participant gating (the author must
 * actually be IN a duel, and any named opponent must be its counterpart) is a
 * STATEFUL concern — the lifecycle tree attaches and verifies the duel, so this
 * tree only recognises the *shape* of the closing utterance. Each branch carries
 * an `endType` the lifecycle routes on. Negation guards stop "not going to let
 * you win" / "believe I win" from reading as a concession.
 * ========================================================================== */

const N = require('../../core/nodes');

const DRAW = ['call it a draw', 'rule it a draw', 'rule it a no contest', "it's a draw", 'it is a draw', 'no contest', 'we both relapsed', 'both relapsed', 'we both lost', 'call it a no contest'];
const DEFAULT_WIN = ['win the duel by default', 'won by default', 'by default', 'do i win'];
const CONCEDE = ['you win', 'you won', 'you are the winner', "you've won", 'i lose', 'i lost', 'i forfeit', 'i concede', 'i admit my defeat', 'victory is yours', 'i give you the win', 'i give you the victory', 'this round goes to you', 'this duel goes to you', "i'm out of the duel", 'i lose the duel', 'wins. i admit', ' wins'];
const CONCEDE_GUARD = ['not going to let you win', "n't let you win", 'believe i win', 'think i win', 'hope i win', 'suppose to relapse', 'if i lose', 'unless i lose', 'dont you win', 'don\'t you win'];

const tree = N.root('end.root', 'END', 'firstMatch', [
  N.pred('end.veto-rulespost', 'not the rules post #1', 'rulesPostVeto'),

  N.all('end.s7-draw', 'S7 · Draw / no contest', [
    N.pred('end.s7.phrase', 'draw wording', 'containsAny', { phrases: DRAW }, { endType: 'draw' }),
    N.pred('end.s7.not-concede', 'not actually a concession', 'notContainsAny', { phrases: ['i forfeit', 'i concede', 'i admit my defeat'] }),
  ], { endType: 'draw', patternId: 'P7', ruleId: 'S7', reason: 'draw / no contest declared' }),

  N.all('end.s8-default', 'S8 · Win by default', [
    N.pred('end.s8.phrase', 'default-win wording', 'containsAny', { phrases: DEFAULT_WIN }),
    N.pred('end.s8.not-draw', 'not a draw line', 'notContainsAny', { phrases: ['no contest', 'a draw'] }),
  ], { endType: 'default-win', patternId: 'P8', ruleId: 'S8', reason: 'win by default declared' }),

  N.all('end.s6-concede', 'S6 · Concession', [
    N.pred('end.s6.phrase', 'concede wording', 'containsAny', { phrases: CONCEDE }),
    N.pred('end.s6.guard', 'negation guard clears', 'notContainsAny', { phrases: CONCEDE_GUARD }),
  ], { endType: 'concede', patternId: 'P6', ruleId: 'S6', reason: 'concession declared' }),
]);

module.exports = { tree, meta: { name: 'end', group: 'post', label: 'END', eventKind: 'end' } };
