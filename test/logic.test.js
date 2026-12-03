import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../js/logic.js';

const profile = () => ({ title: 'P', steps: [
  { name: 'preinfusion', temperature: 93 }, { name: 'ramp', temperature: 92.5 }, { temperature: 90 }] });

test('round snaps to step without float noise', () => {
  assert.equal(L.round(18.1 + 0.2, 0.1), 18.3);
  assert.equal(L.round(36.24, 0.5), 36);
});

test('profileTemperature is the first step temperature, null when no steps', () => {
  assert.equal(L.profileTemperature(profile()), 93);
  assert.equal(L.profileTemperature({ steps: [] }), null);
  assert.equal(L.profileTemperature(null), null);
});

test('shiftProfile moves every step and leaves the input untouched', () => {
  const p = profile();
  const up = L.shiftProfile(p, 0.5);
  assert.deepEqual(up.steps.map(s => s.temperature), [93.5, 93, 90.5]);
  assert.deepEqual(L.shiftProfile(p, -1).steps.map(s => s.temperature), [92, 91.5, 89]);
  assert.deepEqual(p.steps.map(s => s.temperature), [93, 92.5, 90]);
  assert.equal(up.title, 'P');
});

test('comboKey separates bean and profile', () => {
  assert.equal(L.comboKey('b1', 'Turbo'), 'b1|Turbo');
  assert.equal(L.comboKey(null, 'Turbo'), '-|Turbo');
});

test('makeCombo captures the four values and the grinder', () => {
  const c = L.makeCombo({ tempDelta: 0.5, workflow: { context: { grinderSetting: '12.5', targetDoseWeight: 18, targetYield: 36, grinderId: 'g1' } } });
  assert.deepEqual(c, { tempDelta: 0.5, grinderSetting: '12.5', dose: 18, yield: 36, grinderId: 'g1' });
});

test('stepGrind steps numeric strings and leaves named settings alone', () => {
  assert.equal(L.stepGrind('12.5', 1, 0.5), '13.0');
  assert.equal(L.stepGrind('12.5', -1, 0.5), '12.0');
  assert.equal(L.stepGrind('2.4', 1, 0.1), '2.5');
  assert.equal(L.stepGrind('15', 1, 1), '16');
  assert.equal(L.stepGrind('Fine', 1, 0.5), 'Fine');
  assert.equal(L.stepGrind('', 1, 0.5), '0.5');
  assert.equal(L.stepGrind('0', -1, 0.5), '0.0');
});

test('coffeeNameWithRoast appends the roast in brackets', () => {
  assert.equal(L.coffeeNameWithRoast('Dark Libre', 'Dark'), 'Dark Libre (Dark)');
  assert.equal(L.coffeeNameWithRoast('Dark Libre', ''), 'Dark Libre');
  assert.equal(L.coffeeNameWithRoast('Dark Libre', null), 'Dark Libre');
  assert.deepEqual(L.ROAST_LEVELS, ['Light', 'Medium Light', 'Medium', 'Medium Dark', 'Dark']);
});

test('steam off sends 0 and remembers; on restores, defaults to 148, clamps', () => {
  const s = { targetTemperature: 150, duration: 50, flow: 0.8 };
  const off = L.steamOff(s);
  assert.deepEqual(off.next, { targetTemperature: 0, duration: 50, flow: 0.8 });
  assert.equal(off.remembered, 150);
  assert.deepEqual(L.steamOn(off.next, 150), { targetTemperature: 150, duration: 50, flow: 0.8 });
  assert.equal(L.steamOn(off.next, null).targetTemperature, 148);
  assert.equal(L.steamOn(off.next, 170).targetTemperature, 160);
  assert.equal(L.steamOn(off.next, 100).targetTemperature, 135);
  assert.equal(L.isSteamOn(s), true);
  assert.equal(L.isSteamOn(off.next), false);
  assert.equal(L.isSteamOn(undefined), false);
});

