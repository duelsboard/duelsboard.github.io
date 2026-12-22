#!/usr/bin/env node
'use strict';

/* ============================================================================
 * detector-v2 :: runner/run-corpus.js
 * ----------------------------------------------------------------------------
 * The corpus/window runner. It reads the scraped corpus + the curated ground
 * truth + identities, runs the decision forest over the analyzed PAGE WINDOW,
 * drives the stateful lifecycle, sweeps silence at the window edge, and writes
 * three deterministic artifacts under detector-v2/out/:
 *
 *   ruleset.json   every tree shape + predicate names + RULES + pattern index
 *   traces.json    the full per-post trace tree, per-lifecycle-event trace, silence traces
 *   events.json    the projected signal events, the lifecycle transitions, and duel cards
 *
 * Usage:
 *   node detector-v2/runner/run-corpus.js [--pages N] [--posts F] [--gt F]
 *                                         [--identities F] [--out DIR] [--stdout]
 *
 * Default analyzed window = ground-truth.json meta.pages (the pages a human
 * analyzed). Deterministic by construction: no clock is ever read, and the output
 * is written with a fixed key order (JSON.stringify over insertion-ordered
 * objects), so unchanged inputs reproduce the files byte-for-byte.
 *
 * The lifecycle mutates state ONLY here (the tree layer stays pure): applyAction
 * is the single place a duel changes, which is what makes a trace replayable.
 * ========================================================================== */

const fs = require('fs');
const path = require('path');

const { makeEngine } = require('../core/engine');
const { RULES } = require('../core/rules');
const { REGISTRY } = require('../core/registry');
const U = require('../core/util');
const {
  POST_FOREST, POST_META, SILENCE_TREE, LIFECYCLE_TREE, buildRuleset,
} = require('../trees/index');

const POSTS_PER_PAGE = 20;
const derivedPage = (post) => Math.floor((post.number - 1) / POSTS_PER_PAGE) + 1;

// Feed order when several signal trees match ONE post. Precedence matters: an END
// before a CONFESSION so "I relapsed, X wins" closes the duel instead of restarting
// it; a START before a CHECK-IN so a check-in that opens a duel registers the duel
// before it tries to update it.
const FEED_ORDER = ['start', 'end', 'confession', 'checkin'];

// ---------------------------------------------------------------------------
// Window model (self-contained, mirrors the intent of the v1 gt-window but owned
// by v2). corpus = posts up to the edge (context lookback reads it); window = the
// analyzed pages within it. `edge` is the newest ground-truth-cited post.
// ---------------------------------------------------------------------------
function buildWindow({ posts, gt, pages: pagesOverride }) {
  const sorted = [...posts].sort((a, b) => a.epoch - b.epoch);
  let pages = pagesOverride;
  let edge = null;

  if (gt && Array.isArray(gt.events)) {
    const byId = new Map(posts.map(p => [p.id, p]));
    for (const e of gt.events) {
      const p = byId.get(Number(e.post));
      if (p && (!edge || p.epoch > edge.epoch)) edge = p;
    }
    if (pages == null) pages = (gt.meta && gt.meta.pages) || null;
  }
  if (pages == null) pages = edge ? derivedPage(edge) : 1;
  if (!edge) {
    const inPage = sorted.filter(p => derivedPage(p) <= pages);
    edge = inPage.length ? inPage[inPage.length - 1] : sorted[sorted.length - 1];
  }

  const corpus = sorted.filter(p => p.epoch <= edge.epoch);
  const windowPosts = corpus.filter(p => derivedPage(p) <= pages && p.number <= edge.number);
  const windowNumbers = new Set(windowPosts.map(p => p.number));
  return {
    pages,
    corpus,
    windowNumbers,
    windowPosts: windowPosts.length,
    corpusPosts: corpus.length,
    edge: { id: edge.id, number: edge.number, epoch: edge.epoch, timestamp: edge.timestamp },
    atEdge: (p) => p.number === edge.number,
  };
}

