// The classic Insight PRESSURE / FLOW editor, as pure rules: no DOM, no network.
// Decaid keeps only a profile's steps, so the knob values are read back from the steps,
// and written again with the classic DE1 app's rules (profile.tcl, pressure_to_advanced_list and
// flow_to_advanced_list), rewritten here; no code is copied.
// A profile counts as simple only when writing its values back gives the same steps.
import { round } from './logic.js';

const PRESSURE = { min: 0, max: 12, step: 0.1, digits: 1, unit: ' bar' };
const FLOW = { min: 0, max: 8, step: 0.1, digits: 1, unit: ' mL/s' };
const SECONDS = { min: 0, max: 60, step: 1, digits: 0, unit: '초' };
const TEMPERATURE = { min: 0, max: 105, step: 0.5, digits: 1, unit: '°C' };
const WEIGHT = { min: 0, max: 100, step: 0.1, digits: 1, unit: ' g', typedMax: 2000 };
const TYPED_MAX = { ' bar': 12, ' mL/s': 20, '초': 127 }; // what the keypad may set beyond a slider's end
const RISE_SECONDS = 3;
const BOOST_SECONDS = 2;
const DEFAULT_RANGE = { pressure: 1, flow: 0.9 }; // range of a flow limit on a pressure profile, and the reverse
const FRESH = { pressure: { hold: 9, decline: 6 }, flow: { hold: 2, decline: 1 } };
const PRE_DEFAULT = { seconds: 0, flow: 8, pressure: 4 };
const LEGACY = { pressure: 'settings_2a', flow: 'settings_2b' };
const OFF = '끔';

const num = (v) => {
  const x = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(x) ? x : 0;
};
const goalOf = (step) => num(step[step.pump === 'flow' ? 'flow' : 'pressure']);
const limitOf = (step) => (step.limiter && num(step.limiter.value) > 0 ? num(step.limiter.value) : 0);

// ---- values and their ranges ----
export function spec(simple, key) {
  const goal = simple.kind === 'flow' ? FLOW : PRESSURE;
  const other = simple.kind === 'flow' ? PRESSURE : FLOW;
  switch (key) {
    case 'temperature': return TEMPERATURE;
    case 'weight': return { ...WEIGHT, vertical: false };
    case 'pre.flow': return { ...FLOW, vertical: simple.kind === 'flow' };
    case 'pre.pressure': return { ...PRESSURE, vertical: simple.kind === 'pressure' };
    case 'hold.goal':
    case 'decline.goal': return { ...goal, vertical: true };
    case 'hold.limit': return { ...other, off: true, vertical: false };
    default: return { ...SECONDS, vertical: false }; // pre.seconds, hold.seconds, decline.seconds
  }
}
export const KEYS = ['temperature', 'pre.seconds', 'pre.flow', 'pre.pressure', 'hold.seconds', 'hold.goal', 'hold.limit', 'decline.seconds', 'decline.goal', 'weight'];

export function get(simple, key) {
  const [a, b] = key.split('.');
  return b ? simple[a][b] : simple[a];
}
export function set(simple, key, value) {
  const s = spec(simple, key);
  const top = s.typedMax ?? TYPED_MAX[s.unit] ?? s.max;
  const v = Math.min(top, Math.max(s.min, round(num(value), s.step)));
  const [a, b] = key.split('.');
  if (b) simple[a][b] = v; else simple[a] = v;
}
export function text(simple, key) {
  const s = spec(simple, key);
  const v = get(simple, key);
  return s.off && !(v > 0) ? OFF : `${v.toFixed(s.digits)}${s.unit}`;
}
export function fraction(simple, key) {
  const s = spec(simple, key);
  return Math.min(1, Math.max(0, (get(simple, key) - s.min) / (s.max - s.min)));
}
export function fromFraction(simple, key, f) {
  const s = spec(simple, key);
  const v = s.min + Math.min(1, Math.max(0, f)) * (s.max - s.min);
  return round(v, s.step);
}

