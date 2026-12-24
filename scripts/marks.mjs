// The two drawn wordmarks, shared by the app and its supporting pages.
const svg = (name, box, body) => `<svg class="${name}" viewBox="${box}" aria-hidden="true" focusable="false">${body}</svg>`;
const strokes = (body) => `<g fill="none" stroke="currentColor" stroke-width="32">${body}</g>`;

// Default design: two halves that hold whatever is between them.
const gr = svg('mark-gr', '0 0 208 180', strokes('<circle cx="60" cy="60" r="44"/><path d="M104 0V116a44 44 0 0 1-84 18"/><path d="M148 120V60a44 44 0 0 1 44-44h16"/>'));
const ab = svg('mark-ab', '0 0 252 180', strokes('<circle cx="60" cy="120" r="44"/><path d="M104 60V180"/><circle cx="192" cy="120" r="44"/><path d="M148 0V180"/>'));

// Retro design: scanlines. Each line is its own group so that tracking can shift it.
const LETTERS = {
  G: ['.#######', '########', '###.....', '###.....', '###.####', '###.####', '###..###', '###..###', '########', '.######.'],
  R: ['#######.', '########', '###..###', '###..###', '#######.', '######..', '###.###.', '###.###.', '###..###', '###..###'],
  A: ['...##...', '..####..', '..####..', '.######.', '.##..##.', '###..###', '########', '########', '###..###', '###..###'],
  B: ['#######.', '########', '###..###', '###..###', '#######.', '########', '###..###', '###..###', '########', '#######.'],
};
const scan = svg('mark-scan', '0 0 370 98', Array.from({ length: 10 }, (_, y) => {
  const bars = [...'GRAB'].flatMap((letter, i) => [...LETTERS[letter][y].matchAll(/#+/g)].map((run) =>
    `M${(i * 9 + run.index) * 10} ${y * 10}h${run[0].length * 10}v7.4h-${run[0].length * 10}z`));
  return `<path class="line line-${y}" d="${bars.join('')}"/>`;
}).join(''));

export const MARKS = { gr, ab, scan };
export const insertMarks = (html) => html.replace(/<!--mark:(\w+)-->/g, (_, name) => MARKS[name]);
