'use strict';

// classify-signal — the two post-text signals the state machine consults but that are
// NOT themselves Duel events: a grace-window Confession (the state machine turns it
// into a grace Restart, up to the limit, or a loss) and the strong/weak start
// eligibility gate (a strong start may supersede a prior Duel; a weak one never does).
// Both are named and testable here instead of buried in the state machine. It also owns
// the corroboration / re-engagement signals that let a quote-header pairing resolve to a
// real Duel and let a silence sweep refuse to end a re-engaged one (see the notes below).

const { norm, parseMentionsFromBody, bodyMentionNames } = require('../util.js');
const { classifyCheckIn } = require('./classify-checkin.js');

// Confession keyword: the first relapse/reset word in the author's normalized text.
const CONFESSION_RE = /\b(relaps\w*|reset|slipped|broke\s+my\s+streak|failed)\w*/i;

// A confession that ALSO contains a plain concession phrase is settled as an End, not
// a grace confession (the state machine's End path handles it).
const CONFESSION_EXCLUDE = /\b(you\s+win|I\s+forfeit|I\s+concede|admit\s+my\s+defeat)\b/i;

// Classify a post as a grace-window Confession signal. Returns { matched } (the relapse
// keyword the rule module records on the Restart event), or null when it is not one.
// This is a SIGNAL only: whether it becomes a P10 Restart or a P12 loss depends on Duel
// state (is there an active Duel, is this within grace, how many restarts used), owned by
// the state machine + duel-rule.
function classifyConfession(post) {
  const body = norm(post.body.trim());
  if (body.length > 250) return null;
  const m = body.match(CONFESSION_RE);
  if (!m) return null;
  if (CONFESSION_EXCLUDE.test(body)) return null;
  return { matched: m[0] };
}

// The post-text part of the strong/weak start gate. A start is "strong" when the post
// names an opponent explicitly — a `vs` line, any mention (metadata or in-body @), or the
// organizer — and may therefore supersede a participant's prior Duel (P13). A "weak"
// (context-only) start never cancels an existing Duel; the state machine only creates it
// while both participants are free. Returns { strong }.
function classifyStartEligibility(post) {
  const weak = !/\bvs\b/i.test(post.body) &&
               !(post.mentions && post.mentions.length > 0) &&
               !parseMentionsFromBody(post.body).length &&
               post.author !== 'ZenMode';
  return { strong: !weak };
}

// ===== Quote-header corroboration + silence-sweep re-engagement (anti-phantom pair) =====
// These two signals share one primitive: a GENUINE raw @mention of a named opponent in the
// author's OWN text, paired with a check-in phrase. The scraper strips quoted blockquotes
// from `body`, so any `@Name` there is the author's own mention, never a quoted-post-header
// attribution — the same distinction classifyStart/extractParticipants already enforce.

// Escape a username for use inside a RegExp (opponent names carry +, . and digits).
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Does `body` carry a genuine raw @mention of `opponent`? Matches the Unicode mention token
// the tokenizer extracts, or a verbatim `@Name` for spaced / unicode names it would split.
function genuinelyMentions(opponent, body) {
  if (!opponent || !body) return false;
  const low = opponent.toLowerCase();
  if (bodyMentionNames(body).some(t => t.toLowerCase() === low)) return true;
  return new RegExp('@' + escapeRe(opponent) + '\\b', 'i').test(body);
}

// The check-in phrase that corroborates a pairing / re-engagement chain: "checking in",
// "check in", "day N". Deliberately narrow — a bare duel word is not enough.
const CHECKIN_PHRASE_RE = /\b(checking\s+in|check[\s-]*in|day\s*\d+)\b/i;

// CORROBORATION for a quote-header (or context-only) pairing: a LATER post by the SAME
// author, within `windowDays` of the start, that carries a genuine raw @mention of
// `opponent` TOGETHER WITH a check-in phrase. This is the evidence that turns a quote-led
// start into a real Duel (e.g. a start whose opponent is only in the quoted-post header,
// corroborated by the same author's later "@<opponent> checking in, day 2"). No
// corroboration -> the pairing is quote-header-only -> no Duel may be created.
function hasCorroboratingEngagement(posts, startIdx, author, opponent, windowDays) {
  if (!opponent || author == null || !posts[startIdx]) return false;
  const wd = windowDays == null ? 30 : windowDays;
  const startEpoch = posts[startIdx].epoch;
  for (let j = startIdx + 1; j < posts.length; j++) {
    const p = posts[j];
    if ((p.epoch - startEpoch) / 86400 > wd) break;
    if (p.author !== author) continue;
    if (genuinelyMentions(opponent, p.body) && classifyCheckIn(p) != null) return true;
  }
  return false;
}

