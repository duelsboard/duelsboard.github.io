/**
 * Staleness detection: determines if views.json data is stale (>48 hours old).
 * Exported as a module for testing; also usable in browser via app.js.
 */

const STALE_THRESHOLD_MS = 48 * 60 * 60 * 1000; // 48 hours

/**
 * @param {string|Date} lastUpdated - ISO timestamp or Date from meta.lastUpdated
 * @param {Date} [now] - override current time (for testing)
 * @returns {boolean} true if data is stale (older than 48 hours)
 */
function isStale(lastUpdated, now) {
  if (!lastUpdated) return true;
  const ts = new Date(lastUpdated).getTime();
  if (isNaN(ts)) return true;
  const reference = (now || new Date()).getTime();
  return (reference - ts) > STALE_THRESHOLD_MS;
}

/**
 * Compute human-readable age from lastUpdated to now.
 * @param {string|Date} lastUpdated
 * @param {Date} [now]
 * @returns {string} e.g. "3d ago", "52h ago", "just now"
 */
function staleAge(lastUpdated, now) {
  if (!lastUpdated) return 'unknown';
  const ts = new Date(lastUpdated).getTime();
  if (isNaN(ts)) return 'unknown';
  const reference = (now || new Date()).getTime();
  const ms = reference - ts;
  if (ms < 0) return 'just now';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

// Export for Node.js testing, attach to window for browser
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { isStale, staleAge, STALE_THRESHOLD_MS };
}
if (typeof window !== 'undefined') {
  window.isStale = isStale;
  window.staleAge = staleAge;
  window.STALE_THRESHOLD_MS = STALE_THRESHOLD_MS;
}
