'use strict';

// classifyEnd — the one authoritative end classifier. The old code encoded the end
// keyword groups THREE times (isEnd gate, classifyEnd type, matchedEndKeyword trace)
// and they drifted. They are merged here: the same regex set both gates "is this an
// end?" and decides the end type + the matched literal, so a verdict and its Trace
// can never disagree.
//
// Structure: (1) a gate that reproduces the old isEnd decision EXACTLY (post #1 +
// negation guards + the positive keyword groups incl. the guarded contextual-relapse
// path and the "sorry" exception on the continue guard) — it returns null exactly where
// the old isEnd returned false, so end RECALL is neither widened nor narrowed; the one
// branch dropped is endD, provably unreachable behind END_A's `you (win|won|take)`;
// (2) a typed pass that is the old classifyEnd decision, capturing the
// literal that actually fired its branch; (3) when the gate is an end but no typed
// branch pinned a type, the honest residual type 'unknown' (the caller's forced-P6
// residual policy is untouched).

const { norm } = require('../util.js');
const { runBranches, traceStep } = require('./classify-core.js');

// endType -> pattern id. draw -> P7, default-win -> P8, concession / residual -> P6.
const PATTERN_BY_TYPE = { draw: 'P7', 'default-win': 'P8', concession: 'P6', unknown: 'P6' };

