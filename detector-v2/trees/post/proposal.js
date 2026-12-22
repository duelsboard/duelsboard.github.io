'use strict';

/* ============================================================================
 * detector-v2 :: trees/post/proposal.js
 * ----------------------------------------------------------------------------
 * PROPOSAL signal — an open offer to duel with NO resolvable single opponent
 * (P15). It is recognised and shown, but by itself it never creates a duel: the
 * second participant is unresolvable. A duel only forms later when someone accepts
 * against a concrete opponent (the START tree). Kept deliberately narrow so a
 * "duel" word in passing prose does not register as a proposal.
 * ========================================================================== */

const N = require('../../core/nodes');

const OFFER = ['open for a duel', 'open for a challange', 'open for a challenge', 'available for a duel', 'available for a challenge', 'i seek a challenger', 'seeking a challenge', 'looking for a duel', 'would like to participate', 'i am open for', 'i\'m open for', 'up for a duel', 'anyone want to duel'];

const tree = N.root('proposal.root', 'PROPOSAL', 'firstMatch', [
  N.pred('proposal.veto-rulespost', 'not the rules post #1', 'rulesPostVeto'),

  N.all('proposal.s15', 'S15 · Open offer', [
    N.pred('proposal.s15.vocab', 'duel vocabulary', 'duelVocab', { words: ['duel', 'challenge', 'challange', 'fight', 'match'] }),
    N.pred('proposal.s15.offer', 'an open-offer phrase', 'containsAny', { phrases: OFFER }),
    N.ctx('proposal.s15.unresolvable', 'no single resolvable opponent', 'opponentUnresolvable', {}, { offer: true, patternId: 'P15', ruleId: 'S15', reason: 'open offer — recognised, but creates no duel on its own' }),
  ], { offer: true, patternId: 'P15', ruleId: 'S15' }),
]);

module.exports = { tree, meta: { name: 'proposal', group: 'post', label: 'PROPOSAL', eventKind: 'proposal' } };
