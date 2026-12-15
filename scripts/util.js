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
  bodyMentionNames,
  stripAtMentions,
  parseMentionsFromBody,
  editDistance,
};
