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
    // Empty states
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
