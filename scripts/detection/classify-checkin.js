'use strict';

// classifyCheckIn — the check-in detector as one ordered branch table (was the
// boolean isCheckIn, Method C). Returns { matched, trace } for a recognised check-in,
// or null when the post is not one (the caller projects null -> false). The branch
// order and conditions are kept verbatim so check-in cadence counts are unchanged.

const { stripAtMentions, firstLine } = require('../util.js');
const { runBranches, traceStep } = require('./classify-core.js');

function branchCheckPrefix(ctx) {
  const { post, stripped } = ctx;
  const m = stripped.match(/^(Re)?\s*[Cc]heck(\s?-?\s*(in|ing(\s+in)?))\b/i);
  if (!m) return null;
  return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'check-in prefix on first line')] };
}

function branchShortCheckIn(ctx) {
  const { post, body } = ctx;
  if (body.length >= 100) return null;
  const m = body.match(/\bcheck[\s-]*in\b/i);
  if (!m) return null;
  return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'short post with check-in')] };
}

function branchDayPrefixShort(ctx) {
  const { post, stripped, body } = ctx;
  const m = stripped.match(/^day\s*\d+/i);
  if (!m || body.length >= 200) return null;
  return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'Day N first line, short post')] };
}

function branchDayPrefix(ctx) {
  const { post, stripped } = ctx;
  const m = stripped.match(/^day\s*\d+\b/i);
  if (!m) return null;
  return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'Day N first line')] };
}

function branchCheckingInDayLong(ctx) {
  const { post, body } = ctx;
  if (body.length >= 300) return null;
  const m = body.match(/\bchecking?\s+in\b.*\bday\s*\d+/i);
  if (!m) return null;
  return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'checking in ... Day N')] };
}

function branchDayLineFew(ctx) {
  const { post, body } = ctx;
  const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length > 3) return null;
  for (const l of lines) {
    const m = stripAtMentions(l).match(/^day\s*\d+\b/i);
    if (m) return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'a "Day N" line in a few-line post')] };
  }
  return null;
}

// Short post with a check-in phrase — but NOT a future-plan hedge ("will be checking in").
function branchShortPhrase(ctx) {
  const { post, body } = ctx;
  if (body.length >= 200) return null;
  const m = body.match(/\b(checking\s+in|check[\s-]*in)\b/i);
  if (!m) return null;
  if (/will\s+be\s+checking|going\s+to\s+check|check\s+in\s+(if|whether|how|when)/i.test(body)) return null;
  return { matched: m[0], trace: [traceStep(post.number, post.author, m[0], 'short post, check-in phrase, no future-plan hedge')] };
}

const CHECKIN_BRANCHES = [
  branchCheckPrefix,
  branchShortCheckIn,
  branchDayPrefixShort,
  branchDayPrefix,
  branchCheckingInDayLong,
  branchDayLineFew,
  branchShortPhrase,
];

function classifyCheckIn(post) {
  const ctx = {
    post,
    stripped: stripAtMentions(firstLine(post.body)),
    body: post.body.trim(),
  };
  return runBranches(CHECKIN_BRANCHES, ctx); // { matched, trace } | null
}

module.exports = { classifyCheckIn };
