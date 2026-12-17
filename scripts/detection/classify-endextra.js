#!/usr/bin/env node
'use strict';

// classify-endextra — two EXTRA end signals the state machine consults that the
// existing classifyEnd gate provably cannot fire on, because their phrasing is
// deliberately suppressed by classifyEnd's relapse / continue / "within 3 days"
// guards (those guards keep an in-grace CONFESSION from ending a Duel). These two
// signals are the DUAL of that suppression: they recognise the cases where the
// author is NOT claiming grace but is ENDing the Duel.
//
//   * Grace-expiry loss  - a participant who took a break and now declares the grace
//     window has CLOSED ("the 3 days are over, so the Duel counts"): the restart clock
//     they were relying on has run out, so this Settles the Duel as a loss for the
//     confessor. classifyEnd cannot see it (its relapse guard vetoes "within 3 days"),
//     and classifyConfession only restarts INSIDE the window — an out-of-window, explicitly
//     declared expiry falls between the two. Distinct from the P12 restart-count exhaustion
//     (which is time-anchored to the last restart and count-anchored to maxRestarts); this
//     fires on the author's OWN declaration regardless of how many restarts were used.
//
//   * Mid-stream silence accusation - a participant publicly naming their opponent as
//     long-silent ("@opp you've been silent for a week"). The end-of-data silence sweep is
//     anchored to the LAST post in the whole corpus, so a duel that is won mid-stream (the
//     opponent went quiet weeks before the thread's final post) never ends until data runs
//     out. This signal lets such a Duel end AT the accusation post.
//
// Both are SIGNALS ONLY. Whether either becomes an End is owned by the state machine, which
// additionally requires a resolvable active Duel the author PARTICIPATES in, the accused to
// genuinely be the duel opponent (genuine @mention), the silence to clear RULES thresholds,
// and (for the silence signal) the end-of-data re-engagement veto to be clean. Nothing here
// names a new opponent or creates a Duel, so it cannot mint a phantom on its own.

const { norm } = require('../util.js');
const { classifyCheckIn } = require('./classify-checkin.js');

const CONFESSION_EXCLUDE = /\b(you\s+win|I\s+forfeit|I\s+concede|admit\s+my\s+defeat)\b/i;

// A participant declaring the grace window over after a break. Two halves are required:
// (1) an explicit "grace / N days are over (elapsed)" declaration; (2) a break admission
// (PMO / relapse / reset / slipped / failed / broke my streak) the expiry is about.
const GRACE_OVER_RE = /\b(?:the\s+|my\s+|that\s+)?(?:3|three|grace)[\s-]*(?:days?|period)?\b[^.?!]{0,18}?\b(?:are|is|'?s)?\s*(?:now\s+)?(?:over|done|up|finished|elapsed|passed)\b/i;
const BREAK_RE = /\b(?:pmo\w*|relaps\w*|reset|slip\w*|fail\w*|broke\s+my\s+streak|fell)\b/i;

// Classify an explicit grace-expiry loss declaration. Returns { matched } or null.
function classifyGraceExpiry(post) {
  const body = norm((post.body || '').trim());
  if (!body || body.length > 250) return null;
  if (!GRACE_OVER_RE.test(body)) return null;
  if (!BREAK_RE.test(body)) return null;
  if (CONFESSION_EXCLUDE.test(body)) return null;
  return { matched: (body.match(GRACE_OVER_RE) || [''])[0] };
}

// A participant accusing their opponent of being silent for a week / weeks / N days.
const SILENCE_ACCUSE_RE = /\b(?:silent|quiet|still|gone|absent)\b[^.?!]{0,15}?\bfor\s+(?:a\s+|an\s+|\d+\s+|the\s+|two\s+|three\s+|couple\s*\(?\s*of\s*\)?\s*|few\s+)?(?:week|month|day)s?/i;
const SILENCE_HAVENOT_RE = /\b(?:have|has|had)?\s*'?n(?:'?t|o)\s+(?:been\s+)?(?:posting|checking|writing|responding|around|heard\s+from)\b[^.?!]{0,15}?\bfor\s+(?:a\s+|an\s+|\d+\s+|the\s+|two\s+|three\s+|week|month|day)/i;

// Classify a silence-accusation signal (does NOT resolve the opponent; the caller couples
// it to a genuine @mention of the duel opponent). Returns { matched } or null.
function classifySilenceAccusation(post) {
  const body = norm((post.body || '').trim());
  if (!body || body.length > 250) return null;
  let m = body.match(SILENCE_ACCUSE_RE);
  if (!m) m = body.match(SILENCE_HAVENOT_RE);
  if (!m) return null;
  // Self-silence ("I / I've / I have been silent") is the AUTHOR describing themselves, which is
  // a CONFESSION, not an accusation of the opponent - drop it. The opponent accusation reads as
  // second/third person ("you('ve) been silent", "@opp silent"). Guard: if the clause right
  // before the match is led by a first-person pronoun, it is self-silence.
  const idx = body.toLowerCase().indexOf(m[0].toLowerCase());
  const clause = body.slice(0, idx).split(/[.?!]/).pop();
  if (/\bi(?:\s+(?:have|had|am|'?ve|'?m)|\b)/i.test(clause)) return null;
  return { matched: m[0] };
}

module.exports = { classifyGraceExpiry, classifySilenceAccusation };
