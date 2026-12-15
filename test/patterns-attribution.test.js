#!/usr/bin/env node
'use strict';

/*
 * Tests for the pattern-attribution + detection-bug-fix backend half (spec §4-§7).
 * Covers: unresolved-opponent → no duel; quote-header mention contamination;
 * end post by a non-participant; conditional commission without acceptance;
 * every regenerated views.json lifecycle event carries a valid patternId + trace;
 * and patterns.json schema integrity. Runs under plain Node.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { computeDuels, extractParticipants, PATTERNS } = require('../scripts/duels');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

// ===== Synthetic post helpers (same shape as duels.test.js) =====
const DAY = 86400;
const BASE_EPOCH = 1700000000;
function makePost(number, author, body, offsetDays, opts = {}) {
  const epoch = BASE_EPOCH + offsetDays * DAY;
  const ts = new Date(epoch * 1000).toISOString();
  const mentions = (opts.mentions || []).map(name => ({ name, userId: 1 }));
  const quotes = opts.quotes || [];
  return { id: number, number: number + 10, author, userId: 1, timestamp: ts, epoch, body, mentions, quotes };
}

const pk = d => d.participants.slice().sort().join(' vs ');

console.log('Pattern attribution + detection bug-fix tests:\n');

// ===== Bug (a): unresolved second opponent must NOT fall back to the author =====
test('Bug A: "X vs <unresolvable>" commission does not pair the post author', () => {
  // The real evidence case: "Toni7 vs sold snake 582" broke the fuzzy matcher,
  // p2=null, and the old code substituted the author (ZenMode) → bogus duel.
  const posts = [
    makePost(1, 'ZenMode', 'Match commissioned: Toni7 vs sold snake 582', 0, { mentions: ['Toni7'] }),
    makePost(2, 'Toni7', 'Check in. Day 1', 1),
    makePost(3, 'Toni7', 'Check in. Day 2', 2),
  ];
  const parts = extractParticipants(posts[0], 0, posts);
  assert.strictEqual(parts, null, 'extractParticipants must return null when the 2nd name is unresolvable');
  const duels = computeDuels(posts);
  assert.ok(!duels.some(d => pk(d) === 'Toni7 vs ZenMode'), 'no phantom "Toni7 vs ZenMode" duel');
  assert.strictEqual(duels.length, 0, 'no duel created from an unresolvable commission');
});

test('Bug A: a "vs" line naming a non-poster with @ does not substitute the author', () => {
  // "@Lou Bloom Vs @Toni7" where Lou Bloom never posts → reject, do not use ZenMode.
  const posts = [
    makePost(1, 'ZenMode', 'Match commissioned!\n\n@Lou Bloom Vs @Toni7', 0, { mentions: ['Lou Bloom', 'Toni7'], quotes: [{ author: 'Toni7' }] }),
    makePost(2, 'Toni7', 'Check in. Day 1', 1),
    makePost(3, 'Toni7', 'Check in. Day 2', 2),
  ];
  const duels = computeDuels(posts);
  assert.ok(!duels.some(d => pk(d) === 'Toni7 vs ZenMode'), 'no phantom "Toni7 vs ZenMode" duel');
});

// ===== Bug (b): quote-header / quoted-text mentions must not pick the opponent =====
test('Bug B: an acceptance with only quoted-text mentions uses real context, not the artifact', () => {
  const posts = [
    makePost(1, 'ZenMode', '@timonk vs @KOmega match commissioned', 0, { mentions: ['timonk', 'KOmega'] }),
    // timonk genuinely @mentions KOmega with duel language.
    makePost(2, 'timonk', 'As @KOmega is online, I would duel you. Let me know if you accept', 3),
    // KOmega accepts. No genuine @mention in the body; metadata carries a
    // quoted-text third-party name + the author (quote-header contamination).
    makePost(3, 'KOmega', "I accept, let's rematch. I want my win back", 4, {
      mentions: ['randomThird', 'KOmega'], quotes: [{ author: 'timonk' }],
    }),
  ];
  const parts = extractParticipants(posts[2], 2, posts);
  assert.ok(parts, 'a pair is found from genuine context');
  assert.ok(!parts.includes('randomThird'), 'quoted-text mention must not become the opponent: ' + parts);
  assert.deepStrictEqual(parts.slice().sort(), ['KOmega', 'timonk'], 'opponent is the genuine context party');
});

// ===== Bug (c): an end post by a NON-participant must not end a duel =====
test('Bug C: a "you win / I forfeit" post by a non-participant does not end the duel', () => {
  const posts = [
    makePost(1, 'ZenMode', '@Alice vs @Bob match commissioned', 0, { mentions: ['Alice', 'Bob'] }),
    makePost(2, 'Alice', 'Check in. Day 1', 1),
    makePost(3, 'Bob', 'Check in. Day 1', 1.5),
    // Unrelated poster (not a participant) — overlaps the duel only by a mention.
    makePost(4, 'Charlie', 'You win, I forfeit — great duel @Alice', 2),
  ];
  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 1, 'the Alice/Bob duel exists');
  const duel = duels[0];
  assert.notStrictEqual(duel.winner, 'Alice', 'Alice must not be declared winner via Charlie');
  const reason = duel.endEvent && duel.endEvent.reason ? duel.endEvent.reason : '';
  assert.ok(!/Concession by @Charlie/.test(reason), 'Charlie must not register as a concession: ' + reason);
});

test('Bug C: a genuine participant concession still ends the duel', () => {
  const posts = [
    makePost(1, 'ZenMode', '@Alice vs @Bob match commissioned', 0, { mentions: ['Alice', 'Bob'] }),
    makePost(2, 'Alice', 'Check in. Day 1', 1),
    makePost(3, 'Bob', 'You win, I forfeit.', 2),
  ];
  const duel = computeDuels(posts)[0];
  assert.strictEqual(duel.outcome, 'win');
  assert.strictEqual(duel.winner, 'Alice', 'participant concession still ends it normally');
});

// ===== Bug (d): a conditional commission without the named party accepting =====
test('Bug D: conditional "if X accepts, game on" with no acceptance by X creates no duel', () => {
  const posts = [
    makePost(1, 'ZenMode', 'Cool if carol accepts then its game on', 0, { mentions: ['carol9', 'ZenMode'], quotes: [{ author: 'luxtorpeda' }] }),
    makePost(2, 'carol9', 'hi all, not sure I can commit yet', 1), // NOT an acceptance
    makePost(3, 'Distractor', 'Great to see everyone back!', 1.5),
  ];
  const duels = computeDuels(posts);
  assert.strictEqual(duels.length, 0, 'no duel from an unaccepted conditional commission');
});

// ===== patterns.json schema integrity =====
test('patterns.json parses; every pattern has id/group/name/shortDesc/longDesc', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'patterns.json'), 'utf8');
  const data = JSON.parse(raw);
  assert.strictEqual(typeof data.version, 'number', 'patterns.json has numeric version');
  assert.ok(Array.isArray(data.patterns) && data.patterns.length > 0, 'patterns[] present');
  const groups = new Set(['start', 'proposal', 'concession', 'draw', 'restart', 'cancel', 'silence', 'checkin']);
  const ids = new Set();
  for (const r of data.patterns) {
    assert.ok(/^R\d+$/.test(r.id), 'pattern id format R<number>: ' + r.id);
    assert.ok(!ids.has(r.id), 'pattern ids unique, dup: ' + r.id);
    ids.add(r.id);
    assert.ok(groups.has(r.group), `pattern ${r.id} group in allowed set, got ${r.group}`);
    assert.ok(typeof r.name === 'string' && r.name.length > 0, `pattern ${r.id} has name`);
    assert.ok(typeof r.shortDesc === 'string' && r.shortDesc.length > 0, `pattern ${r.id} has shortDesc`);
    assert.ok(typeof r.longDesc === 'string' && r.longDesc.length > 0, `pattern ${r.id} has longDesc`);
  }
});

test('patterns.json covers every outcome group the detector emits', () => {
  const groups = new Set(PATTERNS.patterns.map(r => r.group));
  for (const g of ['start', 'proposal', 'concession', 'draw', 'restart', 'cancel', 'silence', 'checkin']) {
    assert.ok(groups.has(g), `group "${g}" is represented in patterns.json`);
  }
});

// ===== Regenerated views.json: every lifecycle event carries valid patternId + trace =====
function collectEvents(d) {
  return [d.startEvent, d.endEvent, ...(d.restartEvents || [])].filter(Boolean);
}

test('every lifecycle event in views.json has a valid patternId, non-empty trace, and reason', () => {
  const patternIds = new Set(PATTERNS.patterns.map(r => r.id));
  const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8'));
  assert.ok(views.duels.length > 0, 'views.json has duels');
  let seen = 0;
  for (const d of views.duels) {
    assert.ok(d.startEvent, `duel ${d.id} has startEvent`);
    assert.strictEqual(d.startEvent.kind, 'start', `duel ${d.id} startEvent.kind`);
    assert.ok(Array.isArray(d.restartEvents), `duel ${d.id} has restartEvents array`);
    for (const e of collectEvents(d)) {
      seen++;
      assert.ok(e.patternId && patternIds.has(e.patternId), `duel ${d.id} event ${e.kind} patternId ${e.patternId} exists in patterns.json`);
      assert.ok(Array.isArray(e.trace) && e.trace.length > 0, `duel ${d.id} event ${e.kind} has non-empty trace`);
      for (const t of e.trace) {
        assert.ok(typeof t.author === 'string', 'trace entry has author');
        assert.ok('detail' in t, 'trace entry has detail');
      }
      assert.ok(typeof e.reason === 'string' && e.reason.length > 0, `duel ${d.id} event ${e.kind} has reason`);
    }
  }
  assert.ok(seen >= 27, 'saw lifecycle events across the board, got ' + seen);
});

test('patternId attribution is deterministic across repeated runs of the real posts.json', () => {
  const posts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'posts.json'), 'utf8'));
  const signature = duels => duels.map(d =>
    collectEvents(d).map(e => `${d.id}:${e.kind}:${e.patternId}:${JSON.stringify(e.trace)}`).join('|')
  ).join('\n');
  const a = signature(computeDuels(posts));
  const b = signature(computeDuels(posts));
  assert.strictEqual(a, b, 'two runs produce identical patternId + trace output');
  assert.ok(/R\d+/.test(a), 'signature contains pattern ids');
});

// ===== Confirmed bug phantoms are gone from views.json =====
test('views.json no longer contains the known phantom duels from the bugs', () => {
  const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8'));
  const pairs = new Set(views.duels.map(pk));
  assert.ok(!pairs.has('Toni7 vs ZenMode'), 'bug A phantom removed');
  assert.ok(!pairs.has('KOmega vs sleepy.hope3386'), 'bug B phantom removed');
  assert.ok(!pairs.has('ZenMode vs bluedragon9'), 'bug D conditional phantom removed');
});

console.log(`\nPatterns-attribution tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
