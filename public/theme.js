// Applies the saved design before the first paint. Loaded by every page.
(() => {
  const root = document.documentElement;
  const saved = () => { try { return localStorage.getItem('grab-design'); } catch { return null; } };
  const apply = () => { if (saved() === 'retro') root.dataset.theme = 'retro'; else delete root.dataset.theme; };
  const tint = () => {
    document.querySelector('meta[name=theme-color]').content = root.dataset.theme === 'retro' ? '#1a20c4'
      : 'holding' in root.dataset ? '#0c0c0c' : '#f1f1ef';
  };
  apply();
  tint();
  new MutationObserver(tint).observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-holding'] });
  addEventListener('storage', (event) => { if (event.key === 'grab-design' || event.key === null) apply(); });
  addEventListener('pageshow', (event) => { if (event.persisted) apply(); });
})();
