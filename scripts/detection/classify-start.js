'use strict';

// classifyStart — the single authoritative start classifier. It decides start /
// no-start AND labels which Pattern (P1-P5, or the P14 directed-challenge relabel)
// fired, producing one {verdict, patternId, reason, trace} record so the verdict
// and its explanation can never disagree. The former isStart gate and classifyStart
// label were the same branch table twice; they are merged here, KEEPING isStart's
// STRICTER veto so this refactor never loosens start detection (accepts fewer, never
// more, duels). Branch order mirrors the old isStart / classifyStart order.

const { norm, parseMentionsFromBody } = require('../util.js');
const { ABORT, runBranches, traceStep, startRecord } = require('./classify-core.js');

// Derive the human-readable start Reason from post-text heuristics. Kept here (not
// in the state machine) because the directed-challenge P14 label is decided by the
// mention + duel vocabulary this function already reads.
function deriveStartReason(post) {
  const body = norm(post.body);
  const author = post.author;
  const mentions = parseMentionsFromBody(post.body).filter(m => m !== author);

  // Organizer commission: ZenMode posting a "X vs Y" or explicit commission.
  if (author === 'ZenMode' &&
      /(commission|game\s+on|begins|starts|officially|\bvs\b|can\s+duel)/i.test(body)) {
    return 'Commissioned by @' + author;
  }

  // Acceptance of a pending challenge.
  if (/\bi\s+accept\b|\bwe\s+accept\b|\bchallenge\s+accepted\b|\bi'?d\s+be\s+happy\s+to\s+duel\b/i.test(body)) {
    const other = mentions[0];
    return other ? 'Accepted challenge from @' + other : 'Accepted challenge';
  }

  // Any author commissioning a named matchup.
  if (/\bcommission/i.test(body)) {
    return 'Commissioned by @' + author;
  }

  // Challenge: a @mention plus duel/challenge vocabulary issued by the author.
  if (mentions.length > 0 && /(duel|challenge|fight|match)/i.test(body)) {
    return 'Challenge issued by @' + author;
  }

  return 'Duel started';
}

// stA: organizer commission -> P1.
function branchOrganizerCommission(ctx) {
  const { post, body } = ctx;
  if (post.author !== 'ZenMode' || post.number === 1 || post.number === 1683) return null;
  let kw = null;
  if (/commissioned/i.test(body)) kw = 'commissioned';
  if (!kw) { const m = body.match(/\bvs\b.{0,30}\b(begins|start|match|officially)/i); if (m) kw = m[0]; }
  if (!kw && /game\s+on\b/i.test(body)) kw = 'game on';
  if (!kw) { const m = body.match(/\bcan\s+duel\s+@\w+/i); if (m) kw = m[0]; }
  if (!kw) return null;
  return { patternId: 'P1', trace: [
    traceStep(post.number, post.author, kw, 'organizer commission (excludes #1, #1683)'),
  ] };
}

// stB: explicit acceptance phrases -> P2.
function branchExplicitAcceptance(ctx) {
  const { post, bodyN } = ctx;
  const patterns = [
    /\bI\s+accept\s+(the\s+)?challenge\b/i,
    /\bchallenge\s+accepted\b/i,
    /\bI\s+accept\b/i,
    /\bYes[.]?\s*Let'?s\s+(do\s+it|duel|start|begin)/i,
    /\bI\s+would\s+be\s+happy\s+to\s+duel\b/i,
    /\bour\s+duel\s+(has\s+)?(begun|started)/i,
  ];
  for (const re of patterns) {
    const m = bodyN.match(re);
    if (m) return { patternId: 'P2', trace: [
      traceStep(post.number, post.author, m[0], 'explicit acceptance'),
    ] };
  }
  return null;
}

