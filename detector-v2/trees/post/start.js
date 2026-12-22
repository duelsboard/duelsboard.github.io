'use strict';

/* ============================================================================
 * detector-v2 :: trees/post/start.js
 * ----------------------------------------------------------------------------
 * START signal — the first-match decision tree that turns a post into a "a duel
 * begins" verdict. Order IS behaviour: the strongest, most explicit evidence is
 * tried first and a match stops the search, so an organizer commission always
 * beats a fuzzy "I'm in", and the weak mutual-opening check-in sits LAST so it is
 * only ever reached when nothing stronger matched.
 *
 * Every branch that passes sets ctx.facts.participants = [a, b] (the two fighters)
 * via a resolver; the runner reads that to build the lifecycle START event. A
 * `weakOnly` start is flagged so the lifecycle refuses to supersede with it.
 *
 * `patternId` values cross-reference the curated prose in patterns.json by NAME
 * only (a search key for the visualisation); the v2 logic here is independent.
 * ========================================================================== */

const N = require('../../core/nodes');

const COMMISSION = ['commissioned', 'commission', ' vs ', 'begins', 'game on', 'officially', 'is set'];
const ACCEPT = ['i accept', 'challenge accepted', 'i would be happy to duel', 'our duel has begun', 'i accept the challenge'];
const CTX_IN = ["i'm in", 'i am in', "i'm ready", "i'm up for it", 'i am up for it', "i'm down", "let's do it", "let's duel", 'let us duel'];
const CHALLENGE_VERB = ['wanna', 'want to', 'shall we', 'duel me', 'fight me', 'we can duel', 'continue our duel', 'up for a duel', 'ready to duel', 'can duel', 'i seek a challenger', 'seeking a challenge', 'would like to participate', 'available for a duel'];

