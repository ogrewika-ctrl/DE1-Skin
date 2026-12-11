// Editing rules for a profile and its steps. Pure: no DOM, no network.
// Ranges follow the classic DE1 app's advanced editor (de1_skin_settings.tcl), rewritten here; no code is copied.
// Functions change the step or profile they are given; the editor works on its own copy.
import { round } from './logic.js';

const PRESSURE = { min: 0, max: 12, step: 0.1, digits: 1, unit: ' bar' };
const FLOW = { min: 0, max: 20, step: 0.1, digits: 1, unit: ' mL/s' };
const STEP_FIELDS = {
  temperature: { min: 0, max: 105, step: 0.5, digits: 1, unit: '°C' },
  seconds: { min: 0, max: 127, step: 1, digits: 0, unit: '초' },
  volume: { min: 0, max: 1023, step: 1, digits: 0, unit: ' mL', off: true },
  weight: { min: 0, max: 1000, step: 0.5, digits: 1, unit: ' g', off: true },
};
const LIMIT_FIELDS = {
  target_weight: { min: 0, max: 2000, step: 0.5, digits: 1, unit: ' g', off: true },
  target_volume: { min: 0, max: 2000, step: 1, digits: 0, unit: ' mL', off: true },
  tank_temperature: { min: 0, max: 45, step: 1, digits: 0, unit: '°C', off: true },
};
const LIMITER_RANGE = 0.6;
const DEFAULT_GOAL = { pressure: 6, flow: 2 };
const DEFAULT_EXIT = { pressure: 4, flow: 2 };
const OFF = '끔';

const isFlow = (step) => step.pump === 'flow';
const goalKey = (step) => (isFlow(step) ? 'flow' : 'pressure');
const number = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const clamp = (v, spec) => Math.min(spec.max, Math.max(spec.min, round(v, spec.step)));
const typed = (raw) => {
  const t = String(raw ?? '').trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
};
const show = (v, spec) => (spec.off && !(v > 0) ? OFF : `${number(v).toFixed(spec.digits)}${spec.unit}`);

// field: temperature | goal | limiter | seconds | volume | weight
function spec(step, field) {
  if (field === 'goal') return isFlow(step) ? FLOW : PRESSURE;
  if (field === 'limiter') return { ...(isFlow(step) ? PRESSURE : FLOW), off: true }; // a flow step is limited by pressure, and the reverse
  return STEP_FIELDS[field];
}
function read(step, field) {
  if (field === 'goal') return number(step[goalKey(step)]);
  if (field === 'limiter') return number(step.limiter?.value);
  return number(step[field]);
}
function store(step, field, value) {
  const v = clamp(value, spec(step, field));
  if (field === 'goal') step[goalKey(step)] = v;
  else if (field === 'limiter') step.limiter = v > 0 ? { value: v, range: step.limiter?.range > 0 ? step.limiter.range : LIMITER_RANGE } : null;
  else step[field] = v;
}

export const text = (step, field) => show(read(step, field), spec(step, field));
export const raw = (step, field) => String(read(step, field));
export function nudge(step, field, dir) { store(step, field, read(step, field) + dir * spec(step, field).step); }
export function write(step, field, value) {
  const n = typed(value);
  if (n === null) return false;
  store(step, field, n);
  return true;
}

export function setPump(step, pump) {
  const next = pump === 'flow' ? 'flow' : 'pressure';
  if (goalKey(step) === next && step.pump === next) return;
  delete step[goalKey(step)];
  step.pump = next;
  step[next] = DEFAULT_GOAL[next];
  step.limiter = null; // the old limit was in the other unit
}

export function toggle(step, field) {
  if (field === 'sensor') step.sensor = step.sensor === 'water' ? 'coffee' : 'water';
  if (field === 'transition') step.transition = step.transition === 'smooth' ? 'fast' : 'smooth';
}

