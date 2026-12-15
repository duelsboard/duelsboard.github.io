'use strict';

// classify-signal — the two post-text signals the state machine consults but that are
// NOT themselves Duel events: a grace-window Confession (the state machine turns it
// into a grace Restart, up to the limit, or a loss) and the strong/weak start
// eligibility gate (a strong start may supersede a prior Duel; a weak one never does).
// Both are named and testable here instead of buried in the state machine.

const { norm, parseMentionsFromBody } = require('../util.js');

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

module.exports = { classifyConfession, classifyStartEligibility };
