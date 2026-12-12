import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../js/simple-profile.js';

// Decaid's own basic profiles (assets/defaultProfiles), kept as data.
const BASIC = JSON.parse(fs.readFileSync(new URL('./fixtures/basic-profiles.json', import.meta.url)));
const n = (v) => (v === undefined || v === null || v === '' ? 0 : Number(v));
const shape = (s) => ({
  pump: s.pump, transition: s.transition, goal: n(s[s.pump === 'flow' ? 'flow' : 'pressure']), seconds: n(s.seconds),
  temperature: n(s.temperature), exit: s.exit ? `${s.exit.type}_${s.exit.condition}_${n(s.exit.value)}` : null,
  limit: s.limiter && n(s.limiter.value) > 0 ? n(s.limiter.value) : 0,
});

for (const [name, profile] of Object.entries(BASIC)) {
  test(`${name} reads back and writes the same steps`, () => {
    const simple = S.readSimple(profile);
    assert.ok(simple, 'recognised as a simple profile');
    assert.equal(simple.kind, profile.legacy_profile_type === 'settings_2b' ? 'flow' : 'pressure');
    assert.deepEqual(S.buildSteps(simple).steps.map(shape), profile.steps.map(shape));
  });
}

test('the traditional lever profile becomes the values shown on the classic screen', () => {
  const s = S.readSimple(BASIC.Traditional_lever_machine);
  assert.deepEqual(s, {
    kind: 'pressure', temperature: 92, boost: true,
    pre: { seconds: 20, flow: 8, pressure: 4 },
    hold: { seconds: 8, goal: 9, limit: 0, range: 1 },
    decline: { seconds: 27, goal: 0 },
    weight: 36,
  });
});

test('a flow profile keeps its pressure limit and its range', () => {
  const s = S.readSimple(BASIC.Flow_profile_for_straight_espresso);
  assert.deepEqual(s.hold, { seconds: 30, goal: 2, limit: 8.6, range: 0.9 });
  assert.deepEqual(s.decline, { seconds: 0, goal: 1 });
  const steps = S.buildSteps(s).steps;
  assert.deepEqual(steps[3].limiter, { value: 8.6, range: 0.9 });
});

test('an advanced shape, or steps at different temperatures, is not a simple profile', () => {
  const step = (name, pump, value, seconds, extra = {}) => ({ name, pump, transition: 'fast', exit: null, volume: 0, seconds, weight: 0, temperature: 93, sensor: 'coffee', [pump]: value, limiter: null, ...extra });
  const turbo = { title: 'Turbo Shot', steps: [step('프리인퓨전', 'flow', 4, 5), step('압력 상승', 'pressure', 9, 3), step('추출', 'pressure', 6, 20)], target_weight: 36 };
  assert.equal(S.readSimple(turbo), null);
  const warm = structuredClone(BASIC.Trendy_6_bar_low_pressure_shot);
  warm.steps[0].temperature = '95';
  assert.equal(S.readSimple(warm), null);
  assert.equal(S.readSimple({ steps: [] }), null);
});

test('values are clamped to the classic slider ranges, but the keypad may go past the weight slider', () => {
  const s = S.readSimple(BASIC.Traditional_lever_machine);
  S.set(s, 'hold.goal', 99); assert.equal(s.hold.goal, 12);
  S.set(s, 'pre.seconds', -4); assert.equal(s.pre.seconds, 0);
  S.set(s, 'hold.goal', 8.44); assert.equal(s.hold.goal, 8.4);
  S.set(s, 'weight', 150); assert.equal(s.weight, 150);
  assert.equal(S.fraction(s, 'weight'), 1);
  assert.equal(S.text(s, 'weight'), '150.0 g');
  assert.equal(S.text(s, 'hold.limit'), '끔');
  assert.equal(S.text(s, 'pre.seconds'), '0초');
  S.set(s, 'pre.seconds', S.fromFraction(s, 'pre.seconds', 0.5)); assert.equal(s.pre.seconds, 30);
  assert.equal(S.fromFraction(s, 'hold.goal', 2), 12, 'beyond the end of the track');
});

test('the goal and limit units follow the kind', () => {
  const s = S.readSimple(BASIC.Traditional_lever_machine);
  assert.equal(S.spec(s, 'hold.goal').unit, ' bar');
  assert.equal(S.spec(s, 'hold.limit').unit, ' mL/s');
  assert.equal(S.spec(s, 'hold.goal').vertical, true);
  assert.equal(S.spec(s, 'pre.pressure').vertical, true);
  assert.equal(S.spec(s, 'pre.flow').vertical, false);
  S.switchKind(s, 'flow');
  assert.equal(S.spec(s, 'hold.goal').unit, ' mL/s');
  assert.equal(S.spec(s, 'hold.limit').unit, ' bar');
  assert.equal(S.spec(s, 'pre.flow').vertical, true);
  assert.equal(S.spec(s, 'pre.pressure').vertical, false);
});

