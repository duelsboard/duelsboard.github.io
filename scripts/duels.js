#!/usr/bin/env node
'use strict';

// ===== Constants =====

const THREAD_PERMALINK_BASE = 'https://forum.nofap.com/index.php?threads/the-duels-of-nofap-championships.359161/post-';

// Single source of truth for pattern metadata. The detector imports the SAME file the
// frontend later reads (spec §4/§6). IDs are immutable; gaps allowed.
const PATTERNS = require('../patterns.json');
const PATTERN_BY_ID = Object.fromEntries(PATTERNS.patterns.map(r => [r.id, r]));

// Shared Duel-rule constants + lifecycle transition verbs (see scripts/duel-rule).
const { RULES, endDuel, supersedeDuel, graceRestart, thirdConfessionLoss, recordCheckIn, restartReason } = require('./duel-rule');
// Shared post-text helpers (norm / firstLine / bodyMentionNames / stripAtMentions /
// parseMentionsFromBody / editDistance) live in scripts/util.js, shared with detection.
const { norm, bodyMentionNames, parseMentionsFromBody, editDistance, gluedAuthorPrefix } = require('./util');
// Identity aliases (see scripts/identities.js + data/identities.json): collapse renamed/
// deleted forum accounts to one canonical display name before the detector reads authors.
const { canonicalName, normalizePosts, augmentAuthorMap } = require('./identities');

// Post-detectable Duel event classifiers (one per event kind), see scripts/detection.
// deriveStartReason is required from its submodule (not the index) only to keep it on
// duels.js's stable export surface; classifyStart produces the start Reason.
const { classifyStart, classifyEnd, classifyCheckIn, classifyConfession, classifyStartEligibility,
  genuinelyMentions, hasCorroboratingEngagement, hasReengagement, directedInvitationToAuthor,
  classifyGraceExpiry, classifySilenceAccusation } = require('./detection');
const { deriveStartReason } = require('./detection/classify-start');

// ===== Helpers =====

// Post-text helpers norm / bodyMentionNames / stripAtMentions / firstLine /
// parseMentionsFromBody / editDistance moved to scripts/util.js (see the require above).

function buildPostRef(post) {
  if (!post) return null;
  return {
    text: post.body,
    author: post.author,
    postId: post.id,
    postNumber: post.number,
    permalink: THREAD_PERMALINK_BASE + post.id,
    timestamp: post.timestamp,
  };
}

// Start Reason derivation + the confession keyword are owned by scripts/detection
// (classifyStart builds the Reason; classifyConfession carries the keyword).

function findLastPostBy(sorted, userIdx, duel) {
  // Find the chronologically-last post by userIdx that falls within duel's time range
  let last = null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    if (p.author !== userIdx) continue;
    if (p.epoch < duel.startEpoch) continue;
    last = p;
    break;
  }
  return last;
}

function findLastPostInDuel(sorted, duel) {
  // Find the chronologically-last post by either participant within duel's time range
  let last = null;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    if (!duel.participants.includes(p.author)) continue;
    if (p.epoch < duel.startEpoch) continue;
    last = p;
    break;
  }
  return last;
}

// ===== Detection projections =====

// isCheckIn / isStart / isEnd / isConfession are one-line projections over the
// detection classifiers, kept on duels.js's surface (pipeline + tests require them).
// A classifier returns null when its event kind does not apply -> the projection is false.
function isCheckIn(post) {
  return classifyCheckIn(post) != null;
}

function isStart(post, idx, posts) {
  return classifyStart(post, idx, posts) != null;
}

function isEnd(post, idx, posts) {
  return classifyEnd(post) != null;
}

function isConfession(post) {
  return classifyConfession(post) != null;
}

// End Trace for a settled Duel: the classifier's end-phrase step (its matched names the
// literal that actually fired) plus the participant-membership attribution guard.
function endTrace(post, duel, cls) {
  const other = duel.participants.find(p => p !== post.author) || duel.participants.find(p => p !== duel.participants[0]);
  return cls.trace.concat([
    { postNumber: post.number, author: post.author, matched: duel.participants.join(' vs '), detail: 'author is a participant; opponent @' + other },
  ]);
}

// The old isEnd gate, the dead isDraw duplicate, the classifyEnd type decision and the
// dead endPatternId merged into scripts/detection/classify-end.js; isEnd / isConfession
// are the projections above.

// ===== Participant Extraction =====

