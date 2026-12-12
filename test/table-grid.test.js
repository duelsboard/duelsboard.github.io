#!/usr/bin/env node
'use strict';

// Grid-alignment guard.
//
// Each desktop table is a CSS grid: one track per INLINE visible cell, on a
// fixed number of tracks. A column that spans the full width (`grid-column:
// 1 / -1`, e.g. the tempo strip) or is hidden (`display: none`) does NOT occupy
// an inline track. If a new column is added to a table without a matching grid
// track, span rule, or hide rule, the header drifts out of alignment with the
// rows — the bug this test exists to catch.
//
// Pure Node: parses the column arrays from app.js / modals.js and the grid /
// hide / span rules from style.css with regex + a tiny brace scanner. No jsdom.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const modalsSrc = fs.readFileSync(path.join(__dirname, '..', 'modals.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  \u2713 ${name}`); }
  catch (e) { failed++; console.error(`  \u2717 ${name}`); console.error(`    ${e.message}`); }
}

// ---- strip /* comments */ (non-greedy, multiline) ----
function stripComments(s) { return s.replace(/\/\*[\s\S]*?\*\//g, ''); }
const CSS = stripComments(css);

// ---- count grid-template-columns tracks in a declaration value ----
function countTracks(decl) {
  // decl is the value after "grid-template-columns:". Split on spaces that are
  // NOT inside parentheses (minmax(a,b) is a single token).
  const val = decl.replace(/;.*$/, '').trim();
  if (!val) return 0;
  let depth = 0, tracks = 0, token = '';
  for (const ch of val) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ' ' && depth === 0) { if (token) { tracks++; token = ''; } }
    else token += ch;
  }
  if (token) tracks++;
  return tracks;
}

// ---- scan CSS into flat rules, tagging each with its @container breakpoint ----
// cond is 'base', 'c520', 'c780', or null (ignore everything else).
function scanRules(text) {
  const rules = [];
  const condStack = [];
  let i = 0, buffer = '';
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '{') {
      const sel = buffer.trim();
      buffer = '';
      if (sel.startsWith('@')) {
        let cond = null;
        if (/container\s*\(\s*min-width\s*:\s*520px/.test(sel)) cond = 'c520';
        else if (/container\s*\(\s*min-width\s*:\s*780px/.test(sel)) cond = 'c780';
        condStack.push(cond);            // null => other at-rule (ignored region)
      } else {
        let body = '', depth = 1; i++;
        while (i < n && depth > 0) {
          if (text[i] === '{') depth++;
          else if (text[i] === '}') { depth--; if (depth === 0) break; }
          body += text[i]; i++;
        }
        const cond = condStack.length ? condStack[condStack.length - 1] : 'base';
        if (cond === 'c520' || cond === 'c780' || (condStack.length === 0)) {
          rules.push({ cond, sel, body: body.trim() });
        }
      }
      i++;
      continue;
    }
    if (c === '}') { condStack.pop(); buffer = ''; i++; continue; }
    buffer += c; i++;
  }
  return rules;
}

// Parse a selector list: return array of { col, scope } where scope is
// 'row' | 'header' | 'both' for a `.variant [.table-row|.table-header] .col-x` part.
function selectorParts(sel, variant) {
  const out = [];
  sel.split(',').forEach(part => {
    part = part.trim();
    if (!part.includes(variant)) return;
    const m = part.match(/(\.col-[\w-]+)/);
    if (!m) return;
    let scope = 'both';
    if (/\.table-header\b/.test(part)) scope = 'header';
    else if (/\.table-row\b/.test(part)) scope = 'row';
    out.push({ col: m[1].replace(/^\./, ''), scope });
  });
  return out;
}

