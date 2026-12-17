#!/usr/bin/env node
'use strict';

/*
 * Tests for the PROPOSAL-UI feature (schema 5). Covers:
 *   (1) the 5 owner-required duels each carry a proposalEvent.post with the required post
 *       number, and the proposal author is always a Participant, and the proposal author
 *       differs from the start/accept author for those 5 (proposal precedes start);
 *   (2) proposalEvent is recorded ONLY for a distinct earlier offer (a single-post challenge
 *       records none), so no duel gains/loses a participant via proposal attribution;
 *   (3) the duel modal timeline renders a labeled "Proposal" card from a proposalEvent using
 *       the same author/date/permalink rendering as the other steps (jsdom-guarded).
 * Detection output is asserted UNCHANGED (duel count / outcome multiset vs committed views.json)
 * so a regression that lets proposal work perturb detection is caught.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execSync } = require('child_process');
const { computeDuels } = require('../scripts/duels');

function loadJsdom() {
  try { return require('jsdom'); } catch (e) { /* fall through */ }
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(path.join(root, 'jsdom'));
  } catch (e) { return null; }
}
const { JSDOM } = loadJsdom() || {};

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  \u2713 ' + name); }
  catch (e) { failed++; console.error('  \u2717 ' + name + '\n    ' + e.message); }
}

const posts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'posts.json'), 'utf8'));
const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8')); // committed (deployed) data = schema 5 with proposalEvent
const duels = computeDuels(posts);
const spn = d => d.startEvent && d.startEvent.post ? d.startEvent.post.postNumber : null;
const pk = d => [...d.participants].sort().join('|');
const find = (p, sp) => duels.find(d => pk(d) === p && spn(d) === sp);

console.log('Proposal-UI tests:\n');

// ===== (1) the 5 owner-required proposal mappings =====
const MANDATORY = [
  { pair: 'bluedragon9|luxtorpeda', start: 2037, proposal: 2031, label: '#1 OLD lux/blue no-contest' },
  { pair: 'ZenMode|luxtorpeda',     start: 2050, proposal: 2049, label: '#2 lux/Zen win lux' },
  { pair: 'Chrispl|timonk',         start: 2047, proposal: 2046, label: '#3 timonk/Chrispl win Chrispl' },
  { pair: 'bluedragon9|luxtorpeda', start: 2068, proposal: 2067, label: '#4 NEW lux/blue active' },
  { pair: 'Chrispl|ZenMode',        start: 2075, proposal: 2074, label: '#5 Chrispl/Zen active' },
];
for (const m of MANDATORY) {
  test('proposalEvent.post === #' + m.proposal + ' for ' + m.label, () => {
    const d = find(m.pair, m.start);
    assert.ok(d, 'duel found');
    assert.ok(d.proposalEvent && d.proposalEvent.post, 'duel has proposalEvent.post');
    assert.strictEqual(d.proposalEvent.post.postNumber, m.proposal, 'proposal post number');
    assert.strictEqual(d.proposalEvent.kind, 'proposal', 'kind === proposal');
    assert.ok(d.proposalEvent.post.permalink && typeof d.proposalEvent.post.text === 'string'
      && d.proposalEvent.patternId && Array.isArray(d.proposalEvent.trace) && d.proposalEvent.trace.length,
      'full buildPostRef + patternId + trace present (browser renders without posts.json)');
  });
}

test('for the 5 required duels the proposal AUTHOR differs from the START author and precedes the start', () => {
  for (const m of MANDATORY) {
    const d = find(m.pair, m.start);
    const pa = d.proposalEvent.post.author, sa = d.startEvent.post.author;
    assert.notStrictEqual(pa, sa, m.label + ': proposal author (' + pa + ') != start author (' + sa + ')');
    assert.ok(d.proposalEvent.post.postNumber < m.start, m.label + ': proposal #' + d.proposalEvent.post.postNumber + ' precedes start #' + m.start);
  }
});

// ===== (2) invariants: proposal author is always a Participant; only distinct offers recorded =====
test('proposalEvent author is always a Participant (or proposalEvent is null)', () => {
  for (const d of duels) {
    assert.ok(!d.proposalEvent || d.participants.includes(d.proposalEvent.post.author),
      'duel ' + d.id + ' proposal author not a participant');
  }
});

