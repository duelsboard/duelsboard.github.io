#!/usr/bin/env node
'use strict';

// ===== Constants =====

const THREAD_PERMALINK_BASE = 'https://forum.nofap.com/index.php?threads/the-duels-of-nofap-championships.359161/post-';

// Single source of truth for rule metadata. The detector imports the SAME file the
// frontend later reads (spec §4/§6). IDs are immutable; gaps allowed.
const RULES = require('../rules.json');
const RULE_BY_ID = Object.fromEntries(RULES.rules.map(r => [r.id, r]));

// ===== Helpers =====

function norm(s) {
  return s.replace(/[\u2018\u2019\u201B]/g, "'");
}

// Unicode-tolerant @mention extractor from the author's OWN text. The scraper
// already strips quoted blockquotes from `body`, so a name appearing here as
// `@Name` is a genuine mention by the author — NOT a quote-header / quoted-text
// artifact that pollutes the `mentions` metadata array (spec §5b).
function bodyMentionNames(body) {
  const out = [];
  const re = /@([\p{L}\p{N}][\p{L}\p{N}._+\-]*)/gu;
  let m;
  while ((m = re.exec(body))) {
    out.push(m[1].replace(/[.!?:;]+$/, ''));
  }
  return out;
}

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

// ===== Lifecycle event reason derivation =====

// Derive a human-readable reason for how a duel started, from post text
// heuristics. Detection branches in isStart() do not distinguish these, so we
// classify from the body/mentions of the triggering post.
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

// Reason line for a grace-period restart event. `days` = days since (re)start,
// `n` = which restart this is (1 or 2).
function restartReason(post, days, n) {
  const d = Math.max(0, Math.floor(days));
  return '@' + post.author + ' confessed within grace period (day ' + d +
    ' \u2264 3). Restart ' + n + ' of 2.';
}

// Push a restart event onto a duel and bump its restart counter. R10 grace restart.
function applyGraceRestart(duel, post, days) {
  duel.restarts++;
  duel.startEpoch = post.epoch;
  duel.startDate = post.timestamp;
  const kw = (norm(post.body.trim()).match(/\b(relaps\w*|reset|slipped|broke my streak|failed)\w*/i) || [''])[0];
  duel.restartEvents.push({
    kind: 'restart',
    ruleId: 'R10',
    reason: restartReason(post, days, duel.restarts),
    trace: [
      { postNumber: post.number, author: post.author, matched: kw, detail: 'confession by participant' },
      { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : post.number, author: duel.participants[0], matched: '(start)', detail: 'day ' + Math.max(0, Math.floor(days)) + ' \u2264 3, restart ' + duel.restarts + ' of 2' },
    ],
    post: buildPostRef(post),
    restartNumber: duel.restarts,
  });
}

// End a duel, recording both the backward-compat endPost and the endEvent.
// `post` is a raw post object (or null); it is converted to a post ref.
function setDuelEnd(duel, reason, post, ruleId, trace) {
  const ref = buildPostRef(post);
  duel.endPost = ref;
  duel.endEvent = { kind: 'end', ruleId, reason, trace: trace || [], post: ref };
}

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

function stripAtMentions(text) {
  return text.replace(/@[\w.+-]+\s*[,;:!?.\s]*[-–—:]?\s*/gi, '').trim();
}

function firstLine(body) {
  return body.split('\n')[0].trim();
}

function parseMentionsFromBody(body) {
  const matches = body.match(/@([\w.+-]+)/g);
  if (!matches) return [];
  return matches.map(m => m.slice(1));
}

function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const dp = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return dp[m][n];
}

// ===== Check-in Detection (Method C) =====

function isCheckIn(post) {
  const stripped = stripAtMentions(firstLine(post.body));
  if (/^(Re)?\s*[Cc]heck(\s?-?\s*(in|ing(\s+in)?))\b/i.test(stripped)) return true;

  const body = post.body.trim();
  if (body.length < 100 && /\bcheck[\s-]*in\b/i.test(body)) return true;
  if (/^day\s*\d+/i.test(stripped) && body.length < 200) return true;

  if (/^day\s*\d+\b/i.test(stripped)) return true;
  if (body.length < 300 && /\bchecking?\s+in\b.*\bday\s*\d+/i.test(body)) return true;

  const lines = body.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length <= 3 && lines.some(l => /^day\s*\d+\b/i.test(stripAtMentions(l)))) return true;

  if (body.length < 200 && /\b(checking\s+in|check[\s-]*in)\b/i.test(body)) {
    if (/will\s+be\s+checking|going\s+to\s+check|check\s+in\s+(if|whether|how|when)/i.test(body)) return false;
    return true;
  }

  return false;
}

// ===== Start Detection (Method C) =====

