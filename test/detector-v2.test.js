#!/usr/bin/env node
'use strict';

/* ============================================================================
 * test/detector-v2.test.js — auto-discovered by run-tests.js.
 * ----------------------------------------------------------------------------
 * Covers the vertical slice + Tier-2 workbench added under detector-v2/:
 *   1. engine  — deterministic tree evaluation: pass / fail / ABORT(veto) /
 *                not-evaluated(skipped) / error, a `guard` child that gates but
 *                never matches, threshold recording, loud non-finite failure,
 *                collect mode, and shape export. Uses a throwaway registry.
 *   2. runner  — runCorpus over the real GT window: the Tier-1 fixes hold (silence
 *                closes a duel, optional check-ins count, timonk/Timonk join, the
 *                epoch field is unified), it is deterministic (byte-equal on
 *                rerun), and the COMMITTED out/*.json equal a fresh run.
 *   3. build   — buildHtml is self-contained/offline; a `</script>` payload (in a
 *                post body AND in ground truth) is escaped; the committed index.html
 *                equals a fresh build (stale guard); the derived GT mapping + flat
 *                rules table are deterministic.
 *   4. workbench — the Tier-2 additions: the GT lane maps curated D01-D07 to detector
 *                V01-V07 by normalized participant pairs (D03 missing, V06 phantom);
 *                the flat rules table is browsable and the organizer-as-fighter
 *                exclusion is a named tree node; lifecycle + silence traces are
 *                embedded in the page.
 *   5. DOM     — if jsdom is present the five tabs render and the links work, else skips.
 *   6. guard   — `git status` shows NO change to any pre-existing protected
 *                detector / data / site file (scoped to the PROTECTED list).
 * ========================================================================== */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const V2 = path.join(ROOT, 'detector-v2');
const OUT = path.join(V2, 'out');

function loadJsdom() {
  try { return require('jsdom'); } catch (e) { /* fall through */ }
  try { const root = execSync('npm root -g', { encoding: 'utf8' }).trim(); return require(path.join(root, 'jsdom')); }
  catch (e) { return null; }
}
const jsdomMod = loadJsdom();

let passed = 0, failed = 0, skipped = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) {
    if (e && e.SKIP) { skipped++; console.log(`  - ${name} (${e.SKIP})`); }
    else { failed++; console.error(`  ✗ ${name}\n    ${e && e.stack || e}`); }
  }
}
function skip(cond, why) { if (cond) { const e = new Error(why); e.SKIP = why; throw e; } }

// ---------------------------------------------------------------------------
console.log('\ndetector-v2 :: engine');
// ---------------------------------------------------------------------------
const { makeEngine, shape, ABORT, abort, PASS, FAIL, ABORTED, SKIPPED, ERROR } = require(path.join(V2, 'core/engine.js'));

// A throwaway registry: named predicates only, no fs, no clock.
const reg = {
  yes: () => true,
  no: () => false,
  boom: () => abort('definitive veto'),
  val5: () => ({ value: 5 }),
  nan: () => ({ value: NaN }),
  opponent: () => ({ pass: true, reason: 'resolved opponent', evidence: ['B'] }),
};
const rules = { T: 3 };
const ev = makeEngine({ registry: reg, rules });
const P = (id, pred) => ({ id, kind: 'predicate', pred, label: id, args: {} });
const ctx = { facts: {} };

test('all passes and short-circuits: later sibling is not-evaluated', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', mode: 'firstMatch', children: [
    { id: 'a', kind: 'all', label: 'all', children: [P('a1', 'yes'), P('a2', 'yes')] },
    P('later', 'yes'),
  ] };
  const res = ev(tree, ctx);
  assert.strictEqual(res.matched, true);
  assert.strictEqual(res.trace.status, PASS);
  assert.strictEqual(res.trace.children[0].status, PASS);
  assert.strictEqual(res.trace.children[1].status, SKIPPED, 'firstMatch skips the post-win sibling');
});

test('all fails on a fail child; remaining sibling skipped', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', children: [
    { id: 'a', kind: 'all', label: 'all', children: [P('a1', 'yes'), P('a2', 'no'), P('a3', 'yes')] },
  ] };
  const res = ev(tree, ctx);
  assert.strictEqual(res.trace.children[0].status, FAIL);
  assert.strictEqual(res.trace.children[0].children[2].status, SKIPPED);
});

