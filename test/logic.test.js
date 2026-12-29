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
  assert.equal(L.stepGrind('1.8', 1, 0.5), '2.3', 'adds the step exactly, from wherever the value is');
  assert.equal(L.stepGrind('1.85', -1, 0.5), '1.35');
  assert.equal(L.stepGrind('0.3', -1, 0.5), '0.0');
});

test('coffeeNameWithRoast appends the roast in brackets', () => {
  assert.equal(L.coffeeNameWithRoast('Dark Libre', 'Dark'), 'Dark Libre (Dark)');
  assert.equal(L.coffeeNameWithRoast('Dark Libre', ''), 'Dark Libre');
  assert.equal(L.coffeeNameWithRoast('Dark Libre', null), 'Dark Libre');
  assert.deepEqual(L.ROAST_LEVELS, ['Light', 'Medium Light', 'Medium', 'Medium Dark', 'Dark']);
  // DYE2 stores the level in lower case with a hyphen; older entries of this skin used the label itself
  assert.equal(L.roastValue('Medium Dark'), 'medium-dark');
  assert.equal(L.roastValue(''), null);
  assert.equal(L.roastLabel('medium-dark'), 'Medium Dark');
  assert.equal(L.roastLabel('Medium Dark'), 'Medium Dark');
  assert.equal(L.roastLabel('light'), 'Light');
  assert.equal(L.roastLabel(null), null);
  assert.equal(L.roastLabel('City+'), 'City+', 'an unknown level is shown as it is');
});

test('steam off sends 0 and remembers; on restores, defaults to 148, clamps', () => {
  const s = { targetTemperature: 150, duration: 50, flow: 0.8 };
  const off = L.steamOff(s);
  assert.deepEqual(off.next, { targetTemperature: 0, duration: 50, flow: 0.8 });
  assert.equal(off.remembered, 150);
  assert.deepEqual(L.steamOn(off.next, 150), { targetTemperature: 150, duration: 50, flow: 0.8 });
  assert.equal(L.steamOn(off.next, null).targetTemperature, 148);
  assert.equal(L.steamOn(off.next, 190).targetTemperature, 170);
  assert.equal(L.steamOn(off.next, 100).targetTemperature, 135);
  assert.equal(L.isSteamOn(s), true);
  assert.equal(L.isSteamOn(off.next), false);
  assert.equal(L.isSteamOn(undefined), false);
});