// Negation guards (verbatim from the old isEnd): a phrase that reads like an end but
// is about hoping/believing/never winning, etc. — none of these is an end.
const NEGATIONS = [
  /\b(not|never|don'?t|won'?t|didn'?t|no\s+intention)\b.{0,25}(let|going\s+to\s+let|make|make\s+sure)\b.{0,25}\b(win|winning)\b/i,
  /\bno\s+(intention|plans?|desire|way)\b.{0,30}\bwin/i,
  /suppose\s+to\s+relapse\s+to\s+lose/i,
  /\bbelieve\b.{0,40}\bwin\b/i,
  /\bthink\b.{0,40}\bwin\b/i,
  /\bwon'?t\s+(really\s+)?(create|make|bring)\b/i,
  /\bI\s+lost\s+my\s+(fire|hope|way|weight|mind|faith|touch|inner)\b/i,
  /\byou\s+(win|won)\b.{0,30}(and\s+(agree|decided|chose)|wasn'?t|right\?|right\s*\?)/i,
  /\bI\s+guess\s+you\s+are\s+the\s+winner\b.{0,30}(history|longest|one\s+of)/i,
];

// The positive keyword groups that make an end post fire, in the old isEnd order.
// Also used to name the matched literal when the end type is the residual 'unknown'.
const END_A = [
  /\byou\s+(win|won|take)\b/i, /\byou\s+are\s+the\s+winner\b/i, /\byou'?ve\s+(won|taken)\b/i,
  /\bi(?:'ve)?\s+(lose|lost|forfeit|concede)\b/i, /\bforfeit\b/i, /\bi\s+admit\s+my\s+(first\s+)?defeat\b/i,
  /\bvictory\s+is\s+yours\b/i,
];
const END_B = [
  /\b(no\s*contest|call\s+it\s+a\s+draw|rule\s+it\s+a\s+(draw|no\s*contest)|it\s+(was|is)\s+a\s+draw)/i,
  /\bI\s+give\s+you\s+(this\s+)?(first\s+)?(win|victory)\b/i, /\bthis\s+(round|duel)\s+goes\s+to\s+you\b/i,
  /\bI'?m\s+out\s+of\s+the\s+duel\b/i, /\bYou\s+take\s+the\s+win\b/i, /\bI\s+cannot\s+take\s+this\s+win\b/i,
  /\bI\s+lose\s+the\s+duel\b/i, /\bI\s*(?:'ve)?\s+lost\s+the\s+duel\b/i, /\bending\s+of\s+the\s+duel\b/i,
];

// Guards on the contextual-relapse end path (verbatim from old isEnd endC): a relapse
// that talks about grace / continuing / asking / hypotheticals is NOT settling a duel.
// Each is a predicate, not a bare regex, because guard 7 is conditional in the old gate.
const RELAPSE_FALSE = [
  body => /within\s*(3|three)\s*days|grace\s*period|last\s*chance|continue|restart|not\s*(yet\s*)?over/i.test(body),
  body => /(since|after|before|my\s*last|the\s*last)\s*relaps/i.test(body),
  body => /want\s+to\s+start|looking\s+for|any(one)?\s*(up|want|wish)/i.test(body),
  body => /is\s+it\s+a\s+relapse|what\s+happened.*relapse/i.test(body),
  body => /no\s+relap/i.test(body),
  body => /suppose\s+to\s+relapse/i.test(body),
  // "we can run/continue it again" reads as a continuation, NOT a settling — UNLESS the
  // author also concedes ("sorry … duel/weak"), which is itself an end. This exception is
  // verbatim from old isEnd (main duels.js:398); dropping it would tighten end recall.
  body => /we\s+can\s+(run|continue)\s*(it)?\s*(again)?/i.test(body) && !/sorry.*(duel|weak)/i.test(body),
  body => /lets?\s+(go\s+on|keep|continue)/i.test(body),
];
// The four sub-conditions that make a guarded relapse an end (old isEnd endC + classifyEnd).
const RELAPSE_TRUE = [
  /rematch|re-?match|another\s*(round|go)|again|next\s*(challenge|fight|duel)/i,
  /lose|lost|this\s*(one|round|duel)\s*goes|the\s*winner|winner\s+of\s+this/i,
  /sorry.*(weak|short|end).*duel|sorry.*the\s*duel/i,
  /it'?s\s+over/i,
];

// isEnd gate: returns true exactly where the old isEnd returned true (the provably-dead
// endD branch is dropped; see the note at the end).
function endGate(post, body) {
  if (post.number === 1) return false;
  if (NEGATIONS.some(re => re.test(body))) return false;

  if (END_A.some(re => re.test(body))) return true;
  if (END_B.some(re => re.test(body))) return true;

  // endC: contextual relapse — guarded, then the true conditions.
  if (/relaps/i.test(body) && body.length < 250) {
    if (RELAPSE_FALSE.some(veto => veto(body))) return false;
    if (body.length < 30 && !/you|win|rematch|re-?match|lose|lost|duel|round|draw/i.test(body)) return false;
    if (RELAPSE_TRUE.some(re => re.test(body))) return true;
  }

  if (/\bi\s+(reset|relapsed?)\b/i.test(body) && /good\s*luck.*next\s*(fight|duel|challenge)/i.test(body)) return true;
  if (/win\s+(the\s+)?duel\s+by\s+default|Do\s+I\s+win/i.test(body)) return true;
  if (/\bdraw\b/i.test(body) && body.length < 200 && /(it'?s|was|we|shall|guess|call|rule)/i.test(body)) return true;

  // endD from the old isEnd is dropped: it only fires on a `you (win|won)` post, and
  // END_A's `you (win|won|take)` already returned true for every such post above, so it
  // was provably unreachable. Dropping it cannot change the gate's boolean result.

  return false;
}

// The first positive-group literal that fired, in old-isEnd order — the matched name
// for the residual 'unknown' end (the end phrase that made the gate fire).
function endGateMatched(body) {
  for (const re of [...END_A, ...END_B, /\bdraw\b/i, /\bi\s+(reset|relapsed?)\b/i]) {
    const m = body.match(re);
    if (m) return m[0];
  }
  if (/relaps/i.test(body)) return 'relapse';
  return '(end)';
}

// classifyEnd's typed pass (verbatim classifyEnd), each branch carrying the literal
// that actually fired it. First match wins, in classifyEnd's type order.
function firstMatch(body, groups) {
  for (const re of groups) { const m = body.match(re); if (m) return m[0]; }
  return null;
}

function branchDraw(ctx) {
  const { body } = ctx;
  const m = firstMatch(body, [
    /\bcall\s+it\s+a\s+draw/i, /\brule\s+it\s+a\s+(draw|no\s*contest)/i, /\bit'?s\s+(a\s+)?draw/i,
    /\bno\s*contest\b/i, /\b(both|we\s+both)\s+(relapsed|lost|failed)/i, /\bshall\s+we\s+(call\s+it\s+)?a\s+draw/i,
    /\bit\s+(was|is)\s+a\s+draw/i,
  ]);
  if (!m) return null;
  return { endType: 'draw', matched: m };
}

function branchConcessionCore(ctx) {
  const { body } = ctx;
  const m = firstMatch(body, [
    /\bi(?:'ve)?\s+(lose|lost|forfeit|concede)\b/i, /\bforfeit\b/i, /\bi\s+admit\s+my\s+(first\s+)?defeat\b/i,
    /\bI\s+lose\s+the\s+duel\b/i, /\bI\s+give\s+you\s+(this\s+)?(first\s+)?(win|victory)\b/i,
    /\bthis\s+(round|duel)\s+goes\s+to\s+you\b/i, /\bI'?m\s+out\s+of\s+the\s+duel\b/i, /\bI\s+cannot\s+take\s+this\s+win\b/i,
  ]);
  if (!m) return null;
  return { endType: 'concession', matched: m };
}

function branchConcessionOffer(ctx) {
  const { body } = ctx;
  const m = firstMatch(body, [
    /\byou\s+(win|won|take)\b/i, /\byou\s+are\s+the\s+winner\b/i, /\byou'?ve\s+(won|taken)\b/i,
    /\bvictory\s+is\s+yours\b/i, /\bYou\s+take\s+the\s+win\b/i,
  ]);
  if (!m) return null;
  return { endType: 'concession', matched: m };
}

function branchRelapseConcession(ctx) {
  const { body } = ctx;
  if (!/relaps/i.test(body) || body.length >= 250) return null;
  const m = firstMatch(body, RELAPSE_TRUE);
  if (!m) return null;
  return { endType: 'concession', matched: m };
}

function branchResetGoodLuck(ctx) {
  const { body } = ctx;
  if (!/\bi\s+(reset|relapsed?)\b/i.test(body) || !/good\s*luck.*next\s*(fight|duel|challenge)/i.test(body)) return null;
  return { endType: 'concession', matched: (body.match(/\bi\s+(reset|relapsed?)\b/i) || [''])[0] };
}

function branchDefaultWin(ctx) {
  const { body } = ctx;
  const m = body.match(/win\s+(the\s+)?duel\s+by\s+default|Do\s+I\s+win/i);
  if (!m) return null;
  return { endType: 'default-win', matched: m[0] };
}

const END_BRANCHES = [
  branchDraw,
  branchConcessionCore,
  branchConcessionOffer,
  branchRelapseConcession,
  branchResetGoodLuck,
  branchDefaultWin,
];

// Classify a post as a duel end. Returns the verdict record, or null when the post
// is not an end (the caller projects null -> false; the residual 'unknown' still ends
// a duel via the caller's forced-P6 concession policy, which lives in the state machine).
function classifyEnd(post) {
  const body = norm(post.body.trim());
  if (!endGate(post, body)) return null;

  const typed = runBranches(END_BRANCHES, { post, body });
  const endType = typed ? typed.endType : 'unknown';
  const matched = typed ? typed.matched : endGateMatched(body);

  return {
    verdict: 'end',
    endType,
    patternId: PATTERN_BY_TYPE[endType],
    matched,
    trace: [traceStep(post.number, post.author, matched, 'end phrase in post')],
  };
}

module.exports = { classifyEnd };