test('any passes on first pass; skips the rest', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', children: [
    { id: 'o', kind: 'any', label: 'any', children: [P('o1', 'no'), P('o2', 'yes'), P('o3', 'no')] },
  ] };
  const res = ev(tree, ctx);
  assert.strictEqual(res.trace.children[0].status, PASS);
  assert.strictEqual(res.trace.children[0].children[2].status, SKIPPED);
});

test('not inverts', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', children: [
    { id: 'n', kind: 'not', label: 'not', children: [P('n1', 'no')] },
  ] };
  assert.strictEqual(ev(tree, ctx).trace.children[0].status, PASS);
});

test('a guard child gates outcomes but is NEVER the match (silence B1)', () => {
  const guard = { id: 'g', kind: 'guard', label: 'g', children: [P('gp', 'yes')] };
  const outcome = { id: 'o', kind: 'predicate', pred: 'yes', label: 'o', args: {}, action: 'silence-x' };
  const res = ev({ id: 'r', kind: 'root', label: 'r', mode: 'firstMatch', children: [guard, outcome] }, ctx);
  assert.strictEqual(res.matched, true);
  assert.strictEqual(res.verdict.action, 'silence-x', 'the OUTCOME, not the guard, is the match');
  assert.strictEqual(res.trace.children[0].kind, 'guard');
  // A failed guard cannot be overridden by a passing sibling outcome.
  const r2 = ev({ id: 'r2', kind: 'root', label: 'r2', mode: 'firstMatch', children: [
    { id: 'g2', kind: 'guard', label: 'g2', children: [P('g2p', 'no')] }, outcome,
  ] }, ctx);
  assert.strictEqual(r2.matched, false, 'a failed guard fails the whole tree');
  assert.strictEqual(r2.trace.children[1].status, SKIPPED, 'the outcome is skipped when the guard fails');
});

test('thresholdRef fails LOUDLY (status error) on a non-finite value, not silently', () => {
  const e2 = makeEngine({ registry: { nan: () => ({ value: NaN }) }, rules: { T: 3 } });
  const tree = { id: 'r', kind: 'root', label: 'r', mode: 'firstMatch', children: [
    { id: 't', kind: 'thresholdRef', label: 'thr', valuePred: 'nan', op: '>', ref: 'T', args: {} },
  ] };
  const node = e2(tree, ctx).trace.children[0];
  assert.strictEqual(node.status, ERROR, 'a NaN comparison records an error, not a bare fail');
  assert.ok(node.reason && /non-finite/.test(node.reason), 'the trace explains WHY it errored');
});

test('branch first-match-wins; a veto ABORTs and skips siblings', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', children: [
    { id: 'b', kind: 'branch', label: 'branch', children: [
      { id: 'b1', kind: 'all', label: 'b1', children: [P('b1a', 'boom')] },
      { id: 'b2', kind: 'all', label: 'b2', children: [P('b2a', 'yes')] },
    ] },
  ] };
  const res = ev(tree, ctx);
  assert.strictEqual(res.status, ABORTED, 'a veto aborts the whole tree');
  assert.strictEqual(res.trace.children[0].children[0].status, ABORTED);
  assert.strictEqual(res.trace.children[0].children[1].status, SKIPPED, 'sibling after a veto is not evaluated');
});

test('thresholdRef records the compared value + threshold (pass and fail)', () => {
  const mk = (op) => ({ id: 'r', kind: 'root', label: 'r', children: [
    { id: 't', kind: 'thresholdRef', label: 'thr', valuePred: 'val5', op, ref: 'T', args: {} },
  ] });
  const gt = ev(mk('>'), ctx).trace.children[0];
  const lt = ev(mk('<'), ctx).trace.children[0];
  assert.strictEqual(gt.status, PASS);
  assert.deepStrictEqual(gt.threshold, { name: 'T', op: '>', threshold: 3, value: 5 });
  assert.strictEqual(lt.status, FAIL);
  assert.strictEqual(lt.threshold.value, 5);
});

