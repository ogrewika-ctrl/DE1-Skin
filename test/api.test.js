import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startMock } from '../tools/mock-decaid.js';
import { createApi } from '../js/api.js';

const setup = async (t, opts = {}) => {
  const mock = await startMock({ port: 0, skinPort: null, ...opts });
  t.after(() => mock.close());
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  return { mock, api };
};
const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('timed out waiting');
};

test('get returns the workflow in the documented shape', async (t) => {
  const { api } = await setup(t);
  const wf = await api.get('/workflow');
  assert.equal(typeof wf.profile.title, 'string');
  assert.ok(Array.isArray(wf.profile.steps) && wf.profile.steps.length > 0);
  assert.equal(typeof wf.context.targetDoseWeight, 'number');
  assert.equal(typeof wf.steamSettings.targetTemperature, 'number');
});

test('put merges a partial workflow and returns the whole workflow', async (t) => {
  const { api, mock } = await setup(t);
  const before = await api.get('/workflow');
  const wf = await api.put('/workflow', { context: { targetDoseWeight: 19.5 } });
  assert.equal(wf.context.targetDoseWeight, 19.5);
  assert.equal(wf.context.targetYield, before.context.targetYield);
  assert.equal(mock.state.workflow.context.targetDoseWeight, 19.5);
});

test('a failed request rejects with the status', async (t) => {
  const { api, mock } = await setup(t);
  mock.control.failNext(/workflow/);
  await assert.rejects(api.put('/workflow', { context: { targetDoseWeight: 1 } }), (e) => e.status === 500);
  await api.put('/workflow', { context: { targetDoseWeight: 2 } });
});

test('store round-trips JSON and 404s on a missing key', async (t) => {
  const { api } = await setup(t);
  await assert.rejects(api.get('/store/de1-glass/combos'), (e) => e.status === 404);
  await api.post('/store/de1-glass/combos', { a: 1 });
  assert.deepEqual(await api.get('/store/de1-glass/combos'), { a: 1 });
});

test('stream delivers snapshots and reconnects after a drop', async (t) => {
  const { api, mock } = await setup(t);
  const seen = []; const status = [];
  const close = api.stream('/machine/snapshot', (m) => seen.push(m), (s) => status.push(s), { retryMs: 50 });
  t.after(close);
  await until(() => seen.length > 0);
  assert.equal(seen[0].state.state, 'idle');
  assert.equal(typeof seen[0].pressure, 'number');
  mock.control.dropSockets();
  await until(() => status.includes('closed'));
  const n = seen.length;
  await until(() => seen.length > n);
  assert.deepEqual(status.slice(0, 3), ['open', 'closed', 'open']);
});

test('requesting espresso runs a scripted shot that stops at the target yield', async (t) => {
  const { api, mock } = await setup(t, { speed: 40 });
  const seen = [];
  t.after(api.stream('/machine/snapshot', (m) => seen.push(m)));
  await api.put('/workflow', { context: { targetYield: 20 } });
  await api.put('/machine/state/espresso');
  await until(() => seen.some(s => s.state.state === 'espresso' && s.profileFrame === 2));
  await until(() => seen.at(-1).state.state === 'idle');
  assert.ok(mock.state.scale.weight >= 20 && mock.state.scale.weight < 24);
  assert.ok(seen.some(s => s.state.substate === 'preinfusion'));
});
