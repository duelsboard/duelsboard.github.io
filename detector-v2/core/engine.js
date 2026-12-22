'use strict';

/* ============================================================================
 * detector-v2 :: core/engine.js
 * ----------------------------------------------------------------------------
 * A deterministic decision-tree evaluator — the spine of the "decision forest".
 *
 * A tree is PURE DATA: every node names a predicate (a string), never a
 * function value. Predicates live in the registry (core/registry.js) and are
 * looked up by name, so there is no eval / new Function anywhere and the whole
 * tree definition is JSON-serialisable — which is exactly what the ruleset
 * artifact and the visualisation render.
 *
 * Node kinds
 *   root         entry point of one tree; carries mode (firstMatch|collect).
 *   branch       ordered children, FIRST-MATCH-WINS. The winning child's verdict
 *                bubbles up as the branch verdict; later siblings are NOT evaluated.
 *   all          logical AND, short-circuits on the first fail.
 *   any          logical OR,  short-circuits on the first pass.
 *   not          logical NOT of a single child (aborts propagate).
 *   predicate    a leaf calling a named predicate against the context.
 *   context      a predicate leaf tagged for "resolve a relationship" (opponent,
 *                duel) so the visualisation can draw it differently.
 *   thresholdRef a leaf comparing a named numeric value against a named RULES
 *                threshold (op + ref) and recording the numbers.
 *   leaf         a labelled terminal that folds its children with op=all|any.
 *
 * Modes
 *   firstMatch   (root) evaluate branches in order, the first pass wins.
 *   collect      (root) evaluate every top-level child, gather all passes.
 *
 * ABORT / veto
 *   A predicate may return the ABORT sentinel meaning "this event is DEFINITIVELY
 *   not of this kind — stop, even if a looser sibling would have matched." ABORT
 *   short-circuits root/branch/any/all/not and marks the tree `aborted`. The veto
 *   is recorded in the trace, never silently swallowed.
 *
 * The evaluator is a pure function of (tree, registry, rules, ctx): same input,
 * same trace + verdict, byte for byte. It reads no clock and touches no fs.
 * ========================================================================== */

// The veto sentinel. Distinct from false: false means "this node did not pass",
// ABORT means "the whole tree must not match for this post/duel".
const ABORT = Symbol('detector-v2.abort');

// Trace node statuses.
const PASS = 'pass';
const FAIL = 'fail';
const ABORTED = 'aborted';
const SKIPPED = 'skipped'; // short-circuited, never evaluated
const ERROR = 'error';     // a node that could not compute a value (e.g. a non-finite threshold)

// Normalise whatever a predicate returns into { status, reason?, evidence?, value? }.
function normalizePredicateResult(raw) {
  if (raw === ABORT) return { status: ABORTED };
  if (raw && typeof raw === 'object' && raw.__abort) return { status: ABORTED, reason: raw.reason, evidence: raw.evidence };
  if (raw === true) return { status: PASS };
  if (raw === false || raw == null) return { status: FAIL };
  if (typeof raw === 'object') {
    return {
      status: raw.pass ? PASS : FAIL,
      reason: raw.reason,
      evidence: raw.evidence,
      value: raw.value,
    };
  }
  // A truthy scalar counts as a pass; keep the scalar as evidence so it is visible.
  return raw ? { status: PASS, evidence: String(raw) } : { status: FAIL };
}

// Build a veto from inside a predicate: `return abort('rules post')`.
function abort(reason, evidence) {
  return { __abort: true, reason, evidence };
}

// Assemble a verdict from a passing node + its predicate result. Node fields
// (ruleId/patternId/action/reason) seed the verdict; the predicate's own
// reason/evidence enrich it. The verdict is what the runner turns into an event.
function nodeVerdict(node, predResult) {
  const v = {};
  if (node.ruleId != null) v.ruleId = node.ruleId;
  if (node.patternId != null) v.patternId = node.patternId;
  if (node.action != null) v.action = node.action;
  const leafish = node.kind === 'thresholdRef' || node.kind === 'predicate' || node.kind === 'context' || node.kind === 'leaf';
  if (leafish && predResult && predResult.reason) v.reason = predResult.reason;
  else if (node.reason) v.reason = node.reason;
  const ev = [];
  if (predResult && predResult.evidence != null) pushEvidence(ev, predResult.evidence);
  if (ev.length) v.evidence = ev;
  if (predResult && predResult.value != null) v.value = predResult.value;
  copyCustom(node, v);
  return v;
}