test('collect mode gathers every match', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', mode: 'collect', children: [
    { id: 'a', kind: 'all', label: 'a', children: [P('a1', 'yes')] },
    { id: 'b', kind: 'all', label: 'b', children: [P('b1', 'yes')] },
  ] };
  const res = ev(tree, ctx);
  assert.ok(res.verdict && Array.isArray(res.verdict.collect) && res.verdict.collect.length === 2, 'collect kept both');
});

test('a composite inherits a reason from its children when it declares none', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', mode: 'firstMatch', children: [
    { id: 'a', kind: 'all', label: 'a', action: 'go', children: [
      { id: 'p', kind: 'predicate', pred: 'opponent', label: 'p', args: {} }, // predicate carries a reason
    ] },
  ] };
  const res = ev(tree, ctx);
  assert.strictEqual(res.verdict.action, 'go');
  assert.ok(res.verdict.reason && /resolved opponent/.test(res.verdict.reason), 'the signal reason came from the child');
});

test('shape() exports a serialisable tree (no functions); only predicates carry `pred`', () => {
  const node = { id: 'x', kind: 'predicate', label: 'x', pred: 'opponent', args: { n: 1 }, patternId: 'P2', children: [P('c', 'yes')] };
  const s = shape(node);
  assert.strictEqual(s.pred, 'opponent');
  assert.strictEqual(s.patternId, 'P2');
  const round = JSON.parse(JSON.stringify(s));              // must survive a JSON round-trip
  assert.strictEqual(round.kind, 'predicate');
  assert.ok(!('pred' in shape({ id: 'b', kind: 'branch', label: 'b', children: [] })), 'a non-predicate shape has no `pred`');
});

test('an unknown predicate name throws (no silent eval)', () => {
  const tree = { id: 'r', kind: 'root', label: 'r', children: [P('bad', 'doesNotExist')] };
  assert.throws(() => ev(tree, ctx), /not in registry/);
});

// ---------------------------------------------------------------------------
console.log('\ndetector-v2 :: runner');
// ---------------------------------------------------------------------------
const { runCorpus } = require(path.join(V2, 'runner/run-corpus.js'));
const posts = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/posts.json'), 'utf8'));
const gt = JSON.parse(fs.readFileSync(path.join(ROOT, 'ground-truth/ground-truth.json'), 'utf8'));
const identities = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/identities.json'), 'utf8'));
const fresh = runCorpus({ posts, gt, identities });

test('runCorpus forms a reasonable number of duels for the 4-page window', () => {
  assert.strictEqual(fresh.window.pages, gt.meta.pages);
  assert.ok(fresh.duels.length >= 5, 'forms several duels, got ' + fresh.duels.length);
  assert.ok(fresh.signals.length > 0, 'emits signals');
});

test('the lifecycle exercised stateful transitions (create, end, weak-reject, draw or silence)', () => {
  const acts = new Set(fresh.lifecycleEvents.map(l => l.action));
  assert.ok(acts.has('create'), 'created duels');
  assert.ok([...acts].some(a => a === 'end' || a.startsWith('silence')), 'closed or silence-ended a duel');
  assert.ok([...acts].some(a => a === 'reject-weak' || a === 'supersede'), 'exercised a weak/supersede restriction');
  const closed = fresh.duels.filter(d => d.status === 'closed' && d.winner);
  assert.ok(closed.length >= 1, 'at least one duel closed with a winner');
});

test('silence closes at least one duel on the GT window (B1 + day-count units)', () => {
  const sil = fresh.lifecycleEvents.filter(l => String(l.action).startsWith('silence'));
  assert.ok(sil.length >= 1, 'expected >=1 silence action, got ' + sil.length);
  assert.ok(sil.every(l => l.duelId), 'each silence action names a duel');
  assert.ok(sil.some(l => l.winner || l.endType), 'silence closed a duel with a recorded outcome');
});

test('optional (no-@mention) check-ins count, not only @mentioned ones (B3)', () => {
  const ci = fresh.signals.filter(s => s.kind === 'checkin');
  const noOpp = ci.filter(s => !s.opponent);
  assert.ok(noOpp.length > 0, 'a mention-less check-in is still counted as a check-in');
  assert.ok(ci.length > 26, 'more check-in signals than the old mention-only subset, got ' + ci.length);
});

