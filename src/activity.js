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
  section.toggleAttribute('data-long', values.files.length > 7); // a million files or more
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

// Adds files to a set of counts. Other types are not counted.
function tally(files, into) {
  const next = { ...into };
  for (const file of files) {
    const kind = file.type === 'video/mp4' ? 'mp4'
      : file.type === 'image/gif' ? 'gif' : file.type.startsWith('image/') ? 'image' : null;
    if (!kind) continue;
    next[kind] += 1;
    next.bytes += file.size;
  }
  return next;
}

// "Exported" means handed to the browser or share sheet. No page can tell whether it was saved.
export function recordExport(files) {
  save(tally(files, read()));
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

const PREFERENCE = 'grab-report-exports';
const report = document.getElementById('report-exports');
const world = document.getElementById('world-activity');
const worldwideAvailable = location.origin === 'https://grab.astronode.net' &&
  import.meta.env.VITE_GRAB_WORLDWIDE === 'true';
if (worldwideAvailable) {
  world.classList.remove('unconfigured');
  document.getElementById('report-option').hidden = false;
  document.getElementById('report-notice').hidden = false;
  // On unless turned off. If storage cannot be read, "off" could not be remembered, so it starts off.
  try { report.checked = localStorage.getItem(PREFERENCE) !== 'off'; } catch { report.checked = false; }
  window.addEventListener('storage', (event) => {
    if (event.key === PREFERENCE || event.key === null) report.checked = event.newValue !== 'off';
  });
  report.addEventListener('change', () => {
    try {
      if (report.checked) localStorage.removeItem(PREFERENCE);
      else localStorage.setItem(PREFERENCE, 'off');
    } catch {}
  });
  startWorldwideRefresh();
}

// Totals are fetched only while they are on screen in a visible tab, and failures back off.
function startWorldwideRefresh() {
  const interval = 300_000;
  const longest = 3_600_000;
  const output = document.getElementById('world-totals');
  const say = (text) => { if (output.textContent !== text) output.textContent = text; };
  let timer;
  let request;
  let onScreen = false;
  let wait = interval;
  let lastAttempt = -Infinity;

  function schedule() {
    clearTimeout(timer);
    if (document.hidden || !onScreen || request) return;
    timer = setTimeout(refresh, Math.max(0, wait - (performance.now() - lastAttempt)));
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
      say('Exports reported by Grab users, not confirmed saves');
      wait = interval;
    } catch {
      if (!document.hidden) {
        wait = Math.min(wait * 2, longest);
        say(shown.has(world) ? 'Refresh unavailable, showing the last totals' : 'Worldwide totals could not be loaded');
      }
    } finally {
      clearTimeout(timeout);
      request = null;
      schedule();
    }
  }

  new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    schedule();
  }, { rootMargin: '200px' }).observe(world);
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
}

// One report for each export, however many files it holds.
export function reportExports(files) {
  if (!worldwideAvailable || !report.checked) return;
  const counts = tally(files, empty());
  if (!(counts.mp4 + counts.gif + counts.image)) return;
  fetch('/api/stats', {
    method: 'POST', credentials: 'omit', redirect: 'error', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(counts),
  }).catch(() => {});
}
