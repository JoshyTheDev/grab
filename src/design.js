// The design picker, and the page state that both designs draw from. Neither design has
// logic of its own: src/split.css and src/retro.css style the same elements.
const root = document.documentElement;
const choices = document.querySelectorAll('input[name=design]');

const sync = () => { for (const choice of choices) choice.checked = choice.value === (root.dataset.theme || 'split'); };
for (const choice of choices) choice.addEventListener('change', () => {
  const retro = choice.value === 'retro';
  if (retro) root.dataset.theme = 'retro'; else delete root.dataset.theme;
  // Only a choice other than the default is stored.
  try { if (retro) localStorage.setItem('grab-design', 'retro'); else localStorage.removeItem('grab-design'); } catch {}
});
new MutationObserver(() => { sync(); settle(false); }).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
sync();

const field = document.getElementById('post-url');
const still = matchMedia('(prefers-reduced-motion: reduce)');
const numbers = (value) => (value === 'none' ? [] : value.split(' ').map(parseFloat));
// The blocks that travel together whenever the layout changes. Anything that has only just
// appeared is absent here for one step and enters with its own CSS animation instead.
const movers = [...document.querySelectorAll('.stage > svg, .field')]
  .map((element) => ({ element, box: null, motion: null }));
let pageWidth = innerWidth;

// Where an element is on the page, ignoring the small `translate` the states apply.
function measure(element) {
  const rect = element.getBoundingClientRect();
  const [x = 0, y = 0] = numbers(getComputedStyle(element).translate);
  return { x: rect.x + scrollX - x, y: rect.y + scrollY - y, width: rect.width };
}

// Layout changes apply at once; the blocks then glide from where they were seen last.
// Only transforms are animated, and nothing waits for them.
function settle(animate = true) {
  // Retro cuts, wipes and scans like the recorder it is; only Standard glides.
  const skip = !animate || root.dataset.theme || pageWidth !== innerWidth || still.matches;
  pageWidth = innerWidth;
  for (const mover of movers) mover.seen = mover.motion?.playState === 'running' ? measure(mover.element) : null;
  for (const mover of movers) { mover.motion?.cancel(); mover.motion = null; }
  for (const mover of movers) mover.next = measure(mover.element);
  // While the link is being edited it must not leave the screen as the media goes away.
  const link = movers.find(({ element }) => element.className === 'field');
  if (document.activeElement === field && link.box?.width) {
    const top = link.next.y - scrollY;
    if (top < 0 || top > innerHeight - 60) scrollBy({ top: link.next.y - link.box.y, behavior: 'instant' });
  }
  const style = getComputedStyle(root);
  const timing = { duration: parseFloat(style.getPropertyValue('--move')), easing: style.getPropertyValue('--ease').trim() };
  for (const mover of movers) {
    const { element, box, seen, next } = mover;
    mover.box = next;
    if (skip || element.localName !== 'svg' || !box?.width || !next.width) continue;
    // An interrupted glide continues from its current place.
    const x = (seen?.x ?? box.x) - next.x;
    const y = (seen?.y ?? box.y) - next.y;
    const scale = element.localName === 'svg' ? (seen?.width || box.width) / next.width : 1;
    if (Math.abs(x) + Math.abs(y) + Math.abs(scale - 1) * next.width < 2) continue;
    const base = getComputedStyle(element).transform;
    mover.motion = element.animate([
      { transformOrigin: '0 0', transform: `translate(${x}px, ${y}px) scale(${scale}) ${base === 'none' ? '' : base}` },
      { transformOrigin: '0 0', transform: base },
    ], timing);
  }
}
const resized = new ResizeObserver(() => settle());
for (const element of document.querySelectorAll('.stage, #post-form')) resized.observe(element);

// Standard turns black around media. Two panels that invert the page stand in for the old
// colour and are drawn apart, or together, from the middle of whatever is being held.
let curtain = [];
function drawCurtain(opening) {
  for (const panel of curtain) panel.remove();
  curtain = [];
  if (root.dataset.theme || still.matches || document.hidden) return;
  const sideways = innerWidth >= 900;
  const { top, height } = document.getElementById('post-form').getBoundingClientRect();
  const middle = sideways ? innerWidth / 2 : Math.max(0, Math.min(innerHeight, top + height / 2));
  curtain = [0, 1].map((second) => {
    const panel = document.createElement('div');
    panel.className = 'curtain';
    panel.style.inset = sideways ? (second ? `0 0 0 ${middle}px` : `0 ${innerWidth - middle}px 0 0`)
      : (second ? `${middle}px 0 0` : `0 0 ${innerHeight - middle}px`);
    const outer = sideways ? (second ? '100% 0' : '0 0') : (second ? '0 100%' : '0 0');
    const inner = sideways ? (second ? '0 0' : '100% 0') : (second ? '0 0' : '0 100%');
    document.body.append(panel);
    panel.animate({ transform: ['none', sideways ? 'scaleX(0)' : 'scaleY(0)'] }, {
      duration: 460, easing: 'cubic-bezier(.65,0,.15,1)', fill: 'forwards',
    }).onfinish = () => panel.remove();
    panel.style.transformOrigin = opening ? outer : inner;
    return panel;
  });
}

let settling;
export function showState({ busy, holding, saved }) {
  const turning = holding !== root.hasAttribute('data-holding');
  root.toggleAttribute('data-busy', busy);
  root.toggleAttribute('data-holding', holding);
  root.toggleAttribute('data-saved', saved);
  // Several updates can land together; the glide is worked out once, just before they show.
  cancelAnimationFrame(settling);
  settling = requestAnimationFrame(() => settle());
  if (turning) drawCurtain(holding);
}

// The wordmarks follow real progress, in steps of a twentieth.
export function showProgress(percent) {
  if (typeof percent === 'number') root.style.setProperty('--p', Math.round(percent / 5) / 20);
  else root.style.removeProperty('--p');
}

// Plays a design's one-shot answer to an export or an error; the CSS decides what it is.
let pulseTimer;
export function pulse(kind) {
  delete root.dataset.pulse;
  void root.offsetWidth; // restarts it
  root.dataset.pulse = kind;
  clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => { delete root.dataset.pulse; }, 800);
}