// RE-ENGAGEMENT for the end-of-data silence veto (Bug A): strictly after `afterEpoch` and
// no later than `endEpoch`, did participant `author` re-engage `opponent` — a genuine
// @mention of the opponent TOGETHER WITH a check-in phrase, or a confession / explicit
// duel-continuation? Kept narrow on purpose (mention-of-opponent + check-in, or
// continuation/confession), NOT a broad "any post" heuristic.
function hasReengagement(posts, duel, author, opponent, afterEpoch, endEpoch) {
  if (author == null) return false;
  for (const p of posts) {
    if (p.author !== author) continue;
    if (p.epoch < duel.startEpoch) continue;
    if (afterEpoch != null && p.epoch <= afterEpoch) continue;
    if (endEpoch != null && p.epoch > endEpoch + 1) continue;
    const b = norm((p.body || '').trim());
    if (opponent && genuinelyMentions(opponent, p.body) &&
        (classifyCheckIn(p) != null || CHECKIN_PHRASE_RE.test(b))) return true;
    if (CONFESSION_RE.test(b) && !CONFESSION_EXCLUDE.test(b) && b.length <= 250) return true;
    if (/\b(let'?s\s+(continue|keep|run)\b[^.?!]{0,20}duel|continue\s+the\s+duel|duel\s+continues?|still\s+(dueling|in\s+the\s+duel))\b/i.test(b)) return true;
  }
  return false;
}

// A quote-header pairing is a genuine duel only when the QUOTED (replied-to) post is a
// DIRECTED duel invitation to the author -- a mutual 1:1 exchange ("shall we duel" / "@me …"
// / "do you want to duel"). An OPEN broadcast ("anyone up for a duel?") or a post addressed
// to a THIRD party is not a personal invitation, so a reply to it does not start a duel even
// with later check-ins. This is what makes accepting "@opponent, shall we duel" (ZenMode ->
// Chrispl) real while replying to "anyone open to duel?" is not a paired duel.
function directedInvitationToAuthor(quotedPost, author) {
  if (!quotedPost || author == null) return false;
  const b = norm((quotedPost.body || '').trim());
  if (!/duel|fight|match|challenge/i.test(b)) return false;
  if (genuinelyMentions(author, b)) return true; // a personal "@author …" invitation
  // Room-wide broadcast -> no specific counterpart, so not a directed invitation.
  if (/\b(any\s*one|anybody|any\s*body|some\s*one|somebody|who\s+(?:is|are|wants|would|has)|whoever|every\s*one|y'?all|all\b)/i.test(b)) return false;
  // Directed 1:1 duel invitation phrasing.
  // Directed 1:1 duel invitation / pairing-request phrasing. Also covers an offer naming the
  // author as counterpart ("match me up with Chrispl", "still looking for a duel buddy") that
  // genuinelyMentions missed only because the author was named WITHOUT a '@' - still
  // corroboration-gated downstream, so it cannot pair on the quote header alone.
  return /\b(shall\s+we|let'?s)\s+(duel|fight|go\b|do\s+this|do\s+it)|\b(do\s+you|would\s+you|want\s+to|wanna|care\s+to|ready\s+to)\s+(?:like\s+to\s+)?(duel|fight)\b|\bduel\s+me\b|\bbe\s+my\s+(?:duel|opponent)|\bi\s+(?:will|'?ll)\s+duel\s+you\b|\b(?:match|partner|set|team)\s+(?:me\s+)?up\s+with\b|\blooking\s+for\s+a\s+(?:duel|fight|match|buddy|partner|opponent)\b|\bduel\s+buddy\b/i.test(b);
}

module.exports = {
  classifyConfession,
  classifyStartEligibility,
  genuinelyMentions,
  hasCorroboratingEngagement,
  hasReengagement,
  directedInvitationToAuthor,
};
