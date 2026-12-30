// Pure calculations of the Instrument screen: where needles and pointers stand, how far the scales reach,
// the copper symbol of a profile, and the English words of the main screen. No DOM, no network.
import { goalKey, number } from './profile-edit.js';
import { planTrack } from './trace.js';
import { TOOLS, isSteamOn } from './logic.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const unit = (v) => Math.min(1, Math.max(0, v));

// ---- needles: degrees clockwise from 12 o'clock ----
export const SWEEP = 270;
export const dialAngle = (value, max) => -SWEEP / 2 + SWEEP * unit(value / max);
export const timeAngle = (seconds) => 6 * (Math.max(0, seconds) % 60);
export const PRESSURE_MAX = 12;

// The flow dial reaches 6 mL/s. A profile that asks for more gets a wider scale, before the shot and not during it.
const FLOW_SCALES = [6, 8, 10, 12];
export function flowMax(steps = []) {
  const most = Math.max(0, ...steps.map((s) => (goalKey(s) === 'flow' ? number(s.flow) : number(s.limiter?.value))));
  return FLOW_SCALES.find((m) => most <= m) ?? Math.ceil(most / 4) * 4;
}

// The set temperature is always the middle of its scale. over: on which side the reading has left it.
export const TEMP_SPAN = 2;
export function tempGauge(value, set) {
  if (!finite(value) || !finite(set)) return { at: null, over: null };
  const at = (value - set + TEMP_SPAN) / (2 * TEMP_SPAN);
  return { at: unit(at), over: at < 0 ? 'low' : at > 1 ? 'high' : null };
}
// The temperature that counts now: that of the step being poured, before a shot that of the first step.
export function setTemperature(steps, step = 0) {
  for (let i = Math.min(step, (steps?.length ?? 0) - 1); i >= 0; i--) if (finite(steps[i].temperature)) return steps[i].temperature;
  return null;
}

// Share of the goal weight in the cup; null when there is nothing to compare.
export const yieldShare = (weight, goal) => (finite(weight) && goal > 0 ? unit(weight / goal) : null);
// 36 ticks, whatever the goal is. lit: those passed; tip: the one being filled. All are lit only once the goal is reached.
export const YIELD_TICKS = 36;
export function yieldTicks(share) {
  if (!(share > 0)) return { lit: 0, tip: -1 };
  if (share >= 1) return { lit: YIELD_TICKS, tip: -1 };
  const lit = Math.floor(share * YIELD_TICKS);
  return { lit, tip: lit };
}

// ---- the copper symbol: what the chosen profile is like, never what the machine is doing ----
export const SYMBOL_BARS = 22;
// Drawn by hand for one content each. The key is the content itself (kind, goal, seconds and transition of every step), so a
// renamed copy keeps its symbol and an edited one loses it. Temperature is left out: it does not show in the symbol.
const contentKey = (steps) => steps.map((s) => [goalKey(s), number(s[goalKey(s)]), number(s.seconds), s.transition === 'smooth' ? 'smooth' : 'fast'].join(' ')).join('|');
const DRAWN = {
  'flow 4 5 fast|pressure 9 3 fast|pressure 6 20 fast': [3, 14, 22, 26, 29, 32, 37, 59, 83, 98, 100, 98, 96, 94, 92, 90, 89, 88, 87, 86, 85, 85],
};
// One kind of goal has to rule this much of the time to stand for the whole profile.
const RULES = 0.75;
const STUB = 3; // where the other kind rules there is no such goal: a bare foot, not a value