// ---------------------------------------------------------------------------
// Projection: a matched tree + its post context -> a compact lifecycle signal.
// ---------------------------------------------------------------------------
function project(kind, result, post, ctx, alias, window) {
  const v = result.verdict || {};
  return {
    kind,
    postNumber: post.number,
    page: derivedPage(post),
    author: U.canon(post.author, alias),
    opponent: ctx.facts.opponent || null,
    participants: ctx.facts.participants || null,   // [a,b] for starts
    endType: v.endType || null,
    strength: v.strength || null,
    strong: v.strength === 'strong',
    weakOnly: v.weakOnly || null,
    offer: v.offer || null,
    ruleId: v.ruleId || null,
    patternId: v.patternId || null,
    reason: v.reason || null,
    evidence: v.evidence || null,
    epoch: post.epoch,
    timestamp: post.timestamp,
    windowEdge: !!window.atEdge(post),
  };
}

// ---------------------------------------------------------------------------
// Lifecycle state + the single mutator. `facts` come from the lifecycle tree run
// (which duel was attached / which to supersede / who wins).
// ---------------------------------------------------------------------------
function newBoard() { return { duels: [], seq: 0 }; }

function counterpart(duel, author) { return duel.participants.find(p => p !== author) || null; }

function applyAction(action, event, facts, board, lifecycleEvents, verdict) {
  const now = event.epoch;
  const close = (duel, endType, winner, reason) => {
    duel.status = 'closed';
    duel.endType = endType;
    duel.winner = winner || null;
    duel.endEpoch = now;
    duel.endPost = event.postNumber;
    lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action, duelId: duel.id, participants: duel.participants.slice(), winner: duel.winner, endType, reason });
  };
  const create = (participants) => {
    board.seq += 1;
    const id = 'V' + String(board.seq).padStart(2, '0');
    const duel = { id, participants: participants.slice(), status: 'active', startedEpoch: now, startPost: event.postNumber, restarts: 0, lastCheckin: {}, winner: null, endType: null };
    board.duels.push(duel);
    lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action: 'create', duelId: id, participants: duel.participants.slice(), winner: null, endType: null, reason: 'duel formed' });
    return duel;
  };

  switch (action) {
    case 'create':
      create(event.participants);
      break;
    case 'supersede': {
      const old = facts.supersedeDuel;
      if (old && old.status === 'active') {
        old.status = 'closed'; old.endType = 'superseded'; old.winner = null; old.endEpoch = now; old.endPost = event.postNumber;
        lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action: 'supersede-nocontest', duelId: old.id, participants: old.participants.slice(), winner: null, endType: 'superseded', reason: 'prior duel cancelled (no-contest) by a strong new start' });
      }
      create(event.participants);
      break;
    }
    case 'reject-weak':
    case 'reject':
      lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action, duelId: null, participants: event.participants || null, winner: null, endType: null, reason: (verdict && verdict.reason) || (facts && facts.reason) || 'no board change' });
      break;
    case 'checkin-update': {
      const duel = facts.duel;
      duel.lastCheckin[event.author] = now;
      lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action, duelId: duel.id, participants: duel.participants.slice(), winner: null, endType: null, reason: 'last check-in updated' });
      break;
    }
    case 'end': {
      const duel = facts.duel;
      const endType = event.endType || 'concede';
      if (endType === 'draw') close(duel, 'draw', null, 'draw declared');
      else close(duel, endType, counterpart(duel, event.author), 'closed by ' + event.author);
      break;
    }
    case 'grace-restart': {
      const duel = facts.duel;
      duel.restarts += 1;
      duel.startedEpoch = now; duel.startPost = event.postNumber;
      lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action, duelId: duel.id, participants: duel.participants.slice(), winner: null, endType: null, reason: `grace restart ${duel.restarts}; day counter reset` });
      break;
    }
    case 'grace-exhaustion': {
      const duel = facts.duel;
      close(duel, 'restart-exhaustion', counterpart(duel, event.author), 'confessor used all restarts and loses');
      break;
    }
    case 'grace-expiry-loss': {
      const duel = facts.duel;
      close(duel, 'grace-expiry', counterpart(duel, event.author), 'grace window closed; declaring fighter concedes');
      break;
    }
    default:
      // Unknown action: recorded, no mutation. Keeps a bug visible in events.
      lifecycleEvents.push({ postNumber: event.postNumber, kind: event.kind, action: 'unknown:' + action, duelId: null, participants: event.participants || null, winner: null, endType: null, reason: 'unhandled lifecycle action' });
  }
}