function extractParticipants(post, idx, posts) {
  const author = post.author;
  const body = norm(post.body);

  // Build author lookup (cached)
  if (!posts._authorLowerMap) {
    posts._authorLowerMap = new Map();
    const allAuthors = [...new Set(posts.map(p => p.author))];
    for (const a of allAuthors) {
      posts._authorLowerMap.set(a.toLowerCase(), a);
      posts._authorLowerMap.set(a.toLowerCase().replace(/\s+/g, ''), a);
      posts._authorLowerMap.set(a.toLowerCase().replace(/(\w)\s+(\d)/g, '$1$2'), a);
    }
    // Alias spellings of present canonical authors resolve the OLD name in a body @mention.
    augmentAuthorMap(posts._authorLowerMap, allAuthors);
    posts._authorList = allAuthors;
  }
  const authorLowerMap = posts._authorLowerMap;
  const authorList = posts._authorList;

  const resolveName = (name) => {
    if (!name) return null;
    const cleaned = name.trim().replace(/^@/, '').replace(/[.!?:;]+$/, '').trim();
    const lower = cleaned.toLowerCase();
    if (authorLowerMap.has(lower)) return authorLowerMap.get(lower);
    const noSpace = lower.replace(/\s+/g, '');
    if (authorLowerMap.has(noSpace)) return authorLowerMap.get(noSpace);
    const compact = lower.replace(/(\w)\s+(\d)/g, '$1$2');
    if (authorLowerMap.has(compact)) return authorLowerMap.get(compact);

    // Fuzzy: edit distance ≤ 2 on no-space form
    if (noSpace.length >= 4) {
      for (const a of authorList) {
        const aNoSpace = a.toLowerCase().replace(/\s+/g, '');
        if (Math.abs(aNoSpace.length - noSpace.length) <= 2 && editDistance(noSpace, aNoSpace) <= 2) return a;
        const aCompact = a.toLowerCase().replace(/(\w)\s+(\d)/g, '$1$2').replace(/\s+/g, '');
        if (aCompact !== aNoSpace && Math.abs(aCompact.length - compact.length) <= 2 && editDistance(compact, aCompact) <= 2) return a;
      }
    }
    // Glued mention: a body @token fusing the name to the next word ("@luxtorpedayou").
    const glued = gluedAuthorPrefix(noSpace, authorList);
    if (glued) return glued;
    return null;
  };

  // Pattern 1: "X vs Y" in text
  const vsRegex = /\bvs\b\.?/i;
  const vsMatch = body.match(vsRegex);
  if (vsMatch) {
    const vsPos = body.toLowerCase().indexOf(vsMatch[0].toLowerCase());
    const left = body.substring(0, vsPos);
    const right = body.substring(vsPos + vsMatch[0].length);

    const leftWords = left.split(/\s+/).filter(w => w.length >= 1);
    const rightWords = right.split(/\s+/).filter(w => w.length >= 1);

    let p1 = null, p2 = null;
    for (const span of [3, 2, 1]) {
      if (p1) break;
      if (leftWords.length >= span) p1 = resolveName(leftWords.slice(-span).join(' '));
    }
    for (const span of [3, 2, 1]) {
      if (p2) break;
      if (rightWords.length >= span) p2 = resolveName(rightWords.slice(0, span).join(' '));
    }

    if (p1 && p2 && p1 !== p2) return [p1, p2];
    if (p1 && !p2) {
      // A raw @mention on the right side is a genuine named signal; otherwise the
      // second participant is UNRESOLVABLE → return no partner so no duel is
      // created. Never substitute the post author (spec §5a / bug a).
      const rawRight = rightWords[0] && rightWords[0].startsWith('@') ? rightWords[0].slice(1) : null;
      const resolvedRight = rawRight ? canonicalName(rawRight) : null;
      if (resolvedRight && resolvedRight !== p1) return [p1, resolvedRight];
      return null;
    }
    if (p2 && !p1) {
      // Symmetric: genuine raw @mention on the left, else reject (spec §5a).
      const rawLeft = leftWords[leftWords.length - 1] && leftWords[leftWords.length - 1].startsWith('@') ? leftWords[leftWords.length - 1].slice(1) : null;
      const resolvedLeft = rawLeft ? canonicalName(rawLeft) : null;
      if (resolvedLeft && resolvedLeft !== p2) return [p2, resolvedLeft];
      return null;
    }
    // If neither resolves but both sides look like @mentions, use them directly
    if (!p1 && !p2 && leftWords.length > 0 && rightWords.length > 0) {
      const rawL = leftWords[leftWords.length - 1];
      const rawR = rightWords[0];
      if (rawL.startsWith('@') && rawR.startsWith('@')) {
        const nameL = canonicalName(rawL.slice(1));
        const nameR = canonicalName(rawR.slice(1));
        if (nameL && nameR && nameL !== nameR) return [nameL, nameR];
      }
    }
  }

  // Pattern 2: genuine @mentions only — names that literally appear as `@Name` in
  // the author's own text. `post.mentions` metadata also carries quote-header and
  // quoted-text mentions, which contaminate the opponent (spec §5b / bug b): a
  // metadata name is trusted only when the body corroborates it.
  const bodyTokens = bodyMentionNames(post.body);
  const metadataNames = (post.mentions || []).map(m => m.name);
  const mentionedUsers = [];
  for (const bm of bodyTokens) {
    const resolved = resolveName(bm);
    if (resolved && !mentionedUsers.includes(resolved)) mentionedUsers.push(resolved);
  }
  // Recover genuine mentions the ASCII tokenizer missed (spaces / unicode names)
  // but which do appear verbatim in the body as `@Name`.
  for (const mn of metadataNames) {
    const cmn = canonicalName(mn);
    if (cmn === author) continue;
    if (mentionedUsers.includes(cmn)) continue;
    if (body.includes('@' + mn) || body.includes('@' + cmn)) mentionedUsers.push(cmn);
  }

  const others = [...new Set(mentionedUsers)].filter(n => n !== author);
  if (others.length === 1) return [author, others[0]];
  if (others.length > 1) {
    const nonOrg = others.filter(n => n !== 'ZenMode');
    if (nonOrg.length === 1) return [author, nonOrg[0]];
    if (author === 'ZenMode' && nonOrg.length > 0) return [author, nonOrg[0]];
  }

  // Filter out deleted/inactive accounts
  const isDeleted = (name) => /^Deleted (Account|member)/i.test(name);
  if (isDeleted(author)) return null;

  // Pattern 3: Context - recent posts with duel language
  const recent = posts.slice(Math.max(0, idx - 6), idx);
  // When THIS accept/challenge post replies to (quotes) a specific non-organizer member, that
  // quoted member is the true counterpart, and the loose proximity pairing below may only lift
  // THEM - never an unrelated nearby duelist who merely used a duel word (the Simorgh | Lou Bloom
  // phantom lifted Lou Bloom while the post actually quoted Goodstreak). If the quote names only
  // the organizer, or there is no quote header, proximity is the only signal and is used exactly
  // as before, so organizer-arranged duels and the historical state machine stay byte-stable.
  const quotedOpponents = new Set((post.quotes || [])
    .map(q => (q && q.author ? canonicalName(q.author) : null))
    .filter(a => a && a !== author && a !== 'ZenMode' && !isDeleted(a)));
  for (let i = recent.length - 1; i >= 0; i--) {
    const p = recent[i];
    if (p.author === author) continue;

    // Direct: they genuinely @mentioned us in their OWN text + duel language
    // (metadata mentions are quote-header-prone, so require body corroboration).
    const mentionsAuthor = bodyMentionNames(p.body).some(m => resolveName(m) === author) ||
                           (p.mentions || []).some(m => canonicalName(m.name) === author &&
                             (p.body.includes('@' + author) || p.body.includes('@' + m.name)));
    if (mentionsAuthor && /duel|challenge|fight|match|partner|ready|want/i.test(p.body)) {
      return [author, p.author];
    }

    // Indirect: within last 4 posts, "challenge/duel you" pattern
    if (i >= recent.length - 4 && /(?:challenge|duel|fight)\s+(you|@)/i.test(p.body)) {
      return [author, p.author];
    }

    // Last 3 posts: different user with duel language (not organizer unless we are organizer).
    // If this post quotes a specific non-organizer counterpart, only that counterpart may be lifted.
    if (i >= recent.length - 3 && /duel|challenge|fight|match|partner/i.test(p.body)
        && (quotedOpponents.size === 0 || quotedOpponents.has(p.author))) {
      if (p.author !== 'ZenMode' || author === 'ZenMode') {
        return [author, p.author];
      }
    }
  }

  // Pattern 4: Author's own recent mentions to active user
  for (let i = recent.length - 1; i >= 0; i--) {
    const p = recent[i];
    if (p.author !== author) continue;
    const pMentions = [...new Set([
      ...(p.mentions || []).map(m => m.name),
      ...parseMentionsFromBody(p.body).map(m => resolveName(m)).filter(Boolean)
    ])];
    const targets = pMentions.filter(n => n !== author && n !== 'ZenMode');
    if (targets.length > 0) {
      const opponent = targets[0];
      if (recent.some(p2 => p2.author === opponent)) return [author, opponent];
    }
  }

  // Pattern 2b (LAST RESORT): corroborated quote-header candidate. Reached only when NOTHING
  // above resolved an opponent - no `vs`, no genuine body @mention, no context signal from a
  // recent post. The replied-to author is then the only visible counterpart, so the pairing MAY
  // be considered - but ONLY when the quoted post is itself a DIRECTED duel invitation to this
  // author ("@me ... shall we duel" / "match me up with <author>"); a generic reply surfaces
  // nothing. Being last-resort it can never displace a genuine body mention or a real context
  // pairing. It is still a QUOTE-HEADER-ONLY candidate, untrusted here: the computeDuels gate
  // (quoteHeaderOnly -> hasCorroboratingEngagement + opponentFree) decides, and a quote-header
  // name can never satisfy genuinelyMentions, so quote-header-alone never pairs (spec 5b).
  if (others.length === 0 && !vsMatch) {
    for (const q of (post.quotes || [])) {
      if (!q || !q.author) continue;
      const quoted = canonicalName(q.author);
      if (quoted === author || isDeleted(quoted)) continue;
      const quotedPost = posts.find(p => p.id === q.postId);
      if (directedInvitationToAuthor(quotedPost, author)) return [author, quoted];
    }
  }

  return null;
}

