const KEY = 'grab-activity';
const persistentToggle = document.getElementById('remember-activity');
const production = location.hostname === 'grab.astronode.net';
let persistent = !production;
try { persistent ||= localStorage.getItem('grab-remember-activity') === 'yes'; } catch {}
persistentToggle.checked = persistent;
const empty = () => ({ mp4: 0, gif: 0, image: 0, bytes: 0 });
let current = empty();
let sessionOnly = false;

function read() {
  if (sessionOnly || !persistent) return current;
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem('xgrab-activity'));
    if (!saved) return empty();
    return Object.fromEntries(Object.keys(empty()).map((key) => [
      key, Number.isSafeInteger(saved[key]) && saved[key] >= 0 ? saved[key] : 0,
    ]));
  } catch {
    return current;
  }
}

const shown = new WeakMap();
// A number that changes off screen plays its change once it has been scrolled into view.
const waiting = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) if (isIntersecting) { waiting.unobserve(target); target.classList.add('changed'); }
});

function renderStats(section, { mp4, gif, image, bytes }) {
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const total = mp4 + gif + image;
  const magnitude = bytes >= 1e12 ? [1e12, 'TB'] : bytes >= 1e9 ? [1e9, 'GB'] : bytes >= 1e6 ? [1e6, 'MB']
    : bytes >= 1000 ? [1000, 'kB'] : [1, 'B'];
  const values = {
    files: number.format(total), bytes: `${number.format(bytes / magnitude[0])} ${magnitude[1]}`,
    mp4: number.format(mp4), gif: number.format(gif), image: number.format(image),
  };
  const previous = shown.get(section);
  for (const [key, value] of Object.entries(values)) {
    const target = section.querySelector(`[data-stat="${key}"]`);
    if (target.textContent !== value) target.textContent = value;
    target.classList.remove('changed');
    if (previous && previous[key] !== value && !document.hidden) {
      void target.offsetWidth; // restarts the animation
      waiting.unobserve(target);
      waiting.observe(target);
    }
  }
  for (const [key, count] of Object.entries({ mp4, gif, image })) {
    section.querySelector(`[data-stat="${key}"]`).parentElement.style.setProperty('--share', total ? count / total : 0);
  }
  if (section.id === 'activity') section.querySelector('dt').textContent = total === 1 ? 'File' : 'Files';
  section.dataset.known = ''; // real numbers, as opposed to unavailable ones
  shown.set(section, values);
}

function render() {
  current = read();
  renderStats(document.getElementById('activity'), current);
}

function save(next) {
  current = next;
  if (persistent) try { localStorage.setItem(KEY, JSON.stringify(next)); localStorage.removeItem('xgrab-activity'); } catch { sessionOnly = true; }
  render();
}

export function recordExport(files) {
  const previous = read();
  const next = { ...previous };
  for (const file of files) {
    const kind = file.type === 'video/mp4' ? 'mp4'
      : file.type === 'image/gif' ? 'gif' : file.type.startsWith('image/') ? 'image' : null;
    if (!kind) continue;
    next[kind] += 1;
    next.bytes += file.size;
  }
  save(next);
  reportExports(Object.fromEntries(Object.keys(next).map((key) => [key, next[key] - previous[key]])));
}

persistentToggle.addEventListener('change', () => {
  persistent = persistentToggle.checked;
  try {
    if (persistent) localStorage.setItem('grab-remember-activity', 'yes');
    else {
      for (const key of [KEY, 'xgrab-activity', 'grab-remember-activity']) localStorage.removeItem(key);
    }
  } catch {}
  save(current);
});
document.getElementById('activity-reset').addEventListener('click', () => {
  save(empty());
  document.getElementById('settings-status').textContent = 'Activity reset.';
});
window.addEventListener('storage', (event) => { if (event.key === KEY || event.key === null) render(); });
render();

const report = document.getElementById('report-exports');
const world = document.getElementById('world-activity');
const worldwideAvailable = location.origin === 'https://grab.astronode.net' &&
  import.meta.env.VITE_GRAB_WORLDWIDE === 'true';
if (worldwideAvailable) {
  world.classList.remove('unconfigured');
  document.getElementById('report-option').hidden = false;
  try { report.checked = localStorage.getItem('grab-report-exports') === 'yes'; } catch {}
  window.addEventListener('storage', (event) => {
    if (event.key === 'grab-report-exports' || event.key === null) report.checked = event.newValue === 'yes';
  });
  report.addEventListener('change', () => {
    try {
      if (report.checked) localStorage.setItem('grab-report-exports', 'yes');
      else localStorage.removeItem('grab-report-exports');
    } catch {}
  });
  startWorldwideRefresh();
}

function startWorldwideRefresh() {
  const interval = 120_000;
  const output = document.getElementById('world-totals');
  const say = (text) => { if (output.textContent !== text) output.textContent = text; };
  let timer;
  let request;
  let lastAttempt = -Infinity;

  function schedule() {
    clearTimeout(timer);
    if (document.hidden || request) return;
    timer = setTimeout(refresh, Math.max(0, interval - (performance.now() - lastAttempt)));
  }

  async function refresh() {
    if (document.hidden || request) return;
    const controller = new AbortController();
    request = controller;
    lastAttempt = performance.now();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch('/api/stats', {
        credentials: 'omit', redirect: 'error', cache: 'default', signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      const { mp4, gif, image, bytes } = await response.json();
      if (![mp4, gif, image, bytes].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error();
      renderStats(world, { mp4, gif, image, bytes });
      say('Reported by people who chose to contribute');
    } catch {
      if (!document.hidden) say(shown.has(world)
        ? 'Refresh unavailable, showing the last totals' : 'Worldwide totals could not be loaded');
    } finally {
      clearTimeout(timeout);
      request = null;
      schedule();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(timer);
      request?.abort();
    } else schedule();
  });
  document.addEventListener('freeze', () => {
    clearTimeout(timer);
    request?.abort();
  });
  output.textContent = 'Loading worldwide totals…';
  schedule();
}

function reportExports(delta) {
  if (!worldwideAvailable || !report.checked) return;
  fetch('/api/stats', {
    method: 'POST', credentials: 'omit', redirect: 'error', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(delta),
  }).catch(() => {});
}