function pushEvidence(arr, e) {
  if (Array.isArray(e)) for (const x of e) arr.push(x);
  else arr.push(e);
}

// Custom, tree-author-defined verdict fields the runner needs (start strength,
// weak-only flag, end subtype). Kept in one list so the passthrough is explicit.
const CUSTOM_VERDICT_FIELDS = ['strength', 'weakOnly', 'endType', 'offer'];
function copyCustom(node, v) {
  for (const k of CUSTOM_VERDICT_FIELDS) if (node[k] != null && v[k] == null) v[k] = node[k];
}

// Merge evidence + attribution from children into a composite verdict.
function compositeVerdict(node, childVerdicts) {
  const v = {};
  if (node.ruleId != null) v.ruleId = node.ruleId;
  if (node.patternId != null) v.patternId = node.patternId;
  if (node.action != null) v.action = node.action;
  if (node.reason) v.reason = node.reason;
  const ev = [];
  let childReason = null; // the LAST passing child's reason wins (the terminal resolver)
  for (const cv of childVerdicts) {
    if (!cv) continue;
    if (cv.evidence) pushEvidence(ev, cv.evidence);
    if (v.patternId == null && cv.patternId != null) v.patternId = cv.patternId;
    if (v.ruleId == null && cv.ruleId != null) v.ruleId = cv.ruleId;
    if (cv.reason) childReason = cv.reason;
  }
  // A composite inherits a reason from its children when it declares none of its
  // own, so a signal whose `all` node omits a reason still reports WHY it fired
  // (a START inherits its resolver node's "organizer commissioned a duel").
  if (!v.reason && childReason) v.reason = childReason;
  if (ev.length) v.evidence = ev;
  copyCustom(node, v);
  return v;
}

// Evaluate a composite child list for a given kind, honouring short-circuit rules.
function evalChildren(kind, nodes, ctx, engine) {
  const traces = [];
  const verdicts = [];
  let sawError = false;
  for (let i = 0; i < nodes.length; i++) {
    const t = engine(nodes[i], ctx);
    traces.push(t.trace);
    if (t.status === ABORTED) {
      markSkipped(nodes.slice(i + 1), traces);
      return { status: ABORTED, traces, verdicts };
    }
    // A guard child is a precondition, never a match candidate: pass => keep going,
    // fail => the whole composite cannot apply.
    if (t.guard) {
      if (t.status === FAIL) { markSkipped(nodes.slice(i + 1), traces); return { status: FAIL, traces, verdicts }; }
      continue;
    }
    if (t.status === ERROR) sawError = true;
    if (kind === 'all') {
      if (t.status === PASS) { if (t.verdict) verdicts.push(t.verdict); }
      else if (t.status === ERROR) { markSkipped(nodes.slice(i + 1), traces); return { status: ERROR, traces, verdicts }; }
      else { markSkipped(nodes.slice(i + 1), traces); return { status: FAIL, traces, verdicts }; }
    } else if (kind === 'any') {
      if (t.status === PASS) {
        if (t.verdict) verdicts.push(t.verdict);
        markSkipped(nodes.slice(i + 1), traces);
        return { status: PASS, traces, verdicts };
      }
    } else if (kind === 'branch') {
      if (t.status === PASS) { // FIRST-MATCH-WINS: the winning child IS the branch verdict
        if (t.verdict) verdicts.push(t.verdict);
        markSkipped(nodes.slice(i + 1), traces);
        return { status: PASS, traces, verdicts, winner: t };
      }
    }
  }
  const status = kind === 'all' ? PASS : (sawError ? ERROR : FAIL);
  return { status, traces, verdicts };
}

// Attach a synthetic `skipped` trace for each non-evaluated sibling so the trace
// tree is COMPLETE (the visualisation can grey them out).
function markSkipped(nodes, traces) {
  for (const n of nodes) traces.push(skippedTrace(n));
}

function skippedTrace(node) {
  const t = { id: node.id, kind: node.kind, label: node.label, status: SKIPPED };
  if (node.patternId != null) t.patternId = node.patternId;
  if (node.ruleId != null) t.ruleId = node.ruleId;
  if (node.children && node.children.length) t.children = node.children.map(skippedTrace);
  return t;
}