// classifyEnd (the endType decision) lives in scripts/detection/classify-end.js.

// ===== Duel Context Matching =====

function findDuelForPost(post, activeDuels) {
  // Route a post ONLY to duels the AUTHOR actually participates in. Routing on a
  // bare mention overlap mis-attributes an unrelated post to a duel that merely
  // shares one username (spec §5c / bug c). Every caller (end / restart / check-in)
  // also acts only on a participant's post, so restricting here is both correct and
  // sufficient. When a user has several active duels, prefer the one whose opponent
  // the post genuinely mentions, else the most recently started.
  const matches = activeDuels.filter(d => d.participants.includes(post.author));
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  const bodyTokens = bodyMentionNames(post.body);
  const mentioned = matches.filter(d => {
    const other = d.participants.find(p => p !== post.author);
    return (other && bodyTokens.some(t => t === other)) ||
           (other && (post.mentions || []).some(m => m.name === other && post.body.includes('@' + other)));
  });
  const pool = mentioned.length ? mentioned : matches;
  return pool.sort((a, b) => new Date(b.startDate) - new Date(a.startDate))[0];
}

// ===== Proposal attribution =====

// A per-duel proposalEvent points at the OFFER post (who first proposed/offered the Duel),
// which is DISTINCT from the start/accept post (where the opponent agreed / the Duel began).
// It is a PRESENTATION field only: it never gates or creates a Duel and never substitutes a
// non-participant, so it cannot mint a phantom. The proposal author is ALWAYS a Participant.
//
// Pattern id reuses existing Patterns (no new id): the proposal post is a DIRECTED challenge
// (P14) when it genuinely @mentions the accepting Participant, otherwise an OPEN offer (P15).
//
// The proposal post is resolved in priority order:
//   Rule 1 (reply/accept): the start post QUOTES a directed duel invitation from the opponent
//     -> that quoted post is the proposal. Covers the accept-replies (#2050->#2049, #2047->#2046,
//     #2075->#2074, re-formation #2068->#2067).
//   Rule 2 (offer, then a separate accept): no quoted invitation, so look BACK within a short
//     window for the opponent's OWN post that genuinely @mentions the START AUTHOR + duel
//     vocabulary (a direct offer the author then accepts in a fresh post).
//   Rule 3 (organizer-arranged match-up): neither above, so the pairing was brokered by the
//     organizer. The proposal is the opponent's nearest earlier post that ACCEPTS that offer --
//     a reply to a duel ARRANGEMENT ("match you up / pair you / set you up") -- taken only from
//     the window between that arrangement and the start. This is what surfaces bluedragon9's
//     "#2031 Sure, hope you are doing well" (accepting ZenMode's "I'll match you up with
//     someone" at #2029) as luxtorpeda's proposal, since #2037 accepts it without quoting it.
//   Fallback: a single-post challenge where the challenger both offers and issues -> the START
//     post IS the proposal (proposalEvent.post === startEvent.post; the modal hides the step
//     when they are the same post). Organizer commissions (author is neither participant) take
//     this same fallback: the organizer's commission post is the offer.
const OFFER_VOCAB_RE = /\b(duel|challenge|fight|match|partner)\b/i;
const ARRANGE_RE = /\b(?:match|pair|set|team)\s+(?:you|him|her|them|me|us|someone|anyone|a\s+duelist)\b(?:\s+up)?\b/i;
const PROPOSAL_BACKWARD_DAYS = 14;
function proposalPatternId(proposalPost, acceptor, opponent) {
  return genuinelyMentions(opponent, proposalPost.body) ? 'P14' : 'P15';
}

function findProposalPost(startPost, idx, posts, author, opponent, byId) {
  if (!startPost) return null;
  // Rule 1 - the start post replies to the opponent's directed invitation.
  if (opponent) for (const q of (startPost.quotes || [])) {
    if (!q || !q.author) continue;
    const qAuthor = canonicalName(q.author);
    if (!(qAuthor === opponent || qAuthor.toLowerCase() === opponent.toLowerCase())) continue;
    const qp = byId.get(q.postId);
    if (qp && directedInvitationToAuthor(qp, author)) return qp;
  }
  // Rules 2 & 3 need the accepting Participant. For an organizer commission (the start author
  // is neither participant) there is no such offer to search for -> caller falls back to start.
  if (!opponent) return null;
  const startEpoch = startPost.epoch;
  const lo = Math.max(0, idx - 12);
  // Rule 2 - opponent's own genuine @mention of the author + duel vocabulary, nearest first.
  for (let k = idx - 1; k >= lo; k--) {
    const p = posts[k];
    if (!p || p.author === author || p.epoch >= startEpoch) continue;
    if (!(p.author === opponent || p.author.toLowerCase() === opponent.toLowerCase())) continue;
    if ((startEpoch - p.epoch) / 86400 > PROPOSAL_BACKWARD_DAYS) break;
    if (OFFER_VOCAB_RE.test(p.body) && genuinelyMentions(author, p.body)) return p;
  }
  // Rule 3 - organizer-arranged: nearest opponent post replying to a duel ARRANGEMENT,
  // taken only from the window between that arrangement and the start post.
  for (let m = idx - 1; m >= lo; m--) {
    const org = posts[m];
    if (!org || org.epoch >= startEpoch) continue;
    if ((startEpoch - org.epoch) / 86400 > PROPOSAL_BACKWARD_DAYS) break;
    if (!organizerArrangementPost(org)) continue;
    for (let k = m + 1; k < idx; k++) {
      const p = posts[k];
      if (!p || p.epoch >= startEpoch) continue;
      if (!(p.author === opponent || p.author.toLowerCase() === opponent.toLowerCase())) continue;
      if (isArrangementAcceptance(p)) return p;
    }
    break;
  }
  return null;
}

// An organizer post that ARRANGES a pairing ("I'll match you up with someone ..."). The
// match/pair/set-up phrasing IS the duel-brokering act, so ARRANGE_RE alone identifies it.
function organizerArrangementPost(p) {
  return !!p && ARRANGE_RE.test(p.body);
}

// An opponent post that ACCEPTS an arrangement: it is itself a reply (quotes) to an
// arrangement post. It need not name anyone - the organizer mediated the pairing.
function isArrangementAcceptance(p) {
  if (!p || !(p.quotes || []).length) return false;
  return true;
}

// Build the proposalEvent record (mirrors the startEvent shape; full buildPostRef so the browser,
// which never fetches posts.json, can render author + date + link + snippet).
function buildProposalEvent(proposalPost, startPost, acceptor, opponent) {
  if (!proposalPost) return null;
  const patternId = (startPost && proposalPost.id === startPost.id) ? 'P14' : proposalPatternId(proposalPost, acceptor, opponent);
  const sameAsStart = startPost && proposalPost.id === startPost.id;
  return {
    kind: 'proposal',
    patternId,
    reason: sameAsStart
      ? '@' + (startPost ? startPost.author : acceptor) + ' offered and opened the duel in one post'
      : 'Offered by @' + proposalPost.author + ' (accepted at post #' + (startPost ? startPost.number : '?') + ')',
    trace: [
      { postNumber: proposalPost.number, author: proposalPost.author,
        matched: opponent ? '@' + opponent : '(offer)',
        detail: sameAsStart ? 'offer + open in the start post' : 'offered the duel; opponent accepted separately' },
    ],
    post: buildPostRef(proposalPost),
  };
}

