const { isStale, staleAge, STALE_THRESHOLD_MS } = require('../staleness.js');

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${message}`);
  }
}

// --- isStale tests ---

// Fresh data (1 hour old) → not stale
assert(
  isStale('2026-12-12T11:00:00Z', new Date('2026-12-12T12:00:00Z')) === false,
  '1 hour old data should not be stale'
);

// Exactly 48 hours → not stale (must be >48h)
assert(
  isStale('2026-12-10T12:00:00Z', new Date('2026-12-12T12:00:00Z')) === false,
  'Exactly 48 hours old should not be stale (threshold is strictly >48h)'
);

// 49 hours old → stale
assert(
  isStale('2026-12-10T11:00:00Z', new Date('2026-12-12T12:00:00Z')) === true,
  '49 hours old data should be stale'
);

// 72 hours old → stale
assert(
  isStale('2026-12-09T12:00:00Z', new Date('2026-12-12T12:00:00Z')) === true,
  '72 hours old data should be stale'
);

// Null/undefined → stale (no data)
assert(isStale(null) === true, 'null lastUpdated should be stale');
assert(isStale(undefined) === true, 'undefined lastUpdated should be stale');
assert(isStale('') === true, 'empty string lastUpdated should be stale');
assert(isStale('not-a-date') === true, 'invalid date string should be stale');

// Date object input
assert(
  isStale(new Date('2026-12-10T11:00:00Z'), new Date('2026-12-12T12:00:00Z')) === true,
  'Date object input should work for stale check'
);

// Future timestamp → not stale
assert(
  isStale('2026-12-13T12:00:00Z', new Date('2026-12-12T12:00:00Z')) === false,
  'Future timestamp should not be stale'
);

// --- staleAge tests ---

assert(staleAge('2026-12-12T12:00:00Z', new Date('2026-12-12T12:00:00Z')) === 'just now',
  'Zero age returns "just now"');

assert(staleAge('2026-12-12T11:30:00Z', new Date('2026-12-12T12:00:00Z')) === '30m ago',
  '30 minutes returns "30m ago"');

assert(staleAge('2026-12-12T06:00:00Z', new Date('2026-12-12T12:00:00Z')) === '6h ago',
  '6 hours returns "6h ago"');

assert(staleAge('2026-12-09T12:00:00Z', new Date('2026-12-12T12:00:00Z')) === '3d ago',
  '3 days returns "3d ago"');

assert(staleAge(null) === 'unknown', 'null returns "unknown"');
assert(staleAge('garbage') === 'unknown', 'invalid date returns "unknown"');

// Future → "just now"
assert(
  staleAge('2026-12-13T12:00:00Z', new Date('2026-12-12T12:00:00Z')) === 'just now',
  'Future timestamp returns "just now"'
);

// --- Results ---
console.log(`\nStaleness tests: ${passed} passed, ${failed} failed, ${passed + failed} total`);
if (failed > 0) process.exit(1);