export function switchKind(simple, kind) {
  if (simple.kind === kind) return;
  simple.kind = kind;
  simple.hold.goal = FRESH[kind].hold;
  simple.hold.limit = 0;
  simple.hold.range = DEFAULT_RANGE[kind];
  simple.decline.goal = FRESH[kind].decline;
  delete simple.freeRise;
}

// ---- writing steps ----
function makeStep(name, simple, pump, goal, seconds, transition, extra = {}) {
  return {
    name, temperature: simple.temperature, sensor: 'coffee', pump, transition,
    [pump]: goal, seconds, volume: 0, weight: 0, exit: null, limiter: null, ...extra,
  };
}

export function buildSteps(simple) {
  const steps = [];
  let countStart = 0;
  const pre = simple.pre;
  const preStep = (name, seconds) => makeStep(name, simple, 'flow', pre.flow, seconds, 'fast', {
    pressure: 1, exit: { type: 'pressure', condition: 'over', value: pre.pressure },
  });
  if (pre.seconds > 0) {
    const boost = simple.boost ? Math.min(BOOST_SECONDS, pre.seconds) : 0;
    if (boost > 0) { steps.push(preStep(simple.kind === 'flow' ? 'preinfusion boost' : 'preinfusion temp boost', boost)); countStart++; }
    if (pre.seconds - boost > 0) { steps.push(preStep('preinfusion', pre.seconds - boost)); countStart++; }
  }
  const limiter = simple.hold.limit > 0 ? { value: simple.hold.limit, range: simple.hold.range } : null;
  const hold = simple.hold.seconds;
  const decline = simple.decline.seconds;
  if (simple.kind === 'pressure') {
    const pressure = (name, goal, seconds, transition) => makeStep(name, simple, 'pressure', goal, seconds, transition, { limiter });
    // profiles made with the older rule rise without the flow limit ("forced rise without limit")
    const rise = () => makeStep(simple.freeRise ? 'forced rise without limit' : 'forced rise', simple, 'pressure', simple.hold.goal, RISE_SECONDS, 'fast', { limiter: simple.freeRise ? null : limiter });
    if (hold > 0) {
      if (hold > RISE_SECONDS) { steps.push(rise()); countStart++; }
      steps.push(pressure('rise and hold', simple.hold.goal, hold > RISE_SECONDS ? hold - RISE_SECONDS : hold, 'fast'));
    }
    if (decline > 0) {
      const rising = hold < RISE_SECONDS && decline > RISE_SECONDS;
      if (rising) { steps.push(rise()); countStart++; }
      steps.push(pressure('decline', simple.decline.goal, rising ? decline - RISE_SECONDS : decline, 'smooth'));
    }
  } else if (hold > 0) {
    steps.push(makeStep('hold', simple, 'flow', simple.hold.goal, hold, 'fast', { limiter }));
    steps.push(makeStep('decline', simple, 'flow', simple.decline.goal, decline, 'smooth', { limiter }));
  }
  if (!steps.length) steps.push(makeStep('empty', { ...simple, temperature: 90 }, 'flow', 0, 0, 'smooth'));
  return { steps, countStart };
}

export function applySimple(profile, simple) {
  const out = JSON.parse(JSON.stringify(profile));
  const { steps, countStart } = buildSteps(simple);
  out.steps = steps;
  out.target_volume_count_start = countStart;
  out.target_weight = simple.weight;
  out.legacy_profile_type = LEGACY[simple.kind];
  return out;
}

// ---- reading steps ----
const isPre = (step) => step.pump === 'flow' && step.transition === 'fast' && step.exit?.type === 'pressure' && step.exit?.condition === 'over';
const isRise = (step) => /^forced rise/.test(String(step.name ?? ''));
const isEmpty = (step) => step.pump === 'flow' && num(step.seconds) === 0 && num(step.flow) === 0 && step.transition === 'smooth';
const sameShape = (a, b) => a.pump === b.pump && a.transition === b.transition && Math.abs(goalOf(a) - goalOf(b)) < 1e-6
  && Math.abs(num(a.seconds) - num(b.seconds)) < 1e-6 && Math.abs(limitOf(a) - limitOf(b)) < 1e-6
  && Math.abs(num(a.weight) - num(b.weight)) < 1e-6 && Math.abs(num(a.volume) - num(b.volume)) < 1e-6
  && (a.sensor ?? 'coffee') === (b.sensor ?? 'coffee')
  && (!limitOf(a) || Math.abs(num(a.limiter.range) - num(b.limiter.range)) < 1e-6)
  && Boolean(a.exit) === Boolean(b.exit) && (!a.exit || (a.exit.type === b.exit.type && a.exit.condition === b.exit.condition && Math.abs(num(a.exit.value) - num(b.exit.value)) < 1e-6));