test('timonk/Timonk join to one author and V03 gets its check-in (B4)', () => {
  assert.ok(!fresh.duels.some(d => d.participants.includes('Timonk')), 'the capitalised vs-line spelling is canonicalised away');
  const v = fresh.duels.find(d => d.participants.includes('timonk') && d.participants.includes('KOmega'));
  assert.ok(v, 'KOmega vs timonk forms a duel under one canonical key');
  assert.ok(v.lastCheckin && v.lastCheckin.timonk, 'the post-70 check-in by timonk landed on this duel');
});

test('duels expose the unified startedEpoch field, not startEpoch (B2)', () => {
  fresh.duels.forEach(d => {
    assert.ok(Number.isFinite(d.startedEpoch), d.id + ' has a finite startedEpoch');
    assert.ok(!('startEpoch' in d), d.id + ' no longer carries the old startEpoch field');
  });
});

test('runCorpus is deterministic (byte-equal on rerun)', () => {
  const again = runCorpus({ posts, gt, identities });
  assert.strictEqual(JSON.stringify(fresh), JSON.stringify(again));
});

test('committed out/*.json match a fresh run (reproducible, not stale)', () => {
  skip(!fs.existsSync(path.join(OUT, 'events.json')), 'out/ artifacts not present');
  const committedEvents = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8'));
  const committedTraces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const committedRuleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const evDoc = { window: fresh.window, signals: fresh.signals, lifecycle: fresh.lifecycleEvents, duels: fresh.duels };
  assert.strictEqual(JSON.stringify(committedEvents), JSON.stringify(evDoc), 'events.json is up to date');
  assert.strictEqual(JSON.stringify(committedTraces), JSON.stringify(fresh.traces), 'traces.json is up to date');
  assert.strictEqual(JSON.stringify(committedRuleset), JSON.stringify(fresh.ruleset), 'ruleset.json is up to date');
});

test('committed artifacts carry no wall-clock value', () => {
  skip(!fs.existsSync(path.join(OUT, 'ruleset.json')), 'out/ artifacts not present');
  for (const f of ['events.json', 'traces.json', 'ruleset.json']) {
    const txt = fs.readFileSync(path.join(OUT, f), 'utf8');
    const iso = /\b20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\b/;   // a JS toISOString() stamp
    assert.ok(!iso.test(txt), f + ' contains a generated-at timestamp');
  }
});

// ---------------------------------------------------------------------------
console.log('\ndetector-v2 :: visualization build');
// ---------------------------------------------------------------------------
const build = require(path.join(V2, 'visualization/build.js'));
const { buildHtml, mapGroundTruth, buildRuleRows, buildView } = build;