// ---------------------------------------------------------------------------
// makeEngine — build the recursive evaluator bound to a registry + rules.
// ---------------------------------------------------------------------------
function makeEngine({ registry, rules }) {
  function evaluate(node, ctx) {
    switch (node.kind) {
      case 'root': {
        const mode = node.mode || 'firstMatch';
        const kids = node.children || [];
        const traces = [];
        const matches = [];
        let aborted = false;
        let guardFailed = false;
        let sawError = false;
        for (let i = 0; i < kids.length; i++) {
          const t = evaluate(kids[i], ctx);
          traces.push(t.trace);
          if (t.status === ABORTED) {
            aborted = true;
            markSkipped(kids.slice(i + 1), traces);
            break;
          }
          // A guard child is a precondition, never a match candidate. It gates the
          // outcome siblings but must not itself satisfy the root (B1: the silence
          // guard was taken as the match, so every outcome node was skipped).
          if (t.guard) {
            if (t.status === FAIL) { guardFailed = true; markSkipped(kids.slice(i + 1), traces); break; }
            continue;
          }
          if (t.status === ERROR) sawError = true;
          if (t.status === PASS) {
            matches.push({ verdict: t.verdict, trace: t.trace });
            if (mode === 'firstMatch') { markSkipped(kids.slice(i + 1), traces); break; }
          }
        }
        let status;
        if (aborted) status = ABORTED;
        else if (guardFailed) status = FAIL;
        else if (matches.length) status = PASS;
        else if (sawError) status = ERROR;
        else status = FAIL;
        const trace = { id: node.id, kind: 'root', label: node.label, status, children: traces, mode };
        const result = { status, trace };
        if (matches.length) {
          const primary = matches[0].verdict;
          result.matched = true;
          result.verdict = mode === 'collect'
            ? Object.assign({}, primary, { collect: matches.map(m => m.verdict) })
            : primary;
        } else {
          result.matched = false;
        }
        return result;
      }

      case 'branch':
      case 'all':
      case 'any': {
        const r = evalChildren(node.kind, node.children || [], ctx, evaluate);
        const trace = baseTrace(node, r.status, r.traces);
        const out = { status: r.status, trace };
        if (r.status === PASS) {
          out.verdict = node.kind === 'branch' && r.winner
            ? r.winner.verdict
            : compositeVerdict(node, r.verdicts);
        }
        return out;
      }

      case 'not': {
        const child = (node.children || [])[0];
        const t = child ? evaluate(child, ctx) : { status: FAIL, trace: skippedTrace({ kind: 'not' }) };
        const status = t.status === ABORTED ? ABORTED : (t.status === PASS ? FAIL : PASS);
        const trace = baseTrace(node, status, t.trace ? [t.trace] : []);
        const out = { status, trace };
        if (status === PASS) out.verdict = nodeVerdict(node, null);
        return out;
      }

      case 'leaf': {
        const kind = node.op || 'all';
        const r = evalChildren(kind, node.children || [], ctx, evaluate);
        const trace = baseTrace(node, r.status, r.traces);
        const out = { status: r.status, trace };
        if (r.status === PASS) out.verdict = nodeVerdict(node, { reason: node.reason });
        return out;
      }

      case 'predicate':
      case 'context': {
        const fn = registry[node.pred];
        if (typeof fn !== 'function') throw new Error('predicate not in registry: ' + node.pred + ' (node ' + node.id + ')');
        const pr = normalizePredicateResult(fn(ctx, node.args || {}, node));
        const trace = baseTrace(node, pr.status);
        if (node.pred) trace.pred = node.pred;
        if (pr.reason) trace.reason = pr.reason;
        if (pr.evidence != null) trace.evidence = Array.isArray(pr.evidence) ? pr.evidence : [pr.evidence];
        const out = { status: pr.status, trace };
        if (pr.status === PASS) out.verdict = nodeVerdict(node, pr);
        return out;
      }

      case 'thresholdRef': {
        const fn = registry[node.valuePred];
        if (typeof fn !== 'function') throw new Error('valuePred not in registry: ' + node.valuePred + ' (node ' + node.id + ')');
        const pr = normalizePredicateResult(fn(ctx, node.args || {}, node));
        const threshold = rules[node.ref];
        if (threshold == null) throw new Error('threshold ref not in rules: ' + node.ref + ' (node ' + node.id + ')');
        if (pr.status === ABORTED) {
          const at = baseTrace(node, ABORTED);
          if (pr.reason) at.reason = pr.reason;
          return { status: ABORTED, trace: at };
        }
        const value = typeof pr.value === 'number' ? pr.value : Number(pr.evidence);
        // Fail LOUDLY on a non-finite measurement: a NaN value (e.g. a duel missing
        // startedEpoch) records an `error` status + reason instead of a silent fail.
        if (!Number.isFinite(value)) {
          const et = baseTrace(node, ERROR);
          et.threshold = { name: node.ref, op: node.op, threshold, value: null };
          const measured = pr.value != null ? pr.value : pr.evidence;
          et.reason = 'non-finite value for ' + node.ref + ' (measured ' + String(measured) + ') — cannot compare ' + node.op + ' ' + threshold;
          return { status: ERROR, trace: et };
        }
        const pass = compare(value, node.op, threshold);
        const status = pass ? PASS : FAIL;
        const trace = baseTrace(node, status);
        trace.threshold = { name: node.ref, op: node.op, threshold, value };
        if (pr.reason) trace.reason = pr.reason;
        const out = { status, trace };
        if (status === PASS) out.verdict = nodeVerdict(node, { value, reason: node.reason || (node.ref + '=' + threshold + ', value=' + value + ' ' + node.op) });
        return out;
      }

      case 'guard': {
        // A precondition wrapper: it passes/fails with its single child but is NEVER
        // a match candidate. root/branch/any/all see `guard: true` and do not treat a
        // passing guard as the tree's match — it only gates the outcome siblings.
        const child = (node.children || [])[0];
        const t = child ? evaluate(child, ctx) : { status: FAIL, trace: null };
        const trace = baseTrace(node, t.status, t.trace ? [t.trace] : []);
        return { status: t.status, trace, guard: true };
      }

      default:
        throw new Error('unknown node kind: ' + node.kind);
    }
  }
  return evaluate;
}

