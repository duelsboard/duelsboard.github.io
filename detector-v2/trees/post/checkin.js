'use strict';

/* ============================================================================
 * detector-v2 :: trees/post/checkin.js
 * ----------------------------------------------------------------------------
 * CHECK-IN signal — a participant reports a streak day. Feeds the lifecycle
 * "update last check-in" transition (which in turn drives the silence sweep). A
 * single branch; the whole recogniser lives in the reusable `isCheckin` predicate
 * so the weak mutual-opening start and this tree share one definition.
 * ========================================================================== */

const N = require('../../core/nodes');

const tree = N.root('checkin.root', 'CHECK-IN', 'firstMatch', [
  N.pred('checkin.veto-rulespost', 'not the rules post #1', 'rulesPostVeto'),

  N.all('checkin.s16', 'S16 · Streak check-in', [
    N.pred('checkin.s16.marker', 'opens with / contains a check-in marker', 'isCheckin', {}, { patternId: 'P16' }),
    // Opponent is optional context — recorded when present, never required.
    N.any('checkin.s16.opp', 'optional opponent from @mention', [
      N.all('checkin.s16.opp-mention', 'from a genuine @mention', [
        N.pred('checkin.s16.mention', 'genuine @mention', 'genuineMention'),
        N.ctx('checkin.s16.resolve', 'opponent = @mention', 'resolveOpponent'),
      ]),
      N.pred('checkin.s16.opp-none', 'no opponent (still a valid check-in)', 'noOpponentRequired'),
    ]),
  ], { patternId: 'P16', ruleId: 'S16', reason: 'streak check-in' }),
]);

module.exports = { tree, meta: { name: 'checkin', group: 'post', label: 'CHECK-IN', eventKind: 'checkin' } };
