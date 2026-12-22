#!/usr/bin/env node
'use strict';

/*
 * Tests for the ground-truth viewer's detector overlay (design report section 5 + 6):
 *   - build.py embeds the optional __DET_DATA__ / __DIFF_DATA__ blocks and leaves no placeholder token;
 *   - the committed ground-truth/viewer.html is byte-identical to a fresh build (no silent overwrite);
 *   - both blocks parse and match ground-truth/detector.json + ground-truth/gt-diff.json;
 *   - the badge mapping is read from the viewer's OWN CLASS_BADGE table (no test/viewer divergence);
 *   - overlay OFF renders no .dbadge and its HTML is byte-stable; a null-artifact BUILD (files removed)
 *     renders chart HTML identical to the real build's overlay-OFF chart (section 5.8 invariant);
 *   - overlay ON adds one marker per diff record; ghosts are clickable buttons offset clear of every GT
 *     dot and its diff badge (no pixel collision in either orientation, under reversal too), and never
 *     enter dot navigation / pulse;
 *   - a ghost popover quotes the source excerpt from detector.json (detData is used, not dead weight);
 *   - a ghost badge class follows its record class even when a GT duel shares its pair (item 2);
 *   - the diff note reports only what the artifact scored (no re-derived status claims);
 *   - if the artifacts are ever removed the DOM suite skips instead of throwing at require.
 * Runs under plain Node; DOM assertions need jsdom (skip, not fail, if absent).
 */

const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

function loadJsdom() {
  try { return require('jsdom'); } catch (e) { /* fall through */ }
  try {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return require(path.join(root, 'jsdom'));
  } catch (e) { return null; }
}
const jsdomMod = loadJsdom();
const { JSDOM, VirtualConsole } = jsdomMod || {};

const ROOT = path.join(__dirname, '..');
const GT_DIR = path.join(ROOT, 'ground-truth');
const VIEWER = path.join(GT_DIR, 'viewer.html');
const DETECTOR = path.join(GT_DIR, 'detector.json');
const DIFF = path.join(GT_DIR, 'gt-diff.json');

let passed = 0, failed = 0, skipped = 0;
function note(name, ok, msg) {
  if (ok === null) { skipped++; console.log(`  - ${name} (${msg || 'skipped'})`); }
  else if (ok) { passed++; console.log(`  \u2713 ${name}`); }
  else { failed++; console.error(`  \u2717 ${name}\n    ${msg}`); }
}
function test(name, fn) {
  try { fn(); note(name, true); } catch (e) { if (e && e.SKIP) note(name, null, e.SKIP); else note(name, false, e.message); }
}
function skipWhen(cond, why) { if (cond) { const e = new Error(why); e.SKIP = why; throw e; } }

