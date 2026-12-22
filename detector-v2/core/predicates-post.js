'use strict';

/* ============================================================================
 * detector-v2 :: core/predicates-post.js
 * ----------------------------------------------------------------------------
 * Named predicates for POST signal trees. A predicate is a plain named function
 * — the engine binds these by name, so the trees carry no function values. Every
 * predicate reads a POST CONTEXT:
 *
 *   ctx = { post, posts, index, aliasToCanonical, organizer, facts }
 *
 * `facts` is a scratch pad the resolver nodes use to publish a resolved opponent
 * or check-in to later nodes in the SAME tree evaluation (reset per post/tree).
 *
 * Return contract (see core/engine.js normalizePredicateResult):
 *   true | { pass:true, reason, evidence }   -> PASS
 *   false | { pass:false, reason }           -> FAIL
 *   abort(reason)                            -> veto the whole tree
 * ========================================================================== */

const U = require('./util');
const { abort } = require('./engine');
const { RULES } = require('./rules');

// ---- vetoes ---------------------------------------------------------------

// The pinned rules post (#1) opens the thread with the full rulebook; it names
// everyone and matches every phrase. It is DEFINITIVELY not an event → veto.
function rulesPostVeto(ctx) {
  if (ctx.post.number === 1) return abort('post #1 is the pinned rules post, never an event');
  return false;
}

// ---- plain text -----------------------------------------------------------

function containsAny(ctx, args) {
  const hit = U.matchAny(ctx.facts.norm, args.phrases);
  return hit ? { pass: true, reason: `matches ${JSON.stringify(hit)}`, evidence: hit } : false;
}

function containsAll(ctx, args) {
  const hit = U.matchAllPhrases(ctx.facts.norm, args.phrases);
  return hit ? { pass: true, reason: `matches all ${JSON.stringify(hit)}`, evidence: hit } : false;
}

// A guard node: passes only when NONE of the phrases appear. Used for negation
// guards ("not going to let you win") and to keep one signal out of another's lap.
function notContainsAny(ctx, args) {
  const hit = U.matchAny(ctx.facts.norm, args.phrases);
  return hit ? { pass: false, reason: `guard blocked by ${JSON.stringify(hit)}` } : { pass: true };
}

function startsWithAny(ctx, args) {
  const hit = U.startsWithAny(ctx.facts.norm, args.prefixes);
  return hit ? { pass: true, reason: `starts with "${hit}"`, evidence: hit } : false;
}

// ---- numeric value predicates (for thresholdRef) --------------------------

function bodyLength(ctx) { return { value: U.charLen(ctx.post) }; }

// ---- author ---------------------------------------------------------------

function isOrganizer(ctx) {
  const a = U.canon(ctx.post.author, ctx.aliasToCanonical);
  return a === ctx.organizer
    ? { pass: true, reason: `author ${a} is the organizer` }
    : { pass: false, reason: `author ${a} is not the organizer` };
}

function notOrganizer(ctx) {
  const a = U.canon(ctx.post.author, ctx.aliasToCanonical);
  return a === ctx.organizer
    ? { pass: false, reason: `author is the organizer` }
    : { pass: true, reason: `author ${a} is a member` };
}

// ---- mentions / opponent resolution -----------------------------------------

// Publish ctx.facts.mentions (genuine, non-self). Passes when >=1 exists.
function genuineMention(ctx) {
  const ms = U.genuineMentions(ctx.post, ctx.aliasToCanonical);
  ctx.facts.mentions = ms;
  return ms.length
    ? { pass: true, reason: `genuine @mention(s): ${ms.map(m => m.canonical).join(', ')}`, evidence: ms.map(m => m.canonical) }
    : { pass: false, reason: 'no genuine @mention (only quote-header artifacts or self)' };
}

function mentionCountIs(ctx, args) {
  const ms = ctx.facts.mentions || U.genuineMentions(ctx.post, ctx.aliasToCanonical);
  ctx.facts.mentions = ms;
  return ms.length === args.n
    ? { pass: true, reason: `exactly ${args.n} genuine mention(s)` }
    : { pass: false, reason: `found ${ms.length} genuine mention(s), wanted ${args.n}` };
}

