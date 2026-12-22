'use strict';

/* ============================================================================
 * detector-v2 :: core/nodes.js
 * ----------------------------------------------------------------------------
 * Tiny builders that produce the PURE-DATA node objects the engine evaluates.
 * They exist only so tree files read like rules instead of like JSON: every
 * builder returns a plain object (no functions), so a tree stays serialisable and
 * the engine still binds predicates purely by name. `id` is required and must be
 * unique within a tree — it is the search/hover key the visualisation uses.
 * ========================================================================== */

const node = (kind, id, label, extra = {}) => Object.assign({ id, kind, label }, extra);

const root = (id, label, mode, children) => node('root', id, label, { mode, children });
const branch = (id, label, children, extra = {}) => node('branch', id, label, Object.assign({ children }, extra));
const all = (id, label, children, extra = {}) => node('all', id, label, Object.assign({ children }, extra));
const any = (id, label, children, extra = {}) => node('any', id, label, Object.assign({ children }, extra));
const not = (id, label, child, extra = {}) => node('not', id, label, Object.assign({ children: [child] }, extra));
const guard = (id, label, child, extra = {}) => node('guard', id, label, Object.assign({ children: [child] }, extra));
const pred = (id, label, name, args = {}, extra = {}) => node('predicate', id, label, Object.assign({ pred: name, args }, extra));
const ctx = (id, label, name, args = {}, extra = {}) => node('context', id, label, Object.assign({ pred: name, args }, extra));
const thr = (id, label, ref, op, valuePred, args = {}, extra = {}) => node('thresholdRef', id, label, Object.assign({ ref, op, valuePred, args }, extra));

module.exports = { node, root, branch, all, any, not, guard, pred, ctx, thr };