// ---- the core invariant for one (variant, breakpoint) ----
function checkVariant(variant, columns, bp) {
  const regions = ['base'].concat(bp >= 520 ? ['c520'] : []).concat(bp >= 780 ? ['c780'] : []);
  const rules = scanRules(CSS).filter(r => regions.includes(r.cond));

  let tracks = 0;
  const rowHidden = new Set(), headerHidden = new Set();
  const reverted = new Set(), unspanned = new Set();
  const spanned = new Set();

  rules.forEach(r => {
    if (!r.sel.includes(variant)) return;
    const body = r.body.replace(/\s+/g, ' ').trim();

    // Track count is declared on the header+row grid selector (no .col-x).
    if (/grid-template-columns/.test(body)) {
      const m = body.match(/grid-template-columns:\s*([^}]+)/);
      if (m) tracks = countTracks(m[1]);
      return;
    }

    const parts = selectorParts(r.sel, variant);
    if (!parts.length) return;

    if (/display:\s*none/.test(body)) {
      parts.forEach(p => { if (p.scope !== 'header') rowHidden.add(p.col);
                          if (p.scope !== 'row') headerHidden.add(p.col); });
    }
    if (/display:\s*revert/.test(body)) {
      parts.forEach(p => reverted.add(p.col));
    }
    if (/grid-column:\s*1\s*\/\s*-1/.test(body)) {
      parts.forEach(p => { if (p.scope !== 'header') spanned.add(p.col); });
    }
    if (/grid-column:\s*auto/.test(body)) {
      parts.forEach(p => { if (p.scope !== 'header') unspanned.add(p.col); });
    }
  });

  // Apply reverts in cascade order (a later `display: revert` un-hides).
  reverted.forEach(c => { rowHidden.delete(c); headerHidden.delete(c); });
  unspanned.forEach(c => spanned.delete(c));

  // A cellless column contributes NO inline cell in ANY mode (header/row/detail):
  // createTable skips it everywhere. It is a sort/search source only, so it must
  // not count against the grid track count — exactly like a full-width band adds
  // no inline track (band is handled above via the grid-column: 1 / -1 span rule).
  const visible = columns.filter(c => !c.cellless);

  const rowInline = visible.filter(c => !rowHidden.has(c.cls) && !spanned.has(c.cls)).length;
  const headerInline = visible.filter(c => !headerHidden.has(c.cls)).length;

  assert.ok(tracks > 0, `${variant} @${bp}px: no grid-template-columns found`);
  assert.strictEqual(rowInline, tracks,
    `${variant} @${bp}px: ${rowInline} inline row cells != ${tracks} grid tracks ` +
    `(hidden=${[...rowHidden].join(',')||'-'}, spanned=${[...spanned].join(',')||'-'})`);
  assert.strictEqual(headerInline, tracks,
    `${variant} @${bp}px: ${headerInline} inline header cells != ${tracks} grid tracks ` +
    `(header-hidden=${[...headerHidden].join(',')||'-'})`);
}

// ---- pull column objects straight from source (catches new/renamed cols) ----
// Returns [{ cls, cellless, band }] so the guard can skip cellless columns
// (sort/search-only: they render NO header cell / row cell, like a band adds no
// inline track) when counting inline cells against grid tracks.
function colsFor(fnSrc, fromMarker, toMarker) {
  const a = fnSrc.indexOf(fromMarker);
  assert.ok(a >= 0, `marker not found: ${fromMarker}`);
  const b = fnSrc.indexOf(toMarker, a);
  assert.ok(b > a, `end marker not found after ${fromMarker}`);
  const slice = fnSrc.slice(a, b);
  // Split into per-column chunks at each column-object start ({ key: '...' }).
  const starts = [];
  const re = /\{\s*key:/g;
  let m;
  while ((m = re.exec(slice))) starts.push(m.index);
  const cols = [];
  for (let i = 0; i < starts.length; i++) {
    const chunk = slice.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : slice.length);
    const cm = chunk.match(/cls:\s*'([^']+)'/);
    cols.push({
      cls: cm ? cm[1] : null,
      cellless: /cellless:\s*true/.test(chunk),
      band: /band:\s*true/.test(chunk),
    });
  }
  // Drop any non-column `{ key: ... }` chunk (e.g. a defaultSort option inside the
  // createTable call) — a real column object always carries a `cls`.
  return cols.filter(c => c.cls);
}

const usersCols = colsFor(appSrc, 'function renderParticipants(', 'createTable(');
// Duels columns live in the SHARED builder (mountDuelsTable) that both the main
// page and the user modal call — read them straight from there.
const duelsCols = colsFor(appSrc, 'function mountDuelsTable(', 'createTable(');

console.log('\ntable grid alignment');