// Resolve the opponent from genuine mentions (the primary resolver). Sets
// ctx.facts.opponent. With 2+ mentions and NO duel-authority signal it stays
// ambiguous (open offer) and the caller can fall back to the vs-parser.
function resolveOpponent(ctx) {
  const ms = ctx.facts.mentions || U.genuineMentions(ctx.post, ctx.aliasToCanonical);
  ctx.facts.mentions = ms;
  if (ms.length === 0) return { pass: false, reason: 'no @mention to resolve as opponent' };
  ctx.facts.opponent = ms[0].canonical;
  if (ms.length > 1) ctx.facts.ambiguousOpponent = true;
  return { pass: true, reason: `opponent resolved from @mention: ${ctx.facts.opponent}` };
}

// Fallback resolver: when there is no direct opponent, look back up to
// RULES.contextLookback posts for a DIFFERENT-author post that either @mentions
// the author or that the author has been replying to, and adopt its author.
function resolveFromContext(ctx, args, engineNode) {
  const { posts, index, aliasToCanonical } = ctx;
  const author = U.canon(ctx.post.author, aliasToCanonical);
  const look = args.window != null ? args.window : RULES.contextLookback;
  for (let i = index - 1, n = 0; i >= 0 && n < look; i--, n++) {
    const p = posts[i];
    const cand = U.canon(p.author, aliasToCanonical);
    if (cand === author || cand === ctx.organizer) continue;
    // The prior post directly engaged the author, or a nearby post carried duel
    // language and the current post is a bare acceptance.
    const mentionsAuthor = U.genuineMentions(p, aliasToCanonical).some(m => m.canonical === author)
      || U.bodyOf(p).toLowerCase().includes('@' + author);
    if (mentionsAuthor) { ctx.facts.opponent = cand; return { pass: true, reason: `opponent from context: ${cand} (post #${p.number} engaged the author)` }; }
  }
  // Otherwise adopt the nearest prior different-author post that carried duel language.
  for (let i = index - 1, n = 0; i >= 0 && n < RULES.contextLookback; i--, n++) {
    const p = posts[i];
    const cand = U.canon(p.author, aliasToCanonical);
    if (cand === author || cand === ctx.organizer) continue;
    if (U.matchAny(U.normBody(p), args.words || ['duel', 'challenge', 'fight', 'match'])) {
      ctx.facts.opponent = cand;
      return { pass: true, reason: `opponent from nearby duel language: ${cand} (post #${p.number})` };
    }
  }
  return { pass: false, reason: 'no resolvable opponent from context' };
}

// Parse "A vs B" into ctx.facts.vsPair. Passes when a clean pair is found.
function vsPair(ctx) {
  const raw = U.bodyOf(ctx.post);
  const v = U.parseVs(raw);
  if (!v) return { pass: false, reason: 'no "X vs Y" line' };
  const alias = ctx.aliasToCanonical;
  const author = U.canon(ctx.post.author, alias);
  const a = U.canon(v.a, alias), b = U.canon(v.b, alias);
  ctx.facts.vsPair = { a, b };
  return { pass: true, reason: `vs line: ${a} vs ${b}`, evidence: [a, b] };
}

// Publish ctx.facts.participants: the two canonical fighters this start names.
// Priority: organizer commission uses (a) a clean vs-line, else (b) exactly the
// non-organizer genuine mentions. Non-organizer starts use author + opponent.
function publishCommissionPair(ctx) {
  const alias = ctx.aliasToCanonical;
  // Prefer the organizer's own @mentions when BOTH fighters are tagged (the common
  // "Match commissioned! @A Vs @B" shape), else fall back to the written vs-line
  // (the organizer sometimes types "A vs B begins" without mentioning a fighter).
  const ms = ctx.facts.mentions || U.genuineMentions(ctx.post, alias);
  const fighters = ms.map(m => m.canonical).filter(n => n !== ctx.organizer);
  if (fighters.length >= 2) {
    ctx.facts.participants = fighters.slice(0, 2);
    return { pass: true, reason: `commission pair from @mentions: ${ctx.facts.participants.join(' vs ')}` };
  }
  const rawVs = U.parseVs(U.bodyOf(ctx.post));
  if (rawVs) {
    const pair = [U.canon(rawVs.a, alias), U.canon(rawVs.b, alias)];
    ctx.facts.participants = pair;
    return { pass: true, reason: `commission pair from vs-line: ${pair.join(' vs ')}` };
  }
  return { pass: false, reason: 'commission carries neither two @mentioned fighters nor a vs-line' };
}