// ---- "move on if": kind is pressure_over | pressure_under | flow_over | flow_under ----
export const EXIT_KINDS = ['pressure_over', 'pressure_under', 'flow_over', 'flow_under'];
const exitSpec = (kind) => (kind.startsWith('flow') ? { ...FLOW, max: 6 } : { ...PRESSURE, max: 11 });
export const exitKind = (step) => (step.exit ? `${step.exit.type}_${step.exit.condition}` : null);
function exitValue(step, kind) {
  const type = kind.split('_')[0];
  return exitKind(step) === kind ? number(step.exit.value) : DEFAULT_EXIT[type];
}
function storeExit(step, kind, value) {
  const [type, condition] = kind.split('_');
  step.exit = { type, condition, value: clamp(value, exitSpec(kind)) };
}
export const exitText = (step, kind) => (exitKind(step) === kind ? show(step.exit.value, exitSpec(kind)) : '-');
export const exitRaw = (step, kind) => (exitKind(step) === kind ? String(number(step.exit.value)) : '');
export function nudgeExit(step, kind, dir) { storeExit(step, kind, exitValue(step, kind) + dir * exitSpec(kind).step); }
export function writeExit(step, kind, value) {
  const n = typed(value);
  if (n === null) return false;
  storeExit(step, kind, n);
  return true;
}
export function setExitOn(step, on) {
  if (!on) step.exit = null;
  else if (!step.exit) storeExit(step, 'pressure_over', DEFAULT_EXIT.pressure);
}

// ---- steps ----
export function addStep(profile, index) {
  const copy = JSON.parse(JSON.stringify(profile.steps[index] ?? { pump: 'pressure', transition: 'fast', exit: null, volume: 0, seconds: 10, weight: 0, temperature: 92, sensor: 'coffee', pressure: DEFAULT_GOAL.pressure, limiter: null }));
  copy.name = '새 단계';
  profile.steps.splice(index + 1, 0, copy);
  return Math.min(index + 1, profile.steps.length - 1);
}
export function removeStep(profile, index) {
  if (profile.steps.length <= 1) return 0;
  profile.steps.splice(index, 1);
  const start = number(profile.target_volume_count_start);
  if (start > profile.steps.length) profile.target_volume_count_start = profile.steps.length;
  return Math.min(index, profile.steps.length - 1);
}

// ---- limits of the whole profile ----
function limitSpec(profile, field) {
  if (field === 'target_volume_count_start') return { min: 0, max: profile.steps.length, step: 1, digits: 0, unit: '' };
  return LIMIT_FIELDS[field];
}
export function limitText(profile, field) {
  const v = number(profile[field]);
  if (field === 'target_volume_count_start') return v > 0 ? `${v}단계 뒤부터` : '처음부터';
  return show(v, limitSpec(profile, field));
}
export const limitRaw = (profile, field) => String(number(profile[field]));
export function nudgeLimit(profile, field, dir) {
  const s = limitSpec(profile, field);
  profile[field] = clamp(number(profile[field]) + dir * s.step, s);
}
export function writeLimit(profile, field, value) {
  const n = typed(value);
  if (n === null) return false;
  profile[field] = clamp(n, limitSpec(profile, field));
  return true;
}

// ---- preview: the goals drawn over time, like the classic editor's graph ----
export function preview(profile) {
  const out = { total: 0, pressure: [], flow: [], temperature: [], boundaries: [] };
  let t = 0;
  let before = null; // the previous step that took time
  for (const [i, step] of (profile.steps ?? []).entries()) {
    const seconds = number(step.seconds);
    if (!(seconds > 0)) continue;
    const key = goalKey(step);
    const goal = number(step[key]);
    const ramp = step.transition === 'smooth' && before && goalKey(before) === key;
    if (t > 0) out.boundaries.push(t);
    out[key].push({ t0: t, t1: t + seconds, v0: ramp ? number(before[key]) : goal, v1: goal });
    out.temperature.push({ i, t0: t, t1: t + seconds, v0: number(step.temperature), v1: number(step.temperature) });
    t += seconds;
    before = step;
  }
  out.total = t;
  return out;
}

// The name an edit starts under. A built-in profile cannot be overwritten, so its edit gets a new name.
export function startTitle(store, title = '') {
  const current = store.state.profiles.find((p) => p.id === store.state.profileId);
  if (current && !current.isDefault) return title;
  const taken = new Set(store.state.profiles.map((p) => p.title));
  let next = `${title} (수정)`;
  for (let n = 2; taken.has(next); n++) next = `${title} (수정 ${n})`;
  return next;
}

export function problem(profile) {
  if (!String(profile?.title ?? '').trim()) return '프로파일 이름을 입력해 주세요.';
  if (!(profile.steps?.length > 0)) return '단계가 하나 이상 있어야 합니다.';
  return null;
}