test('machineStatus describes each state and gates start', () => {
  const st = (o) => L.machineStatus({ connected: true, substate: 'idle', shotSeconds: 0, ...o });
  assert.deepEqual(st({ state: 'idle' }), { text: '준비됨', tone: 'ok', canStart: true, canFlush: true, sleeping: false });
  assert.equal(st({ state: 'sleeping' }).text, '절전 중');
  assert.equal(st({ state: 'sleeping' }).sleeping, true);
  assert.equal(st({ state: 'sleeping' }).canStart, false);
  assert.equal(st({ state: 'heating' }).text, '예열 중');
  assert.equal(st({ state: 'heating' }).canStart, false);
  assert.equal(st({ state: 'needsWater' }).text, '물 부족');
  assert.equal(st({ state: 'needsWater' }).tone, 'warn');
  assert.equal(st({ state: 'espresso', substate: 'pouring', shotSeconds: 21.4 }).text, '추출 중 · 21초');
  assert.equal(st({ state: 'espresso', substate: 'preinfusion', shotSeconds: 3 }).text, '프리인퓨전 · 3초');
  assert.equal(st({ state: 'flush' }).text, '물흘리기 중');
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

const { machineStatus } = await import('../js/logic.js');
test('machineStatus: a waking DE1 (idle + preparingForShot) is warming up, not ready', () => {
  const s = machineStatus({ connected: true, state: 'idle', substate: 'preparingForShot' });
  assert.equal(s.text, '예열 중');
  assert.equal(s.canStart, false);
});

test('toolSummary describes flush, hot water and steam in one line', () => {
  assert.equal(L.toolSummary('flush', { duration: 10, flow: 6 }), '10초 · 6.0 mL/s');
  assert.equal(L.toolSummary('water', { targetTemperature: 75, volume: 50, duration: 30, flow: 10 }), '75°C · 50 mL');
  assert.equal(L.toolSummary('steam', { targetTemperature: 150, duration: 50, flow: 0.8 }), '150°C · 50초');
  assert.equal(L.toolSummary('steam', { targetTemperature: 0, duration: 50, flow: 0.8 }), '히터 꺼짐');
  assert.equal(L.toolSummary('flush', null), '');
});

test('toolValue accepts a typed value inside the range of its field', () => {
  assert.equal(L.toolValue('flush', 'flow', '4,5'), 4.5);
  assert.equal(L.toolValue('flush', 'duration', '5.5'), null, 'whole seconds only');
  assert.equal(L.toolValue('steam', 'flow', '0.4'), 0.4);
  assert.equal(L.toolValue('steam', 'flow', '0.3'), null);
  assert.equal(L.toolValue('water', 'volume', '250'), 250);
  assert.equal(L.toolValue('water', 'volume', ''), null);
});

test('clockText gives the time and a Korean date for the sleep screen', () => {
  assert.deepEqual(L.clockText(new Date(2026, 11, 4, 7, 5)), { time: '07:05', date: '12월 4일 금요일' });
  assert.deepEqual(L.clockText(new Date(2027, 0, 3, 23, 59)), { time: '23:59', date: '1월 3일 일요일' });
});

test('dyeUrl points at the DYE2 dashboard and hands it the way back', () => {
  const at = (href, served) => new URL(L.dyeUrl({ host: '10.0.0.5', port: 8080, href, decaidServed: served }));
  const dev = at('http://10.0.0.5:5500/index.html?x=1', false);
  assert.equal(dev.origin + dev.pathname, 'http://10.0.0.5:8080/api/v1/plugins/dye2.reaplugin/dashboard');
  assert.equal(dev.searchParams.get('return'), 'http://10.0.0.5:5500/index.html?x=1');
  // Inside Decaid the skin's own port can change; port 3000 always leads back to the active skin.
  assert.equal(at('http://10.0.0.5:24801/', true).searchParams.get('return'), 'http://10.0.0.5:3000/');
});

test('chargingText names each tablet charging rule', () => {
  assert.equal(L.chargingText('disabled'), '항상 충전');
  assert.equal(L.chargingText('balanced'), '40–80% 사이로 유지');
  assert.equal(L.chargingText('longevity'), '45–55% 사이로 유지');
  assert.equal(L.chargingText('highAvailability'), '80–95% 사이로 유지');
  assert.equal(L.nextCharging('highAvailability'), 'disabled');
  assert.equal(L.nextCharging('something new'), 'disabled');
});

test('waterPercent turns the tank reading in mm into a share of a full tank', () => {
  assert.equal(L.waterPercent(0), 0);
  assert.equal(L.waterPercent(33.5), 50);
  assert.equal(L.waterPercent(45.2), 67);
  assert.equal(L.waterPercent(67), 100);
  assert.equal(L.waterPercent(80), 100);
  assert.equal(L.waterPercent(-3), 0);
  assert.equal(L.waterPercent(null), null);
});

test('tempScale keeps 80–100 for hot shots and widens to 0–100 when a shot runs cooler', () => {
  assert.deepEqual(L.tempScale([{ temp: 92 }, { temp: 88 }]), { min: 80, max: 100 });
  assert.deepEqual(L.tempScale([]), { min: 80, max: 100 });
  assert.deepEqual(L.tempScale([{ temp: 92 }, { temp: 55 }]), { min: 0, max: 100 });
  assert.deepEqual(L.tempScale([{ temp: null }, {}]), { min: 80, max: 100 });
});

test('the live time axis follows Streamline: the trace always fills 93% of the width, from the first seconds on', () => {
  for (const t of [2, 10, 29, 60, 120]) assert.ok(Math.abs(t / L.axisMax(t, true) - 0.93) < 1e-9, `at ${t}s`);
  assert.ok(L.axisMax(0, true) > 0, 'never a zero-wide axis');
});

test('a finished shot fills the whole width, short or long', () => {
  assert.equal(L.axisMax(18), 18);
  assert.equal(L.axisMax(47, false), 47);
  assert.ok(L.axisMax(0) > 0);
});

test('time labels are spaced as in Streamline', () => {
  assert.deepEqual([5, 14.9, 15, 59, 60, 99, 100, 150].map(L.timeTick), [1, 1, 5, 5, 20, 20, 30, 30]);
});

test('waterPercent uses the calibrated height of a full tank when there is one', () => {
  assert.equal(L.waterPercent(43.6, 48.4), 90);
  assert.equal(L.waterPercent(60, 48.4), 100);
  assert.equal(L.waterPercent(45.2, null), 67, 'no calibration: the table height');
});

test('tankFullMm derives the full height from what the user says the tank holds now', () => {
  assert.equal(L.tankFullMm(43.6, 90), 48.4);
  assert.equal(L.tankFullMm(50, 100), 50);
  assert.equal(L.tankFullMm(0, 90), null, 'no reading');
  assert.equal(L.tankFullMm(null, 90), null);
  assert.equal(L.tankFullMm(40, 5), null, 'too little water to judge by');
  assert.equal(L.tankFullMm(40, 120), null);
});

test('reveal cuts the trace at a moment between two samples', () => {
  const s = [{ t: 0, p: 0, f: 2, temp: 90, w: 0, wf: null }, { t: 1, p: 4, f: 1, temp: 92, w: 1, wf: null }, { t: 2, p: 8, f: 3, temp: 92, w: 2, wf: 1 }];
  assert.deepEqual(L.reveal(s, 5), s, 'past the end: everything');
  const cut = L.reveal(s, 1.5);
  assert.equal(cut.length, 3);
  assert.deepEqual(cut[2], { t: 1.5, p: 6, f: 2, temp: 92, w: 1.5, wf: null });
  assert.deepEqual(L.reveal(s, 1), s.slice(0, 2));
  assert.deepEqual(L.reveal([], 3), []);
});

test('reveal carries the goals along, and does not invent one where a step has none', () => {
  const s = [{ t: 0, p: 0, pg: 4, fg: null }, { t: 1, p: 4, pg: 6, fg: 2 }];
  assert.deepEqual(L.reveal(s, 0.5)[1], { t: 0.5, p: 2, pg: 5, fg: null });
});

test('the background drifts quicker with flow', () => {
  assert.equal(L.driftRate(0, true), 1);
  assert.equal(L.driftRate(2, true), 2);
  assert.equal(L.driftRate(20, true), 4);
  assert.equal(L.driftRate(3, false), 1);
});


test('the left scale ends at 10 for an ordinary shot', () => {
  assert.equal(L.scaleTop([]), 10);
  assert.equal(L.scaleTop([{ p: 9, f: 2.1, wf: 2 }, { p: 10, f: 4, wf: 0 }]), 10);
});

test('the left scale grows in steps of 2 when pressure or flow goes above it, so nothing is cut off', () => {
  assert.equal(L.scaleTop([{ p: 10.4, f: 2, wf: 2 }]), 12);
  assert.equal(L.scaleTop([{ p: 3, f: 11, wf: 2 }]), 12);
  assert.equal(L.scaleTop([{ p: 12.6, f: 2, wf: 2 }]), 14);   // flow steps may push pressure a little past the 12 bar that can be asked for
  assert.equal(L.scaleTop([{ p: 3, f: 2, wf: 13 }]), 14);
});

test('goals are never cut off either: the scales make room for them', () => {
  assert.equal(L.scaleTop([{ p: 3, f: 2, wf: 1, pg: 11, fg: null }]), 12);
  assert.equal(L.scaleTop([{ p: 3, f: 2, wf: 1, pg: null, fg: 10.5 }]), 12);
  assert.equal(L.tempScale([{ temp: 85, tg: 70 }]).min, 0);
  assert.equal(L.tempScale([{ temp: 85, tg: null }]).min, 80);
});

test('a wild reading does not flatten the chart: the scale stops at 16', () => {
  assert.equal(L.scaleTop([{ p: 40, f: 2, wf: 2 }]), 16);
  assert.equal(L.scaleTop([{ p: NaN, f: 2, wf: null }]), 10);
});

test('roastAge counts the days since roasting', () => {
  const now = new Date(2026, 11, 23, 8, 30);
  assert.equal(L.roastAge('2026-12-14', now), '9일째');
  assert.equal(L.roastAge('2026-12-22', now), '1일째');
  assert.equal(L.roastAge('2026-12-23', now), '오늘 로스팅');
  assert.equal(L.roastAge('2026-12-14', new Date(2026, 11, 23, 23, 59)), '9일째', 'the hour does not matter');
  assert.equal(L.roastAge('2026-12-24', now), '', 'a date still to come says nothing');
  assert.equal(L.roastAge(null, now), '');
  assert.equal(L.roastAge('nonsense', now), '');
});

test('goalShare is how full the cup is, 0 to 1', () => {
  assert.equal(L.goalShare(18, 36), 0.5);
  assert.equal(L.goalShare(40, 36), 1);
  assert.equal(L.goalShare(-1, 36), 0);
  assert.equal(L.goalShare(18, 0), 0, 'no goal set');
  assert.equal(L.goalShare(undefined, 36), 0);
});

const beanList = (n) => Array.from({ length: n }, (_, i) => ({ id: `b${i + 1}` }));
const rowIds = (...args) => L.beanRow(...args).map((b) => b.id);
test('beanRow shows the five beans chosen last, each keeping its place in the list', () => {
  const beans = beanList(9);
  assert.deepEqual(rowIds(beans, ['b8', 'b2', 'b7', 'b4', 'b6', 'b1'], 'b8'), ['b2', 'b4', 'b6', 'b7', 'b8']);
  // choosing one that is already there moves nothing
  assert.deepEqual(rowIds(beans, ['b2', 'b8', 'b7', 'b4', 'b6', 'b1'], 'b2'), ['b2', 'b4', 'b6', 'b7', 'b8']);
});
test('beanRow always holds the bean in use, skips beans that are gone and fills up from the list', () => {
  const beans = beanList(9);
  assert.deepEqual(rowIds(beans, ['b1', 'b2', 'b3', 'b4', 'b5'], 'b9'), ['b1', 'b2', 'b3', 'b4', 'b9']);
  assert.deepEqual(rowIds(beans, ['gone', 'b9'], null), ['b1', 'b2', 'b3', 'b4', 'b9']);
  assert.deepEqual(rowIds(beanList(3), [], 'b2'), ['b1', 'b2', 'b3']);
  assert.deepEqual(rowIds([], ['b1'], 'b1'), []);
});
test('touchRecent puts a bean first, once', () => {
  assert.deepEqual(L.touchRecent(['a', 'b', 'c'], 'c'), ['c', 'a', 'b']);
  assert.deepEqual(L.touchRecent([], 'a'), ['a']);
  assert.deepEqual(L.touchRecent(['a'], null), ['a']);
  assert.equal(L.touchRecent(Array.from({ length: 40 }, (_, i) => `x${i}`), 'a').length, 20);
});
