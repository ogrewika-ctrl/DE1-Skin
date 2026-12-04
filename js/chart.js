// Shot chart on a 2D canvas: pressure, flow and the scale's weight flow (g/s) on the left 0–10 scale, temperature on a right 80–100 °C scale (0–100 for a cool shot).
import { tempScale } from './logic.js';

const COLORS = { pressure: '#86f2ae', flow: '#86c8ff', temp: '#ffa196', weight: '#c99a6b', grid: 'rgba(255,255,255,.14)', text: 'rgba(255,255,255,.62)' };

export function drawChart(canvas, { series, boundaries, axisMax }) {
  const ratio = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const font = Math.max(10, Math.round(w / 85));
  const left = font * 2.6, right = font * 3.4, top = font * 1.2, bottom = font * 2.2;
  const x = (t) => left + (w - left - right) * (t / axisMax);
  const y = (v) => h - bottom - (h - top - bottom) * (v / 10);
  const { min: TEMP_MIN, max: TEMP_MAX } = tempScale(series);
  const yTemp = (v) => y(10 * (Math.min(TEMP_MAX, Math.max(TEMP_MIN, v)) - TEMP_MIN) / (TEMP_MAX - TEMP_MIN));

  ctx.font = `${font}px -apple-system, "SF Pro Text", "Noto Sans KR", sans-serif`;
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLORS.grid;
  ctx.textBaseline = 'middle';
  for (let v = 0; v <= 10; v += 2) {
    ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(w - right, y(v)); ctx.stroke();
    ctx.fillStyle = COLORS.text; ctx.textAlign = 'right'; ctx.fillText(String(v), left - font * .5, y(v));
    ctx.fillStyle = COLORS.temp; ctx.globalAlpha = .75; ctx.textAlign = 'left';
    ctx.fillText(`${TEMP_MIN + v * (TEMP_MAX - TEMP_MIN) / 10}°`, w - right + font * .5, y(v));
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = COLORS.text; ctx.textAlign = 'center';
  const tick = axisMax > 60 ? 10 : 5;
  for (let t = 0; t <= axisMax + 0.001; t += tick) ctx.fillText(`${t}s`, x(t), h - bottom / 2);

  ctx.strokeStyle = COLORS.text; ctx.setLineDash([4, 4]);
  for (const b of boundaries) { ctx.beginPath(); ctx.moveTo(x(b), top); ctx.lineTo(x(b), h - bottom); ctx.stroke(); }
  ctx.setLineDash([]);

  const line = (key, color, width, map) => {
    if (series.length === 0) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    const points = series.filter((d) => typeof d[key] === 'number'); // no scale → no weight trace
    if (points.length === 0) return;
    // A curve through the midpoints of neighbouring samples rounds the corners between them; both ends stay on their samples.
    const pts = points.map((d) => [x(d.t), map(d[key])]);
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) ctx.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    if (pts.length > 1) ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    ctx.stroke();
    const last = points[points.length - 1];
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x(last.t), map(last[key]), width * 1.6, 0, Math.PI * 2); ctx.fill();
  };
  const clamp = (v) => y(Math.min(10, Math.max(0, v)));
  line('temp', COLORS.temp, 1.8, yTemp);
  line('wf', COLORS.weight, 2.6, clamp);
  line('f', COLORS.flow, 2.6, clamp);
  line('p', COLORS.pressure, 2.6, clamp);
}

// Profile preview for the editor: the goals of each step over time (pressure, flow on 0–12; temperature as °C / 10).
export function drawPreview(canvas, view, selected = -1, caption = '') {
  const ratio = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const font = Math.max(10, Math.min(15, Math.round(w / 34))); // the same drawing serves the small editor graph and the large main chart
  const left = font * 2.2, right = font * .8, top = font * .9, bottom = font * .9;
  const total = Math.max(1, view.total);
  const MAX = 12;
  const x = (t) => left + (w - left - right) * (t / total);
  const y = (v) => h - bottom - (h - top - bottom) * (Math.min(MAX, Math.max(0, v)) / MAX);

  ctx.font = `${font}px -apple-system, "SF Pro Text", "Noto Sans KR", sans-serif`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.lineWidth = 1;
  for (let v = 0; v <= MAX; v += 2) {
    ctx.strokeStyle = COLORS.grid; ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(w - right, y(v)); ctx.stroke();
    if (v) { ctx.fillStyle = COLORS.text; ctx.fillText(String(v), left - font * .5, y(v)); }
  }
  ctx.strokeStyle = COLORS.grid;
  for (const b of view.boundaries) { ctx.beginPath(); ctx.moveTo(x(b), top); ctx.lineTo(x(b), h - bottom); ctx.stroke(); }
  // the selected step, lightly marked
  const seg = view.temperature.find((s) => s.i === selected);
  if (seg) {
    ctx.fillStyle = 'rgba(255,255,255,.07)';
    ctx.fillRect(x(seg.t0), top, x(seg.t1) - x(seg.t0), h - top - bottom);
  }

  const lines = (segments, color, scale = 1) => {
    ctx.strokeStyle = color; ctx.lineWidth = 2.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    let lastEnd = null;
    for (const s of segments) {
      if (lastEnd !== null && lastEnd === s.t0) ctx.lineTo(x(s.t0), y(s.v0 * scale)); // joined to the step before: draw the jump
      else ctx.moveTo(x(s.t0), y(s.v0 * scale));
      ctx.lineTo(x(s.t1), y(s.v1 * scale));
      lastEnd = s.t1;
    }
    ctx.stroke();
  };
  lines(view.temperature, COLORS.temp, 0.1);
  lines(view.flow, COLORS.flow);
  lines(view.pressure, COLORS.pressure);
  if (caption) { ctx.fillStyle = COLORS.text; ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.fillText(caption, w - right - font * .4, top + font * .2); }
}