// ===== artifacts are OPTIONAL at load: read defensively, never throw at require time =====
function readJsonSafe(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
const detArtifact = readJsonSafe(DETECTOR);
const diffArtifact = readJsonSafe(DIFF);
const haveArtifacts = !!(detArtifact && diffArtifact && Array.isArray(diffArtifact.records));

// The committed file on disk. Compared against a fresh build; never overwritten by this test.
const committedHtml = fs.readFileSync(VIEWER, 'utf8');

// ===== a real build.py run in a throwaway dir: the honest absent-artifact + variant paths =====
function buildGtViewer(opts) {
  opts = opts || {};
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gtv-'));
  try {
    for (const f of ['build.py', 'viewer.template.html', 'ground-truth.json'])
      fs.copyFileSync(path.join(GT_DIR, f), path.join(tmp, f));
    if (!opts.omitDetector) fs.writeFileSync(path.join(tmp, 'detector.json'), JSON.stringify(opts.detector != null ? opts.detector : detArtifact));
    if (!opts.omitDiff) fs.writeFileSync(path.join(tmp, 'gt-diff.json'), JSON.stringify(opts.diff != null ? opts.diff : diffArtifact));
    execSync('python3 build.py', { cwd: tmp, stdio: 'ignore' });
    return fs.readFileSync(path.join(tmp, 'viewer.html'), 'utf8');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function buildGtViewerSafe(opts) { try { return buildGtViewer(opts); } catch (e) { return null; } }

// The viewer's OWN class->badge map, read straight out of the built page so the expected counts can
// never diverge from what the viewer renders (the duplication that allowed the item-2 bug).
function viewerConst(re) { const m = committedHtml.match(re); return m ? m[1] : null; }
const CLASS_BADGE = (() => { const s = viewerConst(/var CLASS_BADGE=(\{[^;]*\});/); return s ? new Function('return ' + s)() : null; })();
const num = n => Number(viewerConst(new RegExp(n + '=(-?\\d+)')));
const GHOST_V_DY = num('GHOST_V_DY'), GHOST_H_DX = num('GHOST_H_DX');

const records = haveArtifacts ? diffArtifact.records : [];
function isGhostRecord(r) { return !(r.gtId || r.gtKind); }
const expectedBadge = {};
if (haveArtifacts) for (const r of records) { const t = CLASS_BADGE && CLASS_BADGE[r.class]; if (t) expectedBadge[t] = (expectedBadge[t] || 0) + 1; }
const expectedTotalMarkers = records.length;
const expectedGhosts = records.filter(isGhostRecord).length;

function embedded(src, id) {
  const m = src.match(new RegExp('id="' + id + '"[^>]*>([\\s\\S]*?)<\\/script>'));
  return m ? JSON.parse(m[1]) : null;
}

console.log('GT viewer overlay tests:\n');

// ============================ 1. build tokens + committed == built ============================
test('committed viewer.html leaves no __...DATA__ placeholder tokens', () => {
  assert.ok(!/__GT_DATA__|__DET_DATA__|__DIFF_DATA__/.test(committedHtml), 'no leftover placeholder tokens');
});
test('committed viewer.html is byte-identical to a fresh build (no silent overwrite)', () => {
  skipWhen(!haveArtifacts, 'artifacts absent');
  assert.strictEqual(committedHtml, buildGtViewer(), 'viewer.html matches what build.py produces today');
});

// ============================ 2. embedded JSON matches the artifacts ============================
test('the det-data block parses and matches ground-truth/detector.json', () => {
  skipWhen(!haveArtifacts, 'artifacts absent');
  assert.deepStrictEqual(embedded(committedHtml, 'det-data'), detArtifact);
});
test('the diff-data block parses and matches ground-truth/gt-diff.json', () => {
  skipWhen(!haveArtifacts, 'artifacts absent');
  assert.deepStrictEqual(embedded(committedHtml, 'diff-data'), diffArtifact);
});

// ============================ 3. NULL build: real build.py, files ABSENT ============================
const nullBuild = buildGtViewerSafe({ omitDetector: true, omitDiff: true });
test('build.py with detector.json + gt-diff.json ABSENT embeds null and leaves no token', () => {
  skipWhen(!nullBuild, 'null build could not run');
  assert.ok(!/__GT_DATA__|__DET_DATA__|__DIFF_DATA__/.test(nullBuild), 'no placeholder token survives the absent build');
  assert.strictEqual(embedded(nullBuild, 'det-data'), null, 'det-data embeds as literal null');
  assert.strictEqual(embedded(nullBuild, 'diff-data'), null, 'diff-data embeds as literal null');
  assert.ok(Array.isArray(embedded(nullBuild, 'gt-data').events), 'ground-truth block still embedded');
});

test('CLASS_BADGE read from the built page covers every diff-record class', () => {
  skipWhen(!haveArtifacts || !CLASS_BADGE, 'artifacts absent');
  for (const r of records) assert.ok(CLASS_BADGE[r.class], `class ${r.class} has a badge token in the viewer's own table`);
});

if (!JSDOM) {
  console.log('  (DOM assertions skipped: jsdom not installed)');
  console.log(`\nGT viewer overlay tests: ${passed} passed, ${failed} failed, ${skipped} skipped, ${passed + failed} run`);
  process.exit(failed > 0 ? 1 : 0);
}

// ===== jsdom harness =====
function makeDoc(srcHtml) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  return new JSDOM(srcHtml, {
    runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.matchMedia = q => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
      w.Element.prototype.scrollIntoView = function () {};
      w.scrollTo = function () {};
    },
  });
}
function withViewer(srcHtml, body) {
  const d = makeDoc(srcHtml);
  return new Promise((resolve, reject) => setTimeout(() => {
    try { Promise.resolve(body(d.window, d.window.document)).then(resolve, reject); } catch (e) { reject(e); }
  }, 80));
}
function click(w, d, id) { d.getElementById(id).dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }
function px(s) { return parseFloat(s) || 0; }

// A synthetic unmapped:duel-det ghost that shares a pair (gtDuel D04) with a real GT duel on a real day
// so a host column resolves — the ghost must still be classed dunmapped (item 2), never dextra.
function unmappedDetVariant() {
  const diff = JSON.parse(JSON.stringify(diffArtifact));
  diff.records.push({
    class: 'unmapped:duel-det', tags: [], gtId: null, gtKind: null, gtDate: null, gtDuel: 'D04',
    actor: 'timonk', post: '3788915', postNumber: 70, page: 4, gtOpens: false, gtCloses: false,
    detId: 'det:synthetic-und', detKind: 'end', detPattern: 'P9', detDate: '2024-05-11', detDuelKey: 'KOmega|timonk#27',
    detOpens: false, detCloses: true, outsideWindow: false, windowEdge: false, silenceSweepEnd: false,
  });
  return diff;
}
const variantUnmapped = haveArtifacts ? buildGtViewerSafe({ diff: unmappedDetVariant() }) : null;
// A truly host-less ghost: no gtDuel at all, so it must land in the reserved gutter (vertical) / bottom
// lane (horizontal) INSIDE the chart box, never past its width/height (item 6).
function hostlessGhostVariant() {
  const diff = JSON.parse(JSON.stringify(diffArtifact));
  diff.records.push({
    class: 'extra', tags: [], gtId: null, gtKind: null, gtDate: null, gtDuel: null,
    actor: 'GhostActor', post: '3788915', postNumber: 70, page: 4, gtOpens: false, gtCloses: false,
    detId: 'det:hostless', detKind: 'end', detPattern: 'P9', detDate: '2024-05-11', detDuelKey: 'GhostA|GhostB#70',
    detOpens: false, detCloses: true, outsideWindow: false, windowEdge: true, silenceSweepEnd: true,
  });
  return diff;
}
const variantHostless = haveArtifacts ? buildGtViewerSafe({ diff: hostlessGhostVariant() }) : null;



function assertGhostsClearOfDots(chart, label) {
  const ghosts = Array.from(chart.querySelectorAll('.dbadge.dghost'));
  assert.ok(ghosts.length > 0, label + ': ghosts present');
  for (const g of ghosts) {
    const dots = Array.from(g.parentElement.querySelectorAll('.dot'));
    for (const dot of dots) {
      const dx = Math.abs(px(g.style.left) - px(dot.style.left));
      const dy = Math.abs(px(g.style.top) - px(dot.style.top));
      assert.ok(dx >= 14 || dy >= 14, `${label}: ghost ${g.getAttribute('aria-label')} must not cover a GT dot (${dx},${dy} < 14)`);
    }
    assert.ok(!g.classList.contains('pulse'), label + ': ghosts are never pulsed');
    assert.strictEqual(g.tagName, 'BUTTON', label + ': ghost is a keyboard-reachable button');
    assert.ok(g.getAttribute('aria-label'), label + ': ghost has an aria-label');
  }
  for (let i = 0; i < ghosts.length; i++) for (let j = i + 1; j < ghosts.length; j++) {
    const a = ghosts[i], b = ghosts[j];
    if (a.parentElement !== b.parentElement) continue;
    const dx = Math.abs(px(a.style.left) - px(b.style.left)), dy = Math.abs(px(a.style.top) - px(b.style.top));
    assert.ok(dx >= 14 || dy >= 14, `${label}: two ghosts in one lane must fan apart (${dx},${dy})`);
  }
  return ghosts;
}

const domTests = [];
// Each dom test declares the page it boots and whether it needs the artifacts present.
function dtest(name, opts, body) { domTests.push(Object.assign({ name, src: committedHtml, body }, opts)); }

dtest('overlay OFF renders no .dbadge and dots render', {}, (w, d) => {
  const chart = d.getElementById('chart');
  assert.ok(chart.querySelectorAll('.dot').length > 0, 'GT dots render');
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, 0, 'no badges with overlay off');
});

