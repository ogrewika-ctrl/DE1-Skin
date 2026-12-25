import test from 'node:test';
import assert from 'node:assert/strict';
import { calValue, stepCal, shotCurve, withCal } from '../js/flow-cal.js';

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