test('machineStatus describes each state and gates start', () => {
  const st = (o) => L.machineStatus({ connected: true, substate: 'idle', shotSeconds: 0, ...o });
  assert.deepEqual(st({ state: 'idle' }), { text: '준비됨', tone: 'ok', canStart: true, canFlush: true, sleeping: false });
  assert.equal(st({ state: 'sleeping' }).text, '절전 중 · 눌러서 깨우기');
  assert.equal(st({ state: 'sleeping' }).sleeping, true);
  assert.equal(st({ state: 'sleeping' }).canStart, false);
  assert.equal(st({ state: 'heating' }).text, '예열 중');
  assert.equal(st({ state: 'heating' }).canStart, false);
  assert.equal(st({ state: 'needsWater' }).text, '물 부족');
  assert.equal(st({ state: 'needsWater' }).tone, 'warn');
  assert.equal(st({ state: 'espresso', substate: 'pouring', shotSeconds: 21.4 }).text, '추출 중 · 21초');
  assert.equal(st({ state: 'espresso', substate: 'preinfusion', shotSeconds: 3 }).text, '프리인퓨전 · 3초');
  assert.equal(st({ state: 'flush' }).text, '플러시 중');
  assert.equal(st({ state: 'error' }).tone, 'warn');
  const off = L.machineStatus({ connected: false, state: 'idle', substate: 'idle', shotSeconds: 0 });
  assert.deepEqual(off, { text: '연결 끊김', tone: 'off', canStart: false, canFlush: false, sleeping: false });
  assert.equal(st({ state: 'somethingNew' }).canStart, false);
});

test('phase tracker times each frame and reports boundaries', () => {
  const t = L.createPhaseTracker(['프리인퓨전', '', 'hold']);
  t.update(0, 0); t.update(0, 4.9); t.update(1, 5); t.update(1, 7.5); t.update(2, 8); t.update(2, 21);
  assert.deepEqual(t.phases(), [
    { name: '프리인퓨전', seconds: 5, status: 'done' },
    { name: '단계 2', seconds: 3, status: 'done' },
    { name: 'hold', seconds: 13, status: 'now' }]);
  assert.deepEqual(t.boundaries(), [5, 8]);
  t.reset();
  assert.deepEqual(t.phases().map(p => p.status), ['todo', 'todo', 'todo']);
  assert.deepEqual(t.boundaries(), []);
});

test('phase tracker tolerates a frame beyond the named steps', () => {
  const t = L.createPhaseTracker(['a']);
  t.update(0, 0); t.update(3, 2);
  assert.equal(t.phases().length, 4);
  assert.equal(t.phases()[3].name, '단계 4');
});

test('axisMax starts at 30 and grows by tens', () => {
  assert.equal(L.axisMax(0), 30);
  assert.equal(L.axisMax(29.9), 30);
  assert.equal(L.axisMax(30), 40);
  assert.equal(L.axisMax(47), 50);
});

const { machineStatus } = await import('../js/logic.js');
test('machineStatus: a waking DE1 (idle + preparingForShot) is warming up, not ready', () => {
  const s = machineStatus({ connected: true, state: 'idle', substate: 'preparingForShot' });
  assert.equal(s.text, '예열 중');
  assert.equal(s.canStart, false);
});

const { applyProfileEdits } = await import('../js/logic.js');
const sample = () => ({
  version: '2', title: 'Base', target_weight: 36,
  steps: [
    { name: 'pre', pump: 'flow', flow: 4, pressure: 1, seconds: 5, temperature: 93, exit: { type: 'pressure', condition: 'over', value: 4 } },
    { name: 'pour', pump: 'pressure', pressure: 9, seconds: 30, temperature: 92, limiter: { value: 3, range: 1 } },
  ],
});

test('applyProfileEdits changes target, time and temperature and keeps everything else', () => {
  const src = sample();
  const out = applyProfileEdits(src, { title: ' Mine ', steps: [{ value: '3,5', seconds: '8', temperature: '94' }, { value: '6', seconds: '25.5', temperature: '90.5' }] });
  assert.equal(out.error, undefined);
  assert.equal(out.profile.title, 'Mine');
  assert.deepEqual(out.profile.steps[0], { ...src.steps[0], flow: 3.5, seconds: 8, temperature: 94 });
  assert.deepEqual(out.profile.steps[1], { ...src.steps[1], pressure: 6, seconds: 25.5, temperature: 90.5 });
  assert.equal(src.steps[1].pressure, 9, 'the source is not modified');
  assert.equal(out.profile.target_weight, 36);
});

test('applyProfileEdits refuses values outside what the machine accepts and names the step', () => {
  const ok = [{ value: '4', seconds: '5', temperature: '93' }, { value: '9', seconds: '30', temperature: '92' }];
  const bad = (i, patch) => applyProfileEdits(sample(), { title: 'X', steps: ok.map((s, n) => (n === i ? { ...s, ...patch } : s)) });
  assert.match(bad(1, { value: '13' }).error, /2단계.*압력/);
  assert.match(bad(0, { value: '11' }).error, /1단계.*유량/);
  assert.match(bad(0, { seconds: '200' }).error, /1단계.*시간/);
  assert.match(bad(1, { temperature: '120' }).error, /2단계.*온도/);
  assert.match(bad(1, { value: 'abc' }).error, /2단계.*압력/);
  assert.match(applyProfileEdits(sample(), { title: '  ', steps: ok }).error, /이름/);
});
