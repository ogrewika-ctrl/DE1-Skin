import test from 'node:test';
import assert from 'node:assert/strict';
import { planTrack, traceAxis, axisTick, goalTop, shotResult, limitText } from '../js/trace.js';

const steps = [
  { name: '프리인퓨전', pump: 'flow', flow: 4, seconds: 5, temperature: 93, transition: 'fast' },
  { name: '압력 상승', pump: 'pressure', pressure: 9, seconds: 3, temperature: 93, transition: 'fast' },
  { name: '추출', pump: 'pressure', pressure: 6, seconds: 20, temperature: 92, transition: 'smooth' },
];
const spans = (track) => track.segments.map((s) => [s.t0, s.t1, s.state]);

test('before a shot every step takes its full time and has only its own goal', () => {
  const track = planTrack(steps);
  assert.deepEqual(spans(track), [[0, 5, 'todo'], [5, 8, 'todo'], [8, 28, 'todo']]);
  assert.deepEqual(track.segments.map((s) => s.key), ['flow', 'pressure', 'pressure']);
  assert.deepEqual(track.segments[2].line, [[8, 9], [28, 6]], 'a smooth step ramps from the goal before it');
  assert.equal(track.end, 28);
});

test('a step that ended early moves everything after it', () => {
  const track = planTrack(steps, { phase: 'running', boundaries: [3.2], now: 4 });
  assert.deepEqual(spans(track), [[0, 3.2, 'done'], [3.2, 6.2, 'now'], [6.2, 26.2, 'todo']]);
});

test('a step that runs past its time stretches instead of being cut', () => {
  const track = planTrack(steps, { phase: 'running', boundaries: [5, 8], now: 31 });
  assert.equal(track.end, 31);
  assert.deepEqual(track.segments[2].line, [[8, 9], [28, 6], [31, 6]]);
});

test('a finished shot shows only what ran, and a ramp only as far as it got', () => {
  const stopped = planTrack(steps, { phase: 'done', boundaries: [5], now: 6 });
  assert.deepEqual(spans(stopped), [[0, 5, 'done'], [5, 6, 'now']]);
  const half = planTrack(steps, { phase: 'done', boundaries: [5, 8], now: 18 });
  assert.deepEqual(half.segments[2].line, [[8, 9], [18, 7.5]]);
});

test('skipped steps and steps without time take no room; unknown ones have no goal', () => {
  assert.deepEqual(spans(planTrack(steps, { phase: 'done', boundaries: [0, 0], now: 4 })), [[0, 4, 'now']]);
  assert.equal(planTrack([{ ...steps[0], seconds: 0 }, steps[1]]).segments.length, 1);
  const unknown = planTrack([], { phase: 'done', boundaries: [2], now: 5 });
  assert.deepEqual(unknown.segments.map((s) => [s.name, s.line.length]), [['단계 1', 0], ['단계 2', 0]]);
  assert.deepEqual(planTrack([]), { segments: [], end: 0 });
});

test('the axis holds still, then grows so that the trace is never cut off', () => {
  assert.equal(traceAxis(28, 0, 'running'), 28);
  assert.equal(traceAxis(28, 20, 'running'), 28);
  assert.equal(traceAxis(127, 5, 'running'), 40, 'a long allowance does not flatten the shot');
  for (const now of [30, 60, 100, 200]) assert.ok(traceAxis(28, now, 'running') > now);
  assert.equal(traceAxis(28, 26.3, 'done'), 26.3);
  assert.equal(traceAxis(60, 0, 'plan'), 60);
  for (const axis of [1, 5, 10, 28, 40, 118, 240, 600]) assert.ok(axis / axisTick(axis) <= 10);
});

test('the scale makes room for goals above 10', () => {
  assert.equal(goalTop(planTrack(steps)), 10);
  assert.equal(goalTop(planTrack([{ pump: 'pressure', pressure: 10.5, seconds: 5 }])), 12);
});

test('the result is worked out from the shot, and what is missing stays missing', () => {
  const series = [{ t: 0, p: 1, f: 4, temp: 92 }, { t: 5, p: 8.9, f: 2, temp: 93 }, { t: 9, p: 6, f: 2.1, temp: 93 }];
  const r = shotResult({ series, plan: { dose: 18, goal: 36 }, final: 36.4 });
  assert.equal(r.peak, 8.9);
  assert.equal(r.p, 6);
  assert.equal(r.ratio.toFixed(2), '2.02');
  assert.equal(r.off.toFixed(1), '0.4');
  assert.equal(r.early, false);
  assert.equal(shotResult({ series, plan: { dose: 18, goal: 36 }, final: 12 }).early, true);
  const blind = shotResult({ series, plan: { dose: 0, goal: 0 }, final: null });
  assert.deepEqual([blind.weight, blind.ratio, blind.off, blind.early], [null, null, null, false]);
  assert.equal(shotResult({ series, plan: { dose: 0, goal: 36 }, final: 36 }).ratio, null, 'no dividing by nothing');
  assert.equal(shotResult({ series: [] }), null);
});

test('a limit is named in the other unit', () => {
  assert.equal(limitText({ pump: 'pressure', limiter: { value: 3 } }), '최대 3 mL/s');
  assert.equal(limitText({ pump: 'flow', limiter: { value: 8.5 } }), '최대 8.5 bar');
  assert.equal(limitText({ pump: 'flow', limiter: null }), '');
});