function baseTrace(node, status, children) {
  const t = { id: node.id, kind: node.kind, label: node.label, status };
  if (node.patternId != null) t.patternId = node.patternId;
  if (node.ruleId != null) t.ruleId = node.ruleId;
  if (node.action != null) t.action = node.action;
  if (children && children.length) t.children = children;
  return t;
}

function compare(value, op, threshold) {
  if (value == null || Number.isNaN(value)) return false;
  switch (op) {
    case '>': return value > threshold;
    case '>=': return value >= threshold;
    case '<': return value < threshold;
    case '<=': return value <= threshold;
    case '==': return value === threshold;
    case '!=': return value !== threshold;
    default: throw new Error('unknown threshold op: ' + op);
  }
}

// Run a whole forest (named trees) against one context. Returns a map keyed by
// tree name -> { matched, status, verdict, trace }. Errors are not swallowed.
function runForest(forest, ctx, { registry, rules }) {
  const evaluate = makeEngine({ registry, rules });
  const out = {};
  for (const [name, tree] of Object.entries(forest)) out[name] = evaluate(tree, ctx);
  return out;
}

// ---------------------------------------------------------------------------
// shape — export a tree as a plain, serialisable descriptor for the
// visualisation: id/kind/label/patternId/ruleId/pred/children, no functions.
// ---------------------------------------------------------------------------
function shape(node) {
  const s = { id: node.id, kind: node.kind, label: node.label };
  if (node.mode) s.mode = node.mode;
  if (node.ruleId != null) s.ruleId = node.ruleId;
  if (node.patternId != null) s.patternId = node.patternId;
  if (node.action != null) s.action = node.action;
  for (const k of CUSTOM_VERDICT_FIELDS) if (node[k] != null) s[k] = node[k];
  if (node.reason) s.reason = node.reason;
  if (node.pred) s.pred = node.pred;
  if (node.args && Object.keys(node.args).length) s.args = node.args;
  if (node.valuePred) s.valuePred = node.valuePred;
  if (node.op) s.op = node.op;
  if (node.ref) s.ref = node.ref;
  if (node.children && node.children.length) s.children = node.children.map(shape);
  return s;
}

module.exports = {
  ABORT, abort, PASS, FAIL, ABORTED, SKIPPED, ERROR,
  makeEngine, runForest, shape,
};