test('users table (table--users): inline cells match tracks at 520 and 780', () => {
  assert.ok(usersCols.some(c => c.cls === 'col-tempo'), 'tempo column present in users table');
  assert.ok(usersCols.some(c => c.cls === 'col-wld'), 'merged W-L-D column present in users table');
  assert.ok(!usersCols.some(c => ['col-w', 'col-l', 'col-d'].includes(c.cls)),
    'the separate W/L/D columns are gone');
  checkVariant('.table--users', usersCols, 520);
  checkVariant('.table--users', usersCols, 780);
});

test('duels table (table--duels): inline cells match tracks at 520 and 780', () => {
  assert.ok(duelsCols.some(c => c.cls === 'col-spark'), 'spark column present in duels table');
  assert.ok(duelsCols.some(c => c.cls === 'col-result'), 'merged Result column present in duels table');
  checkVariant('.table--duels', duelsCols, 520);
  checkVariant('.table--duels', duelsCols, 780);
});

test('cellless duels columns (outcome, winner) are parsed and excluded from tracks', () => {
  // They exist as sort/search sources but add NO inline grid track (like band).
  const outcome = duelsCols.find(c => c.cls === 'col-outcome');
  const winner = duelsCols.find(c => c.cls === 'col-winner');
  assert.ok(outcome && outcome.cellless, 'outcome column is flagged cellless');
  assert.ok(winner && winner.cellless, 'winner column is flagged cellless');
  // Counting still lines up: 8 visible tracks at both breakpoints.
  const visible = duelsCols.filter(c => !c.cellless && !c.band);
  assert.strictEqual(visible.length, 8, '8 visible (non-band, non-cellless) duels columns');
});

test('hero-n matches the merged hero sets (users 5, duels 4)', () => {
  assert.ok(/\.table--users\s*\{[^}]*--hero-n:\s*5\b/.test(CSS),
    '.table--users --hero-n is 5 (rank, username, points, wld, posts)');
  assert.ok(/\.table--duels\s*\{[^}]*--hero-n:\s*4\b/.test(CSS),
    '.table--duels --hero-n is 4 (id, participants, result, days)');
});

test('hero-first gives the narrow rank / duel-ID column a tight first track', () => {
  // The first hero column (rank / #ID) only holds a short number, so it must get
  // a narrow fixed track (--hero-first, in rem) instead of a full equal 1fr share.
  const uf = CSS.match(/\.table--users\s*\{[^}]*--hero-first:\s*([0-9.]+)rem/);
  assert.ok(uf, '.table--users defines a rem --hero-first (narrow rank track)');
  assert.ok(parseFloat(uf[1]) <= 2, `users --hero-first stays narrow (got ${uf[1]}rem)`);
  const df = CSS.match(/\.table--duels\s*\{[^}]*--hero-first:\s*([0-9.]+)rem/);
  assert.ok(df, '.table--duels defines a rem --hero-first (narrow duel-ID track)');
  assert.ok(parseFloat(df[1]) <= 3, `duels --hero-first stays narrow (got ${df[1]}rem)`);
});

test('expected visible track counts: users 9, duels 8 at both breakpoints', () => {
  const gridTracks = (variant, cond) => {
    const regions = ['base', 'c520', 'c780'].filter(r =>
      r === 'base' ? true : (cond === 520 ? r === 'c520' : (r === 'c520' || r === 'c780')));
    const rules = scanRules(CSS).filter(r => regions.includes(r.cond) && r.sel.includes(variant));
    let t = 0;
    rules.forEach(r => {
      const m = r.body.replace(/\s+/g, ' ').match(/grid-template-columns:\s*([^}]+)/);
      if (m) t = countTracks(m[1]);
    });
    return t;
  };
  assert.strictEqual(gridTracks('.table--users', 520), 9, 'users 9 tracks @520');
  assert.strictEqual(gridTracks('.table--users', 780), 9, 'users 9 tracks @780');
  assert.strictEqual(gridTracks('.table--duels', 520), 8, 'duels 8 tracks @520');
  assert.strictEqual(gridTracks('.table--duels', 780), 8, 'duels 8 tracks @780');
});

