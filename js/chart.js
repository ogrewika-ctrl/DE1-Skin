// Shot chart on a 2D canvas: pressure, flow and the scale's weight flow (g/s) on the left scale (0–10, more when a reading goes above it), temperature on a right 80–100 °C scale (0–100 for a cool shot).
// track: the goals of the profile laid out in time (trace.js). Solid while they are all there is to see, dashed beside the readings.
import { tempScale } from './logic.js';
import { bandTexts } from './trace.js';

const COLORS = { pressure: '#86f2ae', flow: '#86c8ff', temp: '#ffa196', weight: '#c99a6b', grid: 'rgba(255,255,255,.08)', text: 'rgba(255,255,255,.62)' };

// The longest text that fits: whole, else the short one, else that one cut off, else nothing.
function fit(ctx, texts, width) {
  for (const t of texts) if (ctx.measureText(t).width <= width) return t;
  const name = [...texts.at(-1)];
  while (name.length > 2) { name.pop(); const t = `${name.join('')}…`; if (ctx.measureText(t).width <= width) return t; }
  return '';
}

export function drawChart(canvas, { series, track = { segments: [] }, phase = 'done', axisMax, tick = 5, top: TOP = 10, fill = false, live = false, heat = true, bands = [] }) {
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
  const left = font * 2.6, right = heat ? font * 3.4 : font * 1.2, bottom = font * 2.2;
  const band = track.segments.length ? font * 2.2 : 0; // the steps of the profile stand along the top
  const top = band + font * 1.2;
  const x = (t) => left + (w - left - right) * (t / axisMax);
  const y = (v) => h - bottom - (h - top - bottom) * (v / TOP);
  const { min: TEMP_MIN, max: TEMP_MAX } = tempScale([...series, ...track.segments]);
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

  const clamp = (v) => y(Math.min(TOP, Math.max(0, v)));
  const plan = phase === 'plan';
  const stroke = (points, color, width, alpha, dash) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha; ctx.lineJoin = 'round'; ctx.lineCap = 'butt'; ctx.setLineDash(dash);
    ctx.beginPath(); points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.stroke();
    ctx.globalAlpha = 1; ctx.setLineDash([]);
  };
  // the steps, on the same time axis as the lines below them; one still ahead is only expected there
  const nowT = series.length ? series[series.length - 1].t : 0;
  for (const s of track.segments) {
    if (s.t0 >= axisMax) break;
    const a = x(s.t0), b = x(Math.min(axisMax, s.t1));
    const ahead = phase === 'running' && s.state === 'todo';
    const color = s.key ? COLORS[s.key] : COLORS.text;
    stroke([[a + 1, band], [Math.max(a + 2, b - 1), band]], color, phase === 'running' && s.state === 'now' ? 5 : 3, ahead ? .4 : 1, []);
    ctx.fillStyle = color; ctx.globalAlpha = ahead ? .6 : 1;
    ctx.fillText(fit(ctx, bandTexts(s, phase, nowT), b - a - font * .3), (a + b) / 2, font * 1.15);
    ctx.globalAlpha = 1;
    if (s.t0 > 0) stroke([[a, band], [a, h - bottom]], '#fff', 1, ahead ? .14 : .28, ahead ? [3, 5] : []);
  }
  ctx.save(); // a long plan may go on past the axis
  ctx.beginPath(); ctx.rect(left, 0, w - left - right, h); ctx.clip();
  const dash = plan ? [] : [7, 6];
  let before = null;
  for (const s of track.segments) {
    if (heat && s.temp) stroke([[x(s.t0), yTemp(s.temp)], [x(s.t1), yTemp(s.temp)]], COLORS.temp, plan ? 1.8 : 1.6, plan ? .6 : .45, dash);
    if (s.key) {
      const points = s.line.map(([t, v]) => [x(t), clamp(v)]);
      if (plan) {
        const shade = ctx.createLinearGradient(0, Math.min(...points.map(([, py]) => py)), 0, h - bottom);
        const rgb = s.key === 'flow' ? '134,200,255' : '134,242,174';
        shade.addColorStop(0, `rgba(${rgb},.26)`); shade.addColorStop(1, `rgba(${rgb},.02)`);
        ctx.fillStyle = shade; ctx.beginPath(); ctx.moveTo(x(s.t0), h - bottom);
        for (const [px, py] of points) ctx.lineTo(px, py);
        ctx.lineTo(x(s.t1), h - bottom); ctx.fill();
      }
      // the jump between two steps with the same kind of goal belongs to the line
      if (before?.key === s.key && before.t1 === s.t0) points.unshift([x(before.t1), clamp(before.line.at(-1)[1])]);
      stroke(points, COLORS[s.key], plan ? 2.6 : 2, plan ? 1 : .7, dash);
    }
    before = s;
  }
  if (phase === 'running' && series.length && band) stroke([[x(nowT), band], [x(nowT), h - bottom]], '#fff', 1, .5, []);
  ctx.restore();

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
