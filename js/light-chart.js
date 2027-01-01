// The picture of the main screen: the goals of the profile as areas, the readings as lines over them, and the
// figures of this moment at the end of each line. Lengths are those of the design, 1448 x 1086: the canvas is 674
// high and begins 40 left of the plot, which keeps that room for the scale; the plot is y 90–632 of it.
import { axisTick } from './trace.js';
import { headings, spread } from './light.js';
import { INK, AREA, GRID, TEXT, STRONG, FONT } from './palette.js';

const LINES = [['temp', 'temp', 2.5], ['weight', 'wf', 2.5], ['flow', 'f', 5], ['pressure', 'p', 5]];
const UNITS = { pressure: 'bar', flow: 'mL/s', temp: '°C', weight: 'g/s' };
const LEFT = 40, TOP_Y = 90, BOTTOM_Y = 632;

// k: how many pixels one unit of the design is. order: the order of the figures in the last picture.
// Returns what was written over the steps and at the ends, and the order for the next picture.
export function drawShot(canvas, { track, steps, phase, axis, top: TOP, series, shown, k, order }) {
  const ratio = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || !(k > 0)) return { ends: {}, names: [], order };
  const [pw, ph] = [Math.round(w * ratio), Math.round(h * ratio)];
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio * k, 0, 0, ratio * k, 0, 0);
  const right = w / k;
  ctx.clearRect(0, 0, right, h / k);

  const x = (t) => LEFT + (right - LEFT) * (t / axis);
  const y = (v) => BOTTOM_Y - (BOTTOM_Y - TOP_Y) * (Math.min(TOP, Math.max(0, v)) / TOP);
  const font = (size, weight = 400) => { ctx.font = `${weight} ${size}px ${FONT}`; };
  const text = (t, px, py, color, align = 'left') => { ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, px, py); };
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // ---- goals ----
  for (const s of track.segments) {
    if (!s.key || !shown[s.key] || s.t0 >= axis) continue;
    ctx.fillStyle = AREA[s.key];
    ctx.beginPath();
    ctx.moveTo(x(s.t0), BOTTOM_Y);
    for (const [t, v] of s.line) ctx.lineTo(x(t), y(v));
    ctx.lineTo(x(s.t1), BOTTOM_Y);
    ctx.fill();
  }
  const fonts = { name: [20, 400], goal: [24, 600] };
  const width = (t, kind) => { font(...fonts[kind]); return ctx.measureText(t).width; };
  const columns = track.segments.filter((s) => s.t0 < axis).map((s) => ({
    name: steps[s.i]?.name || `Step ${s.i + 1}`, step: steps[s.i] ?? null, key: s.key,
    x0: x(s.t0) + (s.t0 > 0 ? 8 : 0), x1: x(Math.min(axis, s.t1)), now: phase === 'running' && s.state === 'now',
  }));
  const names = headings(columns, width, { right });
  for (const t of names) {
    const col = columns.find((c) => c.now === t.now && (t.now || c.x0 === t.x));
    font(20, t.now ? 600 : 400); text(t.name, t.x, 30, t.now ? STRONG : TEXT);
    font(24, 600); text(t.goal, t.x, 59, INK[col.key] ?? TEXT);
  }

  // ---- scales ----
  ctx.strokeStyle = GRID; ctx.lineWidth = 1.5;
  font(19);
  for (let v = 0; v <= TOP; v += 2) {
    if (v) { ctx.beginPath(); ctx.moveTo(LEFT, y(v)); ctx.lineTo(right, y(v)); ctx.stroke(); }
    text(String(v), LEFT - 12, y(v) + 7, TEXT, 'right');
  }
  const tick = axisTick(axis);
  for (let t = tick; t < axis - tick * 0.2; t += tick) text(t === tick ? `${t} s` : String(t), x(t), BOTTOM_Y + 29, TEXT, 'center');

  // ---- readings: straight from sample to sample, a gap stays a gap ----
  const last = series.at(-1);
  const figures = [];
  for (const [name, key, thick] of LINES) {
    if (!shown[name]) continue;
    const at = key === 'temp' ? (v) => y(v / 10) : y; // 93 °C stands at 9.3
    ctx.strokeStyle = INK[name]; ctx.lineWidth = thick;
    ctx.beginPath();
    let pen = false;
    for (const d of series) {
      if (typeof d[key] !== 'number') { pen = false; continue; }
      if (pen) ctx.lineTo(x(d.t), at(d[key])); else ctx.moveTo(x(d.t), at(d[key]));
      pen = true;
    }
    ctx.stroke();
    if (!last || typeof last[key] !== 'number') continue;
    ctx.fillStyle = INK[name];
    ctx.beginPath(); ctx.arc(x(last.t), at(last[key]), thick * 1.7, 0, Math.PI * 2); ctx.fill();
    const big = thick > 3;
    const size = big ? (phase === 'running' ? 66 : 58) : 25;
    figures.push({ name, y: at(last[key]), h: big ? size * 0.86 : 31, size, value: last[key].toFixed(1).replace(/^-(0\.0)$/, '$1') });
  }

  // ---- the figures ----
  const { at, order: next } = spread(figures, { top: TOP_Y - 24, bottom: BOTTOM_Y, before: order });
  const ends = {};
  const px = last ? x(last.t) + 20 : 0;
  for (const f of figures) {
    const big = f.size > 40;
    const base = at[f.name] + f.size * 0.35;
    font(f.size, 500);
    text(f.value, px, base, INK[f.name]);
    const wide = ctx.measureText(f.value.replace(/\d/g, '0')).width;
    font(big ? 24 : 20, 500);
    text(UNITS[f.name], px + wide + 7, base, INK[f.name]);
    ends[f.name] = { value: f.value, y: Math.round(at[f.name]), h: Math.round(f.h), line: Math.round(f.y) };
  }
  return { ends, order: next, names };
}
