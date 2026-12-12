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
  var currentOverlay = null;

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
    var renderTempoStrip = dep('renderTempoStrip');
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
      '<div class="duel-card__tempo">' + (renderTempoStrip ? renderTempoStrip(duel.sparkline, { variant: 'compact', unit: 'check-in', names: duel.participants }) : '') + '</div>' +
      '<div class="duel-card__last">Last check-in: ' + lastCI + '</div>' +
    '</div>';
  }

  // Past-duels table: outcome-first columns, participants omitted (the user is
  // always a participant). Expandable so mobile rows collapse to a summary.
  function userDuelsTable(el, duels) {
    var createTable = dep('createTable');
    var escapeHtml = dep('escapeHtml');
    var renderTempoStrip = dep('renderTempoStrip');
    var formatDate = dep('formatDate');
    var capitalize = dep('capitalize');
    var dateMs = dep('dateMs');
    var columns = [
      { key: 'outcome', label: 'Outcome', cls: 'col-p-outcome',
        value: function (d) { return d.outcome || ''; },
        render: function (d) { return d.outcome
          ? '<span class="outcome outcome--' + escapeHtml(d.outcome) + '">' + escapeHtml(d.outcome) + '</span>'
          : '<span class="dash">\u2014</span>'; },
        chip: function (d) { return d.outcome ? capitalize(d.outcome) : ''; } },
      { key: 'winner', label: 'Winner', cls: 'col-p-winner',
        value: function (d) { return d.winner || ''; },
        render: function (d) { return d.winner
          ? '<a href="#user/' + encodeURIComponent(d.winner) + '" class="duel-user">@' + escapeHtml(d.winner) + '</a>'
          : '<span class="dash">\u2014</span>'; },
        chip: function (d) { return d.winner ? '@' + d.winner : ''; } },
      { key: 'duration', label: 'Days', cls: 'col-p-days',
        value: function (d) { return d.duration; },
        chip: function (d) { return d.duration + 'd'; } },
      { key: 'id', label: 'ID', cls: 'col-p-id', hero: true,
        value: function (d) { return d.id; },
        searchText: function (d) { return '#' + d.id; },
        render: function (d) { return '<a href="#duel/' + d.id + '" class="duel-link">#' + d.id + '</a>'; } },
      { key: 'status', label: 'Status', cls: 'col-p-status',
        value: function (d) { return d.status; },
        render: function (d) { return '<span class="status-badge status-badge--' + escapeHtml(d.status) + '">' + escapeHtml(capitalize(d.status)) + '</span>'; },
        chip: function (d) { return capitalize(d.status); } },
      { key: 'startDate', label: 'Start', cls: 'col-p-start',
        value: function (d) { return d.startDate; },
        sortValue: function (d) { return dateMs ? dateMs(d.startDate) : d.startDate; },
        render: function (d) { return formatDate(d.startDate); } },
      { key: 'checkInCount', label: 'Checks', cls: 'col-p-checkins',
        value: function (d) { return d.checkInCount; } },
      { key: 'sparkline', label: 'Tempo', cls: 'col-p-spark', sortable: false, searchable: false,
        render: function (d) { return renderTempoStrip(d.sparkline, { variant: 'compact', unit: 'check-in', names: d.participants }); } },
    ];
    createTable(el, columns, duels, {
      pageSize: 20,
      defaultSort: { key: 'startDate', dir: 'desc' },
      searchable: ['id'],
      searchPlaceholder: 'Search #N\u2026',
      tableClass: 'table--past',
      expandable: true,
      emptyText: 'No duels yet.',
    });
  }

  // Build a user profile modal overlay element. Pure: data in, element out.
  function buildUserModal(user, duels) {
    var escapeHtml = dep('escapeHtml');
    var formatDate = dep('formatDate');
    var renderTempoStrip = dep('renderTempoStrip');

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
    overlay.setAttribute('aria-label', 'User ' + user.username);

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
    colorMap[user.username] = 'var(--tempo)';
    var activityInner = renderTempoStrip
      ? renderTempoStrip(user.activity, { variant: 'rich', unit: 'post', names: [user.username], colorMap: colorMap })
      : '';
    var activityBlock = activityInner
      ? '<section class="modal-section"><h3>Thread activity</h3>' +
        '<div class="tempo-modal">' + activityInner + '</div></section>'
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
          activityBlock +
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
  function duelTimelineHTML(duel) {
    var events = [];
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
      var label = kind === 'start' ? 'Start'
        : kind === 'restart' ? ('Restart #' + (e.restartNumber || ''))
        : 'End';
      var variant = kind === 'start' ? 'start'
        : kind === 'restart' ? 'restart'
        : endVariant(duel);
      return postCardHTML(e.post, variant, { kind: kind, label: label, reason: e.reason });
    }).join('');

    return '<section class="modal-section"><h3>Duel timeline</h3>' + cards + '</section>';
  }

  // End card accent: decisive outcomes (win/loss/both-loss) read as danger-red,
  // neutral outcomes (draw/no-contest) as muted-grey.
  function endVariant(duel) {
    var o = duel.outcome;
    return (o === 'draw' || o === 'no-contest') ? 'end-neutral' : 'end-decisive';
  }

  // Build a duel detail modal overlay element. Pure: data in, element out.
  function buildDuelModal(duel) {
    var escapeHtml = dep('escapeHtml');
    var formatDate = dep('formatDate');
    var capitalize = dep('capitalize');
    var renderTempoStrip = dep('renderTempoStrip');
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

    var timeline = duelTimelineHTML(duel);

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
          '<section class="modal-section"><h3>Pair activity</h3>' +
            '<div class="tempo-modal">' + (renderTempoStrip ? renderTempoStrip(duel.sparkline, {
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
      if (e.target === overlay) closeModal();
    });
  }

  function escHandler(e) {
    if (e.key === 'Escape') closeModal();
  }

  function removeCurrent() {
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
    var fit = dep('fitTempoStrips');
    if (fit) { try { fit(overlay); } catch (e) { /* ignore */ } }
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
               : buildNotFoundModal('user', value));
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
      duelTimelineHTML: duelTimelineHTML,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