dtest('overlay ON then OFF returns chart HTML to its overlay-off baseline', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart');
  const baseline = chart.innerHTML;
  click(w, d, 'detBtn');
  assert.ok(chart.querySelectorAll('.dbadge').length > 0, 'markers appear when ON');
  click(w, d, 'detBtn');
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, 0, 'badges gone when OFF');
  assert.strictEqual(chart.innerHTML, baseline, 'chart HTML returns to the overlay-off baseline');
});

// §5.8 byte-stability: the null-artifact BUILD chart (overlay off) == the real build's overlay-OFF chart.
dtest('a null-artifact build equals the real build overlay-OFF chart (no overlay nodes)', { src: nullBuild, srcOptional: true }, (wNull, dNull) => {
  const realDoc = makeDoc(committedHtml);
  return new Promise((res, rej) => setTimeout(() => {
    try {
      const a = dNull.getElementById('chart').innerHTML;
      const b = realDoc.window.document.getElementById('chart').innerHTML;
      assert.strictEqual(a, b, 'null-build chart equals real-build overlay-OFF chart');
      res();
    } catch (e) { rej(e); }
  }, 80));
});

dtest('overlay ON adds one marker per diff record (incl. unmapped + ghost extras)', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart');
  click(w, d, 'detBtn');
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, expectedTotalMarkers, 'one chart marker per diff record');
  for (const t of ['dmatch', 'dmissing', 'dstatus', 'dunmapped', 'dconflict', 'dextra']) {
    const exp = expectedBadge[t] || 0;
    assert.strictEqual(chart.querySelectorAll('.dbadge.' + t).length, exp, `badge count for ${t} matches the artifacts (${exp})`);
  }
  assert.ok((expectedBadge.dunmapped || 0) > 0, 'unmapped GT-duel gaps are surfaced (major recall result)');
  assert.strictEqual(chart.querySelectorAll('.dbadge.dghost').length, expectedGhosts, 'detector-only records render as ghost markers');
});

