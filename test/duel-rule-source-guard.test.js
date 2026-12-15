#!/usr/bin/env node
'use strict';

/*
 * Duel-rule source guard.
 *
 * The Duel rule (grace window, restart limit, silence thresholds, points, weekly accrual)
 * has exactly ONE home: scripts/duel-rule. The state machine (computeDuels) and the scorer
 * (computeDuelStats) must READ those numbers from RULES, not re-type them, and the event
 * Reason / Trace sentences that embed them must live only in the module.
 *
 * Like the table-grid guard, this inspects source to enforce an invariant; it does not run
 * the engine. It is deliberately scoped to the two functions that consume the rule (the
 * rest of duels.js legitimately uses 2/3/7 for name-matching and cadence geometry).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { RULES } = require('../scripts/duel-rule');

const duelsSrc = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'duels.js'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}\n    ${e.message}`); }
}

// Slice a function body out of the source between a start marker and an end marker (both
// inclusive). Fails loudly if a marker is missing or non-unique.
function slice(startMarker, endMarker) {
  const a = duelsSrc.indexOf(startMarker);
  assert.ok(a >= 0, `start marker not found: ${startMarker}`);
  const b = duelsSrc.indexOf(endMarker, a);
  assert.ok(b > a, `end marker not found after ${startMarker}`);
  return duelsSrc.slice(a, b + endMarker.length);
}
const computeDuelsBody = slice('function computeDuels(posts) {', '\n  return duels;\n}');
const computeDuelStatsBody = slice('function computeDuelStats(duels, users) {', '\n  return stats;\n}');
const ruleBodies = computeDuelsBody + '\n' + computeDuelStatsBody;

console.log('\nduel-rule source guard');

test('RULES owns the exact Duel-rule numbers (single source)', () => {
  assert.strictEqual(RULES.graceWindowDays, 3);
  assert.strictEqual(RULES.maxRestarts, 2);
  assert.strictEqual(RULES.silenceOneSidedDays, 7);
  assert.strictEqual(RULES.silenceBothDays, 14);
  assert.strictEqual(RULES.weekDays, 7);
  assert.strictEqual(RULES.points.win, 3);
  assert.strictEqual(RULES.points.draw, 1);
  assert.strictEqual(RULES.points.loss, -1);
});

test('computeDuels + computeDuelStats read every rule value from RULES', () => {
  for (const ref of ['RULES.graceWindowDays', 'RULES.maxRestarts', 'RULES.silenceBothDays',
                     'RULES.silenceOneSidedDays', 'RULES.points.win', 'RULES.points.draw',
                     'RULES.points.loss', 'RULES.weekDays']) {
    assert.ok(ruleBodies.includes(ref), `rule bodies reference ${ref}`);
  }
});

test('no rule threshold is hardcoded as a numeric comparison in the rule bodies', () => {
  // Grace (3), restart limit (2), silence (7 / 14) may only be compared via RULES.<name>,
  // never as a literal after a comparison operator.
  const re = /(?:<=|<|>=|>)\s*(?:3|2|7|14)\b/;
  assert.ok(!re.test(ruleBodies), 'no comparison to a literal rule threshold');
});

test('scoring points + weekly accrual are not hardcoded numerals in computeDuelStats', () => {
  assert.ok(!/points\s*[+-]=\s*-?\d/.test(computeDuelStatsBody),
    'no points += <numeral> (must be RULES.points.*)');
  assert.ok(!/duration\s*\/\s*7\b/.test(computeDuelStatsBody),
    'no "duration / 7" (must divide by RULES.weekDays)');
});

test('event Reason/Trace sentences live only in duel-rule, not duels.js', () => {
  for (const moved of ['confessed within grace period', 'used all ', 'grace restarts',
                       'with both restarts used', 'restarts=']) {
    assert.ok(!duelsSrc.includes(moved), `duels.js does not contain "${moved}"`);
  }
});

test('sanity: the guard actually trips on an inlined rule number', () => {
  const polluted = ruleBodies + '\nif (days > 14) {}\n';
  assert.ok(/(?:<=|<|>=|>)\s*(?:3|2|7|14)\b/.test(polluted), 'guard catches a hardcoded threshold');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
