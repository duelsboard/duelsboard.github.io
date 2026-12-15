#!/usr/bin/env node
'use strict';

/*
 * Tests for the attribution UI (spec §2 + §3):
 *   - a duel modal shows, per lifecycle event, a `Rule <id>` chip + a "Learn
 *     more" control (line 2 under the existing badge+reason line);
 *   - clicking "Learn more" opens an anchored popover with the rule's static
 *     shortDesc + a monospace "Debug" trace block (post #N @author lines);
 *   - the popover's "Full definition in FAQ →" link targets #rule-<id> and is
 *     wired to the FAQ-open + auto-open + scroll handler;
 *   - the FAQ renders a grouped Rules reference with all 16 rules, each carrying
 *     id="rule-R<#>", in the specified group order;
 *   - patterns.json is fetched plainly (no cache-buster).
 * Runs under plain Node; DOM assertions need jsdom (skip, not fail, if absent).
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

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
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

// ===== Real data fixtures =====
const patternsData = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'patterns.json'), 'utf8'));
const views = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'views.json'), 'utf8'));
// Duel #1 carries a startEvent (R1) + endEvent (R6), both with patternId + trace.
const duel = views.duels.find(d =>
  d.startEvent && d.startEvent.patternId && d.endEvent && d.endEvent.patternId &&
  (d.restartEvents || []).length === 0) || views.duels[0];

// ===== DOM =====
let dom = null;
if (JSDOM) {
  dom = new JSDOM('<!DOCTYPE html><body></body>', { url: 'https://x.test/board/index.html' });
  global.document = dom.window.document;
  global.window = dom.window;
}

const modals = require('../modals.js');
const faq = require('../faq.js');
const app = require('../app.js');

// Feed the rule lookup into both layers before rendering.
if (typeof modals.setRules === 'function') modals.setRules(patternsData.patterns);

console.log('Attribution UI tests:\n');

// ================= 1. rule chip + Learn more per event =================
test('duel modal renders a "Rule <id>" chip + Learn more per lifecycle event', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const el = modals.buildDuelModal(duel);
  const chips = Array.from(el.querySelectorAll('.rule-chip')).map(c => c.textContent);
  assert.ok(chips.includes('Rule ' + duel.startEvent.patternId), 'start rule chip present: ' + chips);
  assert.ok(chips.includes('Rule ' + duel.endEvent.patternId), 'end rule chip present: ' + chips);

  const learn = el.querySelectorAll('.rule-learn-more');
  const eventCount = 2; // one start + one end, restarts filtered to 0
  assert.strictEqual(learn.length, eventCount, 'one Learn more control per event');
  // Line 1 (badge + reason) is preserved alongside line 2.
  const reasons = Array.from(el.querySelectorAll('.event-reason')).map(s => s.textContent);
  assert.ok(reasons.includes(duel.startEvent.reason), 'line-1 start reason still shown');
  assert.ok(reasons.includes(duel.endEvent.reason), 'line-1 end reason still shown');
});

test('a missing patternId degrades gracefully (no chip, no Learn more)', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const ref = (n, ts) => ({ text: 'body ' + n, author: 'Alice', postId: n, postNumber: n, permalink: 'x', timestamp: ts });
  const synthetic = {
    id: 999, participants: ['Alice', 'Bob'], status: 'active', outcome: '', winner: null,
    startDate: '2026-01-01T00:00:00Z', restarts: 0, checkInCount: 1, cadence: null,
    startEvent: { kind: 'start', reason: 'Reason without a rule', post: ref(1, '2026-01-01T00:00:00Z') }, // no patternId
    restartEvents: [], endEvent: null,
  };
  const el = modals.buildDuelModal(synthetic);
  assert.strictEqual(el.querySelectorAll('.rule-chip').length, 0, 'no rule chip when patternId absent');
  assert.strictEqual(el.querySelectorAll('.rule-learn-more').length, 0, 'no Learn more when patternId absent');
});

// ================= 2. popover: shortDesc + trace =================
test('clicking Learn more opens a popover with shortDesc + a Debug trace line', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const el = modals.buildDuelModal(duel);
  document.body.appendChild(el);
  try {
    const startBtn = Array.from(el.querySelectorAll('.rule-learn-more'))
      .find(b => b.getAttribute('data-rule-id') === duel.startEvent.patternId);
    assert.ok(startBtn, 'start Learn more button found');
    startBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

    const pop = document.querySelector('.rule-popover');
    assert.ok(pop, 'a popover is revealed');
    const rule = patternsData.patterns.find(r => r.id === duel.startEvent.patternId);
    const txt = pop.textContent;
    assert.ok(rule && txt.includes(rule.shortDesc), 'popover shows the rule shortDesc');

    // Debug block is titled "Debug" and carries the trace in monospace form.
    const debug = pop.querySelector('.rule-popover__debug');
    assert.ok(debug, 'popover has a Debug block');
    assert.ok(pop.textContent.includes('Debug'), 'block is titled Debug');
    const tr = duel.startEvent.trace[0];
    assert.ok(debug.textContent.includes('post #' + tr.postNumber), 'trace line has post #N');
    assert.ok(debug.textContent.includes('@' + tr.author), 'trace line has @author');
    assert.ok(debug.textContent.includes('\u2192'), 'trace line uses the arrow separator');
  } finally {
    document.body.removeChild(el);
    // close any popover left open so it does not leak into later tests
    const leftover = document.querySelector('.rule-popover');
    if (leftover) leftover.remove();
    document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
});

// ================= 3. FAQ deep-link wiring from the popover =================
test('popover FAQ link targets #rule-<id> and calls the FAQ-open handler', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  const el = modals.buildDuelModal(duel);
  document.body.appendChild(el);
  try {
    const btn = Array.from(el.querySelectorAll('.rule-learn-more'))
      .find(b => b.getAttribute('data-rule-id') === duel.endEvent.patternId);
    btn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

    const link = document.querySelector('.rule-popover__faq');
    assert.ok(link, 'popover shows the FAQ link');
    assert.strictEqual(link.getAttribute('href'), '#rule-' + duel.endEvent.patternId, 'anchor targets #rule-<id>');
    assert.strictEqual(link.getAttribute('data-rule-ref'), duel.endEvent.patternId, 'data-rule-ref set');

    // The click wiring: closes the popover and calls window.openFaqRule(id).
    let calledWith = null;
    const prev = global.window.openFaqRule;
    global.window.openFaqRule = (id) => { calledWith = id; };
    try {
      link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
      assert.strictEqual(calledWith, duel.endEvent.patternId, 'openFaqRule called with the rule id');
      assert.ok(!document.querySelector('.rule-popover'), 'popover closed after clicking the FAQ link');
    } finally {
      global.window.openFaqRule = prev;
    }
  } finally {
    document.body.removeChild(el);
  }
});

// ================= 4. FAQ Rules reference (grouped, deep-linkable) =================
const EXPECTED_ORDER = ['R1', 'R2', 'R3', 'R4', 'R5',   // Starts
                        'R14', 'R15',                     // Proposals
                        'R6', 'R8',                       // Concession
                        'R7',                             // Draw
                        'R10', 'R12',                     // Restart
                        'R13',                            // Cancel
                        'R9', 'R11',                      // Silence
                        'R16'];                           // Activity

test('FAQ renders a Rules section with all 16 rules with id="rule-R<#>"', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  faq.setRules(patternsData.patterns);
  const html = faq.rulesSectionHTML(patternsData.patterns);
  // Match faq.js's escapeHtml so names containing quotes compare correctly.
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const ids = (html.match(/id="rule-(R\d+)"/g) || []).map(s => s.replace(/.*rule-/, '').replace(/"$/, ''));
  assert.strictEqual(ids.length, 16, 'exactly 16 rule items, got ' + ids.length);
  for (const r of patternsData.patterns) {
    assert.ok(html.includes('id="rule-' + r.id + '"'), 'item present for ' + r.id);
    assert.ok(html.includes(esc(r.name)), 'name rendered for ' + r.id);
  }
});

test('FAQ Rules section is grouped in the specified order', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  faq.setRules(patternsData.patterns);
  const html = faq.rulesSectionHTML(patternsData.patterns);
  const ids = (html.match(/id="rule-(R\d+)"/g) || []).map(s => s.replace(/.*rule-/, '').replace(/"$/, ''));
  assert.deepStrictEqual(ids, EXPECTED_ORDER, 'rules appear in group order Starts→…→Activity');
  // Group headings appear, in order.
  const headings = ['Starts', 'Proposals', 'Concession', 'Draw', 'Restart', 'Cancel', 'Silence', 'Activity'];
  let last = -1;
  for (const h of headings) {
    const at = html.indexOf('>' + h + '<');
    assert.ok(at >= 0, 'group heading present: ' + h);
    assert.ok(at > last, 'group heading in order: ' + h);
    last = at;
  }
});

test('FAQ deep link auto-opens the matching rule item (openFaqRule)', () => {
  if (!dom) { console.log('    (skipped: no jsdom)'); return; }
  faq.setRules(patternsData.patterns);
  const item = faq.openFaqRule('R4');
  assert.ok(item, 'openFaqRule returned the rule item');
  assert.strictEqual(item.id, 'rule-R4', 'matched the id="rule-R4" anchor');
  assert.strictEqual(item.open, true, 'the accordion item is auto-opened');
  // clean up the FAQ overlay for later tests
  if (typeof faq.closeFaq === 'function') faq.closeFaq();
});

// ================= 5. patterns.json is fetched plainly (no cache-bust) =================
// Runs last inside the async tail so its rejections are awaited, not swallowed.
const asyncFetchRules = () => {
  let seenUrl = null, seenInit = null;
  const mockFetch = (url, init) => {
    seenUrl = url; seenInit = init;
    return Promise.resolve({ json: () => Promise.resolve({ version: 1, patterns: [] }) });
  };
  return app.loadRules(mockFetch).then(out => {
    assert.strictEqual(seenUrl, 'patterns.json', 'fetched plain patterns.json (no cache-buster)');
    assert.ok(!(seenInit && seenInit.cache === 'no-store'), 'no cache: no-store override');
    assert.ok(out && typeof out.version === 'number', 'parsed patterns.json returned');
  });
};

// ===== Summary (async tail also runs the rules-fetch test) =====
Promise.resolve().then(asyncFetchRules).then(
  () => { passed++; console.log('  \u2713 patterns.json is fetched plainly (no cache-buster)'); },
  (e) => { failed++; console.error('  \u2717 patterns.json is fetched plainly (no cache-buster)\n    ' + e.message); }
).then(() => {
  console.log(`\nAttribution UI tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  process.exit(failed > 0 ? 1 : 0);
});