// ===== Main State Machine =====

// Build (cached) author lookup on the posts array, shared by name resolution in
// extractParticipants and the conditional-start gate.
function ensureAuthorMap(posts) {
  if (!posts._authorLowerMap) {
    posts._authorLowerMap = new Map();
    const allAuthors = [...new Set(posts.map(p => p.author))];
    for (const a of allAuthors) {
      posts._authorLowerMap.set(a.toLowerCase(), a);
      posts._authorLowerMap.set(a.toLowerCase().replace(/\s+/g, ''), a);
      posts._authorLowerMap.set(a.toLowerCase().replace(/(\w)\s+(\d)/g, '$1$2'), a);
    }
    // Alias spellings of present canonical authors resolve the OLD name in a body @mention.
    augmentAuthorMap(posts._authorLowerMap, allAuthors);
    posts._authorList = allAuthors;
  }
  return posts;
}

// Resolve a free-text name to a real forum author (exact / no-space / compact /
// fuzzy edit-distance \u2264 2). Shared resolver (single source for name matching).
function resolveNameTop(name, posts) {
  if (!name) return null;
  ensureAuthorMap(posts);
  const cleaned = name.trim().replace(/^@/, '').replace(/[.!?:;]+$/, '').trim();
  const lower = cleaned.toLowerCase();
  const map = posts._authorLowerMap;
  if (map.has(lower)) return map.get(lower);
  const noSpace = lower.replace(/\s+/g, '');
  if (map.has(noSpace)) return map.get(noSpace);
  const compact = lower.replace(/(\w)\s+(\d)/g, '$1$2');
  if (map.has(compact)) return map.get(compact);
  if (noSpace.length >= 4) {
    for (const a of posts._authorList) {
      const aNoSpace = a.toLowerCase().replace(/\s+/g, '');
      if (Math.abs(aNoSpace.length - noSpace.length) <= 2 && editDistance(noSpace, aNoSpace) <= 2) return a;
      const aCompact = a.toLowerCase().replace(/(\w)\s+(\d)/g, '$1$2').replace(/\s+/g, '');
      if (aCompact !== aNoSpace && Math.abs(aCompact.length - compact.length) <= 2 && editDistance(compact, aCompact) <= 2) return a;
    }
  }
  // Glued mention: a body @token fusing the name to the next word ("@luxtorpedayou").
  const glued = gluedAuthorPrefix(noSpace, posts._authorList);
  if (glued) return glued;
  return null;
}

// A conditional/deferred commission: the organizer defers the match to a future
// acceptance, e.g. "if X accepts, game on". Such a post must NOT start a duel
// unless a genuine acceptance actually follows it (spec §5d / bug d).
function isConditionalDeferredStart(post) {
  const b = norm(post.body);
  return /\bif\b[^.?!]{0,40}\b(accept|accepts|accepted|agrees|says\s+yes|is\s+in)\b/i.test(b) ||
         /\b(once|when)\b[^.?!]{0,30}\baccept/i.test(b) ||
         /\bwaits?\s+for\b[^.?!]{0,30}accept/i.test(b);
}

// The named party a conditional deferral is waiting on, resolved to a real author.
// "if bluedragon accepts" -> the real author "bluedragon9", or null if no party.
function conditionalNamedParty(post, posts) {
  const b = norm(post.body);
  const m = b.match(/\b(?:if|once|when)\s+@?([\p{L}\p{N}][\p{L}\p{N}._+\-]*)(?:\s+\w+){0,4}\s+(?:accepts?|accepted|agrees|says\s+yes|says\s+ok|is\s+in)\b/i);
  if (!m) return null;
  return resolveNameTop(m[1], posts);
}

// A genuine acceptance post BY the named party within a short window after idx.
function hasSubsequentAcceptanceBy(sorted, idx, named) {
  const epoch = sorted[idx].epoch;
  for (let j = idx + 1; j < sorted.length && j <= idx + 15; j++) {
    const p = sorted[j];
    if ((p.epoch - epoch) / 86400 > 7) break;
    if (p.author !== named) continue;
    const b = norm(p.body.trim());
    if (/\bi\s+accept\b|\bchallenge\s+accepted\b|\baccepted\b|\bgame\s+on\b|\blet'?s\s+(do\s+it|duel)\b|\bi'?m\s+(in\b|up for it|ready|down)/i.test(b)) return true;
  }
  return false;
}

// Apply a transition's registry effect: drop the named participants from the active
// duel, then (when the duel itself ended) splice it out of the active-duel list.
function applyRegistryEffect(duel, effect, userActiveDuel, activeDuels) {
  for (const p of effect.removeParticipants) delete userActiveDuel[p];
  if (effect.removeDuel) {
    const idx = activeDuels.indexOf(duel);
    if (idx !== -1) activeDuels.splice(idx, 1);
  }
}

