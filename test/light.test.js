import test from 'node:test';
import assert from 'node:assert/strict';
import { spread, headings, stateWords, toolWords, ageWords, ratioWords } from '../js/light.js';

const item = (name, y, h = 60) => ({ name, y, h });
const room = { top: 0, bottom: 540 };
const clear = (items, at) => {
  const s = items.map((i) => [at[i.name] - i.h / 2, at[i.name] + i.h / 2]).sort((a, b) => a[0] - b[0]);
  s.forEach(([a, b], i) => { assert.ok(a >= -1e-6 && b <= 540 + 1e-6, `inside: ${a}–${b}`); if (i) assert.ok(a >= s[i - 1][1] - 1e-6, `clear of the one above: ${a}`); });
};

test('figures with room stand exactly beside their lines', () => {
  const { at, order } = spread([item('p', 100), item('f', 400), item('t', 250, 30)], room);
  assert.deepEqual(at, { p: 100, f: 400, t: 250 });
  assert.deepEqual(order, ['p', 't', 'f']);
});

test('figures that would lie on each other make way evenly, and never leave the plot', () => {
  const two = [item('p', 200), item('f', 210)];
  const { at } = spread(two, room);
  assert.deepEqual([at.p, at.f], [175, 235]);
  for (const ys of [[0, 0, 0, 0], [540, 540, 540, 540], [5, 30, 535, 538], [270, 271, 272, 273], [100, 140, 200, 245]]) {
    const items = ys.map((y, i) => item('abcd'[i], y, i % 2 ? 34 : 66));
    clear(items, spread(items, room).at);
  }
});

test('two lines running together do not make their figures flicker', () => {
  let { order } = spread([item('p', 200), item('f', 300)], room);
  for (const d of [3, -3, 8, -8, 12]) ({ order } = spread([item('p', 250 + d), item('f', 250)], { ...room, before: order }));
  assert.deepEqual(order, ['p', 'f']);
  ({ order } = spread([item('p', 270), item('f', 250)], { ...room, before: order }));
  assert.deepEqual(order, ['f', 'p'], 'clearly past each other');
});

const width = (t, kind) => t.length * (kind === 'goal' ? 12 : 10);
const flow = (v, limiter) => ({ pump: 'flow', flow: v, limiter });
test('steps are named as far as there is room', () => {
  const cols = [
    { name: 'Preinfusion', step: flow(4), x0: 0, x1: 200 },
    { name: 'A very long name', step: flow(2), x0: 200, x1: 290 },
    { name: 'Nothing fits', step: flow(2.5), x0: 290, x1: 310 },
  ];
  assert.deepEqual(headings(cols, width, { right: 1000 }), [
    { x: 0, name: 'Preinfusion', goal: '4 mL/s', now: false }, { x: 200, name: '', goal: '2 mL/s', now: false },
  ]);
});

test('the step being poured is always named in full, with its limit', () => {
  const cols = Array.from({ length: 8 }, (_, i) => ({ name: `Long step name ${i}`, step: flow(2, { value: 6 }), x0: i * 40, x1: i * 40 + 40, now: i === 3 }));
  assert.deepEqual(headings(cols, width, { right: 1000 }), [{ x: 120, name: 'Long step name 3', goal: '2 mL/s, max 6 bar', now: true }]);
  const [last] = headings([{ name: 'The last one of all', step: flow(2), x0: 950, x1: 1000, now: true }], width, { right: 1000 });
  assert.ok(last.x + 190 <= 1000, 'inside the picture');
  // a neighbour that reaches into it is left out, one further off is not
  const near = [{ name: 'Before', step: flow(1), x0: 0, x1: 300 }, { name: 'Now with a long name', step: flow(2), x0: 300, x1: 320, now: true }, { name: 'After', step: flow(3), x0: 320, x1: 480 }, { name: 'Later', step: flow(3), x0: 600, x1: 800 }];
  assert.deepEqual(headings(near, width, { right: 1000 }).map((h) => h.name), ['Now with a long name', 'Before', 'Later']);
});

test('words', () => {
  assert.equal(stateWords({ connected: true, state: 'espresso', substate: 'pouring' }), 'Extracting');
  assert.equal(stateWords({ connected: true, state: 'espresso', substate: 'pouring', stopping: true }), 'Stopping');
  assert.equal(stateWords({ connected: false, state: 'idle' }), 'Disconnected');
  assert.equal(stateWords({ connected: true, state: 'needsWater' }), 'Refill tank');
  assert.equal(toolWords('flush', { duration: 10, flow: 6 }), '10 s, 6.0 mL/s');
  assert.equal(toolWords('steam', { targetTemperature: 0, duration: 50 }), 'Heater off');
  assert.equal(ageWords('9일째'), 'day 9');
  assert.equal(ageWords(''), '');
  assert.equal(ratioWords(36, 18), '1 : 2.0');
  assert.equal(ratioWords(0, 18), '');
  assert.equal(ratioWords(36, null), '');
});