// ---------------------------------------------------------------------------
// runCorpus — the whole pipeline as a pure function of parsed inputs.
// ---------------------------------------------------------------------------
function runCorpus({ posts, gt, identities, pages }) {
  // Seed identity resolution with every corpus author spelling so a name parsed
  // from a vs-line ("Timonk") and the real author key ("timonk") collapse to one
  // canonical (B4: identity casing/space). identities still win on any clash.
  const authorSeed = [...new Set((posts || []).map((p) => p.author))];
  const alias = U.buildAliasMap(identities, authorSeed);
  const organizer = RULES.organizer;
  const window = buildWindow({ posts, gt, pages });
  const evaluatePost = makeEngine({ registry: REGISTRY, rules: RULES });
  const evaluateLifecycle = evaluatePost; // same engine; different ctx shape

  const board = newBoard();
  const signals = [];
  const lifecycleEvents = [];
  const tracePosts = [];
  const lifecycleTraces = [];

  // 1) per-post signal forest over the corpus.
  window.corpus.forEach((post, index) => {
    const inWindow = window.windowNumbers.has(post.number);
    const postTraces = {};
    const matchedByKind = {};
    for (const meta of POST_META) {
      const ctx = { post, posts: window.corpus, index, aliasToCanonical: alias, organizer, facts: { norm: U.normBody(post) } };
      const res = evaluatePost(POST_FOREST[meta.name], ctx);
      postTraces[meta.name] = { matched: !!res.matched, status: res.status, trace: res.trace };
      if (res.matched) matchedByKind[meta.name] = project(meta.eventKind, res, post, ctx, alias, window);
    }
    // Only REPORT signals for in-window posts, but keep every post's trace for the
    // explorer (context posts before the window still matter to the lookups).
    if (inWindow) for (const name of Object.keys(matchedByKind)) signals.push(matchedByKind[name]);

    // 2) drive the lifecycle in precedence order, using the in-window signals only.
    if (inWindow) {
      for (const kind of FEED_ORDER) {
        const ev = matchedByKind[kind];
        if (!ev) continue;
        const lctx = { event: ev, state: board, aliasToCanonical: alias, organizer, facts: {} };
        const res = evaluateLifecycle(LIFECYCLE_TREE, lctx);
        lifecycleTraces.push({ postNumber: post.number, kind, matched: !!res.matched, status: res.status, trace: res.trace });
        if (res.matched && res.verdict && res.verdict.action) {
          applyAction(res.verdict.action, ev, lctx.facts, board, lifecycleEvents, res.verdict);
        } else {
          lifecycleEvents.push({ postNumber: post.number, kind, action: 'no-transition', duelId: null, participants: ev.participants || null, winner: null, endType: null, reason: 'lifecycle produced no action for this signal' });
        }
      }
    }
    tracePosts.push({ number: post.number, author: post.author, page: derivedPage(post), inWindow, trees: postTraces });
  });

  // 3) silence sweep at the window edge for every duel still open.
  const silenceTraces = [];
  for (const duel of board.duels) {
    if (duel.status !== 'active') continue;
    const sctx = { duel, edgeEpoch: window.edge.epoch, aliasToCanonical: alias, facts: {} };
    const res = evaluatePost(SILENCE_TREE, sctx);
    silenceTraces.push({ duelId: duel.id, participants: duel.participants.slice(), matched: !!res.matched, status: res.status, trace: res.trace });
    if (res.matched && res.verdict && res.verdict.endType) {
      const endType = res.verdict.endType;
      const winner = endType === 'mutual-silence' ? null : (sctx.facts.winner || null);
      duel.status = 'closed'; duel.endType = endType; duel.winner = winner; duel.endEpoch = window.edge.epoch; duel.endPost = window.edge.number;
      lifecycleEvents.push({ postNumber: window.edge.number, kind: 'silence', action: 'silence-' + endType, duelId: duel.id, participants: duel.participants.slice(), winner, endType, reason: res.verdict.reason, windowEdge: true });
    }
  }

  const duels = board.duels.map(d => ({
    id: d.id, participants: d.participants.slice(), status: d.status,
    startPost: d.startPost, startedEpoch: d.startedEpoch,
    endPost: d.endPost != null ? d.endPost : null, endType: d.endType, winner: d.winner,
    restarts: d.restarts, lastCheckin: d.lastCheckin,
  }));

  return {
    window: {
      pages: window.pages, corpusPosts: window.corpusPosts, windowPosts: window.windowPosts,
      edgeNumber: window.edge.number, edgeId: window.edge.id, edgeTimestamp: window.edge.timestamp,
    },
    signals, lifecycleEvents, duels,
    traces: { posts: tracePosts, lifecycle: lifecycleTraces, silence: silenceTraces },
    ruleset: buildRuleset(),
  };
}