function isStart(post, idx, posts) {
  // stA: organizer commission
  if (post.author === 'ZenMode' && post.number !== 1 && post.number !== 1683) {
    const body = post.body;
    if (/commissioned/i.test(body) ||
        /\bvs\b.{0,30}\b(begins|start|match|officially)/i.test(body) ||
        /game\s+on\b/i.test(body) ||
        /\bcan\s+duel\s+@\w+/i.test(body)) {
      return true;
    }
  }

  // stB: explicit acceptance phrases
  const bodyN = norm(post.body.trim());
  const patterns = [
    /\bI\s+accept\s+(the\s+)?challenge\b/i,
    /\bchallenge\s+accepted\b/i,
    /\bI\s+accept\b/i,
    /\bYes[.]?\s*Let'?s\s+(do\s+it|duel|start|begin)/i,
    /\bI\s+would\s+be\s+happy\s+to\s+duel\b/i,
    /\bour\s+duel\s+(has\s+)?(begun|started)/i,
  ];
  if (patterns.some(re => re.test(bodyN))) return true;

  // stC: context acceptance
  if (/\bI'?m\s+(in[.!?\b]|ready|up\s+for\s+it|down)/i.test(bodyN) && bodyN.length < 150) {
    if (/I'?m\s+in\s+(a|an|the|this|more)/i.test(bodyN)) {
      if (!/I'?m\s+in[.!]/i.test(bodyN)) return false;
    }
    const recent = posts.slice(Math.max(0, idx - 5), idx);
    if (recent.some(p => /duel|challenge|match|fight|partner/i.test(p.body) && p.author !== post.author)) return true;
  }

  if (/\blet'?s\s+(do\s+(it|this)|duel|fight)\b/i.test(bodyN) && bodyN.length < 150) {
    const recent = posts.slice(Math.max(0, idx - 4), idx);
    const proposals = recent.filter(p =>
      /duel|challenge|fight|match|partner|ready|available/i.test(p.body) && p.author !== post.author
    );
    if (proposals.length > 0) {
      const prevSame = recent.filter(p => p.author === post.author);
      if (prevSame.length === 0 || !prevSame.some(p => /let'?s\s+do/i.test(p.body))) {
        return true;
      }
    }
  }

  // stD: broader patterns
  if (/\blet'?s\s+duel\b/i.test(bodyN) && post.mentions && post.mentions.length > 0) return true;
  if (/\bI'?ll\s+duel\s+(him|her|you|@)/i.test(bodyN)) return true;
  if (/\b(start|begin|commenc)\w*\s+(my\s+)?(first\s+)?duel\b/i.test(bodyN)) return true;
  if (post.author === 'ZenMode' && /\blet'?s\s+duel\b/i.test(bodyN)) return true;

  return false;
}

// Classify WHICH start branch fired, for a post already known to be a start
// (isStart returned true). Pure labeling: it never decides start/no-start.
// Returns { ruleId, trace } or null if no branch can be pinpointed (caller falls
// back to a generic start rule). Mirrors isStart's branch order.
function classifyStart(post, idx, posts) {
  const body = post.body;
  const bodyN = norm(post.body.trim());

  // stA organizer commission -> R1
  if (post.author === 'ZenMode' && post.number !== 1 && post.number !== 1683) {
    let kw = null;
    if (/commissioned/i.test(body)) kw = 'commissioned';
    if (!kw) { const m = body.match(/\bvs\b.{0,30}\b(begins|start|match|officially)/i); if (m) kw = m[0]; }
    if (!kw && /game\s+on\b/i.test(body)) kw = 'game on';
    if (!kw) { const m = body.match(/\bcan\s+duel\s+@\w+/i); if (m) kw = m[0]; }
    if (kw) {
      return { ruleId: 'R1', trace: [
        { postNumber: post.number, author: post.author, matched: kw, detail: 'organizer commission (excludes #1, #1683)' },
      ] };
    }
  }

  // stB explicit acceptance -> R2
  const accPatterns = [
    /\bI\s+accept\s+(the\s+)?challenge\b/i,
    /\bchallenge\s+accepted\b/i,
    /\bI\s+accept\b/i,
    /\bYes[.]?\s*Let'?s\s+(do\s+it|duel|start|begin)/i,
    /\bI\s+would\s+be\s+happy\s+to\s+duel\b/i,
    /\bour\s+duel\s+(has\s+)?(begun|started)/i,
  ];
  for (const re of accPatterns) {
    const m = bodyN.match(re);
    if (m) return { ruleId: 'R2', trace: [
      { postNumber: post.number, author: post.author, matched: m[0], detail: 'explicit acceptance' },
    ] };
  }

  // stC1 "I'm in / ready / down / up for it" -> R3
  if (/\bI'?m\s+(in[.!?\b]|ready|up\s+for\s+it|down)/i.test(bodyN) && bodyN.length < 150) {
    const recent = posts.slice(Math.max(0, idx - 5), idx);
    for (let j = recent.length - 1; j >= 0; j--) {
      const p = recent[j];
      if (p.author !== post.author && /duel|challenge|match|fight|partner/i.test(p.body)) {
        const kw = (bodyN.match(/I'?m\s+(in|ready|up for it|down)/i) || [''])[0];
        return { ruleId: 'R3', trace: [
          { postNumber: post.number, author: post.author, matched: kw, detail: 'length ' + bodyN.length + ' < 150' },
          { postNumber: p.number, author: p.author, matched: (p.body.match(/duel|challenge|match|fight|partner/i) || [''])[0], detail: (idx - (posts.indexOf(p))) + ' posts before, different author' },
        ] };
      }
    }
  }

  // stC2 "let's do it / duel / fight" -> R4
  if (/\blet'?s\s+(do\s+(it|this)|duel|fight)\b/i.test(bodyN) && bodyN.length < 150) {
    const recent = posts.slice(Math.max(0, idx - 4), idx);
    const proposals = recent.filter(p =>
      /duel|challenge|fight|match|partner|ready|available/i.test(p.body) && p.author !== post.author);
    if (proposals.length > 0) {
      const prevSame = recent.filter(p => p.author === post.author);
      if (prevSame.length === 0 || !prevSame.some(p => /let'?s\s+do/i.test(p.body))) {
        const prop = proposals[proposals.length - 1];
        const kw = (bodyN.match(/let'?s\s+(do it|do this|duel|fight)/i) || [''])[0];
        return { ruleId: 'R4', trace: [
          { postNumber: post.number, author: post.author, matched: kw, detail: 'length ' + bodyN.length + ' < 150' },
          { postNumber: prop.number, author: prop.author, matched: (prop.body.match(/duel|challenge|fight|match|partner|ready|available/i) || [''])[0], detail: (idx - posts.indexOf(prop)) + ' posts before, different author' },
        ] };
      }
    }
  }

  // stD broad phrase -> R5 (computeDuels may upgrade a directed-mention case to R14)
  let kw5 = null;
  if (/\blet'?s\s+duel\b/i.test(bodyN) && post.mentions && post.mentions.length > 0) kw5 = "let's duel + mention";
  if (!kw5 && /\bI'?ll\s+duel\s+(him|her|you|@)/i.test(bodyN)) kw5 = (bodyN.match(/I'?ll duel (him|her|you|@)/i) || [''])[0];
  if (!kw5) { const m = bodyN.match(/\b(start|begin|commenc)\w*\s+(my\s+)?(first\s+)?duel\b/i); if (m) kw5 = m[0]; }
  if (!kw5 && post.author === 'ZenMode' && /\blet'?s\s+duel\b/i.test(bodyN)) kw5 = "let's duel";
  if (kw5) return { ruleId: 'R5', trace: [
    { postNumber: post.number, author: post.author, matched: kw5, detail: 'broad start phrase' },
  ] };

  return null; // labeling could not pinpoint; caller uses generic fallback
}

// Literal keyword that made isEnd/classifyEnd fire (first hit, same order as isEnd).
function matchedEndKeyword(post) {
  const body = norm(post.body.trim());
  const groups = [
    /\byou\s+(win|won|take)\b/i, /\byou\s+are\s+the\s+winner\b/i, /\byou'?ve\s+(won|taken)\b/i,
    /\bi(?:'ve)?\s+(lose|lost|forfeit|concede)\b/i, /\bforfeit\b/i, /\bi\s+admit\s+my\s+(first\s+)?defeat\b/i,
    /\bvictory\s+is\s+yours\b/i, /\b(no\s*contest|call\s+it\s+a\s+draw|rule\s+it\s+a\s+(draw|no\s*contest)|it\s+(was|is)\s+a\s+draw)/i,
    /\bI\s+give\s+you\s+(this\s+)?(first\s+)?(win|victory)\b/i, /\bthis\s+(round|duel)\s+goes\s+to\s+you\b/i,
    /\bI'?m\s+out\s+of\s+the\s+duel\b/i, /\bYou\s+take\s+the\s+win\b/i, /\bI\s+cannot\s+take\s+this\s+win\b/i,
    /\bI\s+lose\s+the\s+duel\b/i, /\bending\s+of\s+the\s+duel\b/i, /\bdraw\b/i, /\bi\s+(reset|relapsed?)\b/i,
  ];
  for (const re of groups) { const m = body.match(re); if (m) return m[0]; }
  if (/relaps/i.test(body)) return 'relapse';
  return '(end)';
}

// End-detection rule id from classifyEnd's type, given whether a draw/no-contest
// phrasing is present. draw->R7, default-win->R8, else->R6 (concession).
function endRuleId(post, type) {
  if (type === 'draw') return 'R7';
  if (type === 'default-win') return 'R8';
  return 'R6';
}

// End-detection trace: the matched keyword + the participant-membership guard.
function endTrace(post, duel, matched) {
  const other = duel.participants.find(p => p !== post.author) || duel.participants.find(p => p !== duel.participants[0]);
  return [
    { postNumber: post.number, author: post.author, matched: matched || matchedEndKeyword(post), detail: 'end phrase in post' },
    { postNumber: post.number, author: post.author, matched: duel.participants.join(' vs '), detail: 'author is a participant; opponent @' + other },
  ];
}

// ===== End Detection (Method C + D) =====

function isEnd(post, idx, posts) {
  if (post.number === 1) return false;
  const body = norm(post.body.trim());

  // Negation guards
  const negations = [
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
  if (negations.some(re => re.test(body))) return false;

  // endA core
  if (/\byou\s+(win|won|take)\b/i.test(body) ||
      /\byou\s+are\s+the\s+winner\b/i.test(body) ||
      /\byou'?ve\s+(won|taken)\b/i.test(body) ||
      /\bi(?:'ve)?\s+(lose|lost|forfeit|concede)\b/i.test(body) ||
      /\bforfeit\b/i.test(body) ||
      /\bi\s+admit\s+my\s+(first\s+)?defeat\b/i.test(body) ||
      /\bvictory\s+is\s+yours\b/i.test(body)) {
    return true;
  }

  // endB
  if (/\b(no\s*contest|call\s+it\s+a\s+draw|rule\s+it\s+a\s+(draw|no\s*contest)|it\s+(was|is)\s+a\s+draw)/i.test(body) ||
      /\bI\s+give\s+you\s+(this\s+)?(first\s+)?(win|victory)\b/i.test(body) ||
      /\bthis\s+(round|duel)\s+goes\s+to\s+you\b/i.test(body) ||
      /\bI'?m\s+out\s+of\s+the\s+duel\b/i.test(body) ||
      /\bYou\s+take\s+the\s+win\b/i.test(body) ||
      /\bI\s+cannot\s+take\s+this\s+win\b/i.test(body) ||
      /\bI\s+lose\s+the\s+duel\b/i.test(body) ||
      /\bI\s*(?:'ve)?\s+lost\s+the\s+duel\b/i.test(body) ||
      /\bending\s+of\s+the\s+duel\b/i.test(body)) {
    return true;
  }

  // endC: contextual relapse
  if (/relaps/i.test(body) && body.length < 250) {
    if (/within\s*(3|three)\s*days|grace\s*period|last\s*chance|continue|restart|not\s*(yet\s*)?over/i.test(body)) return false;
    if (/(since|after|before|my\s*last|the\s*last)\s*relaps/i.test(body)) return false;
    if (/want\s+to\s+start|looking\s+for|any(one)?\s*(up|want|wish)/i.test(body)) return false;
    if (/is\s+it\s+a\s+relapse|what\s+happened.*relapse/i.test(body)) return false;
    if (/no\s+relap/i.test(body)) return false;
    if (/suppose\s+to\s+relapse/i.test(body)) return false;
    if (/we\s+can\s+(run|continue)\s*(it)?\s*(again)?/i.test(body) && !/sorry.*(duel|weak)/i.test(body)) return false;
    if (/lets?\s+(go\s+on|keep|continue)/i.test(body)) return false;
    if (body.length < 30 && !/you|win|rematch|re-?match|lose|lost|duel|round|draw/i.test(body)) return false;

    if (/rematch|re-?match|another\s*(round|go)|again|next\s*(challenge|fight|duel)/i.test(body)) return true;
    if (/lose|lost|this\s*(one|round|duel)\s*goes|the\s*winner|winner\s+of\s+this/i.test(body)) return true;
    if (/sorry.*(weak|short|end).*duel|sorry.*the\s*duel/i.test(body)) return true;
    if (/it'?s\s+over/i.test(body)) return true;
  }

  if (/\bi\s+(reset|relapsed?)\b/i.test(body) && /good\s*luck.*next\s*(fight|duel|challenge)/i.test(body)) return true;
  if (/win\s+(the\s+)?duel\s+by\s+default|Do\s+I\s+win/i.test(body)) return true;
  if (/\bdraw\b/i.test(body) && body.length < 200 && /(it'?s|was|we|shall|guess|call|rule)/i.test(body)) return true;

  // endD
  if (/\byou\s+(win|won)\b/i.test(body) && body.length < 300) {
    if (/\bnot\b.*\bwin\b/i.test(body)) return false;
    if (/\bcan\b.*\bwin\b/i.test(body)) return false;
    if (/\bno\s+(intention|way)\b/i.test(body)) return false;
    if (/\bbelieve\b|\bthink\b|\bhope\b/i.test(body)) return false;
    if (/suppose\s+to.*lose/i.test(body)) return false;
    if (/\bguess\s+you\s+are\s+the\s+winner\b.{0,30}(history|longest)/i.test(body)) return false;
    return true;
  }

  return false;
}

// ===== Draw Detection =====

function isDraw(post) {
  const body = norm(post.body.trim());
  return /\bcall\s+it\s+a\s+draw/i.test(body) ||
    /\brule\s+it\s+a\s+(draw|no\s*contest)/i.test(body) ||
    /\bit'?s\s+(a\s+)?draw/i.test(body) ||
    /\bno\s*contest\b/i.test(body) ||
    /\b(both|we\s+both)\s+(relapsed|lost|failed)/i.test(body) ||
    /\bshall\s+we\s+(call\s+it\s+)?a\s+draw/i.test(body) ||
    /\bit\s+(was|is)\s+a\s+draw/i.test(body);
}

// ===== Grace Period Confession =====

function isConfession(post) {
  const body = norm(post.body.trim());
  if (body.length > 250) return false;
  if (!/\b(relaps|reset|slipped|broke\s+my\s+streak|failed)\w*/i.test(body)) return false;
  if (/\b(you\s+win|I\s+forfeit|I\s+concede|admit\s+my\s+defeat)\b/i.test(body)) return false;
  return true;
}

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
      if (rawRight && rawRight !== p1) return [p1, rawRight];
      return null;
    }
    if (p2 && !p1) {
      // Symmetric: genuine raw @mention on the left, else reject (spec §5a).
      const rawLeft = leftWords[leftWords.length - 1] && leftWords[leftWords.length - 1].startsWith('@') ? leftWords[leftWords.length - 1].slice(1) : null;
      if (rawLeft && rawLeft !== p2) return [p2, rawLeft];
      return null;
    }
    // If neither resolves but both sides look like @mentions, use them directly
    if (!p1 && !p2 && leftWords.length > 0 && rightWords.length > 0) {
      const rawL = leftWords[leftWords.length - 1];
      const rawR = rightWords[0];
      if (rawL.startsWith('@') && rawR.startsWith('@')) {
        const nameL = rawL.slice(1);
        const nameR = rawR.slice(1);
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
    if (mn === author) continue;
    if (mentionedUsers.includes(mn)) continue;
    if (body.includes('@' + mn)) mentionedUsers.push(mn);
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
  for (let i = recent.length - 1; i >= 0; i--) {
    const p = recent[i];
    if (p.author === author) continue;

    // Direct: they genuinely @mentioned us in their OWN text + duel language
    // (metadata mentions are quote-header-prone, so require body corroboration).
    const mentionsAuthor = bodyMentionNames(p.body).some(m => resolveName(m) === author) ||
                           (p.mentions || []).some(m => m.name === author && p.body.includes('@' + author));
    if (mentionsAuthor && /duel|challenge|fight|match|partner|ready|want/i.test(p.body)) {
      return [author, p.author];
    }

    // Indirect: within last 4 posts, "challenge/duel you" pattern
    if (i >= recent.length - 4 && /(?:challenge|duel|fight)\s+(you|@)/i.test(p.body)) {
      return [author, p.author];
    }

    // Last 3 posts: different user with duel language (not organizer unless we are organizer)
    if (i >= recent.length - 3 && /duel|challenge|fight|match|partner/i.test(p.body)) {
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

  return null;
}

// ===== End Type Classification =====

function classifyEnd(post) {
  const body = norm(post.body.trim());

  if (/\bcall\s+it\s+a\s+draw/i.test(body) ||
      /\brule\s+it\s+a\s+(draw|no\s*contest)/i.test(body) ||
      /\bit'?s\s+(a\s+)?draw/i.test(body) ||
      /\bno\s*contest\b/i.test(body) ||
      /\b(both|we\s+both)\s+(relapsed|lost|failed)/i.test(body) ||
      /\bshall\s+we\s+(call\s+it\s+)?a\s+draw/i.test(body) ||
      /\bit\s+(was|is)\s+a\s+draw/i.test(body)) {
    return 'draw';
  }

  if (/\bi(?:'ve)?\s+(lose|lost|forfeit|concede)\b/i.test(body) ||
      /\bforfeit\b/i.test(body) ||
      /\bi\s+admit\s+my\s+(first\s+)?defeat\b/i.test(body) ||
      /\bI\s+lose\s+the\s+duel\b/i.test(body) ||
      /\bI\s+give\s+you\s+(this\s+)?(first\s+)?(win|victory)\b/i.test(body) ||
      /\bthis\s+(round|duel)\s+goes\s+to\s+you\b/i.test(body) ||
      /\bI'?m\s+out\s+of\s+the\s+duel\b/i.test(body) ||
      /\bI\s+cannot\s+take\s+this\s+win\b/i.test(body)) {
    return 'concession';
  }

  if (/\byou\s+(win|won|take)\b/i.test(body) ||
      /\byou\s+are\s+the\s+winner\b/i.test(body) ||
      /\byou'?ve\s+(won|taken)\b/i.test(body) ||
      /\bvictory\s+is\s+yours\b/i.test(body) ||
      /\bYou\s+take\s+the\s+win\b/i.test(body)) {
    return 'concession';
  }

  if (/relaps/i.test(body) && body.length < 250) {
    if (/rematch|re-?match|another\s*(round|go)|again|next\s*(challenge|fight|duel)/i.test(body) ||
        /lose|lost|this\s*(one|round|duel)\s*goes|the\s*winner|winner\s+of\s+this/i.test(body) ||
        /sorry.*(weak|short|end).*duel|sorry.*the\s*duel/i.test(body) ||
        /it'?s\s+over/i.test(body)) {
      return 'concession';
    }
  }

  if (/\bi\s+(reset|relapsed?)\b/i.test(body) && /good\s*luck.*next\s*(fight|duel|challenge)/i.test(body)) return 'concession';
  if (/win\s+(the\s+)?duel\s+by\s+default|Do\s+I\s+win/i.test(body)) return 'default-win';

  return 'unknown';
}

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

function computeDuels(posts) {
  const sorted = [...posts].sort((a, b) => a.epoch - b.epoch);

  // Phase 1: Label all posts
  const labels = sorted.map((post, idx) => ({
    isCheckIn: isCheckIn(post),
    isStart: isStart(post, idx, sorted),
    isEnd: isEnd(post, idx, sorted),
  }));

  // Phase 2: Process chronologically
  const duels = [];
  const activeDuels = [];
  const userActiveDuel = {}; // username → duel
  let nextId = 1;

  for (let i = 0; i < sorted.length; i++) {
    const post = sorted[i];
    const label = labels[i];

    // --- Start detection ---
    if (label.isStart) {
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

        // For weaker detection methods (context-based), require both users
        // to be free of active duels. This prevents FP from cancelling real duels.
        const weakDetection = !/\bvs\b/i.test(post.body) && !(post.mentions && post.mentions.length > 0) &&
                             !parseMentionsFromBody(post.body).length &&
                             post.author !== 'ZenMode';
        if (weakDetection) {
          // Only create if neither participant has an active duel
          if (userActiveDuel[p1] || userActiveDuel[p2]) continue;
        } else {
          // Strong detection (organizer, mentions, vs): auto-cancel old duels
          for (const p of [p1, p2]) {
            const existing = userActiveDuel[p];
            if (existing && existing.status !== 'ended') {
              existing.status = 'ended';
              existing.outcome = 'no-contest';
              existing.endDate = post.timestamp;
              existing.winner = null;
              setDuelEnd(existing, 'Superseded by a new duel for @' + p, findLastPostInDuel(sorted, existing), 'R13', [
                { postNumber: post.number, author: post.author, matched: 'new duel @' + p1 + ' vs @' + p2, detail: 'supersedes active duel for @' + p + ' (strong detection)' },
              ]);
              delete userActiveDuel[p];
              const idx = activeDuels.indexOf(existing);
              if (idx !== -1) activeDuels.splice(idx, 1);
            }
          }
        }

        // Deterministic rule attribution + trace for the start event.
        const reason = deriveStartReason(post);
        const cls = classifyStart(post, i, sorted);
        let ruleId = cls && cls.ruleId ? cls.ruleId : null;
        let trace = cls && cls.trace ? cls.trace.slice() : null;
        // Directed-challenge start (author's own genuine @challenge) -> proposal R14.
        if (ruleId && ruleId !== 'R1' && ruleId !== 'R2' && ruleId !== 'R3' && ruleId !== 'R4' &&
            reason.indexOf('Challenge issued') === 0) {
          ruleId = 'R14';
          trace = [{ postNumber: post.number, author: post.author, matched: reason.replace(' by @' + post.author, ''), detail: 'directed @challenge by author' }];
        }
        if (!ruleId) ruleId = 'R5';
        if (!trace || trace.length === 0) {
          trace = [{ postNumber: post.number, author: post.author, matched: reason.toLowerCase(), detail: 'start detected' }];
        }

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
          startEvent: { kind: 'start', ruleId, reason, trace, post: buildPostRef(post) },
          endEvent: null,
          restartEvents: [],
        };

        duels.push(duel);
        activeDuels.push(duel);
        userActiveDuel[p1] = duel;
        userActiveDuel[p2] = duel;

        if (label.isCheckIn && post.author !== 'ZenMode') {
          recordCheckIn(duel, post);
        }
        continue;
      }
    }

    // --- End detection ---
    if (label.isEnd) {
      const duel = findDuelForPost(post, activeDuels);
      if (duel) {
        const endType = classifyEnd(post);

        // Grace-period restart check
        if (endType === 'concession' && isConfession(post)) {
          const daysSinceStart = (post.epoch - duel.startEpoch) / 86400;
          if (daysSinceStart <= 3 && duel.restarts < 2) {
            applyGraceRestart(duel, post, daysSinceStart);
            continue;
          } else if (duel.restarts >= 2 && daysSinceStart <= 3) {
            // 3rd grace confession → the confessor loses
            const winner = duel.participants.find(p => p !== post.author);
            duel.status = 'ended';
            duel.outcome = 'win';
            duel.winner = winner;
            duel.endDate = post.timestamp;
            duel.endEpoch = post.epoch;
            setDuelEnd(duel, '@' + post.author + ' used all 2 grace restarts', post, 'R12', [
              { postNumber: post.number, author: post.author, matched: (norm(post.body.trim()).match(/\b(relaps\w*|reset|slipped|broke my streak|failed)\w*/i) || [''])[0], detail: 'confession by participant' },
              { postNumber: post.number, author: post.author, matched: 'restarts=2', detail: 'day ' + Math.max(0, Math.floor(daysSinceStart)) + ' \u2264 3 with both restarts used \u2192 confessor loses' },
            ]);
            for (const p of duel.participants) delete userActiveDuel[p];
            const aidx = activeDuels.indexOf(duel);
            if (aidx !== -1) activeDuels.splice(aidx, 1);
            continue;
          }
        }

        switch (endType) {
          case 'draw':
            duel.status = 'ended';
            duel.outcome = 'draw';
            duel.winner = null;
            duel.endDate = post.timestamp;
            duel.endEpoch = post.epoch;
            setDuelEnd(duel, 'Called a draw', post, 'R7', endTrace(post, duel));
            for (const p of duel.participants) delete userActiveDuel[p];
            { const aidx = activeDuels.indexOf(duel); if (aidx !== -1) activeDuels.splice(aidx, 1); }
            break;
          case 'concession':
            const w = duel.participants.find(p => p !== post.author);
            duel.status = 'ended';
            duel.outcome = 'win';
            duel.winner = w || duel.participants[0];
            duel.endDate = post.timestamp;
            duel.endEpoch = post.epoch;
            setDuelEnd(duel, 'Concession by @' + post.author, post, 'R6', endTrace(post, duel));
            for (const p of duel.participants) delete userActiveDuel[p];
            { const aidx = activeDuels.indexOf(duel); if (aidx !== -1) activeDuels.splice(aidx, 1); }
            break;
          case 'default-win':
            const dw = duel.participants.find(p => p !== post.author);
            duel.status = 'ended';
            duel.outcome = 'win';
            duel.winner = dw || duel.participants[0];
            duel.endDate = post.timestamp;
            duel.endEpoch = post.epoch;
            setDuelEnd(duel, 'Win by default for @' + (dw || duel.participants[0]), post, 'R8', endTrace(post, duel));
            for (const p of duel.participants) delete userActiveDuel[p];
            { const aidx = activeDuels.indexOf(duel); if (aidx !== -1) activeDuels.splice(aidx, 1); }
            break;
          default:
            if (duel.participants.includes(post.author)) {
              const uw = duel.participants.find(p => p !== post.author);
              duel.status = 'ended';
              duel.outcome = 'win';
              duel.winner = uw;
              duel.endDate = post.timestamp;
              duel.endEpoch = post.epoch;
              setDuelEnd(duel, 'Concession by @' + post.author, post, 'R6', endTrace(post, duel));
              for (const p of duel.participants) delete userActiveDuel[p];
              { const aidx = activeDuels.indexOf(duel); if (aidx !== -1) activeDuels.splice(aidx, 1); }
            }
            break;
        }
        continue;
      }
    }

    // --- Grace-period confession (independent of end detection) ---
    // A confession that was NOT caught by end detection (excluded by "grace period"/"continue" guards)
    // can still trigger a grace-period restart if within 3 days of start.
    if (!label.isEnd && !label.isStart && isConfession(post)) {
      const duel = findDuelForPost(post, activeDuels);
      if (duel && duel.participants.includes(post.author)) {
        const daysSinceStart = (post.epoch - duel.startEpoch) / 86400;
        if (daysSinceStart <= 3 && duel.restarts < 2) {
          applyGraceRestart(duel, post, daysSinceStart);
          continue;
        } else if (duel.restarts >= 2 && daysSinceStart <= 3) {
          // 3rd grace confession → confessor loses
          const winner = duel.participants.find(p => p !== post.author);
          duel.status = 'ended';
          duel.outcome = 'win';
          duel.winner = winner;
          duel.endDate = post.timestamp;
          duel.endEpoch = post.epoch;
          setDuelEnd(duel, '@' + post.author + ' used all 2 grace restarts', post, 'R12', [
            { postNumber: post.number, author: post.author, matched: (norm(post.body.trim()).match(/\b(relaps\w*|reset|slipped|broke my streak|failed)\w*/i) || [''])[0], detail: 'confession by participant (non-end path)' },
            { postNumber: post.number, author: post.author, matched: 'restarts=2', detail: 'day ' + Math.max(0, Math.floor(daysSinceStart)) + ' \u2264 3 with both restarts used \u2192 confessor loses' },
          ]);
          for (const p of duel.participants) delete userActiveDuel[p];
          { const aidx = activeDuels.indexOf(duel); if (aidx !== -1) activeDuels.splice(aidx, 1); }
          continue;
        }
      }
    }

    // --- Check-ins ---
    if (label.isCheckIn) {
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

    if (days1 > 14 && days2 > 14) {
      duel.status = 'ended';
      duel.outcome = 'both-loss';
      duel.winner = null;
      duel.endDate = sorted[sorted.length - 1].timestamp;
      duel.endEpoch = lastEpoch;
      setDuelEnd(duel, 'Both silent for 14+ days \u2014 duel ruled no contest for both', findLastPostInDuel(sorted, duel), 'R11', [
        { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p1, matched: '(no check-in)', detail: '@' + p1 + ' silent ' + days1.toFixed(1) + 'd > 14' },
        { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p2, matched: '(no check-in)', detail: '@' + p2 + ' silent ' + days2.toFixed(1) + 'd > 14' },
      ]);
    } else if (days1 > 7 && days2 <= 7) {
      duel.status = 'ended';
      duel.outcome = 'win';
      duel.winner = p2;
      duel.endDate = sorted[sorted.length - 1].timestamp;
      duel.endEpoch = lastEpoch;
      duel.detectionMethod = 'one-sided-silence';
      setDuelEnd(duel, '@' + p1 + ' silent for 7+ days \u2014 win by silence for @' + p2, findLastPostBy(sorted, p2, duel), 'R9', [
        { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p1, matched: '(no check-in)', detail: '@' + p1 + ' silent ' + days1.toFixed(1) + 'd > 7, @' + p2 + ' active ' + days2.toFixed(1) + 'd \u2264 7' },
      ]);
    } else if (days2 > 7 && days1 <= 7) {
      duel.status = 'ended';
      duel.outcome = 'win';
      duel.winner = p1;
      duel.endDate = sorted[sorted.length - 1].timestamp;
      duel.endEpoch = lastEpoch;
      duel.detectionMethod = 'one-sided-silence';
      setDuelEnd(duel, '@' + p2 + ' silent for 7+ days \u2014 win by silence for @' + p1, findLastPostBy(sorted, p1, duel), 'R9', [
        { postNumber: duel.startEvent.post ? duel.startEvent.post.postNumber : null, author: p2, matched: '(no check-in)', detail: '@' + p2 + ' silent ' + days2.toFixed(1) + 'd > 7, @' + p1 + ' active ' + days1.toFixed(1) + 'd \u2264 7' },
      ]);
    } else {
      const maxSilence = Math.max(days1, days2);
      duel.status = maxSilence > 7 ? 'stale' : 'active';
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

function recordCheckIn(duel, post) {
  const author = post.author;
  duel.checkInCount++;
  duel.checkInsByUser[author] = (duel.checkInsByUser[author] || 0) + 1;
  if (duel.checkInDates[author]) duel.checkInDates[author].push(post.epoch);
  duel.lastCheckIn = post.timestamp;
  duel.lastCheckInEpoch = post.epoch;
  duel.lastCheckInBy = author;
  duel.lastCheckInByUser[author] = post.timestamp;
  duel.lastCheckInEpochByUser[author] = post.epoch;
}

// ===== Tempo cascade (bucketize into days / weeks / months / years) =====

// Adaptive "cap-and-roll" cascade. Trailing windows, most-recent at the finest
// scale; older time rolls up one level and is never dropped.
//   days   : last 7 calendar days
//   weeks  : last 4 full 7-day weeks before the day window
//   months : last 12 calendar months before the week window
//   years  : all remaining older calendar years
//
// `epochs` is an array of epoch MILLISECONDS. `refEpoch` is epoch SECONDS used
// as "now". Returns right-aligned integer-count arrays (newest last). Coarser
// scales (months/years) are omitted entirely when there is no data to fill them.
//
// Returns { recentDays, weeks, months, years, hasData }.
function bucketizeEpochs(epochs, refEpoch) {
  const DAY = 86400000;
  const ref = new Date(refEpoch * 1000);
  // Anchor to local midnight of the reference day so day/week bins are calendar-aligned.
  const refDay = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate()).getTime();
  const dayWindowStart = refDay - 6 * DAY;   // start of the last-7-days window
  const weekWindowStart = dayWindowStart - 4 * 7 * DAY;

  const days = new Array(7).fill(0);
  const subDay = [];   // epochs older than the day window
  for (const ms of epochs) {
    if (ms >= dayWindowStart) {
      const idx = Math.min(6, Math.max(0, Math.floor((ms - dayWindowStart) / DAY)));
      days[idx]++;
    } else {
      subDay.push(ms);
    }
  }

  // Weeks: 7-day slots tiled backwards, slot 0 = [dayWindowStart-7d, dayWindowStart).
  const weekHist = {};        // slot -> count (slot 0..3)
  const preWeek = [];         // epochs older than the week window (roll to months)
  let maxWeekSlot = -1;
  for (const ms of subDay) {
    const slot = Math.floor((dayWindowStart - ms - 1) / (7 * DAY));
    if (slot >= 0 && slot < 4) {
      weekHist[slot] = (weekHist[slot] || 0) + 1;
      if (slot > maxWeekSlot) maxWeekSlot = slot;
    } else {
      preWeek.push(ms);
    }
  }
  // weeks array: length = oldest populated slot + 1 (trailing-leading-empty trim),
  // right-aligned so index (len-1) is slot 0.
  const weeks = [];
  for (let s = maxWeekSlot; s >= 0; s--) weeks.push(weekHist[s] || 0);

  // Months: calendar-month bins for epochs older than the week window, capped at
  // 12 months back from the week-window boundary. Older rolls to years.
  const regionEnd = new Date(weekWindowStart);
  const regionMonthIdx = regionEnd.getFullYear() * 12 + regionEnd.getMonth();
  const monthHist = {};       // back(0..) -> count
  const preMonth = [];        // epochs older than the 12-month window (roll to years)
  let maxMonthBack = -1;
  for (const ms of preWeek) {
    const d = new Date(ms);
    const back = regionMonthIdx - (d.getFullYear() * 12 + d.getMonth());
    if (back >= 0 && back < 12) {
      monthHist[back] = (monthHist[back] || 0) + 1;
      if (back > maxMonthBack) maxMonthBack = back;
    } else {
      preMonth.push(ms);
    }
  }
  const months = [];
  for (let b = maxMonthBack; b >= 0; b--) months.push(monthHist[b] || 0);

  // Years: all remaining older calendar years.
  const yearHist = {};
  for (const ms of preMonth) {
    const y = new Date(ms).getFullYear();
    yearHist[y] = (yearHist[y] || 0) + 1;
  }
  const years = [];
  if (preMonth.length) {
    let minYear = Infinity;
    for (const ms of preMonth) { const y = new Date(ms).getFullYear(); if (y < minYear) minYear = y; }
    const maxYear = Math.max(...preMonth.map(ms => new Date(ms).getFullYear()));
    for (let y = minYear; y <= maxYear; y++) years.push(yearHist[y] || 0);
  }

  const out = { recentDays: days };
  if (weeks.length) out.weeks = weeks;
  if (months.length) out.months = months;
  if (years.length) out.years = years;
  out.hasData = epochs.length > 0;
  return out;
}

// ===== Duel-window tempo geometry (v10 spec §3/§10) =====
// SINGLE SOURCE for the pipeline (counts) AND the client renderer (tooltip
// labels). The byte-identical twin of `decompose` also lives in app.js and a
// parity test in test/duel-window.test.js locks the two together so counts and
// labels can never drift. Epoch SECONDS in.

const DAY = 86400;
const midnight = sec => {
  const d = new Date(sec * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

// ISO string for the LOCAL-midnight instant of `sec` (epoch seconds). Round-trips
// exactly through new Date(iso).getTime()/1000 for the client's decompose().
function isoMidnight(sec) {
  return new Date(midnight(sec)).toISOString();
}

// Contiguous [start,end) ms ranges per scale, oldest->newest, for span
// [startSec,endSec]. Verbatim §10 reference — MUST stay byte-identical to app.js.
function decompose(startSec, endSec) {
  const dayMs = DAY * 1000, startD = midnight(startSec), endD = midnight(endSec);
  let monthsCal = 0;
  for (let n = 1; n < 10000; n++) { const t = new Date(startD); t.setMonth(t.getMonth() + n);
    if (t.getTime() <= endD) monthsCal = n; else break; }
  const years = Math.floor(monthsCal / 12), months = monthsCal % 12;
  const startAfter = new Date(startD); startAfter.setMonth(startAfter.getMonth() + monthsCal);
  let remDays = 0; if (startAfter.getTime() <= endD)
    remDays = Math.round((endD - startAfter.getTime()) / dayMs) + 1;
  const weeks = Math.floor(remDays / 7), days = remDays - weeks * 7;

  const wRS = startAfter.getTime(), dRS = wRS + weeks * 7 * dayMs;
  const dayRanges = [], weekRanges = [];
  for (let i = 0; i < days; i++) dayRanges.push([dRS + i * dayMs, dRS + (i + 1) * dayMs]);
  for (let i = 0; i < weeks; i++) weekRanges.push([wRS + i * 7 * dayMs, wRS + (i + 1) * 7 * dayMs]);

  const mRS = new Date(startAfter); mRS.setMonth(mRS.getMonth() - months);
  const monthRanges = []; { let c = new Date(mRS);
    for (let i = 0; i < months; i++) { const a = c.getTime(); const n = new Date(c); n.setMonth(n.getMonth() + 1);
      monthRanges.push([a, n.getTime()]); c = n; } }

  const yearRanges = []; { const y0 = new Date(startD).getFullYear(),
      yE = new Date(mRS.getTime()).getFullYear(), mrs = mRS.getTime();
    for (let yy = y0; yy <= yE; yy++) { const a = Math.max(startD, new Date(yy, 0, 1).getTime());
      const b = Math.min(mrs, new Date(yy + 1, 0, 1).getTime()); if (b > a) yearRanges.push([a, b]); } }
  return { yearRanges, monthRanges, weekRanges, dayRanges };
}

// Count each check-in epoch (seconds) into the [start,end) range (ms) that holds it.
function binRanges(checkinSecs, ranges) {
  return ranges.map(([a, b]) => checkinSecs.reduce((n, t) => n + (t * 1000 >= a && t * 1000 < b ? 1 : 0), 0));
}

// The duel's own check-in window (§2): bounds are the first/last check-in of the
// participants, aligned to local midnight. `live` duels extend the right edge to
// board `now` (a grey trail to today); ended duels stop at the last check-in.
// `checkinSecs` is the caller's already-range-filtered list of check-in epochs.
function duelWindow(checkinSecs, status, nowSec) {
  if (!checkinSecs.length) return null;          // -> render nothing
  let first = Infinity, last = -Infinity;
  for (const t of checkinSecs) { if (t < first) first = t; if (t > last) last = t; }
  const live = status === 'active' || status === 'stale';
  return { left: first, right: live ? nowSec : last, live };
}

// Build the per-duel, per-author tempo schema (v10 §7): the DUEL-anchored
// window + per-author integer count arrays whose LENGTHS already encode the §3
// decomposition. Every row shares one bucket layout (§5); only intensities
// differ. Returns null when the duel has no check-ins (renderer draws nothing).
function computeSparklineFromPosts(duel, posts, refEpoch) {
  const D = 86400;
  const duelStart = duel.startEpoch || new Date(duel.startDate).getTime() / 1000;
  const duelEnd = duel.endEpoch || (duel.endDate ? new Date(duel.endDate).getTime() / 1000 : refEpoch);

  // Range-filtered check-in epochs per author (§5: within the duel, author ∈ P).
  const byAuthor = {};
  for (const p of duel.participants) byAuthor[p] = [];
  const allSecs = [];
  for (const post of posts) {
    if (post.epoch < duelStart) continue;
    if (post.epoch > duelEnd + D) continue;
    if (!duel.participants.includes(post.author)) continue;
    if (!isCheckIn(post)) continue;
    if (!byAuthor[post.author]) byAuthor[post.author] = [];
    byAuthor[post.author].push(post.epoch);
    allSecs.push(post.epoch);
  }

  const win = duelWindow(allSecs, duel.status, refEpoch);
  if (!win) return null;

  const R = decompose(win.left, win.right);
  const authors = duel.participants.slice();
  for (const a of Object.keys(byAuthor)) if (!authors.includes(a)) authors.push(a);

  const result = { window: { startIso: isoMidnight(win.left), endIso: isoMidnight(win.right), live: win.live } };
  const scales = [['years', 'yearRanges'], ['months', 'monthRanges'], ['weeks', 'weekRanges'], ['recentDays', 'dayRanges']];
  for (const [key, rangesKey] of scales) {
    const ranges = R[rangesKey];
    if (!ranges.length) continue;                 // scale present only when length>0
    const byUser = {};
    for (const a of authors) byUser[a] = binRanges(byAuthor[a] || [], ranges);
    result[key] = byUser;
  }
  return result;
}

// Build the per-user thread activity schema (§8b): that user's ALL posts in the
// thread (not only check-ins) from their first post → now, bucketed by the same
// cascade. Returns { firstPostDate, recentDays, weeks, months, years }.
function computeUserActivity(username, posts, refEpoch) {
  const epochs = [];
  let first = null;
  for (const post of posts) {
    if (post.author !== username) continue;
    if (first === null || post.epoch < first) first = post.epoch;
    epochs.push(post.epoch * 1000);
  }
  if (first === null) return null;
  const b = bucketizeEpochs(epochs, refEpoch);
  const activity = { firstPostDate: new Date(first * 1000).toISOString() };
  activity.recentDays = b.recentDays;
  if (b.weeks) activity.weeks = b.weeks;
  if (b.months) activity.months = b.months;
  if (b.years) activity.years = b.years;
  return activity;
}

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

    const weeks = Math.floor(duel.duration / 7);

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
      stats[p1].points += 1; stats[p2].points += 1;
    } else if (duel.outcome === 'no-contest') {
      // 0 points
    } else if (duel.outcome === 'both-loss') {
      stats[p1].losses++; stats[p2].losses++;
      stats[p1].points -= 1; stats[p2].points -= 1;
    } else if ((duel.outcome === 'win' || duel.outcome === 'loss') && duel.winner) {
      const loser = duel.participants.find(p => p !== duel.winner);
      if (stats[duel.winner]) { stats[duel.winner].wins++; stats[duel.winner].points += 3; }
      if (loser && stats[loser]) { stats[loser].losses++; stats[loser].points -= 1; }
    }

    // Weekly accrual for ended duels
    stats[p1].points += weeks;
    stats[p2].points += weeks;
  }

  return stats;
}

// ===== Public API =====

function processDuels(posts, users) {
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

  // Compute sparklines, then strip internal fields
  for (const duel of duels) {
    duel.sparkline = computeSparklineFromPosts(duel, posts, lastEpoch);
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
  isDraw,
  isConfession,
  extractParticipants,
  classifyEnd,
  classifyStart,
  bodyMentionNames,
  RULES,
  computeDuelStats,
  computeSparklineFromPosts,
  computeUserActivity,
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
