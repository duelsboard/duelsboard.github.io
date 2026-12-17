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

// ===== Run-status footer (reports the cron's own outcome + last parsed post) ====
// The footer is a pure function of data/scrape-status.json + current time, so it
// is testable here exactly like isStale/staleAge. A quiet day is ok/newPosts:0;
// only a real failure or a dead cron changes the wording. No banner.
const JOB_STALE_MS = 48 * 60 * 60 * 1000; // cron runs daily; >48h since last run = not running
const FOOTER_MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function formatPostDate(epochSec) {
  if (epochSec == null) return '';
  const d = new Date(epochSec * 1000);
  if (isNaN(d.getTime())) return '';
  return `${FOOTER_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}
function formatStamp(date) {
  return `${FOOTER_MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function postLinkHtml(lastPost) {
  const label = formatPostDate(lastPost && lastPost.epoch);
  if (!label) return '';
  const safe = escapeHtml(label);
  if (!lastPost.url) return safe;
  return `<a href="${escapeHtml(lastPost.url)}" target="_blank" rel="noopener">${safe}</a>`;
}
// Returns {kind, text} for the status word (kind drives optional styling/tests).
function runStatusText(status, now) {
  if (!status || !status.runAt || isNaN(new Date(status.runAt).getTime())) {
    return { kind: 'unavailable', text: 'Status unavailable' };
  }
  const runTs = new Date(status.runAt);
  const ageMs = (now || new Date()).getTime() - runTs.getTime();
  if (ageMs > JOB_STALE_MS) {
    return { kind: 'notrun', text: `No update since ${formatStamp(runTs)}` };
  }
  if (status.outcome === 'error') {
    return { kind: 'error', text: `Ran ${staleAge(status.runAt, now)} · update failed` };
  }
  const np = status.newPosts || 0;
  return { kind: 'ok', text: `Updated ${staleAge(status.runAt, now)} · ${np > 0 ? `${np} new posts` : 'no new posts'}` };
}
// The full footer line (innerHTML): status word + a link to the last parsed post.
function updateFooterHTML(status, now) {
  const r = runStatusText(status, now);
  const link = postLinkHtml(status && status.lastPost);
  return link ? `${r.text} · last post: ${link}` : r.text;
}

// Export for Node.js testing, attach to window for browser
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { isStale, staleAge, STALE_THRESHOLD_MS, runStatusText, updateFooterHTML, postLinkHtml, formatPostDate, JOB_STALE_MS };
}
if (typeof window !== 'undefined') {
  window.isStale = isStale;
  window.staleAge = staleAge;
  window.STALE_THRESHOLD_MS = STALE_THRESHOLD_MS;
  window.runStatusText = runStatusText;
  window.updateFooterHTML = updateFooterHTML;
}
