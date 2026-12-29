import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawChart } from '../js/chart.js';

// A canvas that only remembers what was stroked: the colour, whether it was dashed, and the stretches of the path.
function recorder() {
  const strokes = [];
  let path = [], dash = [];
  const own = {
    setLineDash: (d) => { dash = d; },
    beginPath: () => { path = []; },
    moveTo: (x, y) => path.push([[x, y]]),
    lineTo: (x, y) => path.at(-1).push([x, y]),
    stroke: () => strokes.push({ color: ctx.strokeStyle, dashed: dash.length > 0, path }),
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  const ctx = new Proxy(own, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
  return { strokes, canvas: { clientWidth: 1000, clientHeight: 400, width: 0, height: 0, getContext: () => ctx } };
}
const GREEN = '#86f2ae', BLUE = '#86c8ff', RED = '#ffa196';
const at = (t, goals) => ({ t, p: 5, f: 2, temp: 90, w: 0, wf: null, pg: null, fg: null, tg: 92, ...goals });
const draw = (series) => {
  const { strokes, canvas } = recorder();
  drawChart(canvas, { series, boundaries: [], axisMax: 10 });
  return (color) => strokes.filter((s) => s.dashed && s.color === color);
};

test('goals are dashed lines in the colour of what they are the goal of', () => {
  const dashed = draw([at(0, { pg: 9 }), at(1, { pg: 9 }), at(2, { pg: 6 })]);
  assert.equal(dashed(GREEN).length, 1);
  assert.equal(dashed(GREEN)[0].path[0].length, 3);
  assert.equal(dashed(RED).length, 1);
  assert.equal(dashed(BLUE).length, 0, 'nothing is asked of the flow');
});

test('a goal line stops where the goal stops, and starts anew where it comes back', () => {
  const dashed = draw([at(0, { fg: 4 }), at(1, { fg: 4 }), at(2, { pg: 9 }), at(3, { pg: 9 }), at(4, { fg: 2 }), at(5, { fg: 2 })]);
  assert.deepEqual(dashed(BLUE)[0].path.map((s) => s.length), [2, 2]);
  assert.deepEqual(dashed(GREEN)[0].path.map((s) => s.length), [2]);
});

test('a trace without goals is drawn without dashed lines', () => {
  const dashed = draw([{ t: 0, p: 9, f: 2, wf: 1.9 }, { t: 1, p: 9, f: 2, wf: 1.9 }]);
  for (const c of [GREEN, BLUE, RED]) assert.equal(dashed(c).length, 0);
});
