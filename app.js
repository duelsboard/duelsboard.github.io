async function init() {
  const footer = document.getElementById('last-updated');
  try {
    const res = await fetch('data/views.json');
    const data = await res.json();
    if (data.meta && data.meta.lastUpdated) {
      const ts = new Date(data.meta.lastUpdated);
      footer.textContent = `Updated ${timeAgo(ts)}`;
    } else {
      footer.textContent = 'Data unavailable';
    }
  } catch (e) {
    footer.textContent = 'Failed to load data';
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