function computeDuels(posts) {
  posts = normalizePosts(posts); // alias-normalize authors before the state machine reads them
  const sorted = [...posts].sort((a, b) => a.epoch - b.epoch);
  const byId = new Map(sorted.map(p => [p.id, p])); // for quoted-post (reply-to) lookup

  // Phase 1: Classify every post with the detection classifiers. A null verdict means
  // that event kind does not apply; the boolean gates below are the != null projections.
  const labels = sorted.map((post, idx) => ({
    checkIn: classifyCheckIn(post),
    start: classifyStart(post, idx, sorted),
    end: classifyEnd(post),
  }));

  // Phase 2: Process chronologically
  const duels = [];
  const activeDuels = [];
  const userActiveDuel = {}; // username → duel
  let nextId = 1;

  for (let i = 0; i < sorted.length; i++) {
    const post = sorted[i];
    let label = labels[i];

    // A weak-only mutual-opening check-in (stE) is a START only on a FRESH pair — neither
    // participant in ANY recorded duel yet. Once the pair is (or has ever been) a duel, a further
    // mutual check-in is a mid-duel / re-formation echo, NOT a new opening: demote it so it falls
    // through to normal check-in attribution instead of being consumed by the start block's
    // duplicate / weak guards and dropped. This is why a mid "Checking in, @Simorgh." still counts.
    if (label.start && label.start.weakOnly) {
      const wp = extractParticipants(post, i, sorted);
      if (wp && wp[0] !== wp[1] &&
          duels.some(d => d.participants.includes(wp[0]) || d.participants.includes(wp[1]))) {
        label = Object.assign({}, label, { start: null });
      }
    }

    // --- Same-pair re-formation after a supersede no-contest (a NEW Duel) ---
    // When a participant genuinely re-pairs with the SAME opponent a pairing was CANCELLED
    // against (that Duel ended as a P13 supersede no-contest), that is a FRESH Duel and must be
    // RECORDED as one - not folded back into, nor silently dropped with, the cancelled Duel.
    // This runs BEFORE start-detection so the fresh pairing wins over a later same-pair claim
    // (luxtorpeda re-pairs @bluedragon9 at #2068, so ZenMode cannot re-claim luxtorpeda there).
    // It is fail-closed: it needs a GENUINE in-body @mention of that opponent (not a quote
    // header), the post to be a reply to a DIRECTED duel invitation FROM that opponent, a PRIOR
    // P13 no-contest cancellation for THIS exact pair, and both participants free (a binding to
    // an already-ENDED duel counts as free, since a P13 supersede leaves the opponent's pointer
    // on the ended Duel). It cannot re-open a live Duel or pair anyone not genuinely re-engaging,
    // so it mints no phantom.
    {
      const parts = extractParticipants(post, i, sorted);
      const free = (u) => !userActiveDuel[u] || userActiveDuel[u].status === 'ended';
      if (parts && parts[0] !== parts[1] && free(parts[0]) && free(parts[1])) {
        const [p1, p2] = parts;
        const reOpp = post.author === p1 ? p2 : (post.author === p2 ? p1 : null);
        const genuine = reOpp != null && genuinelyMentions(reOpp, post.body);
        const prior = duels.find(d =>
          ((d.participants[0] === p1 && d.participants[1] === p2) || (d.participants[0] === p2 && d.participants[1] === p1)) &&
          d.status === 'ended' && d.outcome === 'no-contest' && d.endEvent && d.endEvent.patternId === 'P13');
        const invQuote = (post.quotes || []).map(q => byId.get(q.postId)).find(q => q &&
          reOpp && q.author && (q.author === reOpp || q.author.toLowerCase() === reOpp.toLowerCase()) &&
          directedInvitationToAuthor(q, post.author));
        if (reOpp && genuine && prior && invQuote) {
          const duel = {
            id: nextId++,
            participants: [p1, p2],
            status: 'active', outcome: null, winner: null,
            startDate: post.timestamp, startEpoch: post.epoch, endDate: null, endEpoch: null,
            duration: 0, checkInCount: 0,
            checkInsByUser: { [p1]: 0, [p2]: 0 }, checkInDates: { [p1]: [], [p2]: [] },
            restarts: 0, lastCheckIn: null, lastCheckInEpoch: null, lastCheckInBy: null,
            lastCheckInByUser: { [p1]: null, [p2]: null }, lastCheckInEpochByUser: { [p1]: null, [p2]: null },
            detectionMethod: 'same-pair-re-formation',
            startPost: buildPostRef(post), endPost: null,
            startEvent: { kind: 'start', patternId: 'P4',
              reason: 'Re-formed a duel with @' + reOpp + ' after a no-contest cancellation',
              trace: [
                { postNumber: post.number, author: post.author, matched: '@' + reOpp, detail: 'genuine @mention re-pairing the cancelled duel' },
                { postNumber: invQuote.number, author: invQuote.author, matched: 'directed duel invitation', detail: 'reply to @' + invQuote.author + "'s re-invitation; prior duel " + prior.participants.join(' vs ') + ' was cancelled no-contest' },
              ],
              post: buildPostRef(post) },
            proposalEvent: buildProposalEvent(invQuote, post, post.author, reOpp),
            endEvent: null, restartEvents: [],
          };
          duels.push(duel); activeDuels.push(duel);
          userActiveDuel[p1] = duel; userActiveDuel[p2] = duel;
          if (label.checkIn && post.author !== 'ZenMode') recordCheckIn(duel, post);
          continue;
        }
      }
    }

    // --- Start detection ---
    if (label.start) {
      const participants = extractParticipants(post, i, sorted);
      if (participants) {
        const [p1, p2] = participants;
        if (p1 === p2) continue;
        // Skip deleted/inactive accounts
        if (/^Deleted (Account|member)/i.test(p1) || /^Deleted (Account|member)/i.test(p2)) continue;

        // Conditional/deferred commission ("if X accepts, game on") only starts a
        // duel once the NAMED party genuinely accepts (spec §5d / bug d). If no
        // party is named/resolvable, or that party never accepts, create no duel.
        if (isConditionalDeferredStart(post)) {
          const named = conditionalNamedParty(post, sorted);
          if (!named || !hasSubsequentAcceptanceBy(sorted, i, named)) {
            continue;
          }
        }

        // Skip if pair already has an active duel (duplicate detection)
        const existingPair = activeDuels.find(d =>
          (d.participants[0] === p1 && d.participants[1] === p2) ||
          (d.participants[0] === p2 && d.participants[1] === p1)
        );
        if (existingPair) continue;

        // Strong start (organizer / vs / a genuine @mention) may auto-cancel a
        // participant's prior active duel; a weak, context-only start may not.
        const { strong } = classifyStartEligibility(post);
        // Anti-phantom corroboration gate. A pairing whose opponent is lifted ONLY from the
        // quoted-post header (the replied-to author), never from the poster's own text, is
        // corroboration-gated: it may create / re-pair only when the same author later
        // genuinely @mentions that opponent WITH a check-in phrase. No corroboration => the
        // quote-header-only pairing creates nothing (ZenMode #2069 declining does NOT pair
        // him with luxtorpeda). Corroboration => the author is genuinely re-pairing, so the
        // start may replace the AUTHOR's prior duel -- but never steal an opponent who is
        // already mid-duel, so the opponent must be free. This keeps the change narrow: it
        // forms a real quote-led duel (ZenMode<->Chrispl, backed by Chrispl's later
        // "@ZenMode checking in" chain) without disturbing established live historical duels.
        const opponent = post.author === p1 ? p2 : (post.author === p2 ? p1 : null);
        const namesOpponentInOwnText = opponent != null &&
          (/\bvs\b/i.test(post.body) || genuinelyMentions(opponent, post.body));
        const quoteHeaderOnly = opponent != null && !namesOpponentInOwnText &&
          (post.quotes || []).some(q => q && q.author &&
            (canonicalName(q.author) === opponent || canonicalName(q.author).toLowerCase() === opponent.toLowerCase()));
        const opponentFree = opponent == null || !userActiveDuel[opponent] ||
          userActiveDuel[opponent].status === 'ended';
        // 'full'   -> supersede both participants' prior duels (organizer / vs / @mention).
        // 'author' -> corroborated quote-header re-pair: supersede only the AUTHOR's prior duel.
        // 'none'   -> weak: create only while both participants are free.
        let supersedeMode = strong ? 'full' : 'none';
        if (quoteHeaderOnly) {
          const corroborated = hasCorroboratingEngagement(sorted, i, post.author, opponent);
          if (strong) {
            // A STRONG quote-header pairing keeps the eligibility behaviour, but an
            // UNCORROBORATED one may never supersede or create over a busy participant: that
            // is exactly the ZenMode #2069 decline, whose only opponent link is the quoted-post
            // header. Downgrading it to 'none' lets the weak busy-check below drop it.
            supersedeMode = corroborated ? 'full' : 'none';
          } else {
            // A WEAK quote-header pairing forms a duel only when the quote-led start is MUTUAL:
            // the replied-to post is a directed invitation to the author AND the author later
            // confirms with @opponent + check-in AND the opponent is free. It then replaces only
            // the author's prior duel (a genuine re-pairing), never stealing a mid-duel opponent.
            const quotedPost = (post.quotes || []).map(q => byId.get(q.postId)).find(q => q &&
              q.author && (q.author === opponent || q.author.toLowerCase() === opponent.toLowerCase()));
            const mutual = corroborated && opponentFree &&
              directedInvitationToAuthor(quotedPost, post.author);
            supersedeMode = mutual ? 'author' : 'none';
          }
        }
        // WEAK-ONLY start (a mutual opening check-in, stE): may NEVER supersede. classifyStartEligibility
        // rates such a post STRONG (its metadata mentions exist), so force the weak both-free path or a
        // mid-duel opponent elsewhere in the corpus could be stolen (report d01 §3, R2). Freshness
        // (neither participant ever in a duel) is already enforced by the top-of-loop demotion gate.
        if (label.start.weakOnly) supersedeMode = 'none';
        if (supersedeMode === 'none') {
          // Weak: only create if neither participant has an active duel
          if (userActiveDuel[p1] || userActiveDuel[p2]) continue;
        } else {
          // Cancel the prior duel(s) this start legitimately replaces.
          const takeover = supersedeMode === 'full' ? [p1, p2] : [post.author];
          for (const p of takeover) {
            const existing = userActiveDuel[p];
            if (existing && existing.status !== 'ended') {
              const effect = supersedeDuel(existing, {
                supersededParticipant: p, newP1: p1, newP2: p2,
                triggerPostNumber: post.number, triggerPostAuthor: post.author,
                postRef: buildPostRef(findLastPostInDuel(sorted, existing)), endDate: post.timestamp,
              });
              applyRegistryEffect(existing, effect, userActiveDuel, activeDuels);
            }
          }
        }

        // Proposal attribution: the offering post. opponent is null only for an organizer
        // commission (author is neither participant) -> the organizer's start post is the offer.
        // Otherwise fall back to the start post when no SEPARATE earlier offer is found.
        const proposalAuthor = opponent != null ? opponent : post.author;
        const proposalPost = findProposalPost(post, i, sorted, post.author, opponent, byId) || post;

        // Deterministic pattern attribution + trace for the start event: read the
        // verdict record the classifier produced (patternId / reason / trace, incl.
        // the P14 directed-challenge relabel that classify-start owns).
        const { patternId, reason, trace } = label.start;

        const duel = {
          id: nextId++,
          participants: [p1, p2],
          status: 'active',
          outcome: null,
          winner: null,
          startDate: post.timestamp,
          startEpoch: post.epoch,
          endDate: null,
          endEpoch: null,
          duration: 0,
          checkInCount: 0,
          checkInsByUser: { [p1]: 0, [p2]: 0 },
          checkInDates: { [p1]: [], [p2]: [] },
          restarts: 0,
          lastCheckIn: null,
          lastCheckInEpoch: null,
          lastCheckInBy: null,
          lastCheckInByUser: { [p1]: null, [p2]: null },
          lastCheckInEpochByUser: { [p1]: null, [p2]: null },
          detectionMethod: 'start-detected',
          startPost: buildPostRef(post),
          endPost: null,
          startEvent: { kind: 'start', patternId, reason, trace, post: buildPostRef(post) },
          // proposalEvent is recorded ONLY when a DISTINCT earlier offer by a Participant
          // is resolved; a single-post challenge (proposal == start) and an organizer commission
          // (the offer-maker is the organizer, not a Participant) record no proposalEvent.
          proposalEvent: (proposalPost && proposalPost.id !== post.id)
            ? buildProposalEvent(proposalPost, post, post.author, proposalAuthor) : null,
          endEvent: null,
          restartEvents: [],
        };

        duels.push(duel);
        activeDuels.push(duel);
        userActiveDuel[p1] = duel;
        userActiveDuel[p2] = duel;

        if (label.checkIn && post.author !== 'ZenMode') {
          recordCheckIn(duel, post);
        }
        continue;
      }
    }

    // --- End detection ---
    if (label.end) {
      const duel = findDuelForPost(post, activeDuels);
      if (duel) {
        const { endType, patternId } = label.end;

        // Grace-period restart check: a concession that is really a Confession inside
        // the grace window restarts the duel (or, on the 3rd, the confessor loses).
        if (endType === 'concession') {
          const confession = classifyConfession(post);
          if (confession) {
            const daysSinceStart = (post.epoch - duel.startEpoch) / 86400;
            if (daysSinceStart <= RULES.graceWindowDays && duel.restarts < RULES.maxRestarts) {
              const effect = graceRestart(duel, post, { postRef: buildPostRef(post), days: daysSinceStart, kw: confession.matched });
              applyRegistryEffect(duel, effect, userActiveDuel, activeDuels);
              continue;
            } else if (duel.restarts >= RULES.maxRestarts && daysSinceStart <= RULES.graceWindowDays) {
              // 3rd grace confession → the confessor loses
              const effect = thirdConfessionLoss(duel, post, { postRef: buildPostRef(post), daysSinceStart, kw: confession.matched, endDetail: 'confession by participant' });
              applyRegistryEffect(duel, effect, userActiveDuel, activeDuels);
              continue;
            }
          }
        }

        switch (endType) {
          case 'draw':
            applyRegistryEffect(duel, endDuel(duel, {
              outcome: 'draw', winner: null, endDate: post.timestamp, endEpoch: post.epoch,
              patternId, reason: 'Called a draw', trace: endTrace(post, duel, label.end), postRef: buildPostRef(post),
            }), userActiveDuel, activeDuels);
            break;
          case 'concession': {
            const w = duel.participants.find(p => p !== post.author);
            applyRegistryEffect(duel, endDuel(duel, {
              outcome: 'win', winner: w || duel.participants[0], endDate: post.timestamp, endEpoch: post.epoch,
              patternId, reason: 'Concession by @' + post.author, trace: endTrace(post, duel, label.end), postRef: buildPostRef(post),
            }), userActiveDuel, activeDuels);
            break;
          }
          case 'default-win': {
            const dw = duel.participants.find(p => p !== post.author);
            applyRegistryEffect(duel, endDuel(duel, {
              outcome: 'win', winner: dw || duel.participants[0], endDate: post.timestamp, endEpoch: post.epoch,
              patternId, reason: 'Win by default for @' + (dw || duel.participants[0]), trace: endTrace(post, duel, label.end), postRef: buildPostRef(post),
            }), userActiveDuel, activeDuels);
            break;
          }
          default:
            // Residual 'unknown' end: the OUTCOME policy (forced concession win) is unchanged.
            if (duel.participants.includes(post.author)) {
              const uw = duel.participants.find(p => p !== post.author);
              applyRegistryEffect(duel, endDuel(duel, {
                outcome: 'win', winner: uw, endDate: post.timestamp, endEpoch: post.epoch,
                patternId, reason: 'Concession by @' + post.author, trace: endTrace(post, duel, label.end), postRef: buildPostRef(post),
              }), userActiveDuel, activeDuels);
            }
            break;
        }
        continue;
      }
    }

    // --- Explicit grace-expiry loss (Settles a Duel) ---
    // A participant who took a break and now DECLARES the grace window closed ("the 3 days are
    // over, so the Duel counts") is conceding, not asking for another restart. classifyEnd's
    // relapse guard vetoes this phrasing (it reads as an in-grace claim) and the restart path
    // only fires INSIDE the window, so an out-of-window self-declared expiry would otherwise
    // slip through and leave the Duel wrongly active. It ends only a Duel the AUTHOR is in.
    if (!label.end && !label.start) {
      const expiry = classifyGraceExpiry(post);
      if (expiry) {
        const duel = findDuelForPost(post, activeDuels);
        if (duel && duel.participants.includes(post.author)) {
          const w = duel.participants.find(p => p !== post.author);
          applyRegistryEffect(duel, endDuel(duel, {
            outcome: 'win', winner: w, endDate: post.timestamp, endEpoch: post.epoch,
            patternId: 'P17', detectionMethod: 'grace-expiry',
            reason: '@' + post.author + ' declared the grace period over after a break \u2014 win for @' + w,
            trace: [
              { postNumber: post.number, author: post.author, matched: expiry.matched, detail: 'grace window declared over by participant' },
              { postNumber: post.number, author: post.author, matched: duel.participants.join(' vs '), detail: 'author is a participant; opponent @' + w },
            ],
            postRef: buildPostRef(post),
          }), userActiveDuel, activeDuels);
          continue;
        }
      }
    }

    // --- Mid-stream silence accusation (Settles a Duel before end-of-data) ---
    // A participant publicly naming their OPPONENT as long-silent ("@opp you've been silent for
    // a week") ends the Duel at THAT post when the opponent has genuinely been silent past the
    // one-sided threshold and has not re-engaged since their last check-in. Without it, a duel
    // won mid-stream only ends at the end-of-data sweep (its end date pinned to the thread's
    // last post, not the moment it was actually won). Gated on a genuine @mention of the duel
    // opponent (not a bare "anyone?") + the same re-engagement veto the sweep uses, so it can
    // never end a Duel the accused is still live in, nor name a new opponent.
    if (!label.end && !label.start) {
      const acc = classifySilenceAccusation(post);
      if (acc) {
        const duel = findDuelForPost(post, activeDuels);
        if (duel && duel.participants.includes(post.author)) {
          const opp = duel.participants.find(p => p !== post.author);
          if (opp && genuinelyMentions(opp, post.body)) {
            const oppLast = duel.lastCheckInEpochByUser[opp];
            const oppSilentDays = (post.epoch - (oppLast != null ? oppLast : duel.startEpoch)) / 86400;
            const reengaged = hasReengagement(sorted, duel, opp, post.author, oppLast, post.epoch);
            if (oppSilentDays >= RULES.silenceOneSidedDays && !reengaged) {
              applyRegistryEffect(duel, endDuel(duel, {
                outcome: 'win', winner: post.author, endDate: post.timestamp, endEpoch: post.epoch,
                patternId: 'P9', detectionMethod: 'one-sided-silence',
                reason: '@' + opp + ' silent for ' + RULES.silenceOneSidedDays + '+ days \u2014 win by silence for @' + post.author,
                trace: [
                  { postNumber: post.number, author: post.author, matched: acc.matched, detail: '@' + opp + ' named silent ' + oppSilentDays.toFixed(1) + 'd \u2265 ' + RULES.silenceOneSidedDays + ' by an @mention' },
                ],
                postRef: buildPostRef(post),
              }), userActiveDuel, activeDuels);
              continue;
            }
          }
        }
      }
    }

    // --- Grace-period confession (independent of end detection) ---
    // A confession that was NOT caught by end detection (excluded by "grace period"/"continue" guards)
    // can still trigger a grace-period restart if within 3 days of start.
    if (!label.end && !label.start) {
      const confession = classifyConfession(post);
      if (confession) {
        const duel = findDuelForPost(post, activeDuels);
        if (duel && duel.participants.includes(post.author)) {
          const daysSinceStart = (post.epoch - duel.startEpoch) / 86400;
          if (daysSinceStart <= RULES.graceWindowDays && duel.restarts < RULES.maxRestarts) {
            const effect = graceRestart(duel, post, { postRef: buildPostRef(post), days: daysSinceStart, kw: confession.matched });
            applyRegistryEffect(duel, effect, userActiveDuel, activeDuels);
            continue;
          } else if (duel.restarts >= RULES.maxRestarts && daysSinceStart <= RULES.graceWindowDays) {
            // 3rd grace confession → confessor loses
            const effect = thirdConfessionLoss(duel, post, { postRef: buildPostRef(post), daysSinceStart, kw: confession.matched, endDetail: 'confession by participant' });
            applyRegistryEffect(duel, effect, userActiveDuel, activeDuels);
            continue;
          }
        }
      }
    }

    // --- Check-ins ---
    if (label.checkIn) {
      const duel = findDuelForPost(post, activeDuels);
      if (duel && duel.participants.includes(post.author)) {
        recordCheckIn(duel, post);
      }
    }
  }

  // Phase 3: Evaluate ongoing duels at last post time
  const lastEpoch = sorted.length > 0 ? sorted[sorted.length - 1].epoch : Date.now() / 1000;

  for (const duel of activeDuels) {
    if (duel.status === 'ended') continue;
    const [p1, p2] = duel.participants;
    const lastCI1 = duel.lastCheckInEpochByUser[p1];
    const lastCI2 = duel.lastCheckInEpochByUser[p2];

    const days1 = lastCI1 != null ? (lastEpoch - lastCI1) / 86400 : (lastEpoch - duel.startEpoch) / 86400;
    const days2 = lastCI2 != null ? (lastEpoch - lastCI2) / 86400 : (lastEpoch - duel.startEpoch) / 86400;

    // Bug A -- re-engagement veto: a participant who genuinely re-engaged the duel AFTER
    // their last recorded check-in (a raw @mention of the opponent + a check-in phrase, or
    // a confession / duel-continuation) keeps it live. Skip every silence end in that case;
    // a genuinely silent duel (no such re-engagement) is still ended below.
    const reengaged1 = hasReengagement(sorted, duel, p1, p2, lastCI1, lastEpoch);
    const reengaged2 = hasReengagement(sorted, duel, p2, p1, lastCI2, lastEpoch);
    if ((reengaged1 || reengaged2) &&
        (days1 > RULES.silenceOneSidedDays || days2 > RULES.silenceOneSidedDays)) {
      duel.status = 'active';
      continue;
    }

    // Phase 3 ends an ongoing duel in place but does not mutate the active registries
    // (the loop is iterating activeDuels), so endDuel's returned effect is intentionally
    // not applied here -- matching today's behavior exactly.
    if (days1 > RULES.silenceBothDays && days2 > RULES.silenceBothDays) {
      endDuel(duel, {
        outcome: 'both-loss', winner: null, endDate: sorted[sorted.length - 1].timestamp, endEpoch: lastEpoch,
        patternId: 'P11',
        reason: 'Both silent for ' + RULES.silenceBothDays + '+ days \u2014 duel ruled no contest for both',
        postRef: buildPostRef(findLastPostInDuel(sorted, duel)),
        trace: [
          { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p1, matched: '(no check-in)', detail: '@' + p1 + ' silent ' + days1.toFixed(1) + 'd > ' + RULES.silenceBothDays },
          { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p2, matched: '(no check-in)', detail: '@' + p2 + ' silent ' + days2.toFixed(1) + 'd > ' + RULES.silenceBothDays },
        ],
      });
    } else if (days1 > RULES.silenceOneSidedDays && days2 <= RULES.silenceOneSidedDays) {
      endDuel(duel, {
        outcome: 'win', winner: p2, endDate: sorted[sorted.length - 1].timestamp, endEpoch: lastEpoch,
        patternId: 'P9', detectionMethod: 'one-sided-silence',
        reason: '@' + p1 + ' silent for ' + RULES.silenceOneSidedDays + '+ days \u2014 win by silence for @' + p2,
        postRef: buildPostRef(findLastPostBy(sorted, p2, duel)),
        trace: [
          { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p1, matched: '(no check-in)', detail: '@' + p1 + ' silent ' + days1.toFixed(1) + 'd > ' + RULES.silenceOneSidedDays + ', @' + p2 + ' active ' + days2.toFixed(1) + 'd \u2264 ' + RULES.silenceOneSidedDays },
        ],
      });
    } else if (days2 > RULES.silenceOneSidedDays && days1 <= RULES.silenceOneSidedDays) {
      endDuel(duel, {
        outcome: 'win', winner: p1, endDate: sorted[sorted.length - 1].timestamp, endEpoch: lastEpoch,
        patternId: 'P9', detectionMethod: 'one-sided-silence',
        reason: '@' + p2 + ' silent for ' + RULES.silenceOneSidedDays + '+ days \u2014 win by silence for @' + p1,
        postRef: buildPostRef(findLastPostBy(sorted, p1, duel)),
        trace: [
          { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p2, matched: '(no check-in)', detail: '@' + p2 + ' silent ' + days2.toFixed(1) + 'd > ' + RULES.silenceOneSidedDays + ', @' + p1 + ' active ' + days1.toFixed(1) + 'd \u2264 ' + RULES.silenceOneSidedDays },
        ],
      });
    } else {
      const maxSilence = Math.max(days1, days2);
      duel.status = maxSilence > RULES.silenceOneSidedDays ? 'stale' : 'active';
    }
  }

  // Phase 4: Finalize durations
  for (const duel of duels) {
    const endEpoch = duel.endEpoch || lastEpoch;
    duel.duration = Math.floor((endEpoch - duel.startEpoch) / 86400);
  }

  // Sort chronologically and assign final IDs
  duels.sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
  duels.forEach((d, i) => { d.id = i + 1; });

  return duels;
}