// Heights in percent, or null when no single curve speaks for the profile. Pressure and flow are never joined.
export function symbolBars(profile) {
  const steps = profile?.steps ?? [];
  if (!steps.length) return null;
  const drawn = DRAWN[contentKey(steps)];
  if (drawn) return drawn;
  const { segments, end } = planTrack(steps);
  const time = { pressure: 0, flow: 0 };
  for (const s of segments) time[s.key] += s.t1 - s.t0;
  const key = time.pressure >= time.flow ? 'pressure' : 'flow';
  if (!(end > 0) || time[key] / end < RULES) return null;
  const line = segments.filter((s) => s.key === key).flatMap((s) => s.line);
  const top = Math.max(...line.map(([, v]) => v));
  if (!(top > 0)) return null;
  const valueAt = (t) => {
    const s = segments.find((q) => t >= q.t0 && t < q.t1) ?? segments.at(-1);
    if (s.key !== key) return null;
    const i = Math.max(1, s.line.findIndex(([x]) => x >= t));
    const [[t0, v0], [t1, v1]] = [s.line[i - 1], s.line[i]];
    return t1 > t0 ? v0 + (v1 - v0) * ((t - t0) / (t1 - t0)) : v1;
  };
  const width = end / SYMBOL_BARS;
  const bars = Array.from({ length: SYMBOL_BARS }, (_, i) => valueAt((i + 0.5) * width));
  // a short peak or dip can fall between two bars: the bar it lies in takes it over
  for (let i = 0; i < line.length; i++) {
    const [t, v] = line[i];
    const near = [line[i - 1]?.[1], line[i + 1]?.[1]].filter((n) => n !== undefined && n !== v);
    const turn = near.length > 0 && (near.every((n) => n < v) || near.every((n) => n > v));
    const at = Math.min(SYMBOL_BARS - 1, Math.floor(t / width));
    if (turn && !bars.some((b, k) => b !== null && Math.abs(k - at) <= 1 && Math.abs(b - v) < top * 0.02)) bars[at] = v;
  }
  return bars.map((v) => (v === null ? STUB : Math.max(STUB, Math.round((100 * v) / top))));
}

// ---- words of the main screen ----
const STATES = {
  idle: 'Ready', booting: 'Starting', sleeping: 'Asleep', heating: 'Heating', preheating: 'Heating', hotWater: 'Hot water', flush: 'Flushing',
  steam: 'Steaming', steamRinse: 'Rinsing wand', cleaning: 'Cleaning', descaling: 'Descaling', needsWater: 'Refill tank', busy: 'Busy',
  airPurge: 'Purging air', skipStep: 'Skipping step', calibration: 'Calibrating', selfTest: 'Self-test', fwUpgrade: 'Updating firmware', error: 'Machine error',
};
export function stateWords({ connected, state, substate, stopping = false }) {
  if (!connected) return 'Disconnected';
  if (state === 'espresso') {
    if (stopping) return 'Stopping';
    if (substate === 'preparingForShot') return 'Preparing';
    if (substate === 'preinfusion') return 'Preinfusion';
    return substate === 'pouringDone' ? 'Finishing' : 'Extracting';
  }
  if (state === 'idle' && substate === 'preparingForShot') return 'Heating';
  return STATES[state] ?? String(state ?? 'Unknown');
}
const plain = (v, digits) => Number(v ?? 0).toFixed(digits);
export function toolWords(kind, data) {
  if (!data || !TOOLS[kind]) return '';
  if (kind === 'flush') return `${plain(data.duration, 0)} s · ${plain(data.flow, 1)} mL/s`;
  if (kind === 'water') return `${plain(data.targetTemperature, 0)} °C · ${plain(data.volume, 0)} mL`;
  return isSteamOn(data) ? `${plain(data.targetTemperature, 0)} °C · ${plain(data.duration, 0)} s` : 'Heater off';
}
export function limitWords(step) {
  const v = number(step.limiter?.value);
  return v > 0 ? `max ${Number(v.toFixed(1))} ${goalKey(step) === 'flow' ? 'bar' : 'mL/s'}` : '';
}
// roastAge says it in Korean; the main screen needs the bare number of days
export const ageWords = (text) => (/^\d+/.test(text) ? `Day ${parseInt(text, 10)}` : text ? 'Roasted today' : '');