test('switching kind keeps preinfusion, temperature and weight, and starts hold and decline afresh', () => {
  const s = S.readSimple(BASIC.Traditional_lever_machine);
  S.switchKind(s, 'flow');
  assert.equal(s.kind, 'flow');
  assert.deepEqual([s.hold.goal, s.hold.limit, s.decline.goal], [2, 0, 1]);
  assert.deepEqual([s.pre.seconds, s.temperature, s.weight], [20, 92, 36]);
  S.switchKind(s, 'pressure');
  assert.deepEqual([s.hold.goal, s.hold.limit, s.decline.goal], [9, 0, 6]);
});

test('a pressure profile puts a 3 second rise before the hold, and the flow limit on every pressure step', () => {
  const s = S.readSimple(BASIC.Trendy_6_bar_low_pressure_shot);
  S.set(s, 'hold.limit', 3.5);
  const { steps, countStart } = S.buildSteps(s);
  assert.deepEqual(steps.map((x) => [x.pump, x.seconds]), [['flow', 2], ['flow', 18], ['pressure', 3], ['pressure', 32]]);
  assert.deepEqual(steps.slice(2).map((x) => x.limiter), [{ value: 3.5, range: 1 }, { value: 3.5, range: 1 }]);
  assert.equal(countStart, 3);
  // no hold: the rise goes in front of the decline
  S.set(s, 'hold.seconds', 0); S.set(s, 'decline.seconds', 20); S.set(s, 'decline.goal', 4);
  assert.deepEqual(S.buildSteps(s).steps.slice(2).map((x) => [x.pressure, x.seconds, x.transition]), [[6, 3, 'fast'], [4, 17, 'smooth']]);
});

test('a flow profile without hold time has no decline either, and nothing at all becomes one empty step', () => {
  const s = S.readSimple(BASIC.Flow_profile_for_milky_drinks);
  S.set(s, 'hold.seconds', 0);
  assert.deepEqual(S.buildSteps(s).steps.map((x) => x.name), ['preinfusion boost', 'preinfusion']);
  assert.equal(S.readSimple(S.applySimple(BASIC.Flow_profile_for_milky_drinks, s)).kind, 'flow', 'the kind survives through legacy_profile_type');
  S.set(s, 'pre.seconds', 0);
  const { steps } = S.buildSteps(s);
  assert.equal(steps.length, 1);
  assert.deepEqual([steps[0].seconds, steps[0].flow], [0, 0]);
});

test('reading accepts the values Decaid sends as text', () => {
  const s = S.readSimple(BASIC.Two_spring_lever_machine_to_9_bar);
  assert.equal(typeof s.pre.pressure, 'number');
  assert.equal(s.temperature, 94);
});

test('applying writes steps, the stop weight, where volume counting starts, and the classic type', () => {
  const base = BASIC.Traditional_lever_machine;
  const s = S.readSimple(base);
  S.set(s, 'weight', 40); S.set(s, 'temperature', 93.26);
  const out = S.applySimple(base, s);
  assert.notEqual(out, base);
  assert.equal(out.title, base.title);
  assert.equal(out.target_weight, 40);
  assert.equal(out.target_volume_count_start, 3);
  assert.equal(out.legacy_profile_type, 'settings_2a');
  assert.ok(out.steps.every((x) => x.temperature === 93.5));
  assert.equal(base.steps[0].temperature, '92', 'the original is untouched');
  S.switchKind(s, 'flow');
  assert.equal(S.applySimple(base, s).legacy_profile_type, 'settings_2b');
});

test('a short hold with a long decline, as this editor writes it, opens again in this editor', () => {
  const s = S.readSimple(BASIC.Traditional_lever_machine);
  S.set(s, 'hold.seconds', 2); S.set(s, 'decline.seconds', 10);
  const again = S.readSimple(S.applySimple(BASIC.Traditional_lever_machine, s));
  assert.ok(again, 'recognised');
  assert.deepEqual([again.hold.seconds, again.decline.seconds], [2, 10]);
});

test('steps with settings this editor cannot show are left to the advanced editor', () => {
  const withSetting = (change) => {
    const p = structuredClone(BASIC.Traditional_lever_machine);
    change(p.steps);
    return S.readSimple(p);
  };
  assert.equal(withSetting((st) => { st[4].weight = '5'; }), null, 'a weight limit on a step');
  assert.equal(withSetting((st) => { st[3].volume = '40'; }), null, 'a volume limit on a step');
  assert.equal(withSetting((st) => { st[2].sensor = 'water'; }), null, 'the water sensor');
  const flow = structuredClone(BASIC.Flow_profile_for_straight_espresso);
  flow.steps[3].limiter.range = '0.3';
  assert.equal(S.readSimple(flow), null, 'two different limit ranges');
});

test('a pressure profile made with the older rule, rising without the flow limit, keeps that rise', () => {
  const s = S.readSimple(BASIC.Best_overall_pressure_profile);
  assert.ok(s, 'recognised');
  assert.deepEqual([s.hold.seconds, s.hold.goal, s.hold.limit, s.decline.goal], [10, 8.4, 3.5, 6]);
  const steps = S.buildSteps(s).steps;
  assert.equal(steps[2].limiter, null, 'the rise stays unlimited');
  assert.deepEqual(steps[3].limiter, { value: 3.5, range: 1 });
});
