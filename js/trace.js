// Pure calculations of the Trace screen: where the goals of a profile lie in time, how long the time axis is,
// and what a finished shot came to. No DOM, no network.
import { goalKey, number } from './profile-edit.js';

const UNIT = { pressure: 'bar', flow: 'mL/s' };
const short = (v) => String(Number(number(v).toFixed(1)));
export const goalText = (step) => `${short(step[goalKey(step)])} ${UNIT[goalKey(step)]}`;
// The other side of a step: a pressure step may be held to a flow, a flow step to a pressure.
export function limitText(step) {
  const v = number(step.limiter?.value);
  return v > 0 ? `최대 ${short(v)} ${UNIT[goalKey(step) === 'flow' ? 'pressure' : 'flow']}` : '';
}

// The steps laid out in time, each with the line of its own goal and no other.
// phase 'plan': nothing has run, every step takes its full time.
// phase 'running': steps that ran lie where the machine changed them; what is ahead is only expected.
// phase 'done': what never ran is left out, and the last step ends where the shot ended.
// boundaries: the moments a next step began, now: seconds so far.
export function planTrack(steps, { phase = 'plan', boundaries = [], now = 0 } = {}) {
  const starts = phase === 'plan' ? [] : [0, ...boundaries];
  const current = starts.length - 1;
  const out = [];
  let t = 0;
  let before = null; // the last step that took time
  for (let i = 0; i < Math.max(steps.length, starts.length); i++) {
    const step = steps[i];
    const full = number(step?.seconds);
    const ran = i <= current;
    if (!ran && phase === 'done') break;
    const t0 = ran ? starts[i] : t;
    const t1 = i < current ? starts[i + 1] : !ran ? t0 + full : phase === 'running' ? Math.max(t0 + full, now) : now;
    t = Math.max(t, t1);
    if (!(t1 > t0)) continue;
    const seg = { i, name: step?.name || `단계 ${i + 1}`, t0, t1, state: i < current ? 'done' : ran ? 'now' : 'todo', key: null, line: [], temp: null, goal: '' };
    if (step) {
      const key = goalKey(step);
      const goal = number(step[key]);
      const from = step.transition === 'smooth' && before && goalKey(before) === key ? number(before[key]) : goal;
      // a ramp takes the full time of its step; one that ended sooner stopped on the way
      const top = Math.min(t1, t0 + full);
      const reached = full > 0 ? from + (goal - from) * ((top - t0) / full) : goal;
      seg.key = key;
      seg.line = top < t1 ? [[t0, from], [top, reached], [t1, reached]] : [[t0, from], [t1, reached]];
      seg.temp = number(step.temperature) || null;
      seg.goal = goalText(step);
      before = step;
    }
    out.push(seg);
  }
  return { segments: out, end: t };
}

// The time axis. A running shot moves to the right over a fixed axis, and the axis gives way once the trace
// comes near the edge, so nothing is ever cut off. Last steps often allow far more time than they take
// (a minute or two), so not all of a long plan is held free.
const AHEAD = 40;
const REACH = 0.85;
export function traceAxis(planned, now, phase) {
  if (phase === 'plan') return Math.max(5, planned);
  if (phase === 'done') return Math.max(1, now);
  return Math.max(10, Math.min(AHEAD, planned), now / REACH);
}
export const axisTick = (axis) => [1, 2, 5, 10, 20, 30, 60].find((s) => axis / s <= 10) ?? 120;

// The left scale has to hold the goals as well as the readings.
export function goalTop(track) {
  const peak = Math.max(0, ...track.segments.flatMap((s) => s.line.map(([, v]) => v)));
  return Math.min(16, Math.max(10, Math.ceil(peak / 2) * 2));
}

// What the shot came to. Anything that cannot be worked out is null, never a made-up zero.
export function shotResult({ series = [], plan = null, final = null } = {}) {
  const last = series[series.length - 1];
  if (!last) return null;
  const peak = series.reduce((m, d) => (Number.isFinite(d.p) && d.p > m ? d.p : m), -Infinity);
  const weight = final > 0 ? final : null;
  const goal = plan?.goal > 0 ? plan.goal : null;
  return {
    p: last.p, f: last.f, temp: last.temp, weight, goal,
    peak: Number.isFinite(peak) ? peak : null,
    ratio: weight !== null && plan?.dose > 0 ? weight / plan.dose : null,
    off: weight !== null && goal !== null ? weight - goal : null,
    // clearly under the goal: it was stopped on the way, or something went wrong. It is not called finished.
    early: weight !== null && goal !== null && weight < goal * 0.9,
  };
}
