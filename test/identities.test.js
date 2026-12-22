#!/usr/bin/env node
'use strict';

/*
 * Identity-alias layer (scripts/identities.js + data/identities.json).
 * Covers the three guarantees the fix must hold:
 *   (1) the canonical map resolves each known raw forum alias to its display name;
 *   (2) computeUsers MERGES a raw deleted alias into its canonical user row (single row,
 *       real profile link preserved when the canonical carries a real userId);
 *   (3) the detector never emits a raw known alias in a user row or duel participant list,
 *       and a start post authored under a deleted alias is RECOVERED instead of dropped.
 * Plus a whole-corpus guard on the committed data/views.json.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { computeDuels, processDuels } = require('../scripts/duels');
const { computeUsers } = require('../scripts/pipeline');
const {
  IDENTITY_MAP, canonicalName, isKnownAlias, aliasesOf,
  normalizePosts, augmentAuthorMap,
} = require('../scripts/identities');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name + '\n    ' + e.message); }
}

// The six raw spellings that must NEVER surface in a canonicalized output.
const RAW_ALIASES = [
  'Deleted member 520853', 'Deleted member 548426', 'Deleted Account',
  'Deleted member 560351', 'Deleted member 576876', 'Asklepios',
];

const DAY = 86400, BASE = 1700000000;
function mk(n, author, body, off, o = {}) {
  const epoch = BASE + off * DAY;
  return {
    id: n, number: n, author, userId: o.userId != null ? o.userId : 1,
    timestamp: new Date(epoch * 1000).toISOString(), epoch, body,
    mentions: (o.mentions || []).map(name => ({ name, userId: 1 })), quotes: o.quotes || [],
  };
}

console.log('Identity-alias tests:\n');

// ===== (1) the canonical map =====

test('data/identities.json holds the exact canonical identity map', () => {
  assert.deepStrictEqual(IDENTITY_MAP, {
    'Kn0wbie': ['Deleted member 520853'],
    'Goodstreak': ['Deleted member 548426'],
    'Lou Bloom': ['Deleted Account'],
    'HeartOfTheOak': ['Deleted member 560351'],
    'frostysun': ['Deleted member 576876', 'frosty sun'],
    'Polemistes': ['Asklepios'],
  });
});

test('canonicalName resolves every known alias and passes unknown / canonical names through', () => {
  assert.strictEqual(canonicalName('Deleted member 520853'), 'Kn0wbie');
  assert.strictEqual(canonicalName('Deleted member 548426'), 'Goodstreak');
  assert.strictEqual(canonicalName('Deleted Account'), 'Lou Bloom');
  assert.strictEqual(canonicalName('Deleted member 560351'), 'HeartOfTheOak');
  assert.strictEqual(canonicalName('Deleted member 576876'), 'frostysun');
  assert.strictEqual(canonicalName('Asklepios'), 'Polemistes');
  assert.strictEqual(canonicalName('Polemistes'), 'Polemistes');
  assert.strictEqual(canonicalName('ZenMode'), 'ZenMode');
  assert.strictEqual(canonicalName('a totally unrelated handle'), 'a totally unrelated handle');
  assert.strictEqual(canonicalName('asklepios'), 'Polemistes', 'resolution is case-insensitive on the alias');
});

test('isKnownAlias / aliasesOf describe the alias direction', () => {
  assert.strictEqual(isKnownAlias('Asklepios'), true);
  assert.strictEqual(isKnownAlias('Polemistes'), false, 'a canonical name is not an alias of itself');
  assert.strictEqual(isKnownAlias('ZenMode'), false);
  assert.deepStrictEqual(aliasesOf('Lou Bloom'), ['Deleted Account']);
});

test('normalizePosts shallow-copies with a canonical author, keeps originalAuthor, never mutates raw, is idempotent', () => {
  const raw = [
    { id: 1, author: 'Asklepios', body: 'x' },
    { id: 2, author: 'ZenMode', body: 'y' },
  ];
  const out = normalizePosts(raw);
  assert.deepStrictEqual(out.map(p => p.author), ['Polemistes', 'ZenMode']);
  assert.deepStrictEqual(out.map(p => p.originalAuthor), ['Asklepios', 'ZenMode']);
  assert.notStrictEqual(out[0], raw[0], 'a changed post is a copy, not the original object');
  assert.deepStrictEqual(raw.map(p => p.author), ['Asklepios', 'ZenMode'], 'the raw corpus array is untouched');
  assert.strictEqual(out[0].body, 'x', 'other fields are preserved by the shallow copy');
  const again = normalizePosts(out);
  assert.deepStrictEqual(again.map(p => p.author), ['Polemistes', 'ZenMode']);
  assert.strictEqual(again[0].originalAuthor, 'Asklepios', 'originalAuthor survives a second normalization');
});

test('augmentAuthorMap resolves an alias spelling only when the canonical author is present, and never steals a real key', () => {
  const present = new Map([['polemistes', 'Polemistes'], ['zenmode', 'ZenMode']]);
  augmentAuthorMap(present, ['Polemistes', 'ZenMode']);
  assert.strictEqual(present.get('asklepios'), 'Polemistes', 'the alias spelling maps to the present canonical');
  const absent = new Map([['zenmode', 'ZenMode']]);
  augmentAuthorMap(absent, ['ZenMode']);
  assert.strictEqual(absent.has('asklepios'), false, 'no Polemistes in the corpus -> no Asklepios mapping');
  const collide = new Map([['asklepios', 'Some Real Distinct Member']]);
  augmentAuthorMap(collide, ['Polemistes', 'ZenMode']);
  assert.strictEqual(collide.get('asklepios'), 'Some Real Distinct Member', 'an alias never steals an existing author key');
});

// ===== (2) computeUsers merges a raw deleted alias into its canonical row =====

test('computeUsers merges a raw deleted alias into the canonical user row (one row, real link kept)', () => {
  const posts = [
    mk(1, 'Deleted member 548426', 'Check in day 1', 0, { userId: 0 }),
    mk(2, 'Goodstreak', 'Check in day 2', 1, { userId: 999 }),
    mk(3, 'Deleted member 548426', 'Check in day 3', 2, { userId: 0 }),
  ];
  const users = computeUsers(posts);
  const good = users.filter(u => u.username === 'Goodstreak');
  assert.strictEqual(good.length, 1, 'exactly one Goodstreak row (alias merged in)');
  assert.strictEqual(users.find(u => u.username === 'Deleted member 548426'), undefined, 'no raw deleted row survives');
  assert.strictEqual(good[0].totalPosts, 3, 'all three posts counted under the canonical name');
  assert.strictEqual(good[0].userId, 999, 'the real userId wins over the deleted alias 0');
  assert.strictEqual(good[0].forumProfileUrl, 'https://forum.nofap.com/members/.999/', 'real profile link preserved');
});

// ===== (3) the detector: no raw alias in output; a deleted-alias start is recovered =====

test('a Duel naming a deleted-alias participant is RECOVERED under its canonical name (not dropped)', () => {
  // Before the fix a "Deleted member" named in a commission was skipped as a deleted
  // account and NO Duel formed; now it resolves to its canonical identity and pairs.
  const posts = [
    mk(100, 'ZenMode', 'Deleted member 548426 vs Bob begins. Game on!', 0, { mentions: ['Deleted member 548426', 'Bob'] }),
    mk(101, 'Deleted member 548426', 'Check in day 1', 1, { userId: 0 }),
    mk(102, 'Bob', 'Check in day 1', 1),
  ];
  const duels = computeDuels(posts);
  assert.ok(duels.length >= 1, 'the deleted-alias participant is recovered as a real Duel');
  const d = duels.find(x => x.participants.includes('Bob'));
  assert.ok(d && d.participants.includes('Goodstreak'), 'the deleted alias resolves to its canonical name: ' + JSON.stringify(d && d.participants));
  for (const a of RAW_ALIASES) assert.ok(!d.participants.includes(a), 'no raw alias in participants: ' + a);
});

test('a vs-line naming an OLD alias spelling resolves to the canonical opponent (Asklepios -> Polemistes)', () => {
  const posts = [
    mk(100, 'ZenMode', 'Alice vs Asklepios begins. Game on!', 0, { mentions: ['Alice', 'Asklepios'] }),
    mk(101, 'Alice', 'Check in day 1', 1),
    mk(102, 'Polemistes', 'Check in day 1', 1),
  ];
  const duels = computeDuels(posts);
  const d = duels.find(x => x.participants.includes('Alice'));
  assert.ok(d && d.participants.includes('Polemistes'), 'the Asklepios alias is recorded as Polemistes: ' + JSON.stringify(d && d.participants));
  assert.ok(!d.participants.includes('Asklepios'), 'the raw alias never becomes a participant');
});

// ===== whole-corpus guard on the committed data/views.json =====

test('committed data/views.json exposes no raw alias in users or duel participants', () => {
  const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8'));
  for (const u of views.users) assert.ok(!RAW_ALIASES.includes(u.username), 'raw alias user survives: ' + u.username);
  for (const d of views.duels)
    for (const p of d.participants)
      assert.ok(!RAW_ALIASES.includes(p), 'raw alias participant survives: ' + p);
  const names = new Set(views.users.map(u => u.username));
  for (const canonical of Object.keys(IDENTITY_MAP))
    assert.ok(names.has(canonical), 'canonical user row present: ' + canonical);
});

test('data/posts.json raw corpus is left unchanged (aliases still present verbatim)', () => {
  const posts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'posts.json'), 'utf8'));
  const authors = new Set(posts.map(p => p.author));
  assert.ok(authors.has('Deleted member 548426'), 'raw alias still stored in the corpus (not rewritten)');
});

console.log(`\nIdentity-alias tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
