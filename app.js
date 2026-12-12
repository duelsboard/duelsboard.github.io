async function init() {
  const footer = document.getElementById('last-updated');
  try {
    const res = await fetch('data/views.json');
    const data = await res.json();
    if (data.meta && data.meta.lastUpdated) {
      const ts = new Date(data.meta.lastUpdated);
      footer.textContent = `Updated ${timeAgo(ts)}`;
      if (typeof isStale === 'function' && isStale(data.meta.lastUpdated)) {
        const banner = document.getElementById('stale-banner');
        banner.textContent = `\u26A0\uFE0F Data may be stale \u2014 last updated ${staleAge(data.meta.lastUpdated)}`;
        banner.hidden = false;
      }
    } else {
      footer.textContent = 'Data unavailable';
    }

    if (data.activeDuels && data.activeDuels.length > 0) {
      renderActiveDuels(data.activeDuels);
    }
    if (data.users && data.users.length > 0) {
      renderParticipants(data.users);
    }
    renderEmptyStates(data);
  } catch (e) {
    footer.textContent = 'Failed to load data';
  }
}

function renderActiveDuels(duels) {
  const grid = document.getElementById('active-duels-grid');
  grid.innerHTML = '';

  for (const duel of duels) {
    const card = document.createElement('div');
    card.className = 'duel-card' + (duel.status === 'stale' ? ' duel-card--stale' : '');

    const dayCount = duel.duration;
    const lastCI = duel.lastCheckIn ? timeAgoShort(new Date(duel.lastCheckIn)) : '—';
    const restartHtml = duel.restarts > 0
      ? `<span class="duel-card__restart">Restart ${duel.restarts}/2</span>`
      : '';
    const staleDot = duel.status === 'stale'
      ? '<span class="duel-card__status-dot duel-card__status-dot--stale" title="Stale: no check-in for 7+ days"></span>'
      : '<span class="duel-card__status-dot duel-card__status-dot--active" title="Active"></span>';

    card.innerHTML = `
      <div class="duel-card__header">
        <a href="#duel/${duel.id}" class="duel-card__id">#${duel.id}</a>
        ${staleDot}
        ${restartHtml}
      </div>
      <div class="duel-card__pair">
        ${duel.participants.map(p => `<a href="#user/${encodeURIComponent(p)}" class="duel-card__user">@${escapeHtml(p)}</a>`).join(' vs ')}
      </div>
      <div class="duel-card__day">
        <span class="duel-card__day-num">${dayCount}</span>
        <span class="duel-card__day-label">${dayCount === 1 ? 'day' : 'days'}</span>
      </div>
      <div class="duel-card__sparkline">${renderSparkline(duel.sparkline)}</div>
      <div class="duel-card__last">Last check-in: ${lastCI}</div>
    `;

    grid.appendChild(card);
  }
}

function renderSparkline(sparkline) {
  if (!sparkline) return '';
  const { weeks = [], recentDays = [] } = sparkline;

  let html = '<div class="sparkline">';

  // Weeks (larger dots, compressed)
  if (weeks.length > 0) {
    html += '<div class="sparkline__weeks">';
    for (const w of weeks) {
      html += `<span class="sparkline__week${w ? ' sparkline__week--filled' : ''}"></span>`;
    }
    html += '</div>';
    html += '<span class="sparkline__sep"></span>';
  }

  // Recent days (smaller dots, individual)
  if (recentDays.length > 0) {
    html += '<div class="sparkline__days">';
    for (const d of recentDays) {
      html += `<span class="sparkline__day${d ? ' sparkline__day--filled' : ''}"></span>`;
    }
    html += '</div>';
  }

  html += '</div>';
  return html;
}

function renderEmptyStates(data) {
  const activeGrid = document.getElementById('active-duels-grid');
  if (activeGrid && (!data.activeDuels || data.activeDuels.length === 0)) {
    activeGrid.innerHTML = '<p class="empty-state">No active duels yet. Start one by posting in the thread!</p>';
  }
  const allContainer = document.getElementById('all-duels-container');
  if (allContainer && (!data.duels || data.duels.length === 0)) {
    allContainer.innerHTML = '<p class="empty-state">No duels recorded yet.</p>';
  }
}

function renderParticipants(users) {
  const container = document.getElementById('participants-container');

  const table = document.createElement('div');
  table.className = 'table';

  const header = document.createElement('div');
  header.className = 'table-header';
  header.innerHTML = `
    <span class="col-rank">#</span>
    <span class="col-name">User</span>
    <span class="col-checkins">Check-ins</span>
    <span class="col-posts">Posts</span>
    <span class="col-first-seen">First seen</span>
    <span class="col-last-seen">Last seen</span>
  `;
  table.appendChild(header);

  users.forEach((user, idx) => {
    const row = document.createElement('div');
    row.className = 'table-row';
    row.innerHTML = `
      <span class="col-rank">${idx + 1}</span>
      <span class="col-name">${escapeHtml(user.username)}</span>
      <span class="col-checkins">${user.checkIns}</span>
      <span class="col-posts">${user.totalPosts}</span>
      <span class="col-first-seen">${formatDate(user.firstSeen)}</span>
      <span class="col-last-seen">${formatDate(user.lastSeen)}</span>
    `;
    table.appendChild(row);
  });

  container.appendChild(table);
}

function formatDate(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function timeAgo(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function timeAgoShort(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return '<1m';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

init();