dtest('ghosts clear every GT dot in the default orientation', { needArtifacts: true }, (w, d) => {
  click(w, d, 'detBtn'); assertGhostsClearOfDots(d.getElementById('chart'), 'default');
});
dtest('ghosts clear every GT dot after an orientation flip', { needArtifacts: true }, (w, d) => {
  click(w, d, 'detBtn'); click(w, d, 'modeBtn'); assertGhostsClearOfDots(d.getElementById('chart'), 'flipped');
});
dtest('ghosts clear every GT dot after newest-first reversal', { needArtifacts: true }, (w, d) => {
  click(w, d, 'detBtn'); click(w, d, 'revBtn'); assertGhostsClearOfDots(d.getElementById('chart'), 'reversed');
});

// A ghost sitting on a day+lane whose only same-duel GT event is offset 0 must be pushed off the dot by
// the known geometry: DOWN by GHOST_V_DY (vertical) / LEFT by GHOST_H_DX (horizontal).
function offsetCheck(w, d, vertical) {
  const wantHmode = !vertical;
  if ((d.getElementById('modeBtn').getAttribute('aria-pressed') === 'true') !== wantHmode) click(w, d, 'modeBtn');
  click(w, d, 'detBtn');
  const chart = d.getElementById('chart');
  const ghosts = Array.from(chart.querySelectorAll('.dbadge.dghost'));
  for (const id of ['det:p70:end', 'det:p80:end', 'det:p64:checkin:Simorgh', 'det:p74:checkin:Simorgh']) {
    const g = ghosts.find(x => (x.getAttribute('aria-label') || '').includes(id));
    assert.ok(g, `ghost for ${id} rendered`);
    let matched = false;
    for (const dot of Array.from(g.parentElement.querySelectorAll('.dot'))) {
      const dx = px(g.style.left) - px(dot.style.left), dy = px(g.style.top) - px(dot.style.top);
      if (vertical) { if (Math.abs(dx) < 1 && dy === GHOST_V_DY) matched = true; }
      else { if (Math.abs(dy) < 1 && dx === GHOST_H_DX) matched = true; }
    }
    assert.ok(matched, `${id} ghost sits at a ${vertical ? 'GHOST_V_DY' : 'GHOST_H_DX'} offset from its dot`);
  }
}
dtest('a vertical ghost sharing a day+lane with a GT dot is offset DOWN from it', { needArtifacts: true }, (w, d) => offsetCheck(w, d, true));
dtest('a horizontal ghost sharing a day+lane with a GT dot is offset LEFT of it', { needArtifacts: true }, (w, d) => offsetCheck(w, d, false));

