#!/usr/bin/env node
'use strict';

/* ============================================================================
 * detector-v2 :: visualization/build.js
 * ----------------------------------------------------------------------------
 * Builds detector-v2/visualization/index.html — a SELF-CONTAINED, OFFLINE page.
 * It inlines the out/*.json artifacts, the curated ground truth, and all CSS/JS
 * (no CDN, no fetch, no external fonts), so opening the file over file:// works
 * with no server.
 *
 *   node detector-v2/visualization/build.js [--out detector-v2/visualization/index.html]
 *
 * The client is written as a real function (clientMain) and embedded via
 * .toString(), so it is ordinary lintable JS with no nested-string escaping.
 *
 * Views (single page, tabbed):
 *   · Trees       — SVG node boxes + edges, expand/collapse, click -> detail.
 *   · Rules       — a flat rules table (rule · tree · pattern · predicate chain ·
 *                   action/leaf · thresholds · description) sharing the search box;
 *                   clicking a row selects the tree node (and its trace if any).
 *   · Traces      — overlay a recorded trace onto its tree. Choose POST (a per-post
 *                   signal tree), LIFECYCLE (a stateful transition trace for a
 *                   post+kind) or SILENCE (a duel's edge sweep). Signal/lifecycle
 *                   rows on the Lifecycle tab jump straight to their trace.
 *   · Lifecycle   — the analyzed window's duels + ordered transition log (linked).
 *   · Ground truth— curated D01-D07 pairings vs v2 V01-V07, matched on normalised
 *                   participant pairs, with match / missing / phantom verdicts.
 *
 * The page is deterministic and self-contained: the only inputs are out/*.json and
 * ground-truth/ground-truth.json (both read-only repo files), every derived view
 * (GT mapping, flat rules table) is computed by pure, clock-free functions, and the
 * whole payload is escaped the same way ground-truth/build.py escapes its embed.
 * ========================================================================== */

const fs = require('fs');
const path = require('path');
const { normalizeName } = require('../core/util');

const ROOT = path.join(__dirname, '..', '..');

function readJson(p) { return JSON.parse(fs.readFileSync(path.isAbsolute(p) ? p : path.join(ROOT, p), 'utf8')); }

// ---------------------------------------------------------------------------
// Pure, deterministic view builders (no clock, no fs, no randomness). Exported
// so the test suite can assert the mapping + rules table WITHOUT a browser.
// ---------------------------------------------------------------------------

// Canonical pairing key: normalise each participant (case/space-insensitive) and
// sort, so ["Lou Bloom","Toni7"] and ["Toni7","Lou Bloom"] collapse to one key and
// "Timonk"/"timonk" join. This is how curated D# pairings meet v2 V# pairings.
function pairKey(pair) { return (pair || []).map(normalizeName).sort().join('|'); }

// Map curated ground-truth duels to v2 duels by normalised participant pair.
// Returns { matches:[{gt,v2,...}], missing:[{gt,...}], phantom:[{v2,...}] } where
// `missing` is a curated pairing v2 never formed and `phantom` is a v2 pairing absent
// from the curated set. Iteration follows the input order, so output is stable.
function mapGroundTruth(events, gt) {
  const gtDuels = (gt && gt.duels) || {};
  const v2 = ((events || {}).duels) || [];
  const v2ById = {}; v2.forEach(d => { v2ById[d.id] = d; });
  const v2ByPair = {}; v2.forEach(d => { const k = pairKey(d.participants); if (v2ByPair[k] == null) v2ByPair[k] = d.id; });
  const matches = [], missing = [], phantom = [];
  const usedV2 = {};
  for (const id of Object.keys(gtDuels)) {
    const pair = gtDuels[id] || [];
    const vid = v2ByPair[pairKey(pair)];
    if (vid) {
      usedV2[vid] = 1;
      const v = v2ById[vid] || {};
      matches.push({ gt: id, gtPair: pair.slice(), v2: vid, v2Pair: (v.participants || []).slice(), v2Status: v.status || '', v2Outcome: v.endType || '', v2Winner: v.winner || '' });
    } else {
      missing.push({ gt: id, gtPair: pair.slice() });
    }
  }
  for (const d of v2) if (!usedV2[d.id]) phantom.push({ v2: d.id, v2Pair: d.participants.slice(), v2Status: d.status, v2EndType: d.endType || '' });
  return { matches, missing, phantom, gtCount: Object.keys(gtDuels).length, v2Count: v2.length };
}

// First-evaluated trace index: node id -> the first place it actually ran (a post
// number / a lifecycle post+kind / a silence duel). Skipped (short-circuited)
// nodes are ignored, so a rules-table row links to a trace that really reached it.
function scanTraceIndex(traces) {
  const post = {}, life = {}, sil = {};
  const mark = (t, cb) => { if (!t || !t.id) return; if (t.status !== 'skipped') cb(t.id); (t.children || []).forEach(c => mark(c, cb)); };
  for (const p of (traces.posts || [])) {
    for (const tn of Object.keys(p.trees || {})) {
      post[tn] = post[tn] || {};
      const tr = p.trees[tn]; if (!tr || !tr.trace) continue;
      mark(tr.trace, id => { if (post[tn][id] == null) post[tn][id] = p.number; });
    }
  }
  for (const e of (traces.lifecycle || [])) if (e.trace) mark(e.trace, id => { if (life[id] == null) life[id] = { post: e.postNumber, kind: e.kind }; });
  for (const e of (traces.silence || [])) if (e.trace) mark(e.trace, id => { if (sil[id] == null) sil[id] = e.duelId; });
  return { post, life, sil };
}

const uniq = (a) => a.filter((x, i) => a.indexOf(x) === i);
function collectPreds(n, out) { if (!n) return; if (n.kind === 'thresholdRef') { if (n.valuePred) out.push(n.valuePred); } else if (n.pred) out.push(n.pred); (n.children || []).forEach(c => collectPreds(c, out)); }
function collectActions(n, out) { if (!n) return; if (n.action) out.push(n.action); if (n.endType) out.push('end:' + n.endType); if (n.strength) out.push(n.strength); if (n.weakOnly) out.push('weak-only'); if (n.offer) out.push('offer'); (n.children || []).forEach(c => collectActions(c, out)); }
function collectThresholds(n, out) { if (!n) return; if (n.kind === 'thresholdRef' && n.ref) out.push({ ref: n.ref, op: n.op }); (n.children || []).forEach(c => collectThresholds(c, out)); }

