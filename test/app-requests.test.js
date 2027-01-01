import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAppRequests } from '../js/app-requests.js';

// A stand-in for the page inside the Decaid app: `app` is window.decentApp, null outside the app.
function page({ app, kept = {}, now = 1000 }) {
  const timers = [];
  const said = [];
  let reloads = 0;
  const requests = createAppRequests({
    app: () => app, inApp: () => Boolean(app),
    storage: { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } },
    reload: () => { reloads += 1; }, say: (text) => said.push(text), later: (fn) => timers.push(fn), now: () => now,
  });
  return { requests, said, kept, pass: () => timers.splice(0).forEach((fn) => fn()), reloads: () => reloads };
}
const app = () => {
  const calls = [];
  return { calls, exitToDashboard: () => { calls.push('dashboard'); }, switchSkin: (id) => { calls.push(id); return true; } };
};

test('asks the app to open the dashboard or Streamline', () => {
  const a = app();
  const p = page({ app: a });
  p.requests.ask('dashboard');
  p.requests.ask('streamline');
  assert.deepEqual(a.calls, ['dashboard', 'streamline.js']);
  assert.equal(p.reloads(), 0);
});

test('outside the app it says so at once', () => {
  const p = page({ app: null });
  p.requests.ask('dashboard');
  assert.match(p.said.at(-1), /Decaid 앱 안에서만/);
  p.pass();
  assert.equal(p.reloads(), 0);
});

test('when the app does not react, the page loads itself again and asks once more', () => {
  const kept = {};
  const before = page({ app: app(), kept });
  before.requests.ask('dashboard');
  before.pass(); // still here: the app refused without a word
  assert.equal(before.reloads(), 1);

  const a = app();
  const after = page({ app: a, kept, now: 2500 });
  after.requests.resume();
  assert.deepEqual(a.calls, ['dashboard']);
  after.pass(); // refused again: no endless loop, but a way out
  assert.equal(after.reloads(), 0);
  assert.match(after.said.at(-1), /왼쪽 가장자리/);
});

test('a page opened later does not repeat an old request', () => {
  const a = app();
  const p = page({ app: a, kept: { 'de1-glass-ask': JSON.stringify({ what: 'streamline', at: 1000 }) }, now: 60_000 });
  p.requests.resume();
  assert.deepEqual(a.calls, []);
  assert.deepEqual(p.kept, {});
});

test('a switch that the app refuses outright is tried again after loading', () => {
  const a = { ...app(), switchSkin: () => false };
  const p = page({ app: a });
  p.requests.ask('streamline');
  assert.equal(p.reloads(), 1);
});
