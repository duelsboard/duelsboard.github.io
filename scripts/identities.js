'use strict';

// Identity resolution: the single home for forum-account ALIAS normalization.
//
// A member whose account was renamed/deleted still appears in the raw thread under
// the OLD spelling (e.g. "Deleted member 548426", "Asklepios"). Left raw, those posts
// (a) become noisy standalone "user" rows and (b) DROP or MIS-PAIR duels, because the
// detector reads post authors verbatim. This module collapses every raw alias to its
// canonical display name so the detector treats one person as one person.
//
// The canonical map lives in data/identities.json (the committed data file shared with
// the pipeline); the map key is the canonical display name, the value the list of raw
// forum spellings that resolve to it. Ids here are display names, NOT immutable P# ids.
const IDENTITY_MAP = require('../data/identities.json');

// canonical display name -> its raw aliases (a copy, so callers can't mutate the map).
const CANONICAL_TO_ALIASES = new Map(
  Object.entries(IDENTITY_MAP).map(([canonical, aliases]) => [canonical, aliases.slice()])
);

// any known spelling (canonical OR alias), lowercased -> the canonical display name.
const SPELLING_TO_CANONICAL = new Map();
for (const [canonical, aliases] of CANONICAL_TO_ALIASES) {
  SPELLING_TO_CANONICAL.set(canonical.toLowerCase(), canonical);
  for (const alias of aliases) SPELLING_TO_CANONICAL.set(alias.toLowerCase(), canonical);
}

// Resolve a display name to its canonical form. Unknown names (and non-strings) pass
// through unchanged, so this is safe to call on every author/mention defensively.
function canonicalName(name) {
  if (typeof name !== 'string') return name;
  const hit = SPELLING_TO_CANONICAL.get(name.toLowerCase());
  return hit || name;
}

// True when `name` is a known RAW alias (not already a canonical display name).
function isKnownAlias(name) {
  return typeof name === 'string'
    && SPELLING_TO_CANONICAL.has(name.toLowerCase())
    && SPELLING_TO_CANONICAL.get(name.toLowerCase()) !== name;
}

// The raw aliases a canonical display name subsumes (empty when it is not a canonical key).
function aliasesOf(name) {
  const hit = CANONICAL_TO_ALIASES.get(canonicalName(name));
  return hit ? hit.slice() : [];
}

// The lowercase / no-space / letter-digit-compact spellings the author-lookup map keys on
// (kept in lockstep with the map built in scripts/duels.js name resolution).
function nameVariants(name) {
  const lower = String(name).toLowerCase();
  const out = new Set([lower]);
  out.add(lower.replace(/\s+/g, ''));
  out.add(lower.replace(/(\w)\s+(\d)/g, '$1$2'));
  return out;
}

// Shallow-copy one post with its author canonicalized, preserving the raw author on
// `originalAuthor`. Idempotent: re-normalizing an already-canonical post keeps the FIRST
// raw author, so normalizePosts can run at every detector entry without corrupting it.
function normalizePost(post) {
  const copy = Object.assign({}, post);
  if (copy.originalAuthor === undefined) copy.originalAuthor = post.author;
  copy.author = canonicalName(post.author);
  return copy;
}

// Shallow-copied posts with every `author` canonicalized (raw corpus is never mutated).
function normalizePosts(posts) {
  return posts.map(normalizePost);
}

// Register the alias spellings of every canonical author ACTUALLY PRESENT in `authorList`
// into a name-resolution map, so a body @mention of the OLD spelling ("@Asklepios")
// resolves to the canonical display name. Guarded two ways: (1) the canonical must appear
// among the corpus authors (an alias never invents a participant who never posted), and
// (2) an existing real-author key is never overwritten (an alias spelling never steals a
// distinct member). This is the ONLY relaxation the identity layer adds to name matching.
function augmentAuthorMap(map, authorList) {
  const present = new Set(authorList);
  for (const [canonical, aliases] of CANONICAL_TO_ALIASES) {
    if (!present.has(canonical)) continue;
    for (const alias of aliases) {
      for (const variant of nameVariants(alias)) {
        if (!map.has(variant)) map.set(variant, canonical);
      }
    }
  }
  return map;
}

module.exports = {
  IDENTITY_MAP,
  canonicalName,
  isKnownAlias,
  aliasesOf,
  normalizePost,
  normalizePosts,
  augmentAuthorMap,
};
