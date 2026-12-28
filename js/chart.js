// The smaller charts: past shots in the flow calibration, and the goals of a profile in the picker and the editors.
import { INK, GRID, TEXT, FONT } from './palette.js';

function start(canvas) {
  const ratio = globalThis.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

// Pressure, flow and the scale's weight flow (g/s) of a recorded shot. bands: stretches of time to point out.
export function drawChart(canvas, { series, axisMax, tick = 5, top: TOP = 10, bands = [] }) {
  const c = start(canvas);
  if (!c) return;
  const { ctx, w, h } = c;
  const font = Math.max(10, Math.round(w / 85));
  const left = font * 2.6, right = font * 1.2, top = font * 1.2, bottom = font * 2.2;
  const x = (t) => left + (w - left - right) * (t / axisMax);
  const y = (v) => h - bottom - (h - top - bottom) * (Math.min(TOP, Math.max(0, v)) / TOP);

  ctx.fillStyle = 'rgba(255,255,255,.07)';
  for (const [from, to] of bands) ctx.fillRect(x(from), top, x(to) - x(from), h - top - bottom);

  ctx.font = `${font}px ${FONT}`;
  ctx.lineWidth = 1;
  ctx.strokeStyle = GRID;
  ctx.fillStyle = TEXT;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  for (let v = 0; v <= TOP; v += 2) {
    ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(w - right, y(v)); ctx.stroke();
    ctx.fillText(String(v), left - font * .5, y(v));
  }
  ctx.textAlign = 'center';
  for (let t = 0; t <= axisMax + 0.001; t += tick) ctx.fillText(`${t}s`, x(t), h - bottom / 2);

  ctx.lineWidth = 2.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const [key, color] of [['p', INK.pressure], ['f', INK.flow], ['wf', INK.weight]]) {
    const points = series.filter((d) => typeof d[key] === 'number'); // no scale → no weight trace
    if (!points.length) continue;
    ctx.strokeStyle = color;
    ctx.beginPath();
    points.forEach((d, i) => { if (i) ctx.lineTo(x(d.t), y(d[key])); else ctx.moveTo(x(d.t), y(d[key])); });
    ctx.stroke();
  }
}

// Profile preview for the editor: the goals of each step over time (pressure, flow on 0–12; temperature as °C / 10).
export function drawPreview(canvas, view, selected = -1) {
  const c = start(canvas);
  if (!c) return;
  const { ctx, w, h } = c;
  const font = Math.max(10, Math.min(15, Math.round(w / 34)));
  const left = font * 2.2, right = font * .8, top = font * .9, bottom = font * .9;
  const total = Math.max(1, view.total);
  const MAX = 12;
  const x = (t) => left + (w - left - right) * (t / total);
  const y = (v) => h - bottom - (h - top - bottom) * (Math.min(MAX, Math.max(0, v)) / MAX);

  ctx.font = `${font}px ${FONT}`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'right'; ctx.lineWidth = 1;
  for (let v = 0; v <= MAX; v += 2) {
    ctx.strokeStyle = GRID; ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(w - right, y(v)); ctx.stroke();
    if (v) { ctx.fillStyle = TEXT; ctx.fillText(String(v), left - font * .5, y(v)); }
  }
  ctx.strokeStyle = GRID;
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
  ctx.globalAlpha = .8; lines(view.temperature, INK.temp, 0.1); ctx.globalAlpha = 1;
  lines(view.flow, INK.flow);
  lines(view.pressure, INK.pressure);
}
