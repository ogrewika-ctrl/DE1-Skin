// The large graph: the goals of the profile and the readings on one time axis. Places are those of the design:
// the canvas starts at y 365 of 1086, the plot is x 77–1418 (less with the temperature scale beside it) and y 380–721.
import { tempScale } from './logic.js';
import { axisTick } from './trace.js';
import { INK, TEXT, FONT } from './palette.js';

const LINES = [['temp', 'temp', INK.temp, 2], ['weight', 'wf', INK.weight, 2.2], ['flow', 'f', INK.flow, 2.7], ['pressure', 'p', INK.pressure, 2.7]];
// goals are paler than readings, as in the design
const GOAL = { pressure: '#d3e9dd', flow: '#8fe6fb', temp: '#ffa78f' };

function fit(ctx, texts, room) {
  for (const t of texts) if (ctx.measureText(t).width <= room) return t;
  let t = texts[texts.length - 1];
  while (t && ctx.measureText(`${t}…`).width > room) t = t.slice(0, -1);
  return t ? `${t}…` : '';
}

// k: how many pixels one unit of the design is
export function drawShot(canvas, { track, phase, axis, top: TOP, series, now, shown, k }) {
  const ratio = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || !(k > 0)) return;
  const [pw, ph] = [Math.round(w * ratio), Math.round(h * ratio)];
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const heat = tempScale([...series, ...track.segments.map((s) => ({ temp: s.temp }))]);
  const left = 77 * k, right = w - (shown.temp ? 78 : 30) * k, top = 15 * k, bottom = h - 44 * k;
  const x = (t) => left + (right - left) * (t / axis);
  const y = (v) => bottom - (bottom - top) * (Math.min(TOP, Math.max(0, v)) / TOP);
  const degrees = (t) => 10 * (Math.min(heat.max, Math.max(heat.min, t)) - heat.min) / (heat.max - heat.min);
  const font = (size, weight = 400) => { ctx.font = `${weight} ${size * k}px ${FONT}`; };
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const line = (points, color, width, { dash = [], alpha = 1 } = {}) => {
    if (points.length < 2) return;
    ctx.strokeStyle = color; ctx.lineWidth = width * k; ctx.globalAlpha = alpha; ctx.setLineDash(dash.map((d) => d * k));
    ctx.beginPath();
    points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
    ctx.globalAlpha = 1; ctx.setLineDash([]);
  };
  const text = (t, px, py, color, align) => { ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, px, py); };

  // ---- scales ----
  font(24);
  for (let v = 0; v <= TOP; v += 2) {
    if (v) line([[left, y(v)], [right, y(v)]], '#fff', 1.5, { alpha: .46 });
    line([[left - 11 * k, y(v)], [left, y(v)]], '#fff', 1.8, { alpha: .85 });
    text(String(v), left - 20 * k, y(v) + k, '#f5f5f3', 'right');
    if (shown.temp && v <= 10) text(`${heat.min + v * (heat.max - heat.min) / 10}°`, right + 14 * k, y(v) + k, INK.temp, 'left');
  }
  line([[left, top - .8 * k], [left, bottom]], '#fff', 1.9, { alpha: .85 });
  line([[left - k, bottom], [right, bottom]], '#fff', 2);
  const tick = axisTick(axis);
  font(22);
  for (let t = 0; t <= axis + 0.001; t += tick) {
    line([[x(t), bottom], [x(t), bottom + 11 * k]], '#fff', 1.8, { alpha: .85 });
    text(`${t}s`, x(t), bottom + 27.5 * k, '#f5f5f3', 'center');
  }

  // ---- steps: named before and after a shot; during one the line under the graph says which step it is ----
  if (phase !== 'running') {
    font(16);
    for (const s of track.segments) {
      if (s.t0 >= axis) break;
      const a = x(s.t0), b = x(Math.min(axis, s.t1));
      if (s.t0 > 0) line([[a, top], [a, bottom]], '#fff', 1, { alpha: .26 });
      const seconds = `${(s.t1 - s.t0).toFixed(1)} s`;
      text(fit(ctx, phase === 'done' ? [`${s.name}  ${seconds}`, seconds, s.name] : [`${s.name}  ${s.goal}`, s.name], b - a - 12 * k), a + 8 * k, top + 15 * k, TEXT, 'left');
    }
  }

  // ---- goals ----
  ctx.save();
  ctx.beginPath(); ctx.rect(left, 0, right - left, h); ctx.clip();
  let before = null;
  for (const s of track.segments) {
    if (s.temp && shown.temp) line([[x(s.t0), y(degrees(s.temp))], [x(s.t1), y(degrees(s.temp))]], GOAL.temp, 1.6, { dash: [9, 6], alpha: .8 });
    if (s.key && shown[s.key]) {
      const points = s.line.map(([t, v]) => [x(t), y(v)]);
      // a jump is drawn only between two goals of the same kind; 4 mL/s and 9 bar have nothing between them
      if (before?.key === s.key && before.t1 === s.t0) points.unshift([x(before.t1), y(before.line.at(-1)[1])]);
      line(points, GOAL[s.key], 2, { dash: [9, 6] });
    }
    before = s;
  }
  ctx.restore();

  // ---- readings: straight from sample to sample, a gap stays a gap ----
  if (phase === 'running' && series.length) line([[x(now), top], [x(now), bottom]], '#fff', 2);
  const ends = [];
  for (const [name, key, color, width] of LINES) {
    if (!shown[name]) continue;
    const map = key === 'temp' ? (v) => y(degrees(v)) : y;
    let run = [];
    const flush = () => { line(run, color, width); run = []; };
    for (const d of series) {
      if (typeof d[key] !== 'number') { flush(); continue; }
      run.push([x(d.t), map(d[key])]);
    }
    if (run.length) ends.push([...run.at(-1), color]);
    flush();
  }
  for (const [px, py, color] of ends) {
    ctx.beginPath(); ctx.arc(px, py, 6.6 * k, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
    ctx.lineWidth = 1.5 * k; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
}
