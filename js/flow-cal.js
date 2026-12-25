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