// recordCheckIn now lives in scripts/duel-rule (imported above).

// ===== Cadence (see scripts/cadence/) =====
// Calendar geometry and server-side counting live in the cadence module. duels.js
// only re-exports the counting surface (pipeline + tests require these names here);
// the isCheckIn detection projection stays above.
const {
  decompose, midnight, DAY_SEC, computeCadence,
  bucketizeEpochs, computeCadenceFromPosts, computeUserPostCadence,
  isoMidnight, binRanges, duelWindow,
} = require('./cadence');

// ===== User Stats =====

function computeDuelStats(duels, users) {
  const DAY_MS = 86400000;
  const lastEpoch = Date.now() / 1000;

  const stats = {};
  for (const user of users) {
    stats[user.username] = { wins: 0, losses: 0, draws: 0, points: 0, currentStreak: 0, longestDuelDuration: 0, activeDuelId: null };
  }

  for (const duel of duels) {
    const [p1, p2] = duel.participants;
    if (!stats[p1]) stats[p1] = { wins: 0, losses: 0, draws: 0, points: 0, currentStreak: 0, longestDuelDuration: 0, activeDuelId: null };
    if (!stats[p2]) stats[p2] = { wins: 0, losses: 0, draws: 0, points: 0, currentStreak: 0, longestDuelDuration: 0, activeDuelId: null };

    if (duel.duration > stats[p1].longestDuelDuration) stats[p1].longestDuelDuration = duel.duration;
    if (duel.duration > stats[p2].longestDuelDuration) stats[p2].longestDuelDuration = duel.duration;

    const weeks = Math.floor(duel.duration / RULES.weekDays);

    if (duel.status === 'active' || duel.status === 'stale') {
      stats[p1].activeDuelId = duel.id;
      stats[p2].activeDuelId = duel.id;
      const daysSince = Math.floor((lastEpoch * 1000 - new Date(duel.startDate).getTime()) / DAY_MS);
      if (daysSince > stats[p1].currentStreak) stats[p1].currentStreak = daysSince;
      if (daysSince > stats[p2].currentStreak) stats[p2].currentStreak = daysSince;
      stats[p1].points += weeks;
      stats[p2].points += weeks;
      continue;
    }

    // Ended duels
    if (duel.outcome === 'draw') {
      stats[p1].draws++; stats[p2].draws++;
      stats[p1].points += RULES.points.draw; stats[p2].points += RULES.points.draw;
    } else if (duel.outcome === 'no-contest') {
      // 0 points
    } else if (duel.outcome === 'both-loss') {
      stats[p1].losses++; stats[p2].losses++;
      stats[p1].points += RULES.points.loss; stats[p2].points += RULES.points.loss;
    } else if ((duel.outcome === 'win' || duel.outcome === 'loss') && duel.winner) {
      const loser = duel.participants.find(p => p !== duel.winner);
      if (stats[duel.winner]) { stats[duel.winner].wins++; stats[duel.winner].points += RULES.points.win; }
      if (loser && stats[loser]) { stats[loser].losses++; stats[loser].points += RULES.points.loss; }
    }

    // Weekly accrual for ended duels
    stats[p1].points += weeks;
    stats[p2].points += weeks;
  }

  return stats;
}

