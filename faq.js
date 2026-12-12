(function () {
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
    if (document.querySelector('.faq-overlay')) return;
    const container = document.createElement('div');
    container.innerHTML = FAQ_HTML;
    document.body.appendChild(container.firstElementChild);
    document.body.style.overflow = 'hidden';
    document.querySelector('.faq-close').addEventListener('click', closeFaq);
    document.querySelector('.faq-overlay').addEventListener('click', function (e) {
      if (e.target === e.currentTarget) closeFaq();
    });
    document.addEventListener('keydown', escHandler);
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

  document.getElementById('faq-btn').addEventListener('click', openFaq);

  // Expose for the hash router (modals.js #faq route).
  if (typeof window !== 'undefined') {
    window.openFaq = openFaq;
    window.closeFaq = closeFaq;
  }
})();