test('duels participants wrap on full words only (no anywhere/break-word overflow)', () => {
  // The .col-participants rule must NOT break words; wrap only at spaces.
  const m = CSS.match(/\.table--duels\s+\.col-participants\s*\{[^}]*\}/);
  assert.ok(m, '.table--duels .col-participants rule exists');
  const block = m[0];
  assert.ok(!/overflow-wrap:\s*anywhere/.test(block), 'no overflow-wrap: anywhere');
  assert.ok(!/word-break:\s*break-word/.test(block), 'no word-break: break-word');
  assert.ok(/overflow-wrap:\s*normal/.test(block), 'overflow-wrap: normal');
  assert.ok(/word-break:\s*normal/.test(block), 'word-break: normal');
  assert.ok(/hyphens:\s*none/.test(block), 'hyphens: none (never break a word)');
});

test('past-duels modal reuses the shared duels builder (cannot diverge)', () => {
  // The modal must NOT carry its own columns/classes/grid any more: it delegates
  // to app.js mountDuelsTable, so its column order + grid are identical by
  // construction (the .table--duels tracks are already guarded by the test above).
  assert.ok(/function\s+userDuelsTable\b[\s\S]*?mountDuelsTable\s*\(/.test(modalsSrc),
    'userDuelsTable delegates to the shared mountDuelsTable');
  assert.ok(!/col-p-/.test(modalsSrc),
    'no divergent col-p-* columns remain in modals.js');
  assert.ok(!/tableClass:\s*['"]table--past['"]/.test(modalsSrc),
    'modal no longer sets a table--past class');
  assert.ok(!/\.table--past/.test(CSS),
    'no .table--past grid rules remain in style.css');
});

test('sanity: the guard actually detects a misaligned column', () => {
  // A phantom extra inline column (no hide/span/track rule) must break mid.
  let threw = false;
  try { checkVariant('.table--users', usersCols.concat([{ cls: 'col-phantom' }]), 520); }
  catch (e) { threw = true; }
  assert.ok(threw, 'guard fails when a column has no matching track/hide/span rule');
});

test('tempo is an always-visible full-width band (.row-tempo), not a hero/inline cell', () => {
  // createTable builds a dedicated .row-tempo band appended to the row itself.
  assert.ok(/h\(\s*'div'\s*,\s*'row-tempo'/.test(appSrc),
    'createTable constructs a .row-tempo band element');
  assert.ok(/bandCol[\s\S]{0,80}rowEl\.appendChild\(bandEl\)/.test(appSrc) ||
    /rowEl\.appendChild\(bandEl\)/.test(appSrc),
    'the band is appended directly to the row (not into summary/hero/detail)');
  // Both tempo columns are flagged band and NOT hero.
  assert.ok(/key:\s*'tempo'[\s\S]{0,120}band:\s*true/.test(appSrc),
    'users tempo column is flagged band');
  assert.ok(/key:\s*'sparkline'[\s\S]{0,120}band:\s*true/.test(appSrc),
    'duels sparkline column is flagged band');
  assert.ok(!/key:\s*'sparkline'[\s\S]{0,120}hero:\s*true/.test(appSrc),
    'duels sparkline column is no longer hero');
  // The band spans the grid on desktop (grid-column: 1 / -1).
  assert.ok(/\.row-tempo\b[^}]*grid-column:\s*1\s*\/\s*-1/.test(CSS),
    '.row-tempo spans the full grid width (grid-column: 1 / -1)');
  // Chips are gone from CSS entirely.
  assert.ok(!/row-chip/.test(CSS), 'no .row-chip / .row-chips CSS rules remain');
});

test('desktop scroll model: .table scrolls + header/rows carry a min-width floor', () => {
  // The container scrolls horizontally when a narrow window can't fit the grid.
  assert.ok(/\.table\s*\{[^}]*overflow-x:\s*auto/.test(CSS),
    '.table container has overflow-x: auto (scrolls instead of squeezing)');
  // Each variant's header + rows have a min-width floor so columns never squeeze.
  assert.ok(/\.table--users[^{}]*\.table-row[^{}]*\{[^}]*min-width:/.test(CSS),
    '.table--users header/rows declare a min-width');
  assert.ok(/\.table--duels[^{}]*\.table-row[^{}]*\{[^}]*min-width:/.test(CSS),
    '.table--duels header/rows declare a min-width');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