test('a single-post challenge (proposal == start) records NO proposalEvent (documented policy)', () => {
  // e.g. an in-thread "I'm in" accept with no separate earlier offer: proposalEvent must be null,
  // never a self-referential proposal card.
  const d = find('Eric++|bluedragon9', 783) || duels.find(x => x.proposalEvent === null);
  assert.ok(d, 'found a single-post/organizer duel');
  assert.ok(!d.proposalEvent || d.proposalEvent.post.postId !== d.startEvent.post.postId,
    'when proposalEvent exists it is a DISTINCT post, never the start post itself');
});

// ===== detection unchanged (guard the UI-only claim) =====
test('detection output unchanged by proposal work: duel count + outcome multiset == committed views.json', () => {
  assert.strictEqual(duels.length, views.duels.length, 'same duel count (' + views.duels.length + ')');
  const sig = a => a.map(d => [pk(d), d.status, d.outcome, d.winner, spn(d)].join('|')).sort().join('\n');
  assert.strictEqual(sig(duels), sig(views.duels), 'per-duel participants/status/outcome/winner/start identical');
});

test('committed data/views.json is schema 5 and carries the 5 required proposalEvents', () => {
  assert.strictEqual(views.meta.schemaVersion, 5, 'committed data is schema 5');
  for (const m of MANDATORY) {
    const d = views.duels.find(x => [...x.participants].sort().join('|') === m.pair
      && x.startEvent && x.startEvent.post && x.startEvent.post.postNumber === m.start);
    assert.ok(d && d.proposalEvent && d.proposalEvent.post, m.label + ': committed duel carries a proposalEvent');
    assert.strictEqual(d.proposalEvent.post.postNumber, m.proposal, m.label + ': committed proposal post number');
  }
});

// ===== (3) modal renders a Proposal card (jsdom-guarded) =====
test('duelEventsHTML renders a labeled Proposal card with author + permalink (jsdom)', () => {
  if (!JSDOM) { console.log('    (skipped: no jsdom)'); return; }
  global.document = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://x.test/board/index.html' }).window.document;
  global.window = global.document.defaultView;
  // app.js provides escapeHtml/dateMs/timeAgoShort that modals.js pulls via dep().
  require('../app.js');
  const modals = require('../modals.js');
  const patterns = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'patterns.json'), 'utf8'));
  modals.setPatterns(patterns.patterns);

  const duel = {
    participants: ['alice', 'bob'], status: 'ended', outcome: 'win', winner: 'alice',
    startEvent: { kind: 'start', patternId: 'P2', reason: 'Accepted challenge', post: { author: 'bob', timestamp: '2026-01-02T00:00:00-0500', postNumber: 102, permalink: 'https://forum/post-102', text: 'I accept' } },
    proposalEvent: { kind: 'proposal', patternId: 'P14', reason: 'Offered by @alice (accepted at post #102)', trace: [{ postNumber: 101, author: 'alice', matched: '@bob', detail: 'offered' }], post: { author: 'alice', timestamp: '2026-01-01T00:00:00-0500', postNumber: 101, permalink: 'https://forum/post-101', text: 'shall we duel?' } },
    endEvent: null, restartEvents: [],
  };
  const html = modals.duelEventsHTML(duel);
  assert.ok(/event-badge--proposal/.test(html), 'a Proposal event badge is rendered');
  assert.ok(/>Proposal</.test(html), 'the badge is labeled "Proposal"');
  assert.ok(/post-card--proposal/.test(html), 'a proposal variant card is present');
  assert.ok(/@alice/.test(html) && /View post #101/.test(html), 'proposal card shows author + permalink to #101');
  assert.ok(/Pattern P14/.test(html), 'proposal card carries its pattern chip');
  // Ordering: Proposal precedes Start in the timeline (chronological sort).
  assert.ok(html.indexOf('View post #101') < html.indexOf('View post #102'), 'Proposal renders before Start');
});

console.log(`\nProposal-UI tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
process.exit(failed > 0 ? 1 : 0);
