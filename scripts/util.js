'use strict';

// Shared post-text helpers, the single home for the small text utilities the
// detection classifiers AND the (unchanged) attribution code both reuse. Lives
// here so the regexes/norm are copied once, not re-typed into every detector.
// Copied verbatim from scripts/duels.js (C2 relocated them, did not rewrite).

// Normalise the three curly-apostrophe variants to a plain ASCII apostrophe so
// downstream regexes can match a single '.
function norm(s) {
  return s.replace(/[\u2018\u2019\u201B]/g, "'");
}

// First line of a post body with trailing whitespace cut.
function firstLine(body) {
  return body.split('\n')[0].trim();
}

// Unicode-tolerant @mention extractor from the author's OWN text. The scraper
// already strips quoted blockquotes from `body`, so a name appearing here as
// `@Name` is a genuine mention by the author - NOT a quote-header / quoted-text
// artifact that pollutes the `mentions` metadata array (spec 5b).
function bodyMentionNames(body) {
  const out = [];
  const re = /@([\p{L}\p{N}][\p{L}\p{N}._+\-]*)/gu;
  let m;
  while ((m = re.exec(body))) {
    out.push(m[1].replace(/[.!?:;]+$/, ''));
  }
  return out;
}

// Remove "@name" mentions (and trailing punctuation/space) so line-leading
// checks look at the real message text, not the greeting.
function stripAtMentions(text) {
  return text.replace(/@[\w.+-]+\s*[,;:!?.\s]*[-–—:]?\s*/gi, '').trim();
}

// ASCII @mention tokens (names with no spaces) from a body, leading '@' cut off.
function parseMentionsFromBody(body) {
  const matches = body.match(/@([\w.+-]+)/g);
  if (!matches) return [];
  return matches.map(m => m.slice(1));
}

// Resolve a GLUED mention token: a body @-token where the target author name is fused
// to the following word with no space (e.g. "@luxtorpedayou" -> "luxtorpeda"). Returns the
// real author a >=6-char lowercased token starts with, else null. Bounded: (1) min length
// keeps it off short word prefixes; (2) the corpus has no author that is a proper prefix of
// another (verified), so the match is unambiguous; (3) it is only consulted for a token that
// ALREADY failed exact / no-space / compact / edit-distance<=2 resolution, so it relaxes ONLY
// the boundary between the name and the text glued after it - it never pulls a name out of a
// quoted-post header (the fail-closed genuinelyMentions rule is untouched).
function gluedAuthorPrefix(token, authorNames) {
  if (!token || !authorNames || !authorNames.length) return null;
  const low = String(token).toLowerCase().replace(/\s+/g, '');
  if (low.length < 6) return null;
  let best = null;
  for (const name of authorNames) {
    const a = String(name).toLowerCase().replace(/\s+/g, '');
    if (a.length >= 5 && a.length < low.length && low.startsWith(a)) {
      if (!best || a.length > best.length) best = { name, length: a.length };
    }
  }
  return best ? best.name : null;
}

// Levenshtein distance, short-circuited to 99 when the lengths already differ by
// more than 2 (the fuzzy name matcher only ever accepts distance <= 2).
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

module.exports = {
  norm,
  firstLine,
  gluedAuthorPrefix,
  bodyMentionNames,
  stripAtMentions,
  parseMentionsFromBody,
  editDistance,
};
