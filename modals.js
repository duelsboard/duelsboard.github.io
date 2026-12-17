/* modals.js — hash routing + user/duel modal rendering.
 *
 * Routes:
 *   #user/NAME  -> user profile modal
 *   #duel/N     -> duel detail modal
 *   #faq        -> FAQ modal (delegates to faq.js)
 *
 * One modal visible at a time. Opening via a hash link replaces any
 * existing app modal (content swap, not stacking). Closing (X / backdrop /
 * Escape) clears the hash with history.replaceState so the back button does
 * not reopen a modal that was just dismissed.
 *
 * Pure logic (parseHash) and the content builders run under Node for tests;
 * the window wiring is skipped there.
 */
(function (root) {
  'use strict';

  // Resolve a helper either from browser globals (classic <script> function
  // declarations land on the global object) or, under Node, from app.js.
  var APP = {};
  if (typeof require === 'function' && typeof module !== 'undefined' && module.exports) {
    try { APP = require('./app.js'); } catch (e) { APP = {}; }
  }
  function dep(name) {
    if (root && typeof root[name] === 'function') return root[name];
    return APP[name];
  }

  /* ---------- pure: hash parsing ---------- */
  function parseHash(hash) {
    if (!hash) return null;
    var h = String(hash);
    if (h.charAt(0) === '#') h = h.slice(1);
    if (!h) return null;

    var m = h.match(/^user\/(.+)$/);
    if (m) {
      var name = m[1];
      try { name = decodeURIComponent(name); } catch (e) { /* keep raw */ }
      return { type: 'user', value: name };
    }
    m = h.match(/^duel\/(\d+)$/);
    if (m) return { type: 'duel', value: parseInt(m[1], 10) };
    if (h === 'faq') return { type: 'faq', value: null };
    return null;
  }

  /* ---------- pure: clear the URL hash without a back-button trap ---------- */
  function clearHash(loc, hist) {
    loc = loc || (typeof location !== 'undefined' ? location : null);
    hist = hist || (typeof history !== 'undefined' ? history : null);
    if (!loc) return;
    if (hist && typeof hist.replaceState === 'function') {
      hist.replaceState(null, '', loc.pathname + loc.search);
    } else if ('hash' in loc) {
      loc.hash = '';
    }
  }

  /* ---------- module state ---------- */
  var DATA = null;          // full views.json, set by setData()
  var PATTERNS = {};           // id -> pattern, built by setPatterns() from patterns.json
  var currentOverlay = null;
  var activePopover = null; // { el, trigger } — at most one popover at a time

  // id -> pattern lookup from patterns.json (array or {patterns:[...]}). Tolerant: a
  // missing/empty input leaves the lookup empty so line 2 degrades gracefully.
  function setPatterns(input) {
    PATTERNS = {};
    var list = Array.isArray(input) ? input
      : (input && Array.isArray(input.patterns) ? input.patterns : null);
    if (!list) return PATTERNS;
    list.forEach(function (r) {
      if (r && r.id) PATTERNS[r.id] = r;
    });
    return PATTERNS;
  }

  // HTML-escape for a double-quoted attribute value (JSON payloads carry " too).
  function attrEsc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function findUser(name) {
    if (!DATA || !DATA.users) return null;
    for (var i = 0; i < DATA.users.length; i++) {
      if (DATA.users[i].username === name) return DATA.users[i];
    }
    return null;
  }
  function findDuel(id) {
    if (!DATA || !DATA.duels) return null;
    for (var i = 0; i < DATA.duels.length; i++) {
      if (DATA.duels[i].id === id) return DATA.duels[i];
    }
    return null;
  }
  function duelsForUser(name) {
    if (!DATA || !DATA.duels) return [];
    return DATA.duels.filter(function (d) {
      return d.participants && d.participants.indexOf(name) !== -1;
    });
  }

  /* ---------- content builders (DOM) ---------- */

  // Compact duel card, mirroring the active-duels card markup from app.js.
  function duelCardHTML(duel) {
    var escapeHtml = dep('escapeHtml');
    var renderCadenceStrip = dep('renderCadenceStrip');
    var timeAgoShort = dep('timeAgoShort');
    var stale = duel.status === 'stale';
    var lastCI = duel.lastCheckIn && timeAgoShort
      ? timeAgoShort(new Date(duel.lastCheckIn)) : '\u2014';
    var restart = duel.restarts > 0
      ? '<span class="duel-card__restart">Restart ' + duel.restarts + '/2</span>' : '';
    var dot = stale
      ? '<span class="duel-card__status-dot duel-card__status-dot--stale"></span>'
      : '<span class="duel-card__status-dot duel-card__status-dot--active"></span>';
    return '<div class="duel-card' + (stale ? ' duel-card--stale' : '') + '">' +
      '<div class="duel-card__header">' +
        '<a href="#duel/' + duel.id + '" class="duel-card__id">#' + duel.id + '</a>' + dot + restart +
      '</div>' +
      '<div class="duel-card__pair">' +
        duel.participants.map(function (p) {
          return '<a href="#user/' + encodeURIComponent(p) + '" class="duel-card__user">@' + escapeHtml(p) + '</a>';
        }).join(' vs ') +
      '</div>' +
      '<div class="duel-card__day"><span class="duel-card__day-num">' + (duel.duration || 0) + '</span>' +
        '<span class="duel-card__day-label">' + (duel.duration === 1 ? 'day' : 'days') + '</span></div>' +
      '<div class="duel-card__cadence">' + (renderCadenceStrip ? renderCadenceStrip(duel.cadence, { variant: 'compact', unit: 'check-in', names: duel.participants }) : '') + '</div>' +
      '<div class="duel-card__last">Last check-in: ' + lastCI + '</div>' +
    '</div>';
  }

  // Past-duels table (inside the user modal): the SAME shared duels builder used
  // by the main table (app.js mountDuelsTable). Rows are pre-filtered to this
  // user by buildUserModal; columns, order, hero flags, the always-visible
  // cadence strip and the .table--duels grid are identical by construction.
  function userDuelsTable(el, duels) {
    var mountDuelsTable = dep('mountDuelsTable');
    if (mountDuelsTable) mountDuelsTable(el, duels);
  }

  // Build a user profile modal overlay element. Pure: data in, element out.
  function buildUserModal(user, duels) {
    var escapeHtml = dep('escapeHtml');
    var formatDate = dep('formatDate');
    var renderCadenceStrip = dep('renderCadenceStrip');

    var ownDuels = (duels || []).filter(function (d) {
      return d.participants && d.participants.indexOf(user.username) !== -1;
    });
    var activeDuel = user.activeDuelId != null
      ? ownDuels.filter(function (d) { return d.id === user.activeDuelId; })[0]
      : null;

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Participant ' + user.username);

    var streakActive = (user.currentStreak || 0) > 0 || user.activeDuelId != null;
    var streakTone = streakActive ? 'badge--success' : 'badge--muted';

    var profileLink = user.forumProfileUrl
      ? '<div class="modal-section"><a href="' + user.forumProfileUrl + '" target="_blank" rel="noopener noreferrer" class="forum-profile-link">View forum profile \u2192</a></div>'
      : '';

    var stats =
      '<div class="stat-grid">' +
        statCell('Current streak', user.currentStreak || 0, 'days',
          '<span class="badge ' + streakTone + '">' + (streakActive ? 'Active' : 'None') + '</span>') +
        statCell('Points', user.points || 0, '', '') +
        statCell('Record', (user.wins || 0) + '-' + (user.losses || 0) + '-' + (user.draws || 0), 'W-L-D', '') +
        statCell('Longest duel', user.longestDuelDuration || 0, 'days', '') +
        statCell('Total check-ins', user.checkIns || 0, '', '') +
        statCell('First seen', formatDate(user.firstSeen), '', '') +
        statCell('Last seen', formatDate(user.lastSeen), '', '') +
        statCell('Total posts', user.totalPosts || 0, '', '') +
      '</div>';

    var activeBlock = activeDuel
      ? '<section class="modal-section"><h3>Active duel</h3>' + duelCardHTML(activeDuel) + '</section>'
      : '';

    var colorMap = {};
    colorMap[user.username] = 'var(--cadence)';
    var postCadenceInner = renderCadenceStrip
      ? renderCadenceStrip(user.postCadence, { variant: 'rich', unit: 'post', names: [user.username], colorMap: colorMap })
      : '';
    var postCadenceBlock = postCadenceInner
      ? '<section class="modal-section"><h3>Post cadence</h3>' +
        '<div class="cadence-modal">' + postCadenceInner + '</div></section>'
      : '';

    overlay.innerHTML =
      '<div class="modal modal--user">' +
        '<div class="modal-header">' +
          '<h2 class="modal-title">@' + escapeHtml(user.username) + '</h2>' +
          '<button class="modal-close" type="button" aria-label="Close">&times;</button>' +
        '</div>' +
        '<div class="modal-body">' +
          profileLink +
          activeBlock +
          '<section class="modal-section"><h3>Stats</h3>' + stats + '</section>' +
          postCadenceBlock +
          '<section class="modal-section"><h3>Past duels</h3><div class="past-duels"></div></section>' +
        '</div>' +
      '</div>';

    userDuelsTable(overlay.querySelector('.past-duels'), ownDuels);
    wireModal(overlay);
    return overlay;
  }

  function statCell(label, value, unit, extra) {
    return '<div class="stat-cell"><div class="stat-label">' + label + '</div>' +
      '<div class="stat-value">' + value +
      (unit ? ' <span class="stat-unit">' + unit + '</span>' : '') +
      (extra ? ' ' + extra : '') + '</div></div>';
  }

  // Map the two participants of a duel to the two chart colors, in order.
  function buildDuelColorMap(participants) {
    var colors = ['var(--chart-1)', 'var(--chart-2)'];
    var map = {};
    (participants || []).forEach(function (p, i) { map[p] = colors[i % colors.length]; });
    return map;
  }

  // Build a post excerpt card. opts = { kind, label, reason } adds a badge +
  // reason row above the post body (used by the duel timeline).
  function postCardHTML(postRef, variant, opts) {
    var escapeHtml = dep('escapeHtml');
    var timeAgoShort = dep('timeAgoShort');
    if (!postRef) return '';
    opts = opts || {};

    var dateStr = timeAgoShort ? timeAgoShort(new Date(postRef.timestamp)) : postRef.timestamp;
    var MAX = 400;
    var text = postRef.text || '';
    var truncated = text.length > MAX ? escapeHtml(text.slice(0, MAX)) + '\u2026' : escapeHtml(text);

    var top = '';
    if (opts.label) {
      var kind = opts.kind || variant;
      top = '<div class="post-card__event">' +
        '<span class="event-badge event-badge--' + escapeHtml(kind) + '">' + escapeHtml(opts.label) + '</span>' +
        (opts.reason ? '<span class="event-reason">' + escapeHtml(opts.reason) + '</span>' : '') +
      '</div>';
    }
    // Line 2: pattern attribution chip + Learn more (only when a patternId is present).
    if (opts.patternId) {
      var pattern = PATTERNS[opts.patternId];
      var shortHint = pattern && pattern.shortDesc ? ' title="' + attrEsc(pattern.shortDesc) + '"' : '';
      top += '<div class="post-card__pattern">' +
        '<span class="pattern-chip"' + shortHint + '>Pattern ' + escapeHtml(opts.patternId) + '</span>' +
        '<button type="button" class="pattern-learn-more" aria-haspopup="dialog" aria-expanded="false" ' +
          'data-pattern-id="' + attrEsc(opts.patternId) + '" data-trace="' + attrEsc(JSON.stringify(opts.trace || [])) + '">' +
          'Learn more</button>' +
      '</div>';
    }

    return '<div class="post-card post-card--' + variant + '">' +
      top +
      '<div class="post-card__header">' +
        '<a href="#user/' + encodeURIComponent(postRef.author) + '" class="post-card__author">@' + escapeHtml(postRef.author) + '</a>' +
        '<span class="post-card__date">' + dateStr + '</span>' +
      '</div>' +
      '<div class="post-card__body">' + truncated + '</div>' +
      '<div class="post-card__footer">' +
        '<a href="' + postRef.permalink + '" target="_blank" rel="noopener noreferrer" class="post-card__link">View post #' + postRef.postNumber + ' \u2192</a>' +
      '</div>' +
    '</div>';
  }

  // Chronological timeline of a duel's lifecycle events (start, restarts, end).
  // Falls back to legacy startPost/endPost when the event fields are absent.
  function duelEventsHTML(duel) {
    var events = [];
    if (duel.proposalEvent && duel.proposalEvent.post) events.push(duel.proposalEvent);
    if (duel.startEvent && duel.startEvent.post) events.push(duel.startEvent);
    if (Array.isArray(duel.restartEvents)) {
      duel.restartEvents.forEach(function (e) { if (e && e.post) events.push(e); });
    }
    if (duel.endEvent && duel.endEvent.post) events.push(duel.endEvent);

    if (events.length === 0) {
      if (duel.startPost) events.push({ kind: 'start', reason: '', post: duel.startPost });
      if (duel.endPost) events.push({ kind: 'end', reason: duel.endReason || '', post: duel.endPost });
    }
    if (events.length === 0) return '';

    var dateMsFn = dep('dateMs');
    events.sort(function (a, b) {
      var ta = dateMsFn ? (dateMsFn(a.post.timestamp) || 0) : 0;
      var tb = dateMsFn ? (dateMsFn(b.post.timestamp) || 0) : 0;
      return ta - tb;
    });

    var cards = events.map(function (e) {
      var kind = e.kind;
      var label = kind === 'proposal' ? 'Proposal'
        : kind === 'start' ? 'Start'
        : kind === 'restart' ? ('Restart #' + (e.restartNumber || ''))
        : 'End';
      var variant = kind === 'proposal' ? 'proposal'
        : kind === 'start' ? 'start'
        : kind === 'restart' ? 'restart'
        : endVariant(duel);
      return postCardHTML(e.post, variant, { kind: kind, label: label, reason: e.reason, patternId: e.patternId, trace: e.trace });
    }).join('');

    return '<section class="modal-section"><h3>Duel timeline</h3>' + cards + '</section>';
  }

  // End card accent: decisive outcomes (win/both-loss) read as danger-red,
  // neutral outcomes (draw/no-contest) as muted-grey.
  function endVariant(duel) {
    var o = duel.outcome;
    return (o === 'draw' || o === 'no-contest') ? 'end-neutral' : 'end-decisive';
  }

  // One trace entry → "post #27 @ZenMode → matched (detail)".
  function traceLine(t) {
    if (!t) return '';
    var pn = (t.postNumber != null ? t.postNumber : '?');
    var au = t.author != null ? '@' + t.author : '@?';
    var matched = t.matched != null ? String(t.matched) : '';
    var detail = t.detail != null ? ' (' + t.detail + ')' : '';
    return 'post #' + pn + ' ' + au + ' \u2192 ' + matched + detail;
  }

  // Build the "Learn more" popover inner HTML. Pure: (patternId, trace[]) in.
  //   (a) static shortDesc  (b) monospace "Debug" trace block  (c) FAQ deep link.
  function buildPatternPopoverHTML(patternId, trace) {
    var escapeHtml = dep('escapeHtml') || function (s) { return String(s); };
    var pattern = PATTERNS[patternId];
    var shortDesc = pattern && pattern.shortDesc ? pattern.shortDesc : '';
    var lines = (trace || []).map(traceLine);
    var debug = lines.length ? lines.join('\n') : '\u2014';
    return '<div class="pattern-popover__head">' +
        '<span class="pattern-chip">Pattern ' + escapeHtml(patternId) + '</span>' +
        (pattern && pattern.name ? '<span class="pattern-popover__name">' + escapeHtml(pattern.name) + '</span>' : '') +
        '<button type="button" class="pattern-popover__close" aria-label="Close">\u00d7</button>' +
      '</div>' +
      '<div class="pattern-popover__body">' +
        (shortDesc ? '<p class="pattern-popover__desc">' + escapeHtml(shortDesc) + '</p>' : '') +
        '<div class="pattern-popover__trace">' +
          '<div class="pattern-popover__trace-title">Debug</div>' +
          '<pre class="pattern-popover__debug">' + escapeHtml(debug) + '</pre>' +
        '</div>' +
        '<a href="#pattern-' + attrEsc(patternId) + '" class="pattern-popover__faq" data-pattern-ref="' + attrEsc(patternId) + '">Full definition in FAQ \u2192</a>' +
      '</div>';
  }

  // Remove any open popover and restore its trigger's aria state / listeners.
  function closePopover() {
    if (!activePopover) return;
    var trig = activePopover.trigger;
    if (trig) trig.setAttribute('aria-expanded', 'false');
    if (activePopover.el && activePopover.el.parentNode) {
      activePopover.el.parentNode.removeChild(activePopover.el);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('mousedown', onDocDownForPopover, true);
      document.removeEventListener('keydown', onPopoverKey, true);
    }
    activePopover = null;
  }

  function onDocDownForPopover(e) {
    if (!activePopover) return;
    var t = e.target;
    if (activePopover.el && activePopover.el.contains(t)) return;      // inside popover
    if (activePopover.trigger && activePopover.trigger.contains(t)) return; // its own trigger
    closePopover();
  }
  function onPopoverKey(e) {
    if (e.key === 'Escape') { closePopover(); }
  }

  // Anchor the popover just under its trigger button (position:fixed).
  function positionPopover(el, trigger) {
    if (typeof window === 'undefined' || typeof trigger.getBoundingClientRect !== 'function') return;
    var r = trigger.getBoundingClientRect();
    el.style.position = 'fixed';
    var top = r.bottom + 6;
    var left = r.left;
    var vw = window.innerWidth || 0;
    var maxW = Math.min(320, vw - 16);
    el.style.maxWidth = maxW + 'px';
    if (left + maxW > vw - 8) left = Math.max(8, vw - 8 - maxW);
    if (left < 8) left = 8;
    el.style.top = top + 'px';
    el.style.left = left + 'px';
  }

  // Open the popover anchored to the given trigger button (one at a time).
  function openPopover(trigger) {
    if (!trigger) return;
    // Toggle: clicking the same trigger closes it.
    if (activePopover && activePopover.trigger === trigger) { closePopover(); return; }
    closePopover();
    if (typeof document === 'undefined') return;

    var patternId = trigger.getAttribute('data-pattern-id');
    var trace = [];
    try { trace = JSON.parse(trigger.getAttribute('data-trace') || '[]'); } catch (e) { trace = []; }

    var el = document.createElement('div');
    el.className = 'pattern-popover';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Pattern ' + patternId + ' details');
    el.innerHTML = buildPatternPopoverHTML(patternId, trace);

    document.body.appendChild(el);
    positionPopover(el, trigger);
    trigger.setAttribute('aria-expanded', 'true');
    activePopover = { el: el, trigger: trigger, patternId: patternId };

    // Close button.
    var closeBtn = el.querySelector('.pattern-popover__close');
    if (closeBtn) closeBtn.addEventListener('click', closePopover);

    // FAQ deep link: close popover, open FAQ + auto-open + scroll the pattern item.
    var faqLink = el.querySelector('.pattern-popover__faq');
    if (faqLink) faqLink.addEventListener('click', function (e) {
      e.preventDefault();
      var id = faqLink.getAttribute('data-pattern-ref') || patternId;
      closePopover();
      if (typeof window !== 'undefined' && typeof window.openFaqPattern === 'function') {
        window.openFaqPattern(id);
      } else if (typeof window !== 'undefined' && typeof window.openFaq === 'function') {
        window.openFaq();
      }
    });

    // Outside-click + Escape (capture phase so the popover takes priority).
    if (typeof document !== 'undefined') {
      document.addEventListener('mousedown', onDocDownForPopover, true);
      document.addEventListener('keydown', onPopoverKey, true);
    }
  }

  // Build a duel detail modal overlay element. Pure: data in, element out.
  function buildDuelModal(duel) {
    var escapeHtml = dep('escapeHtml');
    var formatDate = dep('formatDate');
    var capitalize = dep('capitalize');
    var renderCadenceStrip = dep('renderCadenceStrip');
    var timeAgoShort = dep('timeAgoShort');

    var ended = duel.status === 'ended';
    var endDate = ended && duel.endDate ? formatDate(duel.endDate) : 'ongoing';
    var lastCI = duel.lastCheckIn && timeAgoShort
      ? timeAgoShort(new Date(duel.lastCheckIn)) : '\u2014';

    var outcomeBadge = duel.outcome
      ? '<span class="outcome outcome--' + escapeHtml(duel.outcome) + '">' + escapeHtml(duel.outcome) + '</span>'
      : '';

    var participantRows = duel.participants.map(function (p) {
      var isWinner = ended && duel.winner === p;
      return '<div class="duel-participant' + (isWinner ? ' duel-participant--winner' : '') + '">' +
        '<a href="#user/' + encodeURIComponent(p) + '" class="duel-user">@' + escapeHtml(p) + '</a>' +
        (isWinner ? ' <span class="crown" title="Winner">\u2605</span>' : '') +
        (duel.checkInsByUser ? ' <span class="p-checkins">' + (duel.checkInsByUser[p] || 0) + ' check-ins</span>' : '') +
      '</div>';
    }).join('');

    var winnerStat = ended && duel.winner
      ? statCell('Winner', '<a href="#user/' + encodeURIComponent(duel.winner) + '" class="duel-user">' + escapeHtml(duel.winner) + '</a>', '', '')
      : '';

    var timeline = duelEventsHTML(duel);

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Duel ' + duel.id);

    overlay.innerHTML =
      '<div class="modal modal--duel">' +
        '<div class="modal-header">' +
          '<h2 class="modal-title">#' + duel.id +
            ' <span class="status-badge status-badge--' + escapeHtml(duel.status) + '">' + escapeHtml(capitalize(duel.status)) + '</span>' +
            ' ' + outcomeBadge +
          '</h2>' +
          '<button class="modal-close" type="button" aria-label="Close">&times;</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="duel-participants">' + participantRows + '</div>' +
          '<div class="stat-grid">' +
            statCell('Started', formatDate(duel.startDate), '', '') +
            statCell('Ended', endDate, '', '') +
            statCell('Duration', duel.duration || 0, 'days', '') +
            statCell('Check-ins', duel.checkInCount || 0, '', '') +
            statCell('Restarts', (duel.restarts || 0) + '/2', '', '') +
            statCell('Rules', 'No PMO', '', '') +
            statCell('Last check-in', lastCI, '', '') +
            winnerStat +
          '</div>' +
          '<section class="modal-section"><h3>Check-in cadence</h3>' +
            '<div class="cadence-modal">' + (renderCadenceStrip ? renderCadenceStrip(duel.cadence, {
              variant: 'rich', unit: 'check-in', names: duel.participants,
              colorMap: buildDuelColorMap(duel.participants)
            }) : '') + '</div>' +
          '</section>' +
          timeline +
        '</div>' +
      '</div>';

    wireModal(overlay);
    return overlay;
  }

  // Build a small "not found" modal for an unresolvable route.
  function buildNotFoundModal(kind, value) {
    var escapeHtml = dep('escapeHtml');
    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML =
      '<div class="modal">' +
        '<div class="modal-header"><h2 class="modal-title">Not found</h2>' +
          '<button class="modal-close" type="button" aria-label="Close">&times;</button></div>' +
        '<div class="modal-body"><p class="not-found">No ' + kind + ' for &ldquo;' + escapeHtml(String(value)) + '&rdquo;.</p></div>' +
      '</div>';
    wireModal(overlay);
    return overlay;
  }

  /* ---------- modal shell lifecycle (browser) ---------- */

  function wireModal(overlay) {
    var closeBtn = overlay.querySelector('.modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) { closeModal(); return; }   // backdrop
      var lm = e.target.closest ? e.target.closest('.pattern-learn-more') : null;
      if (lm && overlay.contains(lm)) openPopover(lm);
    });
  }

  function escHandler(e) {
    if (e.key === 'Escape') {
      if (activePopover) { closePopover(); return; }   // popover takes priority
      closeModal();
    }
  }

  function removeCurrent() {
    closePopover();                      // popover dies with its modal
    if (currentOverlay && currentOverlay.parentNode) {
      currentOverlay.parentNode.removeChild(currentOverlay);
    }
    currentOverlay = null;
  }

  function lockScroll() {
    if (typeof document !== 'undefined') document.body.style.overflow = 'hidden';
  }
  function unlockScroll() {
    if (typeof document !== 'undefined') document.body.style.overflow = '';
  }

  function mount(overlay) {
    removeCurrent();               // replace, do not stack
    closeFaqIfOpen();
    document.body.appendChild(overlay);
    currentOverlay = overlay;
    lockScroll();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () { overlay.classList.add('is-open'); });
    } else {
      overlay.classList.add('is-open');
    }
    if (typeof document !== 'undefined') document.addEventListener('keydown', escHandler);
  }

  // User-initiated close: remove overlay, restore scroll, clear hash.
  function closeModal() {
    removeCurrent();
    unlockScroll();
    if (typeof document !== 'undefined') document.removeEventListener('keydown', escHandler);
    clearHash();
  }

  function closeFaqIfOpen() {
    if (typeof window !== 'undefined' && typeof window.closeFaq === 'function') {
      window.closeFaq();
    }
  }

  function openFaqRoute() {
    removeCurrent();               // app modal yields to FAQ
    if (typeof window !== 'undefined' && typeof window.openFaq === 'function') {
      window.openFaq();
    }
  }

  function openUser(user, value) {
    mount(user ? buildUserModal(user, duelsForUser(user.username))
               : buildNotFoundModal('participant', value));
  }
  function openDuel(duel, value) {
    mount(duel ? buildDuelModal(duel) : buildNotFoundModal('duel', value));
  }

  /* ---------- routing ---------- */
  function route() {
    if (typeof location === 'undefined') return;
    var r = parseHash(location.hash);
    if (!r) { closeModal(); return; }           // back to bare URL closes
    if (r.type === 'faq') { openFaqRoute(); return; }
    if (!DATA) return;                          // wait for setData
    if (r.type === 'user') openUser(findUser(r.value), r.value);
    else if (r.type === 'duel') openDuel(findDuel(r.value), r.value);
  }

  function setData(data) {
    DATA = data;
    route();                    // resolve initial hash now that data exists
  }

  // Browser wiring. Skipped under Node test harness.
  if (typeof window !== 'undefined' && typeof document !== 'undefined' &&
      (typeof module === 'undefined' || !module.exports)) {
    window.addEventListener('hashchange', route);
    window.DuelsModals = {
      setData: setData, route: route, parseHash: parseHash,
      setPatterns: setPatterns,
      closeAppModal: function () { removeCurrent(); },
    };
    // Defer initial route one tick so app.js init() has a chance to fetch.
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', route);
    } else {
      route();
    }
  }

  // Node exports for tests.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseHash: parseHash,
      clearHash: clearHash,
      buildUserModal: buildUserModal,
      buildDuelModal: buildDuelModal,
      buildNotFoundModal: buildNotFoundModal,
      duelEventsHTML: duelEventsHTML,
      setPatterns: setPatterns,
      buildPatternPopoverHTML: buildPatternPopoverHTML,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