// An OPEN OFFER names no single resolvable opponent (zero, or 2+ ambiguous tags),
// so the signal is recognised but never becomes a duel on its own.
function opponentUnresolvable(ctx) {
  const ms = ctx.facts.mentions || U.genuineMentions(ctx.post, ctx.aliasToCanonical);
  ctx.facts.mentions = ms;
  return ms.length !== 1
    ? { pass: true, reason: ms.length === 0 ? 'no @mentioned opponent — an open invitation' : `${ms.length} opponents tagged, ambiguous` }
    : { pass: false, reason: 'a single opponent IS resolvable, so this is not an open offer' };
}

function publishAuthorVsOpponent(ctx) {
  const author = U.canon(ctx.post.author, ctx.aliasToCanonical);
  const opp = ctx.facts.opponent;
  if (!opp) return { pass: false, reason: 'no opponent to pair with the author' };
  if (opp === author) return { pass: false, reason: 'opponent resolves to the author' };
  if (opp === ctx.organizer) return { pass: false, reason: `opponent ${opp} is the organizer — members offer to the organizer, they do not duel the organizer` };
  ctx.facts.participants = [author, opp];
  return { pass: true, reason: `pair: ${author} vs ${opp}` };
}

// A named, BROWSABLE guard for the organizer-as-fighter rule. Members open duels
// against the organizer, they never DUEL the organizer, so a member→organizer pair
// is rejected. That rule used to live ONLY as a fail inside publishAuthorVsOpponent's
// reason string (invisible in the tree). This predicate turns it into a node the rules
// table, the tree and search can all reach: it is the branch a D03-style pairing (a
// member vs the organizer) dies at. It fails ONLY on an organizer opponent; an
// unresolved or member opponent passes through untouched, so the pair resolver still
// owns every other case and net behaviour is unchanged from the buried check.
function notOrganizerOpponent(ctx) {
  const opp = ctx.facts.opponent;
  if (!opp) return { pass: true, reason: 'no opponent resolved yet — nothing to reject here' };
  return opp === ctx.organizer
    ? { pass: false, reason: `opponent ${opp} is the organizer — members never duel the organizer` }
    : { pass: true, reason: `opponent ${opp} is a member, not the organizer` };
}

// ---- context --------------------------------------------------------------

function duelVocab(ctx, args) {
  const hit = U.matchAny(ctx.facts.norm, args.words || ['duel', 'challenge', 'fight', 'match', 'partner']);
  return hit ? { pass: true, reason: `duel vocabulary ${JSON.stringify(hit)}`, evidence: hit } : false;
}

// A check-in is valid WITHOUT an opponent: the opponent is optional context,
// recorded when a genuine @mention carries one but NEVER required. This is the real
// terminal for the "no opponent" branch of the check-in tree (B3). The old node
// reused duelVocab with an empty word list, which matchAny() rejected as a no-hit,
// silently dropping every check-in that carried no @mention.
function noOpponentRequired() {
  return { pass: true, reason: 'no opponent required — a check-in counts without a @mention' };
}