// ===== Public API =====

function processDuels(posts, users) {
  posts = normalizePosts(posts); // canonical authors flow to cadence + duel post refs
  const duels = computeDuels(posts);
  const lastEpoch = posts.length > 0 ? Math.max(...posts.map(p => p.epoch)) : Date.now() / 1000;

  const duelStats = computeDuelStats(duels, users);
  const userStatsMap = new Map(Object.entries(duelStats));

  for (const user of users) {
    const s = userStatsMap.get(user.username) || { wins: 0, losses: 0, draws: 0, points: 0, currentStreak: 0, longestDuelDuration: 0, activeDuelId: null };
    user.wins = s.wins;
    user.losses = s.losses;
    user.draws = s.draws;
    user.points = s.points;
    user.currentStreak = s.currentStreak;
    user.longestDuelDuration = s.longestDuelDuration;
    user.activeDuelId = s.activeDuelId;
  }

  // Compute cadences, then strip internal fields
  for (const duel of duels) {
    duel.cadence = computeCadenceFromPosts(duel, posts, lastEpoch);
    // Strip internal fields from output
    delete duel.startEpoch;
    delete duel.endEpoch;
    delete duel.checkInDates;
    delete duel.lastCheckInEpoch;
    delete duel.lastCheckInEpochByUser;
  }

  const activeDuels = duels.filter(d => d.status === 'active' || d.status === 'stale');
  return { duels, activeDuels };
}

module.exports = {
  computeDuels,
  processDuels,
  isCheckIn,
  isStart,
  isEnd,
  isConfession,
  extractParticipants,
  classifyEnd,
  classifyStart,
  bodyMentionNames,
  PATTERNS,
  computeDuelStats,
  computeCadenceFromPosts,
  computeUserPostCadence,
  bucketizeEpochs,
  decompose,
  binRanges,
  duelWindow,
  isoMidnight,
  buildPostRef,
  deriveStartReason,
  restartReason,
  THREAD_PERMALINK_BASE,
};
