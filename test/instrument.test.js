import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as I from '../js/instrument.js';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const spec = JSON.parse(read('./fixtures/trace-instrument-spec.json'));
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} is not ${b}`);
const step = (pump, value, seconds, more = {}) => ({ name: '', pump, [pump]: value, seconds, transition: 'fast', temperature: 93, ...more });
const TURBO = [step('flow', 4, 5), step('pressure', 9, 3), step('pressure', 6, 20)];

test('needles, temperature and yield stand where the handoff says', () => {
  for (const { inputs: v, expected: e } of spec.fixtures) {
    near(I.dialAngle(v.bar, I.PRESSURE_MAX), e.pressure_deg, 'pressure');
    near(I.dialAngle(v.ml_s, 6), e.flow_deg, 'flow');
    near(I.timeAngle(v.seconds), e.time_deg, 'time');
    near(I.tempGauge(v.temp_c, v.set_c).at, e.temp_fraction, 'temperature');
    if (e.yield_fraction === null) assert.equal(I.yieldShare(v.grams, v.target_g), null);
    else near(I.yieldShare(v.grams, v.target_g), e.yield_fraction, 'yield');
  }
});

test('a reading outside its scale stops at the end and says on which side', () => {
  assert.equal(I.dialAngle(14, 12), 135);
  assert.equal(I.dialAngle(-1, 12), -135);
  assert.deepEqual(I.tempGauge(60, 93), { at: 0, over: 'low' });
  assert.deepEqual(I.tempGauge(96, 93), { at: 1, over: 'high' });
  assert.deepEqual(I.tempGauge(95, 93), { at: 1, over: null });
  assert.deepEqual(I.tempGauge(undefined, 93), { at: null, over: null });
  assert.deepEqual(I.tempGauge(93, null), { at: null, over: null });
});

test('the yield scale is full only at the goal', () => {
  assert.deepEqual(I.yieldTicks(null), { lit: 0, tip: -1 });
  assert.deepEqual(I.yieldTicks(0), { lit: 0, tip: -1 });
  assert.deepEqual(I.yieldTicks(19.6 / 36), { lit: 19, tip: 19 });
  assert.deepEqual(I.yieldTicks(35.9 / 36), { lit: 35, tip: 35 });
  assert.deepEqual(I.yieldTicks(1), { lit: 36, tip: -1 });
  assert.equal(I.yieldShare(null, 36), null, 'no scale is not an empty cup');
  assert.equal(I.yieldShare(-0.4, 36), 0);
});

test('the flow scale grows with the profile', () => {
  assert.equal(I.flowMax(TURBO), 6);
  assert.equal(I.flowMax([step('flow', 7.5, 6), ...TURBO]), 8);
  assert.equal(I.flowMax([step('pressure', 9, 6, { limiter: { value: 9 } })]), 10);
  assert.equal(I.flowMax([step('flow', 4, 6, { limiter: { value: 9 } })]), 6, 'the limit of a flow step is a pressure');
  assert.equal(I.flowMax([]), 6);
});

test('the set temperature follows the step being poured', () => {
  const steps = [step('flow', 4, 5, { temperature: 96 }), step('pressure', 9, 5, { temperature: 90 }), step('pressure', 6, 5, { temperature: undefined })];
  assert.deepEqual([0, 1, 2, 9].map((i) => I.setTemperature(steps, i)), [96, 90, 90, 90]);
  assert.equal(I.setTemperature([], 0), null);
  assert.equal(I.setTemperature(undefined, 0), null);
});

test('the symbol of Turbo Shot is the drawn one, and belongs to its content and not to its name', () => {
  assert.deepEqual(I.symbolBars({ title: 'Turbo Shot', steps: TURBO }), spec.turbo_symbol.heights_pct);
  assert.deepEqual(I.symbolBars({ title: 'x', steps: TURBO.map((s) => ({ ...s, temperature: 90 })) }), spec.turbo_symbol.heights_pct);
  const edited = I.symbolBars({ title: 'Turbo Shot', steps: [TURBO[0], step('pressure', 8, 3), TURBO[2]] });
  assert.notDeepEqual(edited, spec.turbo_symbol.heights_pct);
});

test('another profile gets a symbol only from one kind of goal', () => {
  // a ramp up, a hold, a ramp down
  const lever = I.symbolBars({ steps: [step('pressure', 2, 6), step('pressure', 9, 4, { transition: 'smooth' }), step('pressure', 9, 6), step('pressure', 4, 20, { transition: 'smooth' })] });
  assert.equal(lever.length, 22);
  assert.equal(Math.max(...lever), 100);
  assert.equal(lever[0], 22);
  assert.ok(lever.at(-1) < 55 && lever.at(-1) > 40, 'it does not fall to the floor');
  assert.ok(lever[10] > lever[14] && lever[14] > lever[18]);
  // the flow at the start of a pressure profile is a bare foot, never a height
  const mixed = I.symbolBars({ steps: [step('flow', 8, 6), step('pressure', 9, 40)] });
  assert.deepEqual([mixed[0], mixed[1], mixed[21]], [3, 3, 100]);
  // half and half: nothing speaks for the whole
  assert.equal(I.symbolBars({ steps: [step('flow', 4, 20), step('pressure', 9, 20)] }), null);
  // a peak too short for a bar of its own is kept
  const spike = I.symbolBars({ steps: [step('pressure', 3, 30), step('pressure', 9, 0.4), step('pressure', 3, 30)] });
  assert.equal(spike.filter((v) => v === 100).length, 1);
  assert.equal(I.symbolBars({ steps: [] }), null);
  assert.equal(I.symbolBars(null), null);
  assert.equal(I.symbolBars({ steps: [step('pressure', 0, 10)] }), null);
});

test('every machine state the skin knows has its English word', () => {
  const block = read('../js/logic.js').match(/const STATE_TEXT = \{([\s\S]*?)\n\};/)[1];
  const states = [...block.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  assert.ok(states.length > 15);
  for (const state of states) assert.match(I.stateWords({ connected: true, state }), /^[A-Z][A-Za-z -]+$/, state);
  assert.equal(I.stateWords({ connected: false, state: 'idle' }), 'Disconnected');
  assert.equal(I.stateWords({ connected: true, state: 'idle', substate: 'preparingForShot' }), 'Heating', 'not Ready while it warms up');
  assert.equal(I.stateWords({ connected: true, state: 'error' }), 'Machine error');
  assert.equal(I.stateWords({ connected: true, state: 'espresso', substate: 'pouring', stopping: true }), 'Stopping');
});

test('the words beside the tools keep units and precision', () => {
  assert.equal(I.toolWords('flush', { duration: 10, flow: 6 }), '10 s · 6.0 mL/s');
  assert.equal(I.toolWords('water', { targetTemperature: 75, volume: 50 }), '75 °C · 50 mL');
  assert.equal(I.toolWords('steam', { targetTemperature: 150, duration: 50 }), '150 °C · 50 s');
  assert.equal(I.toolWords('steam', { targetTemperature: 0, duration: 50 }), 'Heater off');
  assert.equal(I.ageWords('9일째'), 'Day 9');
  assert.equal(I.ageWords('오늘 로스팅'), 'Roasted today');
  assert.equal(I.ageWords(''), '');
});