// Within the previous `window` posts, at least one by a DIFFERENT author carries
// duel vocabulary. Also records the first such author as a context candidate.
function nearbyDuelLanguage(ctx, args) {
  const { posts, index, aliasToCanonical } = ctx;
  const author = U.canon(ctx.post.author, aliasToCanonical);
  const words = args.words || ['duel', 'challenge', 'fight', 'match', 'partner'];
  const look = args.window != null ? args.window : RULES.contextLookback;
  for (let i = index - 1, n = 0; i >= 0 && n < look; i--, n++) {
    const p = posts[i];
    const cand = U.canon(p.author, aliasToCanonical);
    if (cand === author) continue;
    if (U.matchAny(U.normBody(p), words)) {
      ctx.facts.contextOpponent = cand;
      return { pass: true, reason: `nearby duel language by ${cand} in post #${p.number}` };
    }
  }
  return { pass: false, reason: `no nearby duel language within ${look} posts` };
}

// Guard for "I'm in": pass only when the phrase list has no "i'm in <prep>"
// false positive (e.g. "I'm in a road trip").
function inPhraseGuard(ctx) {
  const bad = U.matchAny(ctx.facts.norm, ["i'm in the", "i'm in a ", "i'm in this", "i'm in more", 'i\'m in with', "i'm in to "]);
  return bad ? { pass: false, reason: `"i'm in" reads as a prepositional phrase (${bad})` } : { pass: true };
}

// ---- check-in (shared by the check-in tree and the weak mutual opening) -----

// A check-in signal: opens with a check-in marker or is a short post containing a
// check-in phrase, WITHOUT a future-plan hedge.
function isCheckin(ctx, args) {
  const norm = ctx.facts.norm;
  const markers = args.prefixes || ['check in', 'checking in', 'check-in', 'checking-in', 'checkin', 'day '];
  const head = U.startsWithAny(norm, markers);
  const inner = U.matchAny(norm, ['check in', 'checking in', 'check-in', 'checkin', 'day ']);
  if (!head && !inner) return { pass: false, reason: 'no check-in marker' };
  const hedge = U.matchAny(norm, ['will be checking in', 'going to check in', 'check in if', 'check in whether', 'check in when', 'plan to check in', 'was planning to check in']);
  if (hedge) return { pass: false, reason: `future-plan hedge "${hedge}" (not an actual check-in)` };
  ctx.facts.isCheckin = true;
  return { pass: true, reason: head ? `opens with "${head}"` : `contains check-in phrase "${inner}"`, evidence: head || inner };
}

// A mutual opening check-in is WEAK: the author posts a terse check-in that
// genuinely @mentions exactly ONE opponent, and that opponent's OWN check-in
// reciprocates the author within the lookback window / reciprocity hours.
function checkinReciprocated(ctx) {
  const { posts, index, aliasToCanonical } = ctx;
  const author = U.canon(ctx.post.author, aliasToCanonical);
  const opp = ctx.facts.opponent;
  if (!opp) return { pass: false, reason: 'no single opponent to check reciprocation against' };
  const recip = { window: RULES.checkinLookback, hours: RULES.checkinRecipHours };
  for (let i = index - 1, n = 0; i >= 0 && n < recip.window; i--, n++) {
    const p = posts[i];
    if (U.canon(p.author, aliasToCanonical) !== opp) continue;
    if (!U.matchAny(U.normBody(p), ['check in', 'checking in', 'check-in', 'checkin'])) continue;
    const mentionsAuthor = U.genuineMentions(p, aliasToCanonical).some(m => m.canonical === author);
    const withinTime = (ctx.post.epoch - p.epoch) <= recip.hours * 3600;
    if (mentionsAuthor && withinTime) {
      return { pass: true, reason: `opponent ${opp} reciprocated with a check-in @${author} in post #${p.number}` };
    }
  }
  return { pass: false, reason: `opponent ${opp} did not reciprocate within the window` };
}

module.exports = {
  rulesPostVeto,
  containsAny, containsAll, notContainsAny, startsWithAny,
  bodyLength,
  isOrganizer, notOrganizer,
  genuineMention, mentionCountIs, resolveOpponent, resolveFromContext, vsPair, opponentUnresolvable,
  publishCommissionPair, publishAuthorVsOpponent,
  duelVocab, noOpponentRequired, nearbyDuelLanguage, inPhraseGuard, notOrganizerOpponent,
  isCheckin, checkinReciprocated,
};
