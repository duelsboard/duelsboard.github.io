'use strict';

/* ============================================================================
 * detector-v2 :: trees/post/confession.js
 * ----------------------------------------------------------------------------
 * CONFESSION signal — a relapse admission. Like v1's classifyConfession this is a
 * SIGNAL ONLY: whether it becomes a grace restart (P10), an exhaustion loss (P12)
 * or a plain concession is decided by the STATEFUL lifecycle tree using the duel's
 * restart count + days-since-start. Any post that ALSO concedes is routed away by
 * the guard so a "I relapsed, X wins" lands as an END, not a confession.
 * ========================================================================== */

const N = require('../../core/nodes');

const RELAPSE = ['relapsed', 'relapse', 'reset my', 'i have reset', 'slipped', 'broke my streak', 'on my last chance', 'broke the streak', 'fell off'];
const CONCEDE_LEAK = ['you win', 'you won', ' i forfeit', ' i concede', 'admit my defeat', ' wins.', ' wins ', 'win i relapsed', 'win, i relapsed'];

const tree = N.root('confession.root', 'CONFESSION', 'firstMatch', [
  N.pred('confession.veto-rulespost', 'not the rules post #1', 'rulesPostVeto'),

  N.all('confession.s10', 'S10 · Relapse confession (signal)', [
    N.pred('confession.s10.relapse', 'relapse wording', 'containsAny', { phrases: RELAPSE }, { patternId: 'P10' }),
    N.pred('confession.s10.no-concede', 'does not also concede', 'notContainsAny', { phrases: CONCEDE_LEAK }),
  ], { patternId: 'P10', ruleId: 'S10', reason: 'relapse confession (grace handling is decided in the lifecycle)' }),
]);

module.exports = { tree, meta: { name: 'confession', group: 'post', label: 'CONFESSION', eventKind: 'confession' } };
