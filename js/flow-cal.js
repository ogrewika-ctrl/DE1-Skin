// Flow calibration by past shots: the machine estimates its flow, and one factor scales that estimate.
// The value is right when the flow line lies on the weight line where the pressure is flat. Pure functions, no DOM.
export const CAL_MIN = 0.35;
export const CAL_MAX = 2;
const STEP = 0.01;

export function calValue(input) {
  if (input === null || input === undefined || input === '') return null;
  const n = Math.round(Number(String(input).replace(',', '.')) * 100) / 100;
  return Number.isFinite(n) && n >= CAL_MIN && n <= CAL_MAX ? n : null;
}
export const stepCal = (value, dir) => Math.min(CAL_MAX, Math.max(CAL_MIN, Math.round((value + dir * STEP) * 100) / 100));
export const calText = (value) => `×${value.toFixed(2)}`;

// A stored shot as lines over time, only while water was on the puck. `used` is the factor of that day, null when it was not recorded.
export function shotCurve(shot) {
  const series = [];
  let start = null;
  for (const { machine, scale } of shot?.measurements ?? []) {
    if (!['preinfusion', 'pouring'].includes(machine?.state?.substate)) continue;
    const at = Date.parse(machine.timestamp);
    if (!Number.isFinite(at)) continue;
    start ??= at;
    series.push({ t: (at - start) / 1000, p: machine.pressure, f: machine.flow, wf: typeof scale?.weightFlow === 'number' ? scale.weightFlow : null });
  }
  const used = shot?.workflow?.machine?.flowCalibration;
  return {
    id: shot?.id, title: shot?.workflow?.profile?.title ?? '', at: shot?.timestamp ?? null,
    series, weighed: series.some((d) => d.wf > 0.2), used: used > 0 ? used : null,
  };
}

// The same shot as it would have been drawn with another factor.
export const withCal = (series, used, value) => series.map((d) => ({ ...d, f: d.f * value / used }));

// How far the two lines agree, as a number: the average flow against the average weight flow, where they can be compared.
// That is after the first drops, before the stop, and while the pressure is steady (a lever's slow decline is):
// elsewhere water fills the puck or leaves it, and the two differ however right the calibration is.
// Tried on recorded shots: within one shot the ratio itself wanders by a few percent, so closer than MATCH means nothing.
const MATCH = 3;           // percent
const UNEVEN = 0.1;        // average distance of the lines once their averages are made equal
const STEADY_BAR_S = 0.4;
const MIN_SECONDS = 5;
export function matchOf(series) {
  const firstDrops = series.find((d) => d.wf > 0.5)?.t;
  const end = series.at(-1)?.t;
  // highest to lowest within a second either way, so that a pressure going up and down is not taken for a steady one
  const steady = (at) => {
    const near = series.filter((d) => Math.abs(d.t - at) <= 1);
    const p = near.map((d) => d.p);
    return Math.max(...p) - Math.min(...p) <= STEADY_BAR_S * (near.at(-1).t - near[0].t) + 1e-9;
  };
  const used = firstDrops === undefined ? [] : series.filter((d) => d.t >= firstDrops + 3 && d.t <= end - 1.5 && d.wf > 0.3 && d.f > 0 && steady(d.t));
  const bands = [];
  for (const { t } of used) {
    const last = bands.at(-1);
    if (last && t - last[1] <= 1) last[1] = t; else bands.push([t, t]);
  }
  if (bands.reduce((sum, [a, b]) => sum + b - a, 0) < MIN_SECONDS) return { state: 'short', bands: [] };
  const mean = (of) => used.reduce((sum, d) => sum + of(d), 0) / used.length;
  const flow = mean((d) => d.f);
  const weight = mean((d) => d.wf);
  const diff = flow / weight - 1;
  const percent = Math.round(Math.abs(diff) * 100);
  const apart = mean((d) => Math.abs(d.f * weight / flow - d.wf)) / weight;
  const state = apart > UNEVEN ? 'uneven' : percent <= MATCH ? 'match' : diff > 0 ? 'high' : 'low';
  return { state, bands, flow, weight, diff, percent };
}