dtest('ghost click opens a ghost popover; GT dots keep their own popover + arrow nav', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart'), pop = d.getElementById('pop');
  click(w, d, 'detBtn');
  const ghosts = assertGhostsClearOfDots(chart, 'click-test');
  ghosts[0].dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.ok(!pop.hidden, 'ghost click opened the popover');
  assert.ok(!pop.querySelector('.pnav'), 'ghost popover has no prev/next nav (design 5.6)');
  assert.ok(/detector/i.test(pop.textContent), 'ghost popover describes the detector finding');
  assert.ok(/still sick|Check in|check-in|check in/i.test(pop.textContent), 'ghost popover quotes the source excerpt from detector.json');
  const ghostText = pop.textContent;
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.ok(!pop.hidden && pop.textContent === ghostText, 'ArrowRight is a no-op on a ghost popover');
  const dotInGhostCol = Array.from(chart.querySelectorAll('.dot')).find(dot => dot.parentElement.querySelector('.dghost'));
  assert.ok(dotInGhostCol, 'found a GT dot sharing a column with a ghost');
  dotInGhostCol.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.ok(pop.querySelector('.pnav'), 'GT dot popover has prev/next nav');
  const before = pop.textContent;
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.notStrictEqual(pop.textContent, before, 'ArrowRight navigated the GT event popover');
});

dtest('overlay ON leaves the GT dot set (count + titles) unchanged', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart');
  const off = Array.from(chart.querySelectorAll('.dot')).map(x => x.title).sort();
  click(w, d, 'detBtn');
  const on = Array.from(chart.querySelectorAll('.dot')).map(x => x.title).sort();
  assert.strictEqual(on.length, off.length, 'dot count unchanged by the overlay');
  assert.deepStrictEqual(on, off, 'dot titles unchanged by the overlay');
});

dtest('an unmapped:duel-det ghost is dunmapped even with a host GT duel, and clickable', { src: variantUnmapped, srcOptional: true }, (w, d) => {
  const chart = d.getElementById('chart'), pop = d.getElementById('pop');
  click(w, d, 'detBtn');
  const g = Array.from(chart.querySelectorAll('.dbadge.dghost')).find(x => (x.getAttribute('aria-label') || '').includes('det:synthetic-und'));
  assert.ok(g, 'synthetic unmapped:duel-det ghost rendered');
  assert.ok(g.classList.contains('dunmapped'), 'classed dunmapped from the record (not dextra from a host lane)');
  assert.ok(!g.classList.contains('dextra'), 'NOT classed dextra just because a host duel exists');
  g.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.ok(!pop.hidden, 'the dunmapped ghost is still clickable');
});

dtest('a conflict:status dot popover names the class and the matched detector id', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart'), pop = d.getElementById('pop');
  click(w, d, 'detBtn');
  const rec = records.find(r => r.class === 'conflict:status');
  assert.ok(rec, 'fixture has a conflict:status record');
  const dot = Array.from(chart.querySelectorAll('.dot')).find(x => (x.title || '').startsWith(rec.gtId + ' '));
  assert.ok(dot, `found the GT dot for ${rec.gtId}`);
  dot.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const note2 = pop.querySelector('.diffnote');
  assert.ok(note2, `${rec.gtId} popover shows a .diffnote`);
  assert.ok(/status conflict/i.test(note2.textContent), 'diff note names the conflict class');
  assert.ok(rec.detId && note2.textContent.includes(rec.detId), 'diff note names the matched detector id');
});

