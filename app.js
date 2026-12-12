async function init() {
  const footer = document.getElementById('last-updated');
  try {
    const res = await fetch('data/views.json');
    const data = await res.json();
    if (data.meta && data.meta.lastUpdated) {
      const ts = new Date(data.meta.lastUpdated);
      footer.textContent = `Updated ${timeAgo(ts)}`;
      // Staleness banner
      if (typeof isStale === 'function' && isStale(data.meta.lastUpdated)) {
        const banner = document.getElementById('stale-banner');
        banner.textContent = `\u26A0\uFE0F Data may be stale \u2014 last updated ${staleAge(data.meta.lastUpdated)}`;
        banner.hidden = false;
      }
    } else {
      footer.textContent = 'Data unavailable';
    }

    if (data.users && data.users.length > 0) {
      renderParticipants(data.users);
    }
    renderEmptyStates(data);
  } catch (e) {
    footer.textContent = 'Failed to load data';
  }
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

  // Header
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

  // Rows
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
  if (!iso) return '—';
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

init();
