// Where the goals of a profile lie in time, and how long the time axis is. As in the DE1 Trace skin. No DOM, no network.
import { goalKey, number } from './profile-edit.js';

// The steps laid out in time, each with the line of its own goal and no other.
// phase 'plan': nothing has run, every step takes its full time.
// phase 'running': steps that ran lie where the machine changed them; what is ahead is only expected.
// phase 'done': what never ran is left out, and the last step ends where the shot ended.
// boundaries: the moments a next step began, now: seconds so far.
export function planTrack(steps, { phase = 'plan', boundaries = [], now = 0 } = {}) {
  const starts = phase === 'plan' ? [] : [0, ...boundaries];
  const current = starts.length - 1;
  const segments = [];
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
    const seg = { t0, t1, name: step?.name || `단계 ${i + 1}`, goal: goalText(step), state: i < current ? 'done' : ran ? 'now' : 'todo', key: null, line: [], temp: null };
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
      before = step;
    }
    segments.push(seg);
  }
  return { segments, end: t };
}

// The time axis. A running shot moves to the right over a fixed axis, so the goals ahead can be seen, and the axis gives way
// once the trace comes near the edge. Last steps often allow far more time than they take (a minute or two), so not all of a
// long plan is held free. A finished shot fills the width.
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

// ---- the goals in numbers ----
const UNIT = { pressure: 'bar', flow: 'mL/s' };
const short = (v) => String(Number(number(v).toFixed(1)));
export const goalText = (step) => (step ? `${short(step[goalKey(step)])} ${UNIT[goalKey(step)]}` : '');
// What the step holds back of the other value, when its profile sets such a limit.
export function limitText(step) {
  const limit = number(step?.limiter?.value);
  return limit > 0 ? `최대 ${short(limit)} ${UNIT[goalKey(step) === 'flow' ? 'pressure' : 'flow']}` : '';
}
// What stands over a step on the graph: its name with its goal, or with its seconds once it has begun; the name alone where that is too long.
export function bandTexts(seg, phase, now = 0) {
  const fact = seg.state === 'todo' ? seg.goal : `${((phase === 'running' && seg.state === 'now' ? now : seg.t1) - seg.t0).toFixed(1)}초`;
  return [fact ? `${seg.name}  ${fact}` : seg.name, seg.name];
}