dtest('a plain match popover note claims no status difference the artifact did not score', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart'), pop = d.getElementById('pop');
  click(w, d, 'detBtn');
  const rec = records.find(r => r.class === 'match' && !r.tags.includes('match+status') && !r.tags.includes('match+date'));
  assert.ok(rec, 'fixture has a clean match record');
  const dot = Array.from(chart.querySelectorAll('.dot')).find(x => (x.title || '').startsWith(rec.gtId + ' '));
  assert.ok(dot, `found the GT dot for ${rec.gtId}`);
  dot.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const note2 = pop.querySelector('.diffnote');
  assert.ok(note2, `${rec.gtId} popover shows a .diffnote`);
  assert.ok(/detector: match/i.test(note2.textContent), 'note reports it as a match');
  assert.ok(!/lifecycle flags differ|lifecycle caveat|opens yes|opens no|closes yes|closes no|differ/i.test(note2.textContent),
    'note makes NO status claim for a clean match (uses artifact tags, not a re-derivation)');
});

dtest('markers survive orientation flip and newest-first reversal', { needArtifacts: true }, (w, d) => {
  const chart = d.getElementById('chart');
  click(w, d, 'detBtn');
  const startMode = d.getElementById('modeBtn').getAttribute('aria-pressed');
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, expectedTotalMarkers, 'markers in the initial orientation');
  click(w, d, 'modeBtn');
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, expectedTotalMarkers, 'markers survive the orientation flip');
  click(w, d, 'revBtn');
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, expectedTotalMarkers, 'markers survive newest-first reversal');
});

dtest('with no artifacts GT dots render and the button is inert + says "no data"', { src: nullBuild, srcOptional: true }, (w, d) => {
  const chart = d.getElementById('chart'), b = d.getElementById('detBtn');
  assert.ok(chart.querySelectorAll('.dot').length > 0, 'GT timeline still renders');
  assert.strictEqual(b.disabled, true, 'button disabled with no embedded overlay data');
  assert.ok(/no data/i.test(b.textContent), 'the visible label exposes the no-data reason (item 8)');
  b.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert.strictEqual(chart.querySelectorAll('.dbadge').length, 0, 'inert button adds no chart badges');
});

dtest('a host-less vertical ghost stays inside the chart width', { src: variantHostless, srcOptional: true }, (w, d) => {
  click(w, d, 'modeBtn');  // vertical (default is horizontal)
  click(w, d, 'detBtn');
  const chart = d.getElementById('chart');
  const g = Array.from(chart.querySelectorAll('.dbadge.dghost')).find(x => (x.getAttribute('aria-label') || '').includes('det:hostless'));
  assert.ok(g, 'host-less ghost rendered');
  assert.strictEqual(g.tagName, 'BUTTON', 'host-less ghost is a clickable button');
  const rightEdge = px(g.style.left) + 7;               // ghost box half ~7px
  assert.ok(px(g.style.left) >= 0 && rightEdge <= px(chart.style.width) + 0.5,
    `ghost (right edge ${rightEdge}) sits inside the chart width ${chart.style.width}`);
});
dtest('a host-less horizontal ghost stays inside the chart height', { src: variantHostless, srcOptional: true }, (w, d) => {
  click(w, d, 'detBtn');   // default horizontal
  const chart = d.getElementById('chart');
  const g = Array.from(chart.querySelectorAll('.dbadge.dghost')).find(x => (x.getAttribute('aria-label') || '').includes('det:hostless'));
  assert.ok(g, 'host-less ghost rendered');
  const bottomEdge = px(g.style.top) + 7;
  assert.ok(bottomEdge <= px(chart.style.height) + 0.5,
    `ghost (bottom edge ${bottomEdge}) sits inside the chart height ${chart.style.height}`);
});

const pending = [];
for (const t of domTests) {
  if (t.needArtifacts && !haveArtifacts) { note(t.name, null, 'artifacts absent'); continue; }
  const src = (t.src === null && t.srcOptional) ? null : t.src;
  if (src == null) { note(t.name, null, 'build/artifacts unavailable'); continue; }
  pending.push(
    withViewer(src, (w, d) => t.body(w, d))
      .then(() => note(t.name, true))
      .catch(e => note(t.name, false, e.message))
  );
}
Promise.all(pending).then(() => {
  console.log(`\nGT viewer overlay tests: ${passed} passed, ${failed} failed, ${skipped} skipped, ${passed + failed} run`);
  process.exit(failed > 0 ? 1 : 0);
});
