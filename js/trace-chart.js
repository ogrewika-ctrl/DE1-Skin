// The large chart: the steps of the profile along the top, their goals, and the readings, all on one time axis.
import { INK, GRID, TEXT, FONT } from './palette.js';
import { axisTick } from './trace.js';
import { tempScale } from './logic.js';

const LINES = [['temp', 'temp', INK.temp, 1.8], ['weight', 'wf', INK.weight, 2.4], ['flow', 'f', INK.flow, 2.8], ['pressure', 'p', INK.pressure, 2.8]];

// The longest text that fits: whole, else the name, else the name cut short, else nothing.
function fit(ctx, texts, width) {
  for (const t of texts) if (t && ctx.measureText(t).width <= width) return t;
  const name = [...(texts.at(-1) ?? '')];
  while (name.length > 2) { name.pop(); const t = `${name.join('')}…`; if (ctx.measureText(t).width <= width) return t; }
  return '';
}

// phase: plan | running | done. shown: which of pressure, flow, temp, weight are drawn. now: seconds so far.
export function drawTrace(canvas, { track, phase, axis, top: TOP, series = [], now = 0, shown }) {
  const ratio = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const font = Math.max(12, Math.round(w / 66));
  const k = font / 14; // line widths grow with the text
  const left = font * 2, right = font * 3, band = font * 1.85, top = band + font * .9, bottom = h - font * 1.9;
  const x = (t) => left + (w - left - right) * (t / axis);
  const y = (v) => bottom - (bottom - top) * (Math.min(TOP, Math.max(0, v)) / TOP);
  const heat = tempScale([...series, ...track.segments]);
  // 10 on the left lies level with the top of the temperature scale, so each grid line is a round temperature too
  const degrees = (v) => 10 * (Math.min(heat.max, Math.max(heat.min, v)) - heat.min) / (heat.max - heat.min);
  ctx.font = `${font}px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';

  const line = (points, color, width, { dash = [], alpha = 1 } = {}) => {
    if (points.length < 2) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha; ctx.setLineDash(dash);
    ctx.beginPath();
    points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
    ctx.globalAlpha = 1; ctx.setLineDash([]);
  };
  const text = (t, px, py, color, align) => { ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(t, px, py); };

  // ---- grid ----
  for (let v = 0; v <= TOP; v += 2) {
    line([[left, y(v)], [w - right, y(v)]], GRID, 1);
    text(String(v), left - font * .6, y(v), TEXT, 'right');
    if (shown.temp && v <= 10) text(`${heat.min + v * (heat.max - heat.min) / 10}°`, w - right + font * .5, y(v), INK.temp, 'left');
  }
  const tick = axisTick(axis);
  for (let t = 0; t <= axis + 0.001; t += tick) text(`${t}s`, x(t), h - font * .7, TEXT, 'center');

  // ---- steps: the band and the dividers use the same x as everything else ----
  const inSight = track.segments.filter((s) => s.t0 < axis);
  for (const s of inSight) {
    const a = x(s.t0), b = x(Math.min(axis, s.t1));
    const color = s.key ? INK[s.key] : TEXT;
    const ahead = phase === 'running' && s.state === 'todo'; // where it will lie is only expected
    line([[a + 1, band], [Math.max(a + 2, b - 1), band]], color, (phase === 'running' && s.state === 'now' ? 4 : 2.5) * k, { alpha: ahead ? .4 : 1 });
    const seconds = s.state !== 'todo' ? `${((phase === 'running' && s.state === 'now' ? now : s.t1) - s.t0).toFixed(1)}초` : '';
    const label = fit(ctx, [`${s.name}  ${s.state === 'todo' ? s.goal : seconds}`, s.name], b - a - font * .3);
    ctx.globalAlpha = ahead ? .55 : 1;
    text(label, (a + b) / 2, font * .8, color, 'center');
    ctx.globalAlpha = 1;
    if (s.t0 > 0) line([[a, band], [a, bottom]], '#fff', 1, { alpha: ahead ? .14 : .24, dash: ahead ? [3, 5] : [] });
  }

  // ---- goals: solid while they are all there is to see, thin and dashed beside the readings ----
  ctx.save();
  ctx.beginPath(); ctx.rect(left, 0, w - left - right, h); ctx.clip();
  const look = phase === 'plan' ? { width: 3 * k } : { width: 1.7 * k, dash: [5 * k, 5 * k], alpha: .65 };
  let before = null;
  for (const s of track.segments) {
    if (s.temp && shown.temp) line([[x(s.t0), y(degrees(s.temp))], [x(s.t1), y(degrees(s.temp))]], INK.temp, phase === 'plan' ? 1.8 * k : 1.4 * k, { dash: look.dash, alpha: phase === 'plan' ? .85 : .5 });
    if (s.key && shown[s.key]) {
      const points = s.line.map(([t, v]) => [x(t), y(v)]);
      // the jump between two steps with the same kind of goal belongs to the line
      if (before?.key === s.key && before.t1 === s.t0) points.unshift([x(before.t1), y(before.line.at(-1)[1])]);
      line(points, INK[s.key], look.width, look);
    }
    before = s;
  }

  // ---- readings ----
  if (phase === 'running' && series.length) line([[x(now), band], [x(now), bottom]], '#fff', 1, { alpha: .5 });
  ctx.restore();
  for (const [name, key, color, width] of LINES) {
    if (!shown[name]) continue;
    const map = key === 'temp' ? (v) => y(degrees(v)) : y;
    // a gap in the readings (the scale lost for a while) stays a gap
    let run = [];
    let end = null;
    const flush = () => { line(run, color, width * k); run = []; };
    for (const d of series) {
      if (typeof d[key] !== 'number') { flush(); end = null; continue; }
      end = [x(d.t), map(d[key])];
      run.push(end);
    }
    flush();
    if (end) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(end[0], end[1], (key === 'temp' ? 3 : 4) * k, 0, Math.PI * 2); ctx.fill(); }
  }
}
