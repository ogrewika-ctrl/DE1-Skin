// Shot chart on a 2D canvas: pressure, flow and the scale's weight flow (g/s) on the left scale (0–10, more when a reading goes above it), temperature on a right 80–100 °C scale (0–100 for a cool shot).
// Dashed lines are the goals the machine reported (pg, fg, tg).
import { tempScale } from './logic.js';

const COLORS = { pressure: '#86f2ae', flow: '#86c8ff', temp: '#ffa196', weight: '#c99a6b', grid: 'rgba(255,255,255,.08)', text: 'rgba(255,255,255,.62)' };

export function drawChart(canvas, { series, boundaries, axisMax, tick = 5, top: TOP = 10, fill = false, live = false, heat = true, bands = [] }) {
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
  const left = font * 2.6, right = heat ? font * 3.4 : font * 1.2, top = font * 1.2, bottom = font * 2.2;
  const x = (t) => left + (w - left - right) * (t / axisMax);
  const y = (v) => h - bottom - (h - top - bottom) * (v / TOP);
  const { min: TEMP_MIN, max: TEMP_MAX } = tempScale(series);
  // a grid line is always the same step of temperature (4 °C, or 20 °C for a cool shot), so a taller left scale just adds lines above 100°
  const yTemp = (v) => y(10 * (Math.min(TEMP_MAX, Math.max(TEMP_MIN, v)) - TEMP_MIN) / (TEMP_MAX - TEMP_MIN));

  ctx.fillStyle = 'rgba(255,255,255,.07)'; // stretches of time to point out
  for (const [from, to] of bands) ctx.fillRect(x(from), top, x(to) - x(from), h - top - bottom);

  ctx.font = `${font}px -apple-system, "SF Pro Text", "Noto Sans KR", sans-serif`;
  ctx.lineWidth = 1;
  ctx.strokeStyle = COLORS.grid;
  ctx.textBaseline = 'middle';
  for (let v = 0; v <= TOP; v += 2) {
    ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(w - right, y(v)); ctx.stroke();
    ctx.fillStyle = COLORS.text; ctx.textAlign = 'right'; ctx.fillText(String(v), left - font * .5, y(v));
    if (!heat) continue;
    ctx.fillStyle = COLORS.temp; ctx.globalAlpha = .75; ctx.textAlign = 'left';
    ctx.fillText(`${TEMP_MIN + v * (TEMP_MAX - TEMP_MIN) / 10}°`, w - right + font * .5, y(v));
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = COLORS.text; ctx.textAlign = 'center';
  for (let t = 0; t <= axisMax + 0.001; t += tick) ctx.fillText(`${t}s`, x(t), h - bottom / 2);

  ctx.strokeStyle = COLORS.text; ctx.setLineDash([4, 4]);
  for (const b of boundaries) { ctx.beginPath(); ctx.moveTo(x(b), top); ctx.lineTo(x(b), h - bottom); ctx.stroke(); }
  ctx.setLineDash([]);

  const line = (key, color, width, map, wash = null) => {
    if (series.length === 0) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    const points = series.filter((d) => typeof d[key] === 'number'); // no scale → no weight trace
    if (points.length === 0) return;
    points.forEach((d, i) => { const px = x(d.t), py = map(d[key]); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
    const last = points[points.length - 1];
    if (wash) {
      // the space under the line is filled like liquid: strongest at the line's own peak, thinning out towards the bottom
      const peak = Math.min(...points.map((d) => map(d[key])));
      const shade = ctx.createLinearGradient(0, peak, 0, h - bottom);
      shade.addColorStop(0, wash); shade.addColorStop(1, wash.replace(/[\d.]+\)$/, (a) => `${(parseFloat(a) * 0.08).toFixed(3)})`));
      ctx.save(); ctx.lineTo(x(last.t), h - bottom); ctx.lineTo(x(points[0].t), h - bottom); ctx.closePath(); ctx.fillStyle = shade; ctx.fill(); ctx.restore();
      ctx.beginPath();
      points.forEach((d, i) => { const px = x(d.t), py = map(d[key]); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
    }
    ctx.stroke();
    // while the shot runs the end of each line glows like a drop
    if (live) { ctx.shadowColor = color; ctx.shadowBlur = width * 7; }
    ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x(last.t), map(last[key]), width * (live ? 2.1 : 1.6), 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
  };
  // What was asked for: dashed, in the colour of its value, broken where a step asks nothing of it.
  const goal = (key, color, width, map) => {
    if (!series.some((d) => typeof d[key] === 'number')) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
    ctx.setLineDash([width * 3.5, width * 3]);
    ctx.beginPath();
    let on = false;
    for (const d of series) {
      const has = typeof d[key] === 'number';
      if (has) { if (on) ctx.lineTo(x(d.t), map(d[key])); else ctx.moveTo(x(d.t), map(d[key])); }
      on = has;
    }
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const clamp = (v) => y(Math.min(TOP, Math.max(0, v)));
  ctx.globalAlpha = .45; // the goals lie behind what was measured
  goal('tg', COLORS.temp, 1.6, yTemp);
  ctx.globalAlpha = .7;
  goal('pg', COLORS.pressure, 2, clamp);
  goal('fg', COLORS.flow, 2, clamp);
  ctx.globalAlpha = .6; // temperature hardly moves: it steps back behind pressure and flow
  line('temp', COLORS.temp, 1.8, yTemp);
  ctx.globalAlpha = 1;
  line('p', COLORS.pressure, 2.6, clamp, fill ? 'rgba(134,242,174,.3)' : null);
  line('f', COLORS.flow, 2.6, clamp);
  line('wf', COLORS.weight, 2.6, clamp, fill ? 'rgba(214,150,84,.32)' : null);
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
  for (const [segments, rgb] of [[view.pressure, '134,242,174'], [view.flow, '134,200,255']]) {
    for (const s of segments) {
      const shade = ctx.createLinearGradient(0, Math.min(y(s.v0), y(s.v1)), 0, h - bottom);
      shade.addColorStop(0, `rgba(${rgb},.26)`); shade.addColorStop(1, `rgba(${rgb},.02)`);
      ctx.fillStyle = shade; ctx.beginPath();
      ctx.moveTo(x(s.t0), h - bottom); ctx.lineTo(x(s.t0), y(s.v0)); ctx.lineTo(x(s.t1), y(s.v1)); ctx.lineTo(x(s.t1), h - bottom); ctx.fill();
    }
  }
  ctx.globalAlpha = .6; lines(view.temperature, COLORS.temp, 0.1); ctx.globalAlpha = 1;
  lines(view.flow, COLORS.flow);
  lines(view.pressure, COLORS.pressure);
  if (caption) { ctx.fillStyle = COLORS.text; ctx.textAlign = 'right'; ctx.textBaseline = 'top'; ctx.fillText(caption, w - right - font * .4, top + font * .2); }
}
