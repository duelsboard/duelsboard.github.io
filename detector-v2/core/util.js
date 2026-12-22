'use strict';

/* ============================================================================
 * detector-v2 :: core/util.js
 * ----------------------------------------------------------------------------
 * Pure post-text helpers + identity resolution. Self-contained: this file does
 * NOT import scripts/util.js or scripts/detection/* — the v2 rules are a fresh
 * take, so sharing a text layer would couple them to v1 internals. It reads no
 * clock, touches no fs, and every function is deterministic on its inputs.
 * ========================================================================== */

// Case- and space-insensitive key: lowercase with all whitespace stripped. Two
// forum spellings that differ only in case or spacing ("timonk" vs "Timonk",
// "Lou Bloom" vs "loubloom") collapse to one key, so a duel-side name parsed out
// of a vs-line ("Timonk") resolves to the same canonical author ("timonk") that
// posted, and the key joins ground-truth pairings (which use the author's own
// spelling). This mirrors v1 scripts/util.js's lowercase + no-space match.
function normalizeName(s) {
  return (s == null ? '' : String(s)).toLowerCase().replace(/\s+/g, '');
}

// Identity resolution. data/identities.json maps a canonical name to its alias
// list (deleted/renamed accounts); the corpus author set adds every real account
// spelling. Both fold into a map keyed by normalizeName() -> the canonical DISPLAY
// name, so any raw author/mention/vs-line name resolves to one stable key.
// Identities are applied FIRST, so an alias always wins over a bare author
// spelling; corpus authors only ADD names identities do not already own.
function buildAliasMap(identities, seedNames) {
  const byNorm = {};
  const fromIdentity = new Set();
  // Authoritative identity claims (canonical + aliases) are applied first and win.
  for (const [canonical, aliases] of Object.entries(identities || {})) {
    const cn = normalizeName(canonical);
    if (cn) { byNorm[cn] = canonical; fromIdentity.add(cn); }
    for (const alias of aliases || []) {
      const an = normalizeName(alias);
      if (an) { byNorm[an] = canonical; fromIdentity.add(an); }
    }
  }
  // Corpus authors fill gaps identities do not cover. Iterate sorted for a
  // deterministic winner; prefer an already-lowercase display on a seed clash.
  for (const name of [...(seedNames || [])].sort()) {
    const norm = normalizeName(name);
    if (!norm || norm in byNorm) continue;
    byNorm[norm] = name;
  }
  return byNorm;
}

// Canonical form of a forum author/mention name (unchanged if unknown).
function canon(name, aliasToCanonical) {
  if (name == null) return name;
  const norm = normalizeName(name);
  return Object.prototype.hasOwnProperty.call(aliasToCanonical, norm) ? aliasToCanonical[norm] : name;
}

const lower = (s) => (s || '').toLowerCase();
const bodyOf = (post) => (post && post.body) || '';
const textOf = (post) => lower(bodyOf(post));
const charLen = (post) => bodyOf(post).replace(/\s+/g, ' ').trim().length;

// Normalise a body for phrase matching: lowercase, whitespace collapsed. Phrase
// lists in the trees are stored already-lowercased.
function normBody(post) {
  return lower(bodyOf(post)).replace(/\s+/g, ' ').trim();
}

function matchPhrase(norm, phrases) {
  for (const p of phrases || []) { const n = lower(p); if (n && norm.includes(n)) return p; }
  return null;
}

function matchAllPhrases(norm, phrases) {
  const hits = [];
  for (const p of phrases || []) if (norm.includes(lower(p))) hits.push(p);
  return hits.length === (phrases || []).length ? hits : null;
}

function matchAny(norm, phrases) {
  const hits = [];
  for (const p of phrases || []) if (norm.includes(lower(p))) hits.push(p);
  return hits.length ? hits : null;
}

// Detect a leading check-in: body opens with a check-in marker or "day N".
function startsWithAny(norm, prefixes) {
  for (const pre of prefixes || []) if (norm.startsWith(lower(pre))) return pre;
  return null;
}

// Genuine @mentions: a mention is genuine when the mention NAME appears in the
// raw body (XenForo adds mention entries for quote headers, so a name that only
// appears in a quoted block header is a quote artifact, not a live mention).
// Returned names are canonical, de-duplicated, and never the author themself.
function genuineMentions(post, aliasToCanonical) {
  const raw = bodyOf(post);
  const author = canon(post.author, aliasToCanonical);
  const out = [];
  const seen = new Set();
  for (const m of post.mentions || []) {
    const c = canon(m.name, aliasToCanonical);
    if (c === author) continue;                    // a self mention is not an opponent
    if (seen.has(c)) continue;
    if (lower(raw).includes(lower(m.name)) || raw.includes(m.name)) {
      out.push({ name: m.name, canonical: c });
      seen.add(c);
    }
  }
  return out;
}

// All raw mention names (unfiltered) — used only to report artifacts.
function rawMentions(post, aliasToCanonical) {
  return (post.mentions || []).map(m => ({ name: m.name, canonical: canon(m.name, aliasToCanonical) }));
}

// Parse an "A vs B" line into two raw names (XenForo writes "A vs B", "A Vs @B").
// A fallback for commission lines that carry no usable @mentions: it takes the
// last word before "vs" as `a` and the first word after it as `b` (multi-word
// names are handled by the mention path, which is the primary resolver). Returns
// { a, b } of RAW names or null.
function parseVs(body) {
  const raw = body || '';
  const m = /\bvs\.?\b/i.exec(raw);
  if (!m) return null;
  const NAME = /[@\p{L}\p{M}\p{N}'’.-]+/gu;
  const before = [...raw.slice(0, m.index).matchAll(NAME)].map(x => x[0]);
  const after = [...raw.slice(m.index + m[0].length).matchAll(NAME)].map(x => x[0]);
  const strip = (s) => s.replace(/@/g, '');
  const a = before.length ? strip(before[before.length - 1]) : null;
  const b = after.length ? strip(after[0]) : null;
  if (!a || !b) return null;
  return { a, b };
}

// Corpus epochs are Unix SECONDS (post.epoch * 1000 is a valid Date), so a day is
// 86400 — not 86_400_000. Dividing a seconds-span by a millisecond span collapsed
// every gap to 0 days, which silently disabled the silence sweep and grace ladder.
const DAY_S = 24 * 60 * 60;
function daysBetween(epochA, epochB) {
  return Math.floor(Math.abs(epochB - epochA) / DAY_S);
}

// Find the most recent post by `author` (canonical) at or before `index`,
// scanning the corpus backward. Returns the post or null.
function findLastByAuthor(posts, index, authorCanonical, aliasToCanonical) {
  for (let i = index; i >= 0; i--) {
    if (canon(posts[i].author, aliasToCanonical) === authorCanonical) return posts[i];
  }
  return null;
}

module.exports = {
  buildAliasMap, canon, normalizeName,
  bodyOf, textOf, charLen, normBody,
  matchPhrase, matchAllPhrases, matchAny, startsWithAny,
  genuineMentions, rawMentions, parseVs,
  daysBetween, findLastByAuthor,
};
