import test from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../js/profile-edit.js';

const pressureStep = () => ({ name: 'hold', pump: 'pressure', transition: 'fast', exit: null, volume: 0, seconds: 10, weight: 0, temperature: 92, sensor: 'coffee', pressure: 9, limiter: null });
const flowStep = () => ({ name: 'fill', pump: 'flow', transition: 'smooth', exit: { type: 'pressure', condition: 'over', value: 3 }, volume: 100, seconds: 12, weight: 0, temperature: 92, sensor: 'coffee', flow: 4, limiter: { value: 3, range: 0.6 } });
const profile = () => ({ title: 'P', steps: [flowStep(), pressureStep()], target_volume: 0, target_weight: 36, target_volume_count_start: 0, tank_temperature: 0 });

test('nudge steps a value by its own step and stays inside its range', () => {
  const s = pressureStep();
  E.nudge(s, 'goal', 1); assert.equal(s.pressure, 9.1);
  E.nudge(s, 'temperature', -1); assert.equal(s.temperature, 91.5);
  E.nudge(s, 'seconds', 1); assert.equal(s.seconds, 11);
  for (let i = 0; i < 100; i++) E.nudge(s, 'goal', 1);
  assert.equal(s.pressure, 12);
  for (let i = 0; i < 300; i++) E.nudge(s, 'seconds', -1);
  assert.equal(s.seconds, 0);
});

test('write accepts typed text with a dot or comma and refuses nonsense', () => {
  const s = flowStep();
  assert.equal(E.write(s, 'goal', '2,5'), true); assert.equal(s.flow, 2.5);
  assert.equal(E.write(s, 'goal', 'abc'), false); assert.equal(s.flow, 2.5);
  assert.equal(E.write(s, 'goal', '99'), true); assert.equal(s.flow, 20, 'clamped to the maximum');
  assert.equal(E.write(s, 'temperature', '93.26'), true); assert.equal(s.temperature, 93.5, 'rounded to the step');
});

test('the limiter is off at zero and gets a range when switched on', () => {
  const s = pressureStep();
  assert.equal(E.text(s, 'limiter'), '끔');
  E.nudge(s, 'limiter', 1);
  assert.deepEqual(s.limiter, { value: 0.1, range: 0.6 });
  E.write(s, 'limiter', '0');
  assert.equal(s.limiter, null);
  const f = flowStep();
  E.nudge(f, 'limiter', -1);
  assert.deepEqual(f.limiter, { value: 2.9, range: 0.6 }, 'an existing range is kept');
});

test('text formats each value the way the editor shows it', () => {
  const s = flowStep();
  assert.equal(E.text(s, 'goal'), '4.0 mL/s');
  assert.equal(E.text(s, 'limiter'), '3.0 bar');
  assert.equal(E.text(s, 'temperature'), '92.0°C');
  assert.equal(E.text(s, 'seconds'), '12초');
  assert.equal(E.text(s, 'volume'), '100 mL');
  assert.equal(E.text(s, 'weight'), '끔');
  assert.equal(E.text(pressureStep(), 'goal'), '9.0 bar');
});

test('setPump switches between a pressure and a flow goal and drops the old goal and limiter', () => {
  const s = pressureStep();
  E.setPump(s, 'flow');
  assert.equal(s.pump, 'flow'); assert.equal(s.flow, 2); assert.equal('pressure' in s, false); assert.equal(s.limiter, null);
  E.setPump(s, 'flow'); assert.equal(s.flow, 2, 'no change when it is already that kind');
  E.setPump(s, 'pressure');
  assert.equal(s.pressure, 6); assert.equal('flow' in s, false);
});

test('toggle flips the sensor and the transition', () => {
  const s = pressureStep();
  E.toggle(s, 'sensor'); assert.equal(s.sensor, 'water');
  E.toggle(s, 'sensor'); assert.equal(s.sensor, 'coffee');
  E.toggle(s, 'transition'); assert.equal(s.transition, 'smooth');
});