// Flat rules table: one row per (tree, ruleId). The representative is the shallowest
// node with that ruleId; its subtree supplies the predicate chain / thresholds; the
// focus node prefers a variant that actually fired, so the row links to a live trace.
function buildRuleRows(ruleset, traces) {
  const rs = ruleset || {};
  const pname = {}; (rs.patterns || []).forEach(p => { pname[p.id] = p.name || ''; });
  const idx = scanTraceIndex(traces || {});
  const trees = [];
  (rs.postTrees || []).forEach(t => trees.push({ name: t.meta && t.meta.name, group: (t.meta && t.meta.group) || 'post', shape: t.shape }));
  if (rs.silenceTree) trees.push({ name: (rs.silenceTree.meta && rs.silenceTree.meta.name) || 'silence', group: (rs.silenceTree.meta && rs.silenceTree.meta.group) || 'duel', shape: rs.silenceTree.shape });
  if (rs.lifecycleTree) trees.push({ name: (rs.lifecycleTree.meta && rs.lifecycleTree.meta.name) || 'duel-transition', group: 'lifecycle', shape: rs.lifecycleTree.shape });
  const rows = [];
  for (const tree of trees) {
    if (!tree.shape) continue;
    const ns = tree.name === 'silence' ? 'silence' : (tree.name === 'duel-transition' ? 'lifecycle' : 'post');
    const groups = {};
    (function walk(n) { if (!n) return; if (n.ruleId != null) { (groups[n.ruleId] || (groups[n.ruleId] = [])).push(n); } (n.children || []).forEach(walk); })(tree.shape);
    for (const ruleId of Object.keys(groups)) {
      const nodes = groups[ruleId];
      const node = nodes[0];
      let focus = node.id, traceRef = null;
      for (const n of nodes) {
        if (ns === 'post') { const pn = idx.post[tree.name] && idx.post[tree.name][n.id]; if (pn != null) { focus = n.id; traceRef = { mode: 'post', post: pn, tree: tree.name, node: n.id }; break; } }
        else if (ns === 'lifecycle') { const e = idx.life[n.id]; if (e) { focus = n.id; traceRef = { mode: 'lifecycle', post: e.post, kind: e.kind, node: n.id }; break; } }
        else { const dl = idx.sil[n.id]; if (dl != null) { focus = n.id; traceRef = { mode: 'silence', duel: dl, node: n.id }; break; } }
      }
      const preds = []; collectPreds(node, preds);
      const acts = []; collectActions(node, acts);
      const ths = []; collectThresholds(node, ths);
      const pid = node.patternId;
      rows.push({
        ruleId, tree: tree.name, treeGroup: tree.group, label: node.label || ruleId,
        patternId: pid || '', pattern: pid ? (pid + (pname[pid] ? (' \u2014 ' + pname[pid]) : '')) : '',
        predicates: uniq(preds).join(' \u2192 '),
        actions: uniq(acts).join(', '),
        thresholds: uniq(ths.map(h => h.ref + ' ' + h.op)).join(', '),
        description: node.reason || node.label || '',
        focusNode: focus, traceRef: traceRef || null,
      });
    }
  }
  return rows;
}

function buildView(ruleset, events, traces, gt) {
  return { gtMap: mapGroundTruth(events, gt), ruleRows: buildRuleRows(ruleset, traces) };
}