// ---------------------------------------------------------------------------
// CLI. Writes out/ruleset.json, out/traces.json, out/events.json deterministically
// (no clock, no fs randomness). --stdout prints instead of writing.
// ---------------------------------------------------------------------------
const ROOT = path.join(__dirname, '..', '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.isAbsolute(p) ? p : path.join(ROOT, p), 'utf8'));

function parseArgs(argv) {
  const opts = { posts: 'data/posts.json', gt: 'ground-truth/ground-truth.json', identities: 'data/identities.json', out: 'detector-v2/out', stdout: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v == null) throw new Error('missing value for ' + a); return v; };
    if (a === '--pages') opts.pages = Number(next());
    else if (a === '--posts') opts.posts = next();
    else if (a === '--gt') opts.gt = next();
    else if (a === '--identities') opts.identities = next();
    else if (a === '--out') opts.out = next();
    else if (a === '--stdout') opts.stdout = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new Error('unknown argument: ' + a);
  }
  return opts;
}

const json = (x) => JSON.stringify(x, null, 2) + '\n';

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('usage: node detector-v2/runner/run-corpus.js [--pages N] [--posts F] [--gt F] [--identities F] [--out DIR] [--stdout]');
    return 0;
  }
  const posts = readJson(opts.posts);
  const gt = opts.gt ? readJson(opts.gt) : null;
  const identities = opts.identities ? readJson(opts.identities) : {};
  const r = runCorpus({ posts, gt, identities, pages: opts.pages });

  if (opts.stdout) { process.stdout.write(json(r)); return 0; }

  const outDir = path.isAbsolute(opts.out) ? opts.out : path.join(ROOT, opts.out);
  fs.mkdirSync(outDir, { recursive: true });
  // Split the single result into the three committed artifacts.
  fs.writeFileSync(path.join(outDir, 'ruleset.json'), json(r.ruleset));
  fs.writeFileSync(path.join(outDir, 'traces.json'), json(r.traces));
  const eventsDoc = { window: r.window, signals: r.signals, lifecycle: r.lifecycleEvents, duels: r.duels };
  fs.writeFileSync(path.join(outDir, 'events.json'), json(eventsDoc));

  console.log(`window pages=${r.window.pages} corpus=${r.window.corpusPosts} windowPosts=${r.window.windowPosts} edge=#${r.window.edgeNumber}`);
  console.log(`signals=${r.signals.length} lifecycleEvents=${r.lifecycleEvents.length} duels=${r.duels.length} (active=${r.duels.filter(d => d.status === 'active').length})`);
  console.log(`wrote ${path.relative(ROOT, outDir)}/{ruleset,traces,events}.json`);
  return 0;
}

if (require.main === module) {
  try { process.exit(main()); }
  catch (e) { console.error('run-corpus: ' + (e && e.stack || e)); process.exit(1); }
}

module.exports = { runCorpus, buildWindow, applyAction, parseArgs, derivedPage };
