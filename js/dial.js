// The round instruments, drawn once as vectors: face, bezel, ticks and numerals stand still, only the needle turns.
// Units are those of the design (1448 wide); the face is 184 square with its centre in the middle.
import { SWEEP } from './instrument.js';

const C = 92;
const r2 = (n) => Math.round(n * 100) / 100;
const at = (deg, r) => { const a = (deg * Math.PI) / 180; return [r2(C + r * Math.sin(a)), r2(C - r * Math.cos(a))]; };
const mark = (deg, from, to) => `M${at(deg, from).join(' ')}L${at(deg, to).join(' ')}`;

// Lit from the upper left: the outer edge catches the light there, the inner edge on the far side.
const lit = (id, deg, stops) => {
  const a = (deg * Math.PI) / 180;
  const [x, y] = [Math.sin(a) / 2, -Math.cos(a) / 2];
  return `<linearGradient id="${id}" x1="${r2(0.5 + x)}" y1="${r2(0.5 + y)}" x2="${r2(0.5 - x)}" y2="${r2(0.5 - y)}">${
    stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join('')}</linearGradient>`;
};
const bezel = (id) => `<defs>${
  lit(`${id}-out`, 340, [[0, '#dadada'], [0.1, '#cacaca'], [0.3, '#767677'], [0.62, '#363637'], [1, '#29292a']])}${
  lit(`${id}-in`, 165, [[0, '#e2e2e2'], [0.09, '#c4c4c4'], [0.3, '#666667'], [0.62, '#414142'], [1, '#232324']])}${
  lit(`${id}-hub`, 335, [[0, '#f0f0f0'], [0.35, '#8c8c8c'], [0.7, '#3a3a3a'], [1, '#262626']])}</defs>
<circle cx="${C}" cy="${C}" r="88" fill="#040404"/>
<circle cx="${C}" cy="${C}" r="88.7" fill="none" stroke="#3c3c3e" stroke-width="4.8"/>
<circle cx="${C}" cy="${C}" r="90.5" fill="none" stroke="url(#${id}-out)" stroke-width="1.7"/>
<circle cx="${C}" cy="${C}" r="87.2" fill="none" stroke="url(#${id}-in)" stroke-width="1.7"/>`;

const ticks = (small, middle, large) => `<g fill="none" stroke="#f5f5f3"><path stroke-width="1.4" stroke-opacity=".9" d="${small.join('')}"/><path stroke-width="1.8" d="${middle.join('')}"/><path stroke-width="2.3" d="${large.join('')}"/></g>`;
const numeral = (deg, text, r, dy = 0) => { const [x, y] = at(deg, r); return `<text x="${x}" y="${r2(y + dy)}">${text}</text>`; };
const face = (id, inner) => `<svg viewBox="0 0 184 184" aria-hidden="true">${bezel(id)}${inner}</svg>`;

// 0 to max over 270°. Every scale has ten small steps between two numerals that are one or two apart.
export function gaugeFace(id, max) {
  const large = max > 6 ? 2 : 1;
  const tiny = large / 10;
  const count = Math.round(max / tiny);
  const [s, m, l] = [[], [], []];
  let numerals = '';
  for (let i = 0; i <= count; i++) {
    const deg = -SWEEP / 2 + (SWEEP * i) / count;
    if (i % 10 === 0) {
      l.push(mark(deg, 74.6, 83.2));
      const low = Math.abs(deg) > 120; // the two at the bottom stand a little higher, level with the reading between them
      const text = String(Math.round(i * tiny));
      numerals += numeral(deg, text, low ? 66 : text.length > 1 ? 60.5 : 64.5, low ? -6 : 0);
    } else if (i % 5 === 0) m.push(mark(deg, 75, 82));
    else s.push(mark(deg, 77.6, 82));
  }
  return face(id, ticks(s, m, l) + `<g class="num">${numerals}</g>`);
}

export function clockFace(id) {
  const [s, m, l] = [[], [], []];
  for (let i = 0; i < 60; i++) (i % 15 === 0 ? l : i % 5 === 0 ? m : s).push(i % 15 === 0 ? mark(6 * i, 73.8, 83.2) : i % 5 === 0 ? mark(6 * i, 74.5, 82) : mark(6 * i, 77.6, 82));
  return face(id, ticks(s, m, l) + `<g class="num">${[0, 15, 30, 45].map((n) => numeral(6 * n, String(n), n % 30 ? 60.5 : 62)).join('')}</g>`);
}

// The needle starts at the hub, which lies over its foot.
export const needle = (id, length, foot, tip) => `<svg viewBox="0 0 184 184" aria-hidden="true"><path d="M${C - foot / 2} ${C}L${C - tip / 2} ${C - length}h${tip}L${C + foot / 2} ${C}Z"/></svg>`;
export const hub = (id) => `<svg viewBox="0 0 184 184" aria-hidden="true"><circle cx="${C}" cy="${C}" r="6.7" fill="#474646"/><circle cx="${C}" cy="${C}" r="6.3" fill="none" stroke="url(#${id}-hub)" stroke-width="1.1"/></svg>`;

// The two straight scales. width: how long they are on this screen, in units of the design; the marks keep their thickness.
const ruler = (width, height, inner) => `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${inner}</svg>`;
const bar = (x, w, y, h, name = '') => `<rect${name ? ` class="${name}"` : ''} x="${r2(x - w / 2)}" y="${y}" width="${w}" height="${h}"/>`;
export function tempFace(width, span) {
  const n = span * 20; // a mark every tenth of a degree
  return ruler(width, 100, `<rect class="base" x="0" y="58" width="${width}" height="1"/>${Array.from({ length: n + 1 }, (_, i) => {
    const x = (width * i) / n;
    return i === n / 2 ? bar(x, 3.2, 41, 21, 'set') : i % 10 === 0 ? bar(x, 1.8, 46, 16.5) : bar(x, 1.4, 51.5, 7.5, 'small');
  }).join('')}`);
}
export const yieldFace = (width, count) => ruler(width, 90, Array.from({ length: count }, (_, i) => bar((width * i) / (count - 1), 2.7, 50.5, 18)).join(''));
