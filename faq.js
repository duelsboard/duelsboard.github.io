(function (root) {
  'use strict';

  var PATTERNS = [];   // populated by setPatterns() (app.js fetches patterns.json once)

  // FAQ grouping: group key -> { heading, order }. Order here IS the display order.
  var GROUPS = [
    { key: 'start',      label: 'Starts' },
    { key: 'proposal',   label: 'Proposals' },
    { key: 'concession', label: 'Concession' },
    { key: 'draw',       label: 'Draw' },
    { key: 'restart',    label: 'Restart' },
    { key: 'cancel',     label: 'Cancel' },
    { key: 'silence',    label: 'Silence' },
    { key: 'checkin',    label: 'Check-ins' }
  ];

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Markdown-lite for longDesc: escape, `code` spans, "- " bullets, newline → <br>.
  function mdLite(text) {
    var esc = escapeHtml(text).replace(/`([^`]+)`/g, '<code>$1</code>');
    var lines = esc.split('\n').map(function (ln) {
      if (/^\s*[-*]\s+/.test(ln)) return '<span class="md-bullet">\u2022</span> ' + ln.replace(/^\s*[-*]\s+/, '');
      if (/^\s*Fires when:?\b/i.test(ln) || /^\s*Does not fire when:/i.test(ln) || /^\s*Effect:/i.test(ln) || /^\s*Exhaustion:/i.test(ln))
        return '<strong>' + ln.trim() + '</strong>';
      return ln;
    });
    return lines.join('<br>');
  }

  // Build the whole Patterns-reference section HTML from a patterns array. Pure.
  function patternsSectionHTML(patterns) {
    if (!Array.isArray(patterns) || patterns.length === 0) {
      return '<section class="faq-section faq-patterns"><h3>Detection patterns</h3>' +
        '<p class="faq-note">Detection patterns are loading\u2026</p></section>';
    }
    var byGroup = {};
    patterns.forEach(function (r) {
      if (!r || !r.id) return;
      var g = r.group || 'other';
      (byGroup[g] = byGroup[g] || []).push(r);
    });

    var parts = ['<section class="faq-section faq-patterns"><h3>Detection patterns</h3>'];
    GROUPS.forEach(function (grp) {
      var items = byGroup[grp.key];
      if (!items || !items.length) return;
      parts.push('<h4 class="faq-patterns__group">' + grp.label + '</h4>');
      items.forEach(function (r) {
        parts.push(
          '<details class="faq-pattern" id="pattern-' + escapeHtml(r.id) + '">' +
            '<summary class="faq-pattern__summary">' +
              '<span class="pattern-chip">' + escapeHtml(r.id) + '</span> ' +
              '<span class="faq-pattern__name">' + escapeHtml(r.name || '') + '</span>' +
            '</summary>' +
            '<div class="faq-pattern__body">' +
              (r.shortDesc ? '<p class="faq-pattern__short">' + escapeHtml(r.shortDesc) + '</p>' : '') +
              (r.longDesc ? '<div class="faq-pattern__long">' + mdLite(r.longDesc) + '</div>' : '') +
            '</div>' +
          '</details>'
        );
      });
    });
    parts.push('</section>');
    return parts.join('');
  }

  function setPatterns(input) {
    PATTERNS = Array.isArray(input) ? input
      : (input && Array.isArray(input.patterns) ? input.patterns : []);
    return PATTERNS;
  }

  const FAQ_HTML = `
  <div class="faq-overlay" role="dialog" aria-modal="true" aria-label="Frequently Asked Questions">
    <div class="faq-modal">
      <div class="faq-header">
        <h2>FAQ</h2>
        <button class="faq-close" type="button" aria-label="Close FAQ">&times;</button>
      </div>
      <div class="faq-body">

        <section class="faq-section">
          <h3>How to post</h3>
          <p>The system reads natural language — no special markup or commands needed. Write as you normally would in the thread.</p>
          <h4>Check-ins</h4>
          <p>Start your post with <strong>"Check in"</strong> or <strong>"Checking in"</strong>. You may optionally @mention your opponent first. The system detects this as your daily/weekly proof of progress.</p>
          <h4>Starting a duel</h4>
          <p>@mention someone and say you want to duel them, or accept a challenge someone made to you. Natural phrasing works: <em>"@user want to duel?"</em>, <em>"I accept"</em>, <em>"let's do it"</em>.</p>
          <h4>Ending a duel</h4>
          <p>Use natural language to signal an outcome:</p>
          <ul>
            <li><strong>Concede:</strong> "I relapsed", "You win", "I forfeit", "I lost"</li>
            <li><strong>Draw:</strong> "Let's call it a draw", "No contest", "We both relapsed"</li>
          </ul>
          <p class="faq-note">No artificial markup needed. Write naturally and the scripts will detect your intent.</p>
        </section>

        <section class="faq-section">
          <h3>Data &amp; privacy</h3>
          <p><strong>How data is gathered:</strong> An automated script periodically reads public forum posts from the duel thread. It extracts post text, usernames, and timestamps using pattern matching.</p>
          <p><strong>How data is stored:</strong> Processed results live in a public repository as structured JSON files. Only pseudonymous forum usernames are stored — no email addresses, IP addresses, or personal information beyond what you already post publicly.</p>
          <p><strong>What is NOT collected:</strong> No tracking, no analytics, no cookies, no fingerprinting. The site has no server to collect anything.</p>
        </section>

        <section class="faq-section">
          <h3>How this site works</h3>
          <p>This is a <strong>static website</strong> hosted on GitHub Pages:</p>
          <ul>
            <li>No backend server — files are served directly</li>
            <li>Data is pre-computed by an automated script (GitHub Actions) that runs once daily</li>
            <li>Each run: scrape new posts → detect events → recompute stats → commit results</li>
            <li>The page you see reads a single JSON file and renders it in your browser</li>
            <li>No tracking, no analytics, no external resources</li>
          </ul>
        </section>

        <section class="faq-section">
          <h3>Detection &amp; limitations</h3>
          <p><strong>How detection works:</strong> All detection uses scripted rules — regex patterns, keyword lists, and date arithmetic. Everything is deterministic and reproducible.</p>
          <p><strong>No AI or LLMs.</strong> No language model reads your posts. The system matches patterns it was explicitly programmed to find.</p>
          <p><strong>Known limitations:</strong></p>
          <ul>
            <li>Duel start detection catches ~72% of actual starts (false negatives possible)</li>
            <li>Check-in detection is highly accurate (~99%)</li>
            <li>Duel end detection is reliable (~97%)</li>
          </ul>
          <p><strong>Design philosophy:</strong> The system prefers to <em>miss</em> a duel rather than <em>invent</em> one. If your duel doesn't appear, a start was likely missed by the script. The data you see is trustworthy precisely because nothing is fabricated.</p>
        </section>

        <div id="faq-patterns-slot"></div>

        <section class="faq-section">
          <h3>Rules summary</h3>
          <ul>
            <li><strong>Check-in:</strong> At least once per week in your duel thread</li>
            <li><strong>Grace period:</strong> 3 days from duel start — if you relapse within the first 3 days, the duel restarts (max 2 restarts allowed)</li>
            <li><strong>Points:</strong> Win +3, Draw +1, Loss −1, plus +1 per completed week in an active duel</li>
            <li><strong>Stale:</strong> 7+ days without a check-in from either participant marks the duel as at-risk</li>
            <li><strong>Auto-end:</strong> One-sided silence &gt;7 days = other player wins. Both silent &gt;14 days = both lose</li>
            <li><strong>One duel per person:</strong> Starting a new duel auto-cancels your previous one (marked "no contest")</li>
          </ul>
        </section>

      </div>
    </div>
  </div>`;

  function openFaq() {
    var existing = document.querySelector('.faq-overlay');
    if (existing) return existing;
    const container = document.createElement('div');
    container.innerHTML = FAQ_HTML;
    const overlay = container.firstElementChild;
    // Inject the grouped Patterns reference (from patterns.json) into the slot.
    const slot = overlay.querySelector('#faq-patterns-slot');
    if (slot) slot.outerHTML = patternsSectionHTML(PATTERNS);
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    overlay.querySelector('.faq-close').addEventListener('click', closeFaq);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeFaq();
    });
    document.addEventListener('keydown', escHandler);
    return overlay;
  }

  function closeFaq() {
    const overlay = document.querySelector('.faq-overlay');
    if (overlay) overlay.remove();
    document.body.style.overflow = '';
    document.removeEventListener('keydown', escHandler);
    // Clear a #faq hash opened via routing, with no back-button trap.
    if (typeof location !== 'undefined' && location.hash === '#faq' &&
        typeof history !== 'undefined' && history.replaceState) {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }

  function escHandler(e) {
    if (e.key === 'Escape') closeFaq();
  }

  // Deep link: open the FAQ, expand the matching pattern item, scroll it into view.
  function openFaqPattern(patternId) {
    var overlay = openFaq();
    if (!overlay || !patternId) return;
    var item = overlay.querySelector('#pattern-' + patternId);
    if (!item) return;
    item.open = true;
    // Scroll after layout settles; jsdom lacks scrollIntoView so guard it.
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () {
        if (item.scrollIntoView) item.scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
    } else if (item.scrollIntoView) {
      item.scrollIntoView({ block: 'center' });
    }
    return item;
  }

  // Browser wiring. Skipped under Node (no DOM / module.exports present).
  var isNode = (typeof module !== 'undefined' && module.exports);
  if (!isNode && typeof document !== 'undefined') {
    var faqBtn = document.getElementById('faq-btn');
    if (faqBtn) faqBtn.addEventListener('click', function () { openFaq(); });
  }

  // Expose for the hash router (modals.js #faq route) + popover deep link.
  if (typeof window !== 'undefined') {
    window.openFaq = openFaq;
    window.closeFaq = closeFaq;
    window.openFaqPattern = openFaqPattern;
    window.Faq = { setPatterns: setPatterns, patternsSectionHTML: patternsSectionHTML };
  }

  // Node exports for tests.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      setPatterns: setPatterns,
      patternsSectionHTML: patternsSectionHTML,
      openFaq: openFaq,
      openFaqPattern: openFaqPattern,
      closeFaq: closeFaq,
      GROUPS: GROUPS,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
