'use strict';

/* ============================================================================
 * detector-v2 :: core/registry.js
 * ----------------------------------------------------------------------------
 * One flat { name -> fn } map the engine binds against. It is deliberately the
 * ONLY place predicate implementations meet the trees: a tree node references a
 * predicate by its string name, the engine looks it up here. Merging the POST
 * and LIFECYCLE namespaces keeps the name space unique (an error is thrown on a
 * collision) so a tree can never accidentally call the wrong context's version.
 * ========================================================================== */

const POST = require('./predicates-post');
const LIFE = require('./predicates-lifecycle');

function build() {
  const registry = {};
  const sources = { POST, LIFE };
  for (const [ns, mod] of Object.entries(sources)) {
    for (const [name, fn] of Object.entries(mod)) {
      if (name.startsWith('_')) continue;      // skip helpers/_private keys
      if (typeof fn !== 'function') continue;
      if (Object.prototype.hasOwnProperty.call(registry, name)) {
        throw new Error(`duplicate predicate name across namespaces: ${name}`);
      }
      registry[name] = fn;
    }
  }
  return registry;
}

const REGISTRY = build();

// Names, sorted — the runner records these in ruleset.json so the visualisation
// can show which predicates a tree is allowed to call.
const PREDICATE_NAMES = Object.keys(REGISTRY).sort();

module.exports = { REGISTRY, PREDICATE_NAMES };