// stC: "I'm in / ready / down / up for it" + nearby duel language from another author -> P3.
function branchContextImIn(ctx) {
  const { post, idx, posts, bodyN } = ctx;
  if (!/\bI'?m\s+(in[.!?\b]|ready|up\s+for\s+it|down)/i.test(bodyN) || bodyN.length >= 150) return null;
  // STRICT start veto, moved verbatim from the old isStart. A hedged "I'm in a/an/the/
  // this/more ..." that does not read as a firm "I'm in." is NOT a start, and it aborts
  // the whole table so a later branch can never resurrect it. This keeps start recall from
  // increasing when the gate + label merge (C2 hard constraint: accept a missed duel over
  // a phantom).
  if (/I'?m\s+in\s+(a|an|the|this|more)/i.test(bodyN) && !/I'?m\s+in[.!]/i.test(bodyN)) return ABORT;
  const recent = posts.slice(Math.max(0, idx - 5), idx);
  for (let j = recent.length - 1; j >= 0; j--) {
    const p = recent[j];
    if (p.author !== post.author && /duel|challenge|match|fight|partner/i.test(p.body)) {
      const kw = (bodyN.match(/I'?m\s+(in|ready|up for it|down)/i) || [''])[0];
      return { patternId: 'P3', trace: [
        traceStep(post.number, post.author, kw, 'length ' + bodyN.length + ' < 150'),
        traceStep(p.number, p.author, (p.body.match(/duel|challenge|match|fight|partner/i) || [''])[0],
          (idx - posts.indexOf(p)) + ' posts before, different author'),
      ] };
    }
  }
  return null;
}

// stC2: "let's do it / this / duel / fight" + a nearby proposal from another author -> P4.
function branchContextLetsDoIt(ctx) {
  const { post, idx, posts, bodyN } = ctx;
  if (!/\blet'?s\s+(do\s+(it|this)|duel|fight)\b/i.test(bodyN) || bodyN.length >= 150) return null;
  const recent = posts.slice(Math.max(0, idx - 4), idx);
  const proposals = recent.filter(p =>
    /duel|challenge|fight|match|partner|ready|available/i.test(p.body) && p.author !== post.author);
  if (proposals.length === 0) return null;
  const prevSame = recent.filter(p => p.author === post.author);
  if (prevSame.length > 0 && prevSame.some(p => /let'?s\s+do/i.test(p.body))) return null;
  const prop = proposals[proposals.length - 1];
  const kw = (bodyN.match(/let'?s\s+(do it|do this|duel|fight)/i) || [''])[0];
  return { patternId: 'P4', trace: [
    traceStep(post.number, post.author, kw, 'length ' + bodyN.length + ' < 150'),
    traceStep(prop.number, prop.author, (prop.body.match(/duel|challenge|fight|match|partner|ready|available/i) || [''])[0],
      (idx - posts.indexOf(prop)) + ' posts before, different author'),
  ] };
}

// stD: a broad self-declared start phrase -> P5.
function branchBroadPhrase(ctx) {
  const { post, bodyN } = ctx;
  let kw = null;
  if (/\blet'?s\s+duel\b/i.test(bodyN) && post.mentions && post.mentions.length > 0) kw = "let's duel + mention";
  if (!kw && /\bI'?ll\s+duel\s+(him|her|you|@)/i.test(bodyN)) kw = (bodyN.match(/I'?ll duel (him|her|you|@)/i) || [''])[0];
  if (!kw) { const m = bodyN.match(/\b(start|begin|commenc)\w*\s+(my\s+)?(first\s+)?duel\b/i); if (m) kw = m[0]; }
  if (!kw && post.author === 'ZenMode' && /\blet'?s\s+duel\b/i.test(bodyN)) kw = "let's duel";
  if (!kw) return null;
  return { patternId: 'P5', trace: [
    traceStep(post.number, post.author, kw, 'broad start phrase'),
  ] };
}

const START_BRANCHES = [
  branchOrganizerCommission,
  branchExplicitAcceptance,
  branchContextImIn,
  branchContextLetsDoIt,
  branchBroadPhrase,
];

// Classify a post as a duel start. Returns the verdict record, or null when the post
// is not a start (the caller projects null -> false).
function classifyStart(post, idx, posts) {
  const ctx = { post, idx, posts, body: post.body, bodyN: norm(post.body.trim()) };
  const label = runBranches(START_BRANCHES, ctx); // { patternId, trace } | null
  if (!label) return null;

  const reason = deriveStartReason(post);
  let patternId = label.patternId;
  let trace = label.trace;

  // Directed challenge: an author's own genuine @challenge turns a broad (non
  // commission / non acceptance) start into the P14 'Challenge issued' label. This
  // relabel lives here, where the mentions are read, not smuggled in from a Reason
  // string in the state machine (C2 user story 2).
  if (patternId !== 'P1' && patternId !== 'P2' && patternId !== 'P3' && patternId !== 'P4' &&
      reason.indexOf('Challenge issued') === 0) {
    patternId = 'P14';
    trace = [traceStep(post.number, post.author,
      reason.replace(' by @' + post.author, ''), 'directed @challenge by author')];
  }

  return startRecord({ patternId, reason, trace });
}

module.exports = { classifyStart, deriveStartReason };