test('buildHtml is self-contained: no CDN/external asset, no fetch, no eval', () => {
  skip(!fs.existsSync(path.join(OUT, 'events.json')), 'out/ artifacts not present');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const traces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8'));
  const html = buildHtml({ ruleset, traces, events, gt });
  // strip the SVG namespace id (a namespace URI, not a network fetch) before scanning.
  const scan = html.split('http://www.w3.org/2000/svg').join('');
  assert.ok(!/https?:\/\//.test(scan), 'no external http(s) reference');
  assert.ok(!/<link\b/i.test(html), 'no <link> asset');
  assert.ok(!/<script[^>]+\bsrc=/i.test(html), 'no external <script src>');
  assert.ok(!/fetch\(|XMLHttpRequest|importScripts/.test(html), 'no network calls');
  assert.ok(!/\beval\(|new Function/.test(html), 'no eval / new Function');
  assert.ok(/window\.__DETV2__/.test(html), 'inlines the data payload');
});

test('buildHtml escapes a </script> payload like ground-truth/build.py (B5)', () => {
  // the injected </script> lives BOTH in an event note and inside a ground-truth
  // pairing, so the escaping is exercised on the whole payload, not just one lane.
  const evil = { ruleset: { schemaVersion: 'test' }, traces: {}, events: { note: '</script><script>alert(1)</script>' }, gt: { duels: { DX: ['A</script>', 'B'] } } };
  const html = buildHtml(evil);
  // Only the two REAL script closers survive; every payload closer was neutralised.
  assert.strictEqual((html.match(/<\/script>/g) || []).length, 2, 'a payload </script> cannot close the data script early');
  assert.ok(html.includes('<\\/script>'), "the payload's </ is escaped to <\\/");
});

test('built index.html equals a fresh build from out/*.json (stale guard)', () => {
  const target = path.join(V2, 'visualization/index.html');
  skip(!fs.existsSync(path.join(OUT, 'events.json')), 'out/ artifacts not present');
  skip(!fs.existsSync(target), 'index.html not built yet');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const traces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8'));
  assert.strictEqual(fs.readFileSync(target, 'utf8'), buildHtml({ ruleset, traces, events, gt }), 'index.html is up to date');
});

test('buildView (GT mapping + flat rules table) is deterministic across builds', () => {
  skip(!fs.existsSync(path.join(OUT, 'events.json')), 'out/ artifacts not present');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const traces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8'));
  const a = buildView(ruleset, events, traces, gt);
  const b = buildView(ruleset, events, traces, gt);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b), 'no clock / ordering drift in the derived view');
});

test('committed index.html on disk is present, self-contained, and has only its two script closers', () => {
  const target = path.join(V2, 'visualization/index.html');
  skip(!fs.existsSync(target), 'visualization/index.html not built yet');
  const html = fs.readFileSync(target, 'utf8');
  const scan = html.split('http://www.w3.org/2000/svg').join('');
  assert.ok(!/https?:\/\//.test(scan), 'committed page has no external http(s) reference');
  assert.ok(/<svg|createElementNS/.test(html), 'uses SVG');
  assert.strictEqual((html.match(/<\/script>/g) || []).length, 2, 'exactly the two real script closers survive');
});

test('generated workbench is mobile-responsive', () => {
  skip(!fs.existsSync(path.join(OUT, 'events.json')), 'out/ artifacts not present');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const traces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8'));
  const html = buildHtml({ ruleset, traces, events, gt });
  for (const s of [
    'width=device-width',
    '@media (max-width: 720px)',
    '.layout,.layout.wide{grid-template-columns:1fr',
    'nav#tabs{display:block;overflow-x:auto',
    '.col.detail{order:3;border-left:none;border-top:1px solid var(--line);position:sticky;bottom:0;max-height:52vh;overflow:auto',
    'button{min-height:44px}',
    'table{display:block; width:100%; overflow-x:auto',
  ]) assert.ok(html.includes(s), 'missing responsive CSS token: ' + s);
});

// ---------------------------------------------------------------------------
console.log('\ndetector-v2 :: Tier-2 workbench');
// ---------------------------------------------------------------------------
test('mapGroundTruth pairs curated D01-D07 with detector V01-V07 by normalized participant pairs', () => {
  const m = mapGroundTruth(fresh, gt);
  const pairs = m.matches.map(x => x.gt + '-' + x.v2).sort();
  assert.deepStrictEqual(pairs, ['D01-V01', 'D02-V02', 'D04-V03', 'D05-V04', 'D06-V05', 'D07-V07'], 'six curated pairings are matched under v2 ids');
  assert.deepStrictEqual(m.missing.map(x => x.gt), ['D03'], 'D03 (a member vs the organizer) is the only curated pairing never formed');
  assert.deepStrictEqual(m.phantom.map(x => x.v2), ['V06'], 'V06 is the only detector pairing absent from curated ground truth');
  assert.strictEqual(m.gtCount, 7); assert.strictEqual(m.v2Count, 7);
});

test('mapGroundTruth normalizes case / spacing / order in the participant pair', () => {
  const mini = { duels: [{ id: 'V1', participants: ['Timonk', 'Lou Bloom'] }] };
  const miniGt = { duels: { D1: ['timonk', 'loubloom'] } };
  const m = mapGroundTruth(mini, miniGt);
  assert.strictEqual(m.matches.length, 1, 'a differently-spelled, reordered pair still matches');
  assert.strictEqual(m.matches[0].v2, 'V1');
});

test('buildRuleRows flattens a browsable rules table incl. the organizer guard + chains', () => {
  skip(!fs.existsSync(path.join(OUT, 'ruleset.json')), 'out/ artifacts not present');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const traces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const rows = buildRuleRows(ruleset, traces);
  const byRule = {}; rows.forEach(r => { byRule[r.ruleId] = r; });
  assert.ok(rows.length >= 20, 'has many rules, got ' + rows.length);
  for (const id of ['S1', 'S2', 'S3', 'S4', 'S5', 'S15', 'S16', 'S9', 'S11', 'S-noorg', 'L-create', 'L-end', 'L-grace'])
    assert.ok(byRule[id], 'flat table has a row for ' + id);
  assert.ok(/notOrganizerOpponent/.test(byRule['S-noorg'].predicates), 'the S-noorg predicate chain shows notOrganizerOpponent');
  assert.ok(/isOrganizer/.test(byRule['S1'].predicates), 'the S1 chain shows isOrganizer');
  assert.ok(/notOrganizerOpponent/.test(byRule['S4'].predicates), 'the S4 chain includes the organizer guard');
  rows.forEach(r => assert.ok(r.tree && r.description, 'every rule row carries a tree + description'));
  assert.ok(byRule['S-noorg'].traceRef, 'the organizer-guard row links to a trace that actually reached it');
});

test('organizer-as-fighter exclusion is a NAMED tree node, not a buried predicate reason', () => {
  skip(!fs.existsSync(path.join(OUT, 'ruleset.json')), 'out/ artifacts not present');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  assert.ok(ruleset.predicates.includes('notOrganizerOpponent'), 'notOrganizerOpponent is registered in the ruleset');
  const start = ruleset.postTrees.find(t => t.meta.name === 'start');
  const hits = [];
  (function w(n) { if (n.ruleId === 'S-noorg' && n.pred === 'notOrganizerOpponent') hits.push(n.id); (n.children || []).forEach(w); })(start.shape);
  assert.ok(hits.length >= 4, 'the guard sits in every member start branch, got ' + hits.join(','));
  assert.ok(hits.includes('start.s4.noorg'), 'the guard is present in S4 (the directed-challenge branch that rejects the organizer)');
});

test('lifecycle + silence traces are embedded in the page (surfaced by the Traces tab)', () => {
  skip(!fs.existsSync(path.join(OUT, 'traces.json')), 'out/ artifacts not present');
  assert.ok((fresh.traces.lifecycle || []).length > 0, 'lifecycle traces exist to embed');
  assert.ok((fresh.traces.silence || []).some(s => s.matched), 'at least one silence sweep matched (a duel closed by silence)');
  const ruleset = JSON.parse(fs.readFileSync(path.join(OUT, 'ruleset.json'), 'utf8'));
  const traces = JSON.parse(fs.readFileSync(path.join(OUT, 'traces.json'), 'utf8'));
  const events = JSON.parse(fs.readFileSync(path.join(OUT, 'events.json'), 'utf8'));
  const html = buildHtml({ ruleset, traces, events, gt });
  assert.ok(html.includes('matched active duel'), 'a lifecycle transition trace (runtime reason) is embedded');
  assert.ok(/"name":"silenceOneSidedDays","op":">","threshold":\d+,"value":\d+/.test(html), 'a silence sweep trace with a computed day count is embedded');
  assert.ok(/data-tab="rules"/.test(html) && /data-tab="gt"/.test(html), 'the Rules + Ground truth tabs are present');
  assert.ok(html.includes('notOrganizerOpponent') && html.includes('members never duel the organizer'), 'the organizer exclusion is visible in the tree + table text');
});

// ---------------------------------------------------------------------------
console.log('\ndetector-v2 :: DOM render (jsdom)');
// ---------------------------------------------------------------------------
test('rendered page exposes the five tabs, tree, and the workbench views (DOM)', () => {
  skip(!jsdomMod, 'jsdom not installed');
  skip(!fs.existsSync(path.join(V2, 'visualization/index.html')), 'index.html not built');
  const { JSDOM } = jsdomMod;
  const html = fs.readFileSync(path.join(V2, 'visualization/index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'dangerously' });
  const d = dom.window.document;
  const clickTab = (name) => d.querySelector('nav#tabs button[data-tab="' + name + '"]').click();
  assert.strictEqual(d.querySelectorAll('nav#tabs button').length, 5, 'five tabs');
  assert.ok(d.querySelectorAll('#tt-canvas svg').length >= 1, 'tree SVG rendered');
  assert.ok(d.querySelectorAll('#tt-canvas .node').length >= 3, 'node boxes rendered');
  assert.ok(d.getElementById('windowLine').textContent.includes('pages='), 'window line filled');

  // Rules tab: a flat table with the organizer guard, and a row that opens its trace.
  clickTab('rules');
  const ruleRows = d.querySelectorAll('#tab-rules tr[data-key]');
  assert.ok(ruleRows.length >= 20, 'flat rules table renders rows, got ' + ruleRows.length);
  const noorgRow = [...ruleRows].find(r => /S-noorg/.test(r.dataset.key));
  assert.ok(noorgRow, 'the organizer-guard row is present in the table');
  noorgRow.click();
  assert.strictEqual(d.querySelector('.tab.active').id, 'tab-traces', 'clicking a rule row with a trace jumps to Traces');
  assert.ok(d.querySelectorAll('#tr-canvas .node.selected').length >= 1, 'the traced rule node is highlighted');

  // Traces tab: post / lifecycle / silence mode selector.
  clickTab('traces');
  assert.strictEqual(d.querySelectorAll('#tr-side .seg button').length, 3, 'post/lifecycle/silence mode selector');

  // Lifecycle & events: signal rows link to their trace.
  clickTab('events');
  assert.ok(d.querySelectorAll('#sigtbl tbody tr').length > 0, 'signal table rows render');
  d.querySelector('#sigtbl tbody tr').click();
  assert.strictEqual(d.querySelector('.tab.active').id, 'tab-traces', 'clicking a signal row jumps to its trace');

  // Ground truth: curated vs detector with match / missing / phantom verdicts.
  clickTab('gt');
  const gtTxt = d.querySelector('#tab-gt').textContent;
  assert.ok(/D03/.test(gtTxt) && /MISSING/.test(gtTxt), 'D03 shown as MISSING');
  assert.ok(/V06/.test(gtTxt) && /PHANTOM/.test(gtTxt), 'V06 shown as PHANTOM');
  assert.ok(/MATCH/.test(gtTxt), 'matched pairings shown');
});

// ---------------------------------------------------------------------------
console.log('\ndetector-v2 :: source guard (no protected existing files touched)');
// ---------------------------------------------------------------------------
// Pre-existing repo surfaces the slice must NEVER modify. The guard checks ONLY
// these paths, so unrelated untracked work in a shared worktree does not trip it.
const PROTECTED = ['scripts/', 'data/', 'ground-truth/', 'patterns.json', 'index.html', 'app.js', 'modals.js', 'faq.js', 'style.css', 'staleness.js', 'run-tests.js', 'package.json', 'package-lock.json', '.github/', 'AGENTS.md'];
const isProtected = (p) => PROTECTED.some((x) => p === x || p.startsWith(x));

function changedPaths(cmd) {
  let out = '';
  try { out = execSync(cmd, { cwd: ROOT, encoding: 'utf8' }); }
  catch (e) { return null; }
  return out.split('\n').filter(Boolean).map(line => {
    let p = line.slice(3);                    // drop the XY status column
    const arrow = p.indexOf(' -> ');          // renames: keep the destination path
    if (arrow >= 0) p = p.slice(arrow + 4);
    return p.replace(/^"|"$/g, '');
  });
}

test('git working tree leaves every PROTECTED pre-existing path untouched', () => {
  const paths = changedPaths('git status --porcelain=v1');
  skip(paths === null, 'git not available');
  const violations = paths.filter(isProtected);
  assert.deepStrictEqual(violations, [], 'protected files touched: ' + violations.join(', '));
});

test('no pre-existing detector/data/site file is modified vs HEAD', () => {
  const names = changedPaths('git diff --name-only HEAD');
  skip(names === null, 'git not available');
  const dirty = names.filter(isProtected);
  assert.deepStrictEqual(dirty, [], 'protected files modified: ' + dirty.join(', '));
});

// ---------------------------------------------------------------------------
console.log(`\n  ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
process.exit(failed > 0 ? 1 : 0);
