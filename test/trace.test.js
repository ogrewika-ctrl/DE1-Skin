import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTrack, traceAxis, axisTick, goalTop, goalText, goalsAt } from '../js/trace.js';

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

test('a step that ended early moves the goals after it', () => {
  const track = planTrack(steps, { phase: 'running', boundaries: [3.2], now: 4 });
  assert.deepEqual(spans(track), [[0, 3.2, 'done'], [3.2, 6.2, 'now'], [6.2, 26.2, 'todo']]);
});

test('a step that runs past its time stretches instead of being cut', () => {
  const track = planTrack(steps, { phase: 'running', boundaries: [5, 8], now: 31 });
  assert.equal(track.end, 31);
  assert.deepEqual(track.segments[2].line, [[8, 9], [28, 6], [31, 6]]);
});

test('a finished shot keeps the goals of what ran, and a ramp only as far as it got', () => {
  assert.deepEqual(spans(planTrack(steps, { phase: 'done', boundaries: [5], now: 6 })), [[0, 5, 'done'], [5, 6, 'now']]);
  assert.deepEqual(planTrack(steps, { phase: 'done', boundaries: [5, 8], now: 18 }).segments[2].line, [[8, 9], [18, 7.5]]);
});

test('skipped steps and steps without time take no room; unknown ones have no goal', () => {
  assert.deepEqual(spans(planTrack(steps, { phase: 'done', boundaries: [0, 0], now: 4 })), [[0, 4, 'now']]);
  assert.equal(planTrack([{ ...steps[0], seconds: 0 }, steps[1]]).segments.length, 1);
  assert.deepEqual(planTrack([], { phase: 'done', boundaries: [2], now: 5 }).segments.map((s) => s.line.length), [0, 0]);
  assert.deepEqual(planTrack([]), { segments: [], end: 0 });
});

test('the axis holds the goals ahead, then grows so that the trace is never cut off', () => {
  assert.equal(traceAxis(28, 0, 'running'), 28);
  assert.equal(traceAxis(28, 20, 'running'), 28);
  assert.equal(traceAxis(127, 5, 'running'), 40, 'a long allowance does not flatten the shot');
  for (const now of [30, 60, 100, 200]) assert.ok(traceAxis(28, now, 'running') > now);
  assert.equal(traceAxis(28, 26.3, 'done'), 26.3, 'a finished shot fills the width');
  assert.equal(traceAxis(60, 0, 'plan'), 60);
  for (const axis of [1, 5, 10, 28, 40, 118, 240, 600]) assert.ok(axis / axisTick(axis) <= 10);
});

test('the scale makes room for goals above 10', () => {
  assert.equal(goalTop(planTrack(steps)), 10);
  assert.equal(goalTop(planTrack([{ pump: 'pressure', pressure: 10.5, seconds: 5 }])), 12);
});

test('the goal of a step in words', () => {
  assert.equal(goalText(steps[0]), '4 mL/s');
  assert.equal(goalText({ pump: 'pressure', pressure: 8.449999 }), '8.4 bar');
  assert.equal(goalText(undefined), '', 'a step that is not known has no goal');
});

test('the goals of this moment are those of the running step, on a ramp the point reached', () => {
  const at = (boundaries, now) => goalsAt(planTrack(steps, { phase: 'running', boundaries, now }), now);
  assert.deepEqual(at([], 0), { flow: 4, temp: 93 });
  assert.deepEqual(at([3.2], 3.2), { pressure: 9, temp: 93 }, 'at the change the new step counts');
  assert.deepEqual(at([5, 8], 18), { pressure: 7.5, temp: 92 });
  assert.deepEqual(at([5, 8], 31), { pressure: 6, temp: 92 }, 'past its time a step holds its goal');
  assert.deepEqual(goalsAt(planTrack([]), 0), {});
});