function guess(profile) {
  const steps = profile?.steps;
  if (!Array.isArray(steps) || !steps.length) return null;
  const temperature = num(steps[0].temperature);
  if (steps.some((s) => num(s.temperature) !== temperature) && !(steps.length === 1 && isEmpty(steps[0]))) return null;

  const pres = [];
  while (pres.length < 2 && pres.length < steps.length && isPre(steps[pres.length])) pres.push(steps[pres.length]);
  const pre = pres.length
    ? { seconds: pres.reduce((t, s) => t + num(s.seconds), 0), flow: num(pres[0].flow), pressure: num(pres[0].exit.value) }
    : { ...PRE_DEFAULT };
  let rest = steps.slice(pres.length);
  if (rest.length === 1 && isEmpty(rest[0])) rest = [];

  const kind = rest.length ? (rest[0].pump === 'flow' ? 'flow' : 'pressure') : (profile.legacy_profile_type === LEGACY.flow ? 'flow' : 'pressure');
  if (rest.some((s) => (s.pump === 'flow' ? 'flow' : 'pressure') !== kind)) return null;
  const limited = rest.find((s) => limitOf(s) > 0);
  const simple = {
    kind, temperature: rest.length || pres.length ? temperature : 92, boost: pres.length === 2,
    pre,
    hold: { seconds: 0, goal: FRESH[kind].hold, limit: limited ? limitOf(limited) : 0, range: limited && num(limited.limiter.range) > 0 ? num(limited.limiter.range) : DEFAULT_RANGE[kind] },
    decline: { seconds: 0, goal: FRESH[kind].decline },
    weight: num(profile.target_weight),
  };

  const fasts = [];
  let k = 0;
  while (k < rest.length && rest[k].transition !== 'smooth') fasts.push(rest[k++]);
  const down = k < rest.length ? rest[k++] : null;
  if (k !== rest.length) return null;
  if (down) simple.decline = { seconds: num(down.seconds), goal: goalOf(down) };
  if (kind === 'pressure' && limited && fasts.some((s) => isRise(s) && !limitOf(s))) simple.freeRise = true;

  if (kind === 'flow') {
    if (fasts.length !== (down ? 1 : 0)) return null;
    if (fasts[0]) simple.hold = { ...simple.hold, seconds: num(fasts[0].seconds), goal: goalOf(fasts[0]) };
  } else if (fasts.length === 2 && down && isRise(fasts[1])) {
    // a short hold, then the rise that goes in front of the decline
    simple.hold = { ...simple.hold, seconds: num(fasts[0].seconds), goal: goalOf(fasts[0]) };
    simple.decline.seconds += num(fasts[1].seconds);
  } else if (fasts.length === 2) {
    simple.hold = { ...simple.hold, seconds: RISE_SECONDS + num(fasts[1].seconds), goal: goalOf(fasts[1]) };
  } else if (fasts.length === 1) {
    const rise = isRise(fasts[0]) && down;
    if (rise) simple.decline.seconds += num(fasts[0].seconds);
    else simple.hold.seconds = num(fasts[0].seconds);
    simple.hold.goal = goalOf(fasts[0]);
  } else if (fasts.length > 2) return null;
  return simple;
}

export function readSimple(profile) {
  const simple = guess(profile);
  if (!simple) return null;
  const built = buildSteps(simple).steps;
  const steps = profile.steps.length === 1 && isEmpty(profile.steps[0]) ? built : profile.steps;
  if (built.length !== steps.length || !built.every((s, i) => sameShape(s, steps[i]))) return null;
  return simple;
}