function buildHtml(input) {
  const { ruleset, traces, events, gt } = input;
  const view = buildView(ruleset, events, traces, gt);
  // Lift only the fields the ground-truth lane renders (the curated D# pairings +
  // the analyzed page count + title). The full file carries a forum `meta.base` URL
  // and per-event excerpts; none are needed here, so they are NOT embedded — this
  // keeps the page free of any external URL (the self-containment guard stays strict)
  // and shrinks the payload. Ground truth is still a read-only input, just trimmed.
  const gtLite = gt ? { meta: { pages: (gt.meta && gt.meta.pages) || null, title: (gt.meta && gt.meta.title) || '' }, duels: gt.duels || {} } : null;
  // Escape every "</" so a post body, trace reason, or GT pairing containing
  // "</script>" cannot close the inline <script> early — the same discipline as
  // ground-truth/build.py's emb(). Inside a JS string literal "<\/" is lossless.
  const payload = JSON.stringify({ ruleset, traces, events, gt: gtLite, view }).replace(/<\//g, '<\\/');
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>detector-v2 - rules, traces &amp; lifecycle</title>',
    '<style>' + CSS + '</style>',
    '</head>',
    '<body>',
    '<header>',
    '  <h1>detector-v2 <span class="ver">' + ((ruleset && ruleset.schemaVersion) || '') + '</span></h1>',
    '  <div class="window" id="windowLine"></div>',
    '  <div class="search"><label for="q">search</label> <input id="q" type="search" placeholder="rule id (S3/S-noorg/L-grace), pattern id (P9), node id, predicate, or D01/V06"></div>',
    '</header>',
    '<nav id="tabs">',
    '  <button data-tab="trees" class="active">Trees</button>',
    '  <button data-tab="rules">Rules</button>',
    '  <button data-tab="traces">Traces</button>',
    '  <button data-tab="events">Lifecycle &amp; events</button>',
    '  <button data-tab="gt">Ground truth</button>',
    '</nav>',
    '<main>',
    '  <section id="tab-trees" class="tab active"></section>',
    '  <section id="tab-rules" class="tab"></section>',
    '  <section id="tab-traces" class="tab"></section>',
    '  <section id="tab-events" class="tab"></section>',
    '  <section id="tab-gt" class="tab"></section>',
    '</main>',
    '<script id="data">window.__DETV2__ = ' + payload + ';</script>',
    '<script>(' + clientMain.toString() + ')(window.__DETV2__);</script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

// CSS — dark, high-contrast. Inline so the page needs no external assets.
const CSS = `
:root{--bg:#0e1116;--panel:#161b22;--ink:#e6edf3;--muted:#8b949e;--line:#30363d;
--pass:#2ea043;--fail:#e5534b;--skip:#6e7681;--abort:#d29922;--accent:#58a6ff;
--pred:#3fb950;--ctx:#bc8cff;--thr:#f0883e;--root:#58a6ff;
--match:#2ea043;--missing:#e5534b;--phantom:#d29922;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
header{display:flex;flex-wrap:wrap;gap:14px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--line);background:var(--panel)}
h1{font-size:16px;margin:0;font-weight:600}.ver{color:var(--muted);font-weight:400;font-size:12px}
.window{color:var(--muted);font-size:12px;margin-left:auto}
.search{display:flex;align-items:center;gap:6px}
.search label{color:var(--muted)}
#q{background:#0d1117;border:1px solid var(--line);color:var(--ink);border-radius:6px;padding:5px 9px;min-width:320px}
nav#tabs{display:flex;gap:2px;padding:8px 12px 0;border-bottom:1px solid var(--line);background:var(--panel)}
nav#tabs button{background:transparent;border:1px solid transparent;border-bottom:none;color:var(--muted);padding:8px 14px;border-radius:8px 8px 0 0;cursor:pointer;font-size:13px}
nav#tabs button.active{background:var(--bg);color:var(--ink);border-color:var(--line)}
main{padding:0}
.tab{display:none}.tab.active{display:block}
.layout{display:grid;grid-template-columns:240px 1fr 320px;gap:0;height:calc(100vh - 116px)}
.layout.wide{grid-template-columns:240px 1fr}
.col{overflow:auto;padding:12px}
.col.side{border-right:1px solid var(--line)}
.col.detail{border-left:1px solid var(--line);background:var(--panel)}
.listbutton{display:block;width:100%;text-align:left;background:transparent;border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:8px 10px;margin:0 0 6px;cursor:pointer}
.listbutton small{color:var(--muted);display:block;font-weight:400}
.listbutton.active{border-color:var(--accent);background:#132132}
.kv{margin:0 0 10px}.kv dt{color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.04em}.kv dd{margin:0 0 6px;word-break:break-word}
.chip{display:inline-block;padding:1px 7px;border-radius:10px;font-size:11px;border:1px solid var(--line)}
.chip.pass{color:var(--pass);border-color:var(--pass)}
.chip.fail{color:var(--fail);border-color:var(--fail)}
.chip.skipped{color:var(--skip);border-color:var(--skip)}
.chip.aborted{color:var(--abort);border-color:var(--abort)}
.chip.error{color:var(--abort);border-color:var(--abort)}
.kind{display:inline-block;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:600;border:1px solid var(--line)}
.kind.root{color:var(--root)}.kind.branch,.kind.all,.kind.any,.kind.not,.kind.leaf,.kind.guard{color:var(--accent)}
.kind.predicate{color:var(--pred)}.kind.context{color:var(--ctx)}.kind.thresholdRef{color:var(--thr)}
svg{display:block}
.node rect{fill:#11161d;stroke:var(--line);stroke-width:1}
.node.match rect{stroke:var(--accent);stroke-width:2}
.node.selected rect{stroke:#fff;stroke-width:2.5;filter:drop-shadow(0 0 4px var(--accent))}
.node text{fill:var(--ink);font-size:11px}
.node .sub{fill:var(--muted);font-size:9px}
.node.clickable{cursor:pointer}
.edge{stroke:var(--line);fill:none;stroke-width:1.2}
.collapse{cursor:pointer;fill:var(--muted)}
.legend{display:flex;gap:12px;flex-wrap:wrap;margin:4px 0 10px;font-size:11px;color:var(--muted)}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:middle}
.reasons{font-size:12px}.reasons li{margin:0 0 5px;list-style:none;padding-left:14px;position:relative}
.reasons li::before{content:"";position:absolute;left:0;top:6px;width:8px;height:8px;border-radius:2px}
.reasons li.pass::before{background:var(--pass)}.reasons li.fail::before{background:var(--fail)}
.reasons li.skipped::before{background:var(--skip)}.reasons li.aborted::before{background:var(--abort)}.reasons li.error::before{background:var(--abort)}
.reasons .nid{color:var(--muted)}
table{border-collapse:collapse;width:100%;font-size:12px}
th,td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;position:sticky;top:0;background:var(--panel)}
.duel{border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:0 0 10px;background:var(--panel)}
.duel h3{margin:0 0 4px;font-size:14px}.duel .st{font-size:11px;color:var(--muted)}
.duel.closed .st{color:var(--pass)}
.tag{font-size:10px;padding:1px 6px;border-radius:4px;border:1px solid var(--line);margin-left:6px}
.postsel button{background:#0d1117;border:1px solid var(--line);color:var(--ink);border-radius:5px;padding:2px 7px;margin:0 3px 3px 0;cursor:pointer;font-size:12px}
.postsel button.active{border-color:var(--accent);background:#132132}
.muted{color:var(--muted)}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;margin:0 0 10px}
.seg button{background:transparent;border:none;color:var(--muted);padding:6px 12px;cursor:pointer;font-size:12px}
.seg button.active{background:#132132;color:var(--ink)}
.linkrow{cursor:pointer}.linkrow:hover td{background:#132132}
.linkrow td:first-child::before{content:"\\2197 ";color:var(--muted)}
.pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;border:1px solid var(--line);font-weight:600}
.pill.match{color:var(--match);border-color:var(--match)}
.pill.missing{color:var(--missing);border-color:var(--missing)}
.pill.phantom{color:var(--phantom);border-color:var(--phantom)}
.pill.open{color:var(--muted)}
.gt-sum{display:flex;gap:14px;flex-wrap:wrap;margin:2px 0 12px;font-size:12px;color:var(--muted)}
.gt-sum b{color:var(--ink);font-weight:600}
.rules-table td.rule{font-weight:600;white-space:nowrap}
.section-h{font-size:13px;color:var(--ink);font-weight:600;margin:14px 0 6px;padding-top:8px;border-top:1px solid var(--line)}
.section-h:first-child{margin-top:0;padding-top:0;border-top:none}
.arrow{color:var(--muted)}
@media (max-width: 720px){
  html,body{max-width:100%;overflow-x:hidden}
  header{padding:10px 12px;gap:8px}
  .window{order:3;margin-left:0;flex:1 0 100%;width:100%;line-height:1.35}
  .search{order:2;flex:1 0 100%}
  #q{width:100%;min-width:0;min-height:44px;font-size:16px}
  nav#tabs{display:block;overflow-x:auto;white-space:nowrap;padding:8px 8px 0;position:sticky;top:0;z-index:20;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch;padding-bottom:env(safe-area-inset-bottom)}
  nav#tabs button{display:inline-block;flex:none;min-height:44px;padding:10px 12px;margin:0 4px 8px 0;border:1px solid var(--line);border-radius:10px;background:var(--panel);font-size:14px}
  .layout,.layout.wide{grid-template-columns:1fr;height:auto;min-height:calc(100svh - 146px)}
  .col{overflow:auto;padding:12px;max-height:none}
  .col.side{order:2;border-right:none;border-bottom:1px solid var(--line)}
  .col:not(.side):not(.detail){order:1}
  .col.detail{order:3;border-left:none;border-top:1px solid var(--line);position:sticky;bottom:0;max-height:52vh;overflow:auto;box-shadow:0 -8px 18px rgba(0,0,0,.24);z-index:10}
  button{min-height:44px}
  .listbutton{padding:12px;margin:0 0 8px;line-height:1.35}
  .postsel button{min-width:52px;padding:10px 14px}
  .seg{display:flex;width:100%;overflow-x:auto}
  .seg button{flex:1 0 auto;min-width:90px}
  input[type="search"]{font-size:16px;min-height:44px}
  table{display:block; width:100%; overflow-x:auto; -webkit-overflow-scrolling:touch}
  th,td{padding:10px 12px;white-space:nowrap;vertical-align:top}
  th{position:static}
  .duel{overflow-x:auto;padding:12px}
  .duel table{min-width:520px}
}
`;

// clientMain — the whole browser app, self-contained, embedded by toString().
function clientMain(data) {
  const ruleset = data.ruleset || {}, traces = data.traces || {}, events = data.events || {}, gt = data.gt || null;
  const view = data.view || {};
  const gtMap = view.gtMap || { matches: [], missing: [], phantom: [] };
  const ruleRows = view.ruleRows || [];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  if (events.window) {
    document.getElementById('windowLine').textContent =
      'analyzed window: pages=' + events.window.pages + ' · corpus=' + events.window.corpusPosts +
      ' posts · window=' + events.window.windowPosts + ' · edge=#' + events.window.edgeNumber +
      ' · duels=' + (events.duels || []).length;
  }

  const tabs = { trees: tabTrees, rules: tabRules, traces: tabTraces, events: tabEvents, gt: tabGt };
  const rendered = {};
  let tracesCtl = null;   // set by tabTraces -> { open(sel) }
  let treesCtl = null;    // set by tabTrees  -> { focusNode(tree, nodeId) }
  function showTab(name) {
    for (const b of document.querySelectorAll('nav#tabs button')) b.classList.toggle('active', b.dataset.tab === name);
    for (const s of document.querySelectorAll('.tab')) s.classList.toggle('active', s.id === 'tab-' + name);
    if (!rendered[name]) { tabs[name](); rendered[name] = true; }
    reSearch();
  }
  for (const b of document.querySelectorAll('nav#tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));

  const qInput = document.getElementById('q');
  let query = '';
  qInput.addEventListener('input', () => { query = qInput.value.trim().toLowerCase(); reSearch(); });
  function reSearch() {
    document.querySelectorAll('.node').forEach(g => g.classList.toggle('match', !!query && !!g.dataset.key && g.dataset.key.toLowerCase().includes(query)));
    filterRows('#tab-events tr[data-key]');
    filterRows('#tab-rules tr[data-key]');
    filterRows('#tab-gt tr[data-key]');
  }
  function filterRows(sel) {
    for (const r of document.querySelectorAll(sel)) r.style.display = (!query || r.dataset.key.toLowerCase().includes(query)) ? '' : 'none';
  }

  // Shared SVG tree renderer: tidy layout, colour by kind (no statusMap) or by
  // per-trace status (statusMap keyed by node id). opts.focus highlights one node.
  function renderTree(container, rootShape, opts) {
    opts = opts || {};
    const statusMap = opts.statusMap || null;
    if (!opts.collapsed) opts.collapsed = new Set();
    const collapsed = opts.collapsed;
    opts.byId = {};
    const XGAP = 195, YGAP = 94, W = 172, H = 54;
    const nodes = [], edges = [];
    let leaf = 0;

    function layout(n, depth) {
      const collapsedHere = collapsed.has(n.id);
      const kids = (!collapsedHere && n.children) || [];
      let x;
      if (!kids.length) x = leaf++;
      else { const xs = kids.map(k => layout(k, depth + 1)); x = (xs[0] + xs[xs.length - 1]) / 2; }
      nodes.push({ id: n.id, x, y: depth, node: n, hasKids: !!(n.children && n.children.length), collapsedHere });
      kids.forEach(k => edges.push({ from: n.id, to: k.id }));
      return x;
    }
    layout(rootShape, 0);

    const byId = {}; nodes.forEach(r => byId[r.id] = r);
    const width = Math.max(1, leaf) * XGAP + 40;
    const height = (Math.max.apply(null, nodes.map(r => r.y)) + 1) * YGAP + 40;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', width); svg.setAttribute('height', height);
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    const pos = id => ({ cx: byId[id].x * XGAP + 20 + W / 2, cy: byId[id].y * YGAP + 20 + H / 2 });
    edges.forEach(e => {
      if (!byId[e.from] || !byId[e.to]) return;
      const a = pos(e.from), b = pos(e.to);
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('class', 'edge');
      p.setAttribute('d', 'M' + a.cx + ' ' + (a.cy + H / 2) + ' C ' + a.cx + ' ' + (a.cy + H / 2 + 26) + ', ' + b.cx + ' ' + (b.cy - H / 2 - 26) + ', ' + b.cx + ' ' + (b.cy - H / 2));
      svg.appendChild(p);
    });

    nodes.forEach(r => {
      const n = r.node;
      opts.byId[n.id] = n;
      const g = document.createElementNS(NS, 'g');
      g.setAttribute('class', 'node clickable');
      g.setAttribute('transform', 'translate(' + (r.x * XGAP + 20) + ',' + (r.y * YGAP + 20) + ')');
      g.dataset.key = [n.ruleId, n.patternId, n.id, n.pred, n.action].filter(Boolean).join(' ');
      g.dataset.nodeid = n.id;

      const rect = document.createElementNS(NS, 'rect');
      rect.setAttribute('width', W); rect.setAttribute('height', H); rect.setAttribute('rx', 6);
      const t = statusMap && statusMap[n.id] ? statusMap[n.id].status : null;
      if (t) { rect.style.stroke = ({ pass: 'var(--pass)', fail: 'var(--fail)', skipped: 'var(--skip)', aborted: 'var(--abort)', error: 'var(--abort)' })[t] || 'var(--line)'; rect.style.strokeWidth = '2'; }
      g.appendChild(rect);

      const label = document.createElementNS(NS, 'text');
      label.setAttribute('x', 8); label.setAttribute('y', 20);
      label.textContent = clip(n.label || n.id, 26);
      g.appendChild(label);

      const sub = document.createElementNS(NS, 'text');
      sub.setAttribute('class', 'sub'); sub.setAttribute('x', 8); sub.setAttribute('y', 40);
      const bits = [];
      if (n.ruleId) bits.push(n.ruleId);
      if (n.patternId) bits.push(n.patternId);
      if (n.kind === 'predicate' || n.kind === 'context') bits.push('' + n.pred);
      if (n.kind === 'thresholdRef') bits.push((n.ref || '') + ' ' + (n.op || '') + ' ' + (n.valuePred || ''));
      if (t) bits.push(t);
      sub.textContent = bits.join(' · ') || n.kind;
      g.appendChild(sub);

      if (r.hasKids) {
        const c = document.createElementNS(NS, 'text');
        c.setAttribute('class', 'collapse'); c.setAttribute('x', W - 16); c.setAttribute('y', 36);
        c.textContent = r.collapsedHere ? '+' : '\u2013';
        c.addEventListener('click', (ev) => { ev.stopPropagation(); opts.collapsed = collapsed; toggle(n.id, opts); });
        g.appendChild(c);
      }
      g.addEventListener('click', () => showDetail(n, statusMap && statusMap[n.id]));
      svg.appendChild(g);
    });

    container.innerHTML = '';
    container.appendChild(svg);

    if (opts.focus && opts.byId[opts.focus]) {
      const g = container.querySelector('g.node[data-nodeid="' + opts.focus + '"]');
      if (g) { g.classList.add('selected'); if (g.scrollIntoView) try { g.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {} }
      if (opts.focusDetail !== false) showDetail(opts.byId[opts.focus], statusMap && statusMap[opts.focus]);
    }
  }
  function toggle(id, opts) { if (opts.collapsed.has(id)) opts.collapsed.delete(id); else opts.collapsed.add(id); renderTree(opts.container, opts.rootShape, opts); }
  function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; }

  function currentSection() { const s = document.querySelector('.tab.active'); return s ? s.id : 'tab-trees'; }
  function showDetail(n, trace) {
    const el = document.querySelector('#' + currentSection() + ' .detail'); if (!el) return;
    // A row is [label, value, isTrustedHtml]. ONLY rows this builder assembled
    // (kind chip, code samples, status chip) are trusted; everything derived from
    // post/GT text (labels, reasons, evidence) is escaped. The old heuristic that
    // treated any value containing "<" as HTML was an injection path, since trace
    // reasons embed raw phrase text pulled out of forum posts.
    const rows = [['id', n.id], ['kind', kindChip(n.kind), true], ['label', n.label]];
    if (n.mode) rows.push(['mode', n.mode]);
    if (n.ruleId) rows.push(['rule id', n.ruleId]);
    if (n.patternId) rows.push(['pattern id', n.patternId + ' \u2014 ' + patternName(n.patternId)]);
    if (n.action) rows.push(['action', n.action]);
    if (n.strength) rows.push(['strength', n.strength]);
    if (n.weakOnly) rows.push(['weak-only', 'yes']);
    if (n.endType) rows.push(['end type', n.endType]);
    if (n.pred) rows.push(['predicate', n.pred]);
    if (n.valuePred) rows.push(['value predicate', n.valuePred + ' ' + (n.op || '') + ' ' + (n.ref || '')]);
    if (n.args && Object.keys(n.args).length) rows.push(['args', '<code>' + esc(JSON.stringify(n.args)) + '</code>', true]);
    if (n.reason) rows.push(['rule reason', n.reason]);
    if (trace) {
      rows.push(['trace status', '<span class="chip ' + esc(trace.status) + '">' + esc(trace.status) + '</span>', true]);
      if (trace.reason) rows.push(['fired reason', trace.reason]);
      if (trace.threshold) rows.push(['threshold', '<code>' + esc(trace.threshold.name) + ' ' + esc(trace.threshold.op) + ' ' + esc(String(trace.threshold.threshold)) + '</code> value=' + esc(String(trace.threshold.value)), true]);
      if (trace.evidence) rows.push(['evidence', '<code>' + esc(JSON.stringify(trace.evidence)) + '</code>', true]);
    }
    el.innerHTML = '<dl class="kv">' + rows.map(r => '<dt>' + esc(r[0]) + '</dt><dd>' + (r[2] ? r[1] : esc(r[1])) + '</dd>').join('') + '</dl>';
  }
  function patternName(pid) { const p = (ruleset.patterns || []).find(x => x.id === pid); return p ? p.name : ''; }
  function kindChip(k) { return '<span class="kind ' + k + '">' + k + '</span>'; }
  function pill(kind, text) { return '<span class="pill ' + kind + '">' + esc(text) + '</span>'; }
  function allTrees() { return (ruleset.postTrees || []).concat(ruleset.silenceTree ? [ruleset.silenceTree] : [], ruleset.lifecycleTree ? [ruleset.lifecycleTree] : []); }

  // TAB: trees
  function tabTrees() {
    const sec = document.getElementById('tab-trees');
    sec.innerHTML = '<div class="layout"><div class="col side" id="tt-list"></div><div class="col" id="tt-canvas"></div><div class="col detail"></div></div>';
    const list = sec.querySelector('#tt-list');
    const canvas = sec.querySelector('#tt-canvas');
    const trees = allTrees();
    const byName = {}; trees.forEach(t => { byName[t.meta.name] = t; });
    const buttons = {};
    const opts = { collapsed: new Set(), container: canvas };
    function selectTree(t, focus) {
      for (const k in buttons) buttons[k].classList.toggle('active', k === t.meta.name);
      opts.rootShape = t.shape; opts.collapsed = new Set(); opts.statusMap = null; opts.focus = focus || null;
      renderTree(canvas, t.shape, opts);
      if (!focus && opts.byId[t.shape.id]) showDetail(t.shape, null);
    }
    trees.forEach(t => {
      const b = document.createElement('button');
      b.className = 'listbutton';
      b.innerHTML = esc(t.meta.label) + '<small>' + esc(t.meta.group) + ' · ' + esc(t.meta.name) + '</small>';
      b.addEventListener('click', () => selectTree(t, null));
      buttons[t.meta.name] = b;
      list.appendChild(b);
    });
    treesCtl = { focusNode: (treeName, nodeId) => { const t = byName[treeName]; if (t) selectTree(t, nodeId); } };
    if (trees[0]) selectTree(trees[0], null);
  }
  function openTreeNode(row) { showTab('trees'); if (treesCtl) treesCtl.focusNode(row.tree, row.focusNode); }

  // TAB: rules (flat table sharing the search box)
  function tabRules() {
    const sec = document.getElementById('tab-rules');
    sec.innerHTML = '<div class="layout wide"><div class="col" id="ru-main"></div><div class="col detail"></div></div>';
    const main = sec.querySelector('#ru-main');
    if (!ruleRows.length) { main.innerHTML = '<div class="muted">no rules in the ruleset.</div>'; return; }
    const head = '<tr><th>rule id</th><th>tree</th><th>pattern</th><th>predicate chain</th><th>action / leaf</th><th>thresholds</th><th>description</th></tr>';
    const body = ruleRows.map((r, i) => {
      const key = [r.ruleId, r.patternId, r.tree, r.predicates, r.actions, r.description].filter(Boolean).join(' ');
      const acts = r.actions || '<span class="muted">\u2014</span>';
      const ths = r.thresholds ? '<code>' + esc(r.thresholds) + '</code>' : '<span class="muted">\u2014</span>';
      return '<tr class="linkrow rule-row" data-i="' + i + '" data-key="' + esc(key) + '">' +
        '<td class="rule">' + esc(r.ruleId) + '</td>' +
        '<td>' + esc(r.tree) + '</td>' +
        '<td>' + (r.pattern ? esc(r.pattern) : '<span class="muted">\u2014</span>') + '</td>' +
        '<td><code>' + esc(r.predicates || '\u2014') + '</code></td>' +
        '<td>' + acts + '</td>' +
        '<td>' + ths + '</td>' +
        '<td class="muted">' + esc(r.description) + '</td></tr>';
    }).join('');
    main.innerHTML = '<div class="muted" style="margin-bottom:8px">' + ruleRows.length +
      ' rules · click a row to select its tree node (and trace, when one reached it)</div>' +
      '<div style="overflow:auto"><table class="rules-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
    main.querySelectorAll('tr.rule-row').forEach(tr => tr.addEventListener('click', () => {
      const r = ruleRows[+tr.dataset.i];
      if (r.traceRef) openTrace(r.traceRef); else openTreeNode(r);
    }));
  }

  // TAB: traces (post / lifecycle / silence trace overlay)
  function tabTraces() {
    const sec = document.getElementById('tab-traces');
    sec.innerHTML = '<div class="layout"><div class="col side" id="tr-side"></div><div class="col" id="tr-canvas"></div><div class="col detail"></div></div>';
    const side = sec.querySelector('#tr-side');
    const canvas = sec.querySelector('#tr-canvas');
    const postTreeNames = (ruleset.postTrees || []).map(t => t.meta.name);
    const kinds = postTreeNames.slice();
    const firstInWindow = (() => { const p = (traces.posts || []).find(p => p.inWindow); return p ? p.number : ((traces.posts || [])[0] || {}).number; })();
    const duels = (events.duels || []);
    const firstDuel = ((traces.silence || [])[0] || {}).duelId || (duels[0] || {}).id;
    const sel = { mode: 'post', post: firstInWindow, tree: postTreeNames[0] || 'start', kind: 'start', duel: firstDuel, node: null };

    function segControl() {
      const seg = document.createElement('div'); seg.className = 'seg';
      [['post', 'Post'], ['lifecycle', 'Lifecycle'], ['silence', 'Silence']].forEach(pair => {
        const b = document.createElement('button'); b.textContent = pair[1];
        if (sel.mode === pair[0]) b.classList.add('active');
        b.addEventListener('click', () => { sel.mode = pair[0]; sel.node = null; controls(); draw(); });
        seg.appendChild(b);
      });
      return seg;
    }
    function treeOrKindButtons() {
      const isPost = sel.mode === 'post';
      const names = isPost ? postTreeNames : kinds;
      const wrap = document.createElement('div'); wrap.style.margin = '0 0 10px';
      names.forEach(name => {
        const b = document.createElement('button'); b.className = 'listbutton'; b.textContent = name;
        if ((isPost ? sel.tree : sel.kind) === name) b.classList.add('active');
        b.addEventListener('click', () => { if (isPost) sel.tree = name; else sel.kind = name; sel.node = null; controls(); draw(); });
        wrap.appendChild(b);
      });
      return wrap;
    }
    function postSelector() {
      const h = document.createElement('div'); h.className = 'muted'; h.textContent = 'select post #'; side.appendChild(h);
      const search = document.createElement('input');
      search.type = 'search'; search.placeholder = 'jump to post # then Enter';
      search.style.cssText = 'width:100%;margin:6px 0;background:#0d1117;border:1px solid var(--line);color:var(--ink);border-radius:6px;padding:5px 8px';
      search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const n = Number(search.value); if (n) { sel.post = n; sel.node = null; controls(); draw(); } } });
      side.appendChild(search);
      const wrap = document.createElement('div'); wrap.className = 'postsel';
      (traces.posts || []).filter(p => p.inWindow).forEach(p => {
        const b = document.createElement('button'); b.textContent = '#' + p.number; b.title = p.author;
        if (p.number === sel.post) b.classList.add('active');
        b.addEventListener('click', () => { sel.post = p.number; sel.node = null; controls(); draw(); });
        wrap.appendChild(b);
      });
      side.appendChild(wrap);
    }
    function duelSelector() {
      const h = document.createElement('div'); h.className = 'muted'; h.textContent = 'select duel (edge silence sweep)'; side.appendChild(h);
      const wrap = document.createElement('div'); wrap.style.margin = '6px 0';
      const withTrace = new Set((traces.silence || []).map(s => s.duelId));
      duels.forEach(d => {
        const b = document.createElement('button'); b.className = 'listbutton';
        b.innerHTML = esc(d.participants.join(' vs ')) + '<small>' + esc(d.id) + ' · ' + esc(d.status) + (withTrace.has(d.id) ? '' : ' · closed before edge') + '</small>';
        if (d.id === sel.duel) b.classList.add('active');
        b.addEventListener('click', () => { sel.duel = d.id; sel.node = null; controls(); draw(); });
        wrap.appendChild(b);
      });
      side.appendChild(wrap);
    }
    function controls() {
      side.innerHTML = '';
      side.appendChild(segControl());
      if (sel.mode === 'post' || sel.mode === 'lifecycle') {
        side.appendChild(treeOrKindButtons());
        postSelector();
      } else {
        duelSelector();
      }
    }

    function legend() {
      const el = document.createElement('div'); el.className = 'legend';
      el.innerHTML = '<span><i style="background:var(--pass)"></i>pass</span><span><i style="background:var(--fail)"></i>fail</span>' +
        '<span><i style="background:var(--skip)"></i>not evaluated</span><span><i style="background:var(--abort)"></i>aborted / veto</span>';
      return el;
    }
    function draw() {
      canvas.innerHTML = '';
      canvas.appendChild(legend());
      let shapeDef = null, trace = null, info = '';
      if (sel.mode === 'post') {
        const post = (traces.posts || []).find(p => p.number === sel.post);
        const treeDef = (ruleset.postTrees || []).find(t => t.meta.name === sel.tree);
        shapeDef = treeDef && treeDef.shape;
        const tt = post && post.trees && post.trees[sel.tree];
        trace = tt && tt.trace;
        info = 'post #' + sel.post + (post ? ' · ' + post.author : '') + ' · ' + sel.tree + (tt ? ' · tree ' + tt.status : ' · no trace');
      } else if (sel.mode === 'lifecycle') {
        shapeDef = ruleset.lifecycleTree && ruleset.lifecycleTree.shape;
        const e = (traces.lifecycle || []).find(x => x.postNumber === sel.post && x.kind === sel.kind);
        trace = e && e.trace;
        info = 'lifecycle · post #' + sel.post + ' · ' + sel.kind + (e ? (' · ' + (e.matched ? 'matched' : e.status)) : ' · no trace');
      } else {
        shapeDef = ruleset.silenceTree && ruleset.silenceTree.shape;
        const e = (traces.silence || []).find(x => x.duelId === sel.duel);
        trace = e && e.trace;
        info = 'silence sweep · duel ' + (sel.duel || '\u2014') + (e ? (' · ' + (e.matched ? 'matched' : e.status)) : ' · no trace (duel closed before the edge)');
      }
      const infoEl = document.createElement('div'); infoEl.className = 'muted'; infoEl.textContent = info;
      canvas.appendChild(infoEl);
      if (!shapeDef) { const m = document.createElement('div'); m.className = 'muted'; m.textContent = 'tree not in the ruleset.'; canvas.appendChild(m); return; }
      const statusMap = {}; if (trace) indexTrace(trace, statusMap);
      const box = document.createElement('div'); canvas.appendChild(box);
      const opts = { statusMap, collapsed: new Set(), container: box, rootShape: shapeDef, focus: sel.node };
      renderTree(box, shapeDef, opts);
      const rbox = document.createElement('div'); rbox.style.marginTop = '16px';
      const items = []; if (trace) collectReasons(trace, items);
      rbox.innerHTML = '<ul class="reasons">' + items.map(it => '<li class="' + it.status + '"><span class="nid">' + esc(it.id) + '</span> — ' + esc(it.text) + '</li>').join('') + '</ul>';
      canvas.appendChild(rbox);
    }

    controls(); draw();
    tracesCtl = { open(next) { Object.assign(sel, next || {}); controls(); draw(); } };
  }
  function openTrace(ref) { if (!ref) return; showTab('traces'); if (tracesCtl) tracesCtl.open(ref); }

  function indexTrace(t, map) { if (!t || !t.id) return; map[t.id] = t; (t.children || []).forEach(c => indexTrace(c, map)); }
  function collectReasons(t, out) {
    if (!t) return;
    const thr = t.threshold ? (' [' + t.threshold.name + ' ' + t.threshold.op + ' ' + t.threshold.threshold + ' \u2192 ' + t.threshold.value + ']') : '';
    out.push({ id: t.id, status: t.status, text: (t.label || '') + (t.reason ? (' — ' + t.reason) : (thr ? thr : '')) });
    (t.children || []).forEach(c => collectReasons(c, out));
  }

  // TAB: events / lifecycle (rows link to their trace)
  function tabEvents() {
    const sec = document.getElementById('tab-events');
    sec.innerHTML = '<div class="layout"><div class="col side" id="ev-side"></div><div class="col" id="ev-main"></div><div class="col detail"></div></div>';
    const side = sec.querySelector('#ev-side');
    const main = sec.querySelector('#ev-main');
    side.innerHTML = '<div class="muted" style="margin-bottom:6px">duels (' + (events.duels || []).length + ')</div>';
    (events.duels || []).forEach(d => {
      const b = document.createElement('button'); b.className = 'listbutton';
      b.innerHTML = esc(d.participants.join(' vs ')) + '<small>' + esc(d.id) + ' · ' + esc(d.status) + (d.winner ? (' · W ' + esc(d.winner)) : ' · open') + '</small>';
      b.addEventListener('click', () => { for (const x of side.querySelectorAll('button')) x.classList.remove('active'); b.classList.add('active'); duelDetail(d); });
      side.appendChild(b);
    });
    main.innerHTML = '<h3 style="margin:0 0 8px">duels</h3>' + (events.duels || []).map(duelCard).join('') +
      '<h3 style="margin:16px 0 8px">signal events (' + (events.signals || []).length + ') <span class="muted" style="font-weight:400;font-size:12px">· click a row to open its trace</span></h3>' + signalTable();
    main.querySelectorAll('.linkrow').forEach(tr => tr.addEventListener('click', () => openTrace(rowRef(tr))));
  }
  function rowRef(r) { const ref = { mode: r.dataset.mode }; if (r.dataset.post) ref.post = +r.dataset.post; if (r.dataset.tree) ref.tree = r.dataset.tree; if (r.dataset.kind) ref.kind = r.dataset.kind; if (r.dataset.duel) ref.duel = r.dataset.duel; return ref; }
  function duelCard(d) {
    const evs = (events.lifecycle || []).filter(l => l.duelId === d.id);
    return '<div class="duel ' + d.status + '"><h3>' + esc(d.participants.join(' vs ')) + '<span class="tag">' + esc(d.id) + '</span></h3>' +
      '<div class="st">' + esc(d.status) + (d.winner ? (' · winner ' + esc(d.winner)) : ' · open') +
      ' · start #' + d.startPost + (d.endPost ? (' · end #' + d.endPost + ' (' + esc(d.endType) + ')') : '') + ' · restarts ' + d.restarts + '</div>' +
      (evs.length ? ('<table><thead><tr><th>#</th><th>kind</th><th>action</th><th>outcome</th><th>note</th></tr></thead><tbody>' +
        evs.map(l => {
          const isSil = String(l.kind) === 'silence';
          const attrs = isSil ? 'data-mode="silence" data-duel="' + esc(l.duelId) + '"'
            : 'data-mode="lifecycle" data-post="' + l.postNumber + '" data-kind="' + esc(l.kind) + '"';
          return '<tr class="linkrow" ' + attrs + ' data-key="' + esc([l.action, l.endType, l.kind].filter(Boolean).join(' ')) + '"><td>#' + l.postNumber + '</td><td>' + esc(l.kind) + '</td><td>' + esc(l.action) + '</td><td>' + esc(l.winner || l.endType || '') + '</td><td class="muted">' + esc(l.reason || '') + '</td></tr>';
        }).join('') + '</tbody></table>') : '') + '</div>';
  }
  function signalTable() {
    const rows = (events.signals || []).map(s => '<tr class="linkrow" data-mode="post" data-post="' + s.postNumber + '" data-tree="' + esc(s.kind) + '" ' +
      'data-key="' + esc([s.ruleId, s.patternId, s.kind].filter(Boolean).join(' ')) + '">' +
      '<td>#' + s.postNumber + '</td><td>' + esc(s.author) + '</td><td>' + esc(s.opponent || (s.participants || []).join(' vs ') || '') + '</td>' +
      '<td>' + esc(s.kind) + '</td><td>' + esc(s.ruleId || '') + '</td><td>' + esc(s.patternId || '') + '</td>' +
      '<td>' + esc(s.endType || s.strength || (s.weakOnly ? 'weak' : '') || (s.offer ? 'offer' : '') || '') + '</td>' +
      '<td class="muted">' + esc(s.reason || '') + '</td></tr>').join('');
    return '<table id="sigtbl"><thead><tr><th>post</th><th>author</th><th>opponent</th><th>kind</th><th>rule</th><th>pattern</th><th>sub</th><th>reason</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  function duelDetail(d) {
    const el = document.querySelector('#tab-events .detail'); if (!el) return;
    const evs = (events.lifecycle || []).filter(l => l.duelId === d.id);
    const last = Object.entries(d.lastCheckin || {}).map(([k, v]) => k + '@' + v).join(', ');
    el.innerHTML = '<dl class="kv">' +
      '<dt>duel</dt><dd>' + esc(d.participants.join(' vs ')) + '</dd>' +
      '<dt>status</dt><dd>' + esc(d.status) + '</dd>' +
      (d.winner ? '<dt>winner</dt><dd>' + esc(d.winner) + '</dd>' : '') +
      (d.endType ? '<dt>end type</dt><dd>' + esc(d.endType) + '</dd>' : '') +
      '<dt>restarts</dt><dd>' + d.restarts + '</dd>' +
      (last ? '<dt>last check-ins</dt><dd><code>' + esc(last) + '</code></dd>' : '') +
      '<dt>transitions</dt><dd>' + evs.map(l => esc(l.action) + ' @#' + l.postNumber).join('<br>') + '</dd></dl>';
  }

  // TAB: ground truth (curated D# vs detector V#)
  function tabGt() {
    const sec = document.getElementById('tab-gt');
    sec.innerHTML = '<div class="layout wide"><div class="col" id="gt-main"></div><div class="col detail"></div></div>';
    const main = sec.querySelector('#gt-main');
    if (!gt || !gt.duels) { main.innerHTML = '<div class="muted">no ground truth embedded.</div>'; return; }
    const gmeta = gt.meta || {};
    const matched = gtMap.matches.length, missing = gtMap.missing.length, phantom = gtMap.phantom.length;
    const summary = '<div class="gt-sum"><span>curated <b>' + (gtMap.gtCount || 0) + '</b> duels (' + esc(String(gmeta.pages || '')) + ' pages)</span>' +
      '<span>detector <b>' + (gtMap.v2Count || 0) + '</b> duels</span>' +
      '<span><span class="pill match">' + matched + ' matched</span></span>' +
      '<span><span class="pill missing">' + missing + ' missing</span></span>' +
      '<span><span class="pill phantom">' + phantom + ' phantom</span></span></div>';

    // Curated -> detector: every curated duel, matched or MISSING.
    const organizer = ((ruleset.rules || {}).organizer) || '';
    const nrm = (t) => String(t == null ? '' : t).toLowerCase().replace(/\s+/g, '');
    const isOrgPair = (pair) => !!organizer && (pair || []).some(n => nrm(n) === nrm(organizer));
    const curatedRows = [];
    gtMap.matches.forEach(m => curatedRows.push({ key: [m.gt, m.v2, m.gtPair.join(' '), (m.v2Pair || []).join(' ')].join(' '), html:
      '<td>' + esc(m.gt) + '</td><td>' + esc((m.gtPair || []).join(' vs ')) + '</td><td class="arrow">\u2192</td>' +
      '<td>' + esc(m.v2) + '</td><td>' + esc((m.v2Pair || []).join(' vs ')) + '</td>' +
      '<td>' + esc((m.v2Status || '') + (m.v2EndType ? (' · ' + m.v2EndType) : '') + (m.v2Winner ? (' · W ' + m.v2Winner) : '')) + '</td>' +
      '<td>' + pill('match', 'MATCH') + '</td>' }));
    gtMap.missing.forEach(x => curatedRows.push({ key: [x.gt, x.gtPair.join(' '), 'missing'].join(' '), html:
      '<td>' + esc(x.gt) + '</td><td>' + esc((x.gtPair || []).join(' vs ')) + '</td><td class="arrow">\u2192</td>' +
      '<td class="muted">\u2014</td><td class="muted">not formed</td><td class="muted">' + esc(isOrgPair(x.gtPair) ? 'organizer-as-fighter' : 'not formed') + '</td>' +
      '<td>' + pill('missing', 'MISSING') + '</td>' }));

    // Detector -> curated: every v2 duel, matched or PHANTOM.
    const detRows = [];
    gtMap.matches.forEach(m => detRows.push({ key: [m.v2, m.gt, m.v2Pair.join(' ')].join(' '), html:
      '<td>' + esc(m.v2) + '</td><td>' + esc((m.v2Pair || []).join(' vs ')) + '</td><td class="arrow">\u2192</td>' +
      '<td>' + esc(m.gt) + '</td><td>' + pill('match', 'MATCH') + '</td>' }));
    gtMap.phantom.forEach(x => detRows.push({ key: [x.v2, x.v2Pair.join(' '), 'phantom'].join(' '), html:
      '<td>' + esc(x.v2) + '</td><td>' + esc((x.v2Pair || []).join(' vs ')) + '</td><td class="arrow">\u2192</td>' +
      '<td class="muted">\u2014</td><td>' + pill('phantom', 'PHANTOM') + '</td>' }));

    const tblA = '<div class="section-h">curated ground truth \u2192 detector (matched on normalized participant pairs)</div>' +
      '<table><thead><tr><th>GT</th><th>curated pairing</th><th></th><th>v2</th><th>v2 pairing</th><th>v2 outcome</th><th>verdict</th></tr></thead><tbody>' +
      curatedRows.map(r => '<tr data-key="' + esc(r.key) + '">' + r.html + '</tr>').join('') + '</tbody></table>';
    const tblB = '<div class="section-h">detector \u2192 curated ground truth</div>' +
      '<table><thead><tr><th>v2</th><th>v2 pairing</th><th></th><th>GT</th><th>verdict</th></tr></thead><tbody>' +
      detRows.map(r => '<tr data-key="' + esc(r.key) + '">' + r.html + '</tr>').join('') + '</tbody></table>';
    main.innerHTML = summary + tblA + tblB;
  }

  showTab('trees');
}

// CLI
function parseArgs(argv) {
  const opts = { out: 'detector-v2/visualization/index.html' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') opts.out = argv[++i];
    else if (argv[i] === '--help' || argv[i] === '-h') opts.help = true;
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log('usage: node detector-v2/visualization/build.js [--out FILE]'); return 0; }
  const outDir = path.join(ROOT, 'detector-v2', 'out');
  const ruleset = readJson(path.join(outDir, 'ruleset.json'));
  const traces = readJson(path.join(outDir, 'traces.json'));
  const events = readJson(path.join(outDir, 'events.json'));
  let gt = null;
  try { gt = readJson(path.join(ROOT, 'ground-truth', 'ground-truth.json')); } catch (e) { gt = null; }
  const html = buildHtml({ ruleset, traces, events, gt });
  const target = path.isAbsolute(opts.out) ? opts.out : path.join(ROOT, opts.out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, html);
  console.log('built ' + path.relative(ROOT, target) + ' (' + (html.length / 1024).toFixed(0) + ' KB, self-contained)');
  return 0;
}

if (require.main === module) {
  try { process.exit(main()); }
  catch (e) { console.error('build: ' + (e && e.stack || e)); process.exit(1); }
}

module.exports = { buildHtml, parseArgs, mapGroundTruth, buildRuleRows, buildView, pairKey };