test('the move-on condition: one of four kinds, or none', () => {
  const s = flowStep();
  assert.equal(E.exitKind(s), 'pressure_over');
  E.nudgeExit(s, 'flow_under', 1);
  assert.deepEqual(s.exit, { type: 'flow', condition: 'under', value: 2.1 }, 'choosing another kind starts from its default');
  E.nudgeExit(s, 'flow_under', -1); assert.equal(s.exit.value, 2);
  assert.equal(E.exitText(s, 'flow_under'), '2.0 mL/s');
  assert.equal(E.exitText(s, 'pressure_over'), '-');
  assert.equal(E.writeExit(s, 'pressure_over', '4,5'), true);
  assert.deepEqual(s.exit, { type: 'pressure', condition: 'over', value: 4.5 });
  E.setExitOn(s, false); assert.equal(s.exit, null);
  E.setExitOn(s, true); assert.deepEqual(s.exit, { type: 'pressure', condition: 'over', value: 4 });
});

test('addStep copies the selected step after it; removeStep never removes the last one', () => {
  const p = profile();
  assert.equal(E.addStep(p, 0), 1);
  assert.equal(p.steps.length, 3);
  assert.equal(p.steps[1].name, '새 단계'); assert.equal(p.steps[1].flow, 4);
  p.steps[1].flow = 1; assert.equal(p.steps[0].flow, 4, 'the copy is independent');
  assert.equal(E.removeStep(p, 2), 1); assert.equal(p.steps.length, 2);
  E.removeStep(p, 0);
  assert.equal(E.removeStep(p, 0), 0); assert.equal(p.steps.length, 1);
});

test('preview draws each step for its time: flat for fast, a ramp for smooth after the same kind', () => {
  const p = profile();
  p.steps.push({ ...pressureStep(), transition: 'smooth', pressure: 6, seconds: 20 });
  const v = E.preview(p);
  assert.equal(v.total, 42);
  assert.deepEqual(v.flow, [{ t0: 0, t1: 12, v0: 4, v1: 4 }], 'smooth with nothing before it starts at its own goal');
  assert.deepEqual(v.pressure, [{ t0: 12, t1: 22, v0: 9, v1: 9 }, { t0: 22, t1: 42, v0: 9, v1: 6 }]);
  assert.deepEqual(v.temperature[0], { i: 0, t0: 0, t1: 12, v0: 92, v1: 92 });
  assert.equal(v.boundaries.length, 2);
});

test('limits of the whole profile: stop volume, stop weight, tank temperature, counting start', () => {
  const p = profile();
  E.nudgeLimit(p, 'target_weight', 1); assert.equal(p.target_weight, 36.5);
  assert.equal(E.writeLimit(p, 'target_volume', '120'), true); assert.equal(p.target_volume, 120);
  assert.equal(E.limitText(p, 'target_volume'), '120 mL');
  assert.equal(E.limitText(p, 'tank_temperature'), '끔');
  for (let i = 0; i < 9; i++) E.nudgeLimit(p, 'target_volume_count_start', 1);
  assert.equal(p.target_volume_count_start, 2, 'not past the number of steps');
});

test('problem reports a missing title or missing steps', () => {
  assert.match(E.problem({ title: ' ', steps: [pressureStep()] }), /이름/);
  assert.match(E.problem({ title: 'A', steps: [] }), /단계/);
  assert.equal(E.problem(profile()), null);
});

test('limits match the classic app: volume 1023, exit pressure 11, exit flow 6, stop targets 2000', () => {
  const s = flowStep();
  E.write(s, 'volume', '5000'); assert.equal(s.volume, 1023);
  E.writeExit(s, 'pressure_over', '50'); assert.equal(s.exit.value, 11);
  E.writeExit(s, 'flow_over', '50'); assert.equal(s.exit.value, 6);
  const p = profile();
  E.writeLimit(p, 'target_volume', '5000'); assert.equal(p.target_volume, 2000);
  E.writeLimit(p, 'target_weight', '5000'); assert.equal(p.target_weight, 2000);
});

test('copyTitle finds a free name and does not pile up suffixes', () => {
  const list = (...titles) => titles.map((title) => ({ title }));
  assert.equal(E.copyTitle(list('Lever'), 'Lever'), 'Lever (수정)');
  assert.equal(E.copyTitle(list('Lever', 'Lever (수정)'), 'Lever'), 'Lever (수정 2)');
  assert.equal(E.copyTitle(list('Lever', 'Lever (수정)'), 'Lever (수정)'), 'Lever (수정 2)');
  assert.equal(E.copyTitle(list('Lever', 'Lever (수정)', 'Lever (수정 2)'), 'Lever (수정 2)'), 'Lever (수정 3)');
});
