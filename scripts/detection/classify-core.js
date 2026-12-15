'use strict';

// Shared spine behind every detection classifier: the verdict-record shape, Trace
// assembly, and the ordered first-match-wins branch-table runner that the
// classify* modules delegate to. Branch ORDER IS behaviour — the runner never
// reorders branches; the first one to return a record wins.

// A branch may return ABORT to veto the WHOLE table: the post is definitively not
// this event kind, so stop and report no verdict even if a later branch would
// have matched. This is how the strict start veto keeps detection from loosening
// when the gate and the label merge into one classifier.
const ABORT = Symbol('classify.abort');

// Run an ordered branch table. Each branch is (ctx) => record | null | ABORT.
// First non-null record wins; ABORT stops the table and yields null; a null from
// every branch means "this event kind does not apply" (the caller projects null).
function runBranches(branches, ctx) {
  for (const branch of branches) {
    const record = branch(ctx);
    if (record === ABORT) return null;
    if (record) return record;
  }
  return null;
}

// One Trace step: which post fired it, the literal that matched, and why it counts.
function traceStep(postNumber, author, matched, detail) {
  return { postNumber, author, matched, detail };
}

// The start verdict record: { verdict, patternId, reason, trace[] }.
function startRecord({ patternId, reason, trace }) {
  return { verdict: 'start', patternId, reason, trace };
}

module.exports = { ABORT, runBranches, traceStep, startRecord };
