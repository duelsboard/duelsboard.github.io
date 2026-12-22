'use strict';

/* ============================================================================
 * detector-v2 :: trees/index.js
 * ----------------------------------------------------------------------------
 * Assembles the DECISION FOREST. The POST forest is the five per-post signal
 * trees the runner evaluates against every analyzed post; SILENCE and LIFECYCLE
 * run in a duel context (at the window edge / after a signal respectively). Also
 * builds the RULESET descriptor: every tree's serialisable shape, the predicate
 * name space, the RULES the thresholds resolve against, and a read-only index of
 * patterns.json so the visualisation can search by pattern id.
 * ========================================================================== */

const { shape } = require('../core/engine');
const { RULES } = require('../core/rules');
const { PREDICATE_NAMES } = require('../core/registry');

const start = require('./post/start');
const end = require('./post/end');
const checkin = require('./post/checkin');
const confession = require('./post/confession');
const proposal = require('./post/proposal');
const silence = require('./post/silence');
const lifecycle = require('./lifecycle/duel-transition');

// The per-post forest evaluated against each analyzed post.
const POST_FOREST = {
  start: start.tree,
  end: end.tree,
  checkin: checkin.tree,
  confession: confession.tree,
  proposal: proposal.tree,
};
const POST_META = [start, end, checkin, confession, proposal].map(m => m.meta);

// Duel-context trees.
const SILENCE_TREE = silence.tree;
const LIFECYCLE_TREE = lifecycle.tree;

// A small read-only index over the curated patterns.json (repo root). Only ids +
// names + shortDesc are lifted — a search key + tooltip for the visualisation,
// never logic. Absent or unreadable → an empty index (the module never crashes).
function patternsIndex() {
  try {
    const p = require('../../patterns.json');
    return (p.patterns || []).map(x => ({ id: x.id, group: x.group, name: x.name, shortDesc: x.shortDesc }));
  } catch (e) {
    return [];
  }
}

function buildRuleset() {
  return {
    rulesetVersion: 1,
    schemaVersion: 'duels-detector-v2/1',
    rules: RULES,
    predicates: PREDICATE_NAMES,
    patterns: patternsIndex(),
    postTrees: POST_META.map(m => ({ meta: m, shape: shape(POST_FOREST[m.name]) })),
    silenceTree: { meta: silence.meta, shape: shape(SILENCE_TREE) },
    lifecycleTree: { meta: lifecycle.meta, shape: shape(LIFECYCLE_TREE) },
  };
}

module.exports = { POST_FOREST, POST_META, SILENCE_TREE, LIFECYCLE_TREE, buildRuleset, patternsIndex };