const tree = N.root('start.root', 'START', 'firstMatch', [
  // Guard: the pinned rules post (#1) is never an event — aborts the whole tree.
  N.pred('start.veto-rulespost', 'not the rules post #1', 'rulesPostVeto'),

  // S1 · Organizer commission (strongest).
  N.all('start.s1-commission', 'S1 · Organizer commission', [
    N.pred('start.s1.organizer', 'author is the organizer', 'isOrganizer'),
    N.pred('start.s1.commission-word', 'commission wording', 'containsAny', { phrases: COMMISSION }),
    N.ctx('start.s1.pair', 'resolve the two named fighters', 'publishCommissionPair', {}, { strength: 'strong', patternId: 'P1', ruleId: 'S1', reason: 'organizer commissioned a duel' }),
  ], { strength: 'strong', patternId: 'P1', ruleId: 'S1' }),

  // S2 · Explicit acceptance.
  N.all('start.s2-accept', 'S2 · Explicit acceptance', [
    N.pred('start.s2.accept-word', 'explicit accept phrase', 'containsAny', { phrases: ACCEPT }),
    N.pred('start.s2.not-conditional', 'not a conditional challenge', 'notContainsAny', { phrases: ['if you accept', 'if he accepts', 'if she accepts', 'if x accepts'] }),
    N.any('start.s2.resolve', 'resolve an opponent', [
      N.all('start.s2.resolve-mention', 'from @mention', [N.pred('start.s2.mention', 'genuine @mention', 'genuineMention'), N.ctx('start.s2.opp', 'opponent = @mention', 'resolveOpponent')]),
      N.ctx('start.s2.resolve-context', 'from context', 'resolveFromContext', {}),
    ]),
    N.pred('start.s2.noorg', 'opponent is not the organizer (members never duel the organizer)', 'notOrganizerOpponent', {}, { ruleId: 'S-noorg', reason: 'a member may not pair against the organizer — the D03 organizer-as-fighter rule' }),
    N.ctx('start.s2.pair', 'pair author vs opponent', 'publishAuthorVsOpponent', {}, { strength: 'strong', patternId: 'P2', ruleId: 'S2', reason: 'explicit duel acceptance' }),
  ], { strength: 'strong', patternId: 'P2', ruleId: 'S2' }),

  // S3 · Contextual acceptance ("I'm in") — short post, a nearby duel by someone else.
  N.all('start.s3-ctxin', 'S3 · Contextual acceptance ("I\'m in")', [
    N.thr('start.s3.short', 'is a short post', 'shortPostChars', '<', 'bodyLength'),
    N.pred('start.s3.phrase', 'says I\'m in / up for it', 'containsAny', { phrases: CTX_IN }),
    N.pred('start.s3.guard', '"in" is not a prepositional phrase', 'inPhraseGuard'),
    N.pred('start.s3.nearby', 'a nearby post carries duel language', 'nearbyDuelLanguage', {}),
    N.any('start.s3.resolve', 'resolve an opponent', [
      N.all('start.s3.resolve-mention', 'from @mention', [N.pred('start.s3.mention', 'genuine @mention', 'genuineMention'), N.ctx('start.s3.opp', 'opponent = @mention', 'resolveOpponent')]),
      N.ctx('start.s3.resolve-context', 'from context / nearby author', 'resolveFromContext', {}),
    ]),
    N.pred('start.s3.noorg', 'opponent is not the organizer (members never duel the organizer)', 'notOrganizerOpponent', {}, { ruleId: 'S-noorg', reason: 'a member may not pair against the organizer — the D03 organizer-as-fighter rule' }),
    N.ctx('start.s3.pair', 'pair author vs opponent', 'publishAuthorVsOpponent', {}, { strength: 'strong', patternId: 'P3', ruleId: 'S3', reason: 'contextual acceptance forms a duel' }),
  ], { strength: 'strong', patternId: 'P3', ruleId: 'S3' }),

  // S4 · Directed challenge (a member issues a duel to exactly one opponent).
  N.all('start.s4-directed', 'S4 · Directed challenge', [
    N.pred('start.s4.member', 'author is a member (not the organizer)', 'notOrganizer'),
    N.pred('start.s4.mention', 'genuine @mention', 'genuineMention'),
    N.pred('start.s4.one', 'exactly one opponent tagged', 'mentionCountIs', { n: 1 }),
    N.ctx('start.s4.opp', 'opponent = @mention', 'resolveOpponent'),
    N.pred('start.s4.vocab', 'duel vocabulary', 'duelVocab', { words: ['duel', 'challenge', 'fight', 'match'] }),
    N.pred('start.s4.verb', 'a challenge verb', 'containsAny', { phrases: CHALLENGE_VERB }),
    N.pred('start.s4.noorg', 'opponent is not the organizer (members never duel the organizer)', 'notOrganizerOpponent', {}, { ruleId: 'S-noorg', reason: 'a member may not pair against the organizer — the D03 organizer-as-fighter rule' }),
    N.ctx('start.s4.pair', 'pair author vs opponent', 'publishAuthorVsOpponent', {}, { strength: 'strong', patternId: 'P14', ruleId: 'S4', reason: 'directed challenge to a named opponent' }),
  ], { strength: 'strong', patternId: 'P14', ruleId: 'S4' }),

  // S5 · Mutual opening check-in (WEAK, last). A terse check-in @mentioning one
  // opponent, reciprocated by that opponent's own check-in. Never supersedes.
  N.all('start.s5-weak', 'S5 · Mutual opening check-in (weak)', [
    N.pred('start.s5.checkin', 'is a check-in', 'isCheckin'),
    N.thr('start.s5.short', 'is a terse post', 'shortPostChars', '<', 'bodyLength'),
    N.pred('start.s5.mention', 'genuine @mention', 'genuineMention'),
    N.pred('start.s5.one', 'exactly one opponent tagged', 'mentionCountIs', { n: 1 }),
    N.ctx('start.s5.opp', 'opponent = @mention', 'resolveOpponent'),
    N.ctx('start.s5.recip', 'opponent reciprocates with their own check-in', 'checkinReciprocated'),
    N.pred('start.s5.noorg', 'opponent is not the organizer (members never duel the organizer)', 'notOrganizerOpponent', {}, { ruleId: 'S-noorg', reason: 'a member may not pair against the organizer — the D03 organizer-as-fighter rule' }),
    N.ctx('start.s5.pair', 'pair author vs opponent', 'publishAuthorVsOpponent', {}, { weakOnly: true, patternId: 'P5', ruleId: 'S5', reason: 'mutual opening check-in (weak — cannot supersede)' }),
  ], { weakOnly: true, patternId: 'P5', ruleId: 'S5' }),
]);

module.exports = { tree, meta: { name: 'start', group: 'post', label: 'START', eventKind: 'start' } };
