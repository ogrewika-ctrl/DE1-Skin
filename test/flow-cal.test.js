import test from 'node:test';
import assert from 'node:assert/strict';
import { calValue, stepCal, shotCurve, withCal, matchOf } from '../js/flow-cal.js';

const m = (sec, substate, over = {}, scale = { weight: 1, weightFlow: 1.9 }) => ({
  machine: { timestamp: new Date(Date.UTC(2026, 11, 20, 8, 0, sec)).toISOString(), state: { state: 'espresso', substate }, flow: 2, pressure: 9, ...over }, scale,
});
const shot = (measurements, machine) => ({ id: 'a', timestamp: '2026-12-20T08:00:00.000Z', measurements, workflow: { profile: { title: 'Turbo Shot' }, machine } });

test('a calibration value has two decimals and stays between 0.35 and 2, as in GFC', () => {
  assert.equal(calValue('0,934'), 0.93);
  assert.equal(calValue(2), 2);
  for (const bad of ['', null, undefined, 'x', 0.34, 2.01, NaN]) assert.equal(calValue(bad), null, String(bad));
  assert.equal(stepCal(0.29 + 0.7, 1), 1);
  assert.equal(stepCal(2, 1), 2);
  assert.equal(stepCal(0.35, -1), 0.35);
});
test('the curve holds the time with water on the puck, from zero', () => {
  const c = shotCurve(shot([m(0, 'heating'), m(3, 'preinfusion', { flow: 4 }), m(5, 'pouring'), m(9, 'pouringDone')], { flowCalibration: 0.9 }));
  assert.deepEqual(c.series, [{ t: 0, p: 9, f: 4, wf: 1.9 }, { t: 2, p: 9, f: 2, wf: 1.9 }]);
  assert.equal(c.used, 0.9);
  assert.equal(c.title, 'Turbo Shot');
  assert.equal(c.weighed, true);
});
test('a shot without a scale, or without the value of that day, says so', () => {
  const c = shotCurve(shot([m(0, 'pouring', {}, null), m(1, 'pouring', {}, null)]));
  assert.equal(c.weighed, false);
  assert.equal(c.used, null);
  assert.equal(c.series[0].wf, null);
  assert.deepEqual(shotCurve({ id: 'x' }).series, []);
});
test('the flow line moves with the value, the others stay', () => {
  assert.deepEqual(withCal([{ t: 0, p: 9, f: 2, wf: 1.9 }], 0.8, 1), [{ t: 0, p: 9, f: 2.5, wf: 1.9 }]);
});

// ---- how far the two lines agree, as a number ----
// 40 s, four readings a second: 8 s of soaking, then the pour
const pour = ({ p = () => 9, f = () => 2.2, wf = () => 2, until = 40 } = {}) => Array.from({ length: until * 4 }, (_, i) => {
  const t = i / 4;
  return t < 8 ? { t, p: 3, f: 4, wf: 0 } : { t, p: p(t), f: f(t), wf: wf(t) };
});
test('the difference is that of the averages where the pressure is steady', () => {
  const m = matchOf(pour());
  assert.ok(Math.abs(m.diff - 0.1) < 1e-9);
  assert.equal(m.state, 'high');
  assert.ok(Math.abs(m.flow - 2.2) < 1e-9 && Math.abs(m.weight - 2) < 1e-9);
  assert.equal(m.bands.length, 1);
  const [from, to] = m.bands[0];
  assert.ok(from >= 11 && from <= 11.5 && to >= 38 && to <= 38.5, `soaking, first drops and the stop are left out: ${from}–${to}`);
});
test('within 3 percent the lines agree, beyond it the direction is told', () => {
  const at = (flow) => matchOf(pour({ f: () => flow })).state;
  assert.equal(at(2.05), 'match');
  assert.equal(at(1.95), 'match');
  assert.equal(at(2.08), 'high');
  assert.equal(at(1.92), 'low');
  // judged by the whole number that is shown: never "3% too high" next to "up to 3% agrees"
  assert.equal(at(2.066), 'match');
  assert.equal(matchOf(pour({ f: () => 2.066 })).percent, 3);
});
test('a slowly falling lever pressure counts, a sudden change does not', () => {
  assert.equal(matchOf(pour({ p: (t) => 9 - (t - 8) * 0.2 })).bands.length, 1);
  const m = matchOf(pour({ p: (t) => (t < 24 ? 9 : 5), f: (t) => (Math.abs(t - 24) <= 0.5 ? 8 : 2) }));
  assert.equal(m.bands.length, 2);
  assert.equal(m.state, 'match', 'the jump is not part of the average');
});
test('no number is given where it could not be trusted', () => {
  assert.equal(matchOf(pour({ until: 16 })).state, 'short');
  assert.equal(matchOf(pour({ p: (t) => 9 - (t % 2) * 3 })).state, 'short');
  assert.equal(matchOf(pour({ f: (t) => (t < 24 ? 1.4 : 2.6) })).state, 'uneven', 'equal on average, but never alike');
  assert.equal(matchOf(pour({ wf: () => null })).state, 'short');
  assert.equal(matchOf([]).state, 'short');
});
test('the part compared does not depend on the value tried', () => {
  const series = pour();
  assert.deepEqual(matchOf(withCal(series, 1, 0.4)).bands, matchOf(series).bands);
});
