import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawChart } from '../js/chart.js';
import { planTrack } from '../js/trace.js';

// A canvas that only remembers what was stroked: the colour, whether it was dashed, and the points of the path.
function recorder() {
  const strokes = [], texts = [];
  let path = [], dash = [];
  const own = {
    setLineDash: (d) => { dash = d; },
    beginPath: () => { path = []; },
    moveTo: (x, y) => path.push([x, y]),
    lineTo: (x, y) => path.push([x, y]),
    stroke: () => strokes.push({ color: ctx.strokeStyle, dashed: dash.length > 0, path }),
    fillText: (t) => texts.push(t),
    measureText: (t) => ({ width: t.length * 12 }),
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  const ctx = new Proxy(own, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
  return { strokes, texts, canvas: { clientWidth: 1000, clientHeight: 400, width: 0, height: 0, getContext: () => ctx } };
}
const GREEN = '#86f2ae', BLUE = '#86c8ff', RED = '#ffa196';
const steps = [
  { pump: 'flow', flow: 4, seconds: 5, temperature: 93 },
  { pump: 'pressure', pressure: 9, seconds: 3, temperature: 93 },
  { pump: 'pressure', pressure: 6, seconds: 20, temperature: 92 },
];
const series = [0, 1, 2].map((t) => ({ t, p: 3, f: 4, temp: 92, w: 0, wf: null }));
const draw = (options) => {
  const { strokes, canvas } = recorder();
  drawChart(canvas, { axisMax: 28, ...options });
  return (color, dashed) => strokes.filter((s) => s.color === color && s.dashed === dashed && s.path[0][1] > 30); // below the row of steps
};
const right = (strokes) => Math.max(...strokes.flatMap((s) => s.path.map(([x]) => x)));

test('during a shot the goals are dashed and lie ahead of the solid trace', () => {
  const lines = draw({ series, phase: 'running', track: planTrack(steps, { phase: 'running', now: 2 }) });
  assert.ok(right(lines(GREEN, true)) > right(lines(GREEN, false)) * 2, 'the pressure goals still to come are there');
  assert.equal(lines(BLUE, true).length, 1);
  assert.equal(lines(RED, true).length, 3);
});

test('the jump between two pressure goals belongs to the line', () => {
  const lines = draw({ series, phase: 'running', track: planTrack(steps, { phase: 'running', now: 2 }) });
  const [, last] = lines(GREEN, true);
  assert.equal(last.path.length, 3);
  assert.equal(last.path[0][0], last.path[1][0], 'straight down');
});

test('before a shot the goals are all there is to see, so they are solid', () => {
  const lines = draw({ series: [], phase: 'plan', track: planTrack(steps) });
  assert.equal(lines(GREEN, false).length, 2);
  assert.equal(lines(GREEN, true).length, 0);
});

test('a trace without a profile has no goal lines', () => {
  const lines = draw({ series });
  for (const c of [GREEN, BLUE, RED]) assert.equal(lines(c, true).length, 0);
});

test('the steps stand along the top of the graph, over the stretch of time they take', () => {
  const named = steps.map((s, i) => ({ ...s, name: ['적심', '상승', '추출'][i] }));
  const { texts, strokes, canvas } = recorder();
  drawChart(canvas, { series: [], phase: 'plan', axisMax: 28, track: planTrack(named) });
  for (const t of ['적심  4 mL/s', '상승', '추출  6 bar']) assert.ok(texts.includes(t), `${t} in ${texts}`); // the short step keeps its name
  const bars = strokes.filter((s) => s.path.length === 2 && s.path[0][1] === s.path[1][1] && [GREEN, BLUE].includes(s.color)).sort((a, b) => a.path[0][1] - b.path[0][1]).slice(0, 3);
  assert.deepEqual(bars.map((b) => b.color), [BLUE, GREEN, GREEN], 'in the colour of what the step steers');
  assert.ok(bars[0].path[1][0] < bars[1].path[0][0] && bars[1].path[1][0] < bars[2].path[0][0]);
});

test('a graph without steps keeps its whole height for the lines', () => {
  const heightOf = (options) => { const { strokes, canvas } = recorder(); drawChart(canvas, { axisMax: 28, series, ...options }); return Math.min(...strokes.flatMap((s) => s.path.map(([, y]) => y))); };
  assert.ok(heightOf({}) < heightOf({ phase: 'done', track: planTrack(steps, { phase: 'done', now: 2 }) }) + 20);
  assert.doesNotThrow(() => heightOf({ track: planTrack([{ seconds: 3 }]) }));
});
