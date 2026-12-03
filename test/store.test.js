import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startMock } from '../tools/mock-decaid.js';
import { createApi } from '../js/api.js';
import { createStore } from '../js/store.js';

const setup = async (t, opts = {}) => {
  const mock = await startMock({ port: 0, skinPort: null, ...opts });
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api, { debounceMs: 30, noticeMs: 10000 });
  t.after(async () => { store.close(); await mock.close(); });
  await store.load();
  return { mock, api, store };
};
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 15)); }
  throw new Error('timed out waiting');
};
const temps = (p) => p.steps.map(s => s.temperature);

test('load restores selection and lists from the workflow', async (t) => {
  const { store } = await setup(t);
  const s = store.state;
  assert.equal(s.ready, true);
  assert.equal(s.profiles.length, 3);
  assert.equal(s.profiles.find(p => p.id === s.profileId).title, 'Turbo Shot');
  assert.deepEqual(s.beans.find(b => b.id === s.beanId), { id: 'bean-1', roaster: 'COFFEE LIBRE', name: 'Dark Libre', roast: 'Dark', batchId: 'batch-1' });
  assert.deepEqual(s.grinders, [{ id: 'grinder-1', model: 'OZIK BOLD MK2', step: 0.1 }]);
  assert.equal(s.tempDelta, 0);
  assert.equal(s.steamOn, true);
  assert.equal(s.visualizerAuto, true);
  await until(() => s.connected && s.scale.connected);
});

test('adjust temp shifts every step in the workflow and leaves the stored profile intact', async (t) => {
  const { store, mock } = await setup(t);
  store.adjust('temp', 1);
  assert.equal(store.state.tempDelta, 0.5);
  assert.deepEqual(temps(store.state.workflow.profile), [93.5, 93.5, 93.5]);
  await until(() => mock.state.workflow.profile.steps[0].temperature === 93.5);
  assert.deepEqual(temps(mock.state.workflow.profile), [93.5, 93.5, 93.5]);
  assert.deepEqual(temps(mock.state.profiles[0].profile), [93, 93, 93]);
});

test('quick repeated taps send one coalesced request', async (t) => {
  const { store, mock, api } = await setup(t);
  let puts = 0; const put = api.put; api.put = (...a) => { if (a[0] === '/workflow') puts++; return put(...a); };
  store.adjust('dose', 1); store.adjust('dose', 1); store.adjust('dose', 1);
  assert.equal(store.state.workflow.context.targetDoseWeight, 18.3);
  await until(() => mock.state.workflow.context.targetDoseWeight === 18.3);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(puts, 1);
});

test('yield steps by 0.5, grind by the grinder step, never below zero', async (t) => {
  const { store, mock } = await setup(t);
  store.adjust('yield', -1); store.adjust('grind', 1);
  assert.equal(store.state.workflow.context.targetYield, 35.5);
  assert.equal(store.state.workflow.context.grinderSetting, '1.9');
  await until(() => mock.state.workflow.context.grinderSetting === '1.9');
  for (let i = 0; i < 200; i++) store.adjust('dose', -1);
  assert.equal(store.state.workflow.context.targetDoseWeight, 0);
});

test('starting a shot saves the combo; switching profile and back restores it', async (t) => {
  const { store, mock } = await setup(t, { speed: 40 });
  await until(() => store.state.connected);
  const turbo = store.state.profileId;
  const leva = store.state.profiles.find(p => p.title === "Damian's LM Leva").id;
  store.adjust('temp', 1); store.adjust('dose', 1); store.adjust('grind', 1); store.adjust('yield', -1);
  await until(() => mock.state.workflow.context.targetDoseWeight === 18.1);
  await store.start();
  await until(() => 'bean-1|Turbo Shot' in (mock.state.store['de1-glass/combos'] ?? {}));
  assert.deepEqual(mock.state.store['de1-glass/combos']['bean-1|Turbo Shot'],
    { tempDelta: 0.5, grinderSetting: '1.9', dose: 18.1, yield: 35.5, grinderId: 'grinder-1' });
  await store.stop();

  await store.selectProfile(leva);
  assert.equal(store.state.tempDelta, 0);
  assert.equal(store.state.workflow.context.targetYield, 37);        // profile default
  assert.equal(store.state.workflow.context.targetDoseWeight, 18.1); // previous value kept
  assert.equal(mock.state.workflow.profile.title, "Damian's LM Leva");

  await store.selectProfile(turbo);
  assert.equal(store.state.tempDelta, 0.5);
  assert.deepEqual(temps(mock.state.workflow.profile), [93.5, 93.5, 93.5]);
  assert.equal(mock.state.workflow.context.targetYield, 35.5);
  assert.equal(mock.state.workflow.context.grinderSetting, '1.9');
});

test('selectBean writes the bean with the roast suffix and its batch', async (t) => {
  const { store, mock } = await setup(t);
  await store.selectBean('bean-2');
  const c = mock.state.workflow.context;
  assert.equal(c.coffeeName, '에스쇼콜라 (Medium Dark)');
  assert.equal(c.coffeeRoaster, '모모스');
  assert.equal(c.beanBatchId, 'batch-2');
  assert.equal(store.state.beanId, 'bean-2');
  assert.equal(c.targetDoseWeight, 18); // no combo yet: values kept
});

test('a failed update reverts to the server value and sets a notice', async (t) => {
  const { store, mock } = await setup(t);
  mock.control.failNext(/workflow/);
  store.adjust('dose', 1);
  assert.equal(store.state.workflow.context.targetDoseWeight, 18.1);
  await until(() => store.state.notice !== null);
  assert.equal(store.state.workflow.context.targetDoseWeight, 18);
  assert.match(store.state.notice, /저장하지 못했습니다/);
});

test('steam toggles off and back to the previous temperature', async (t) => {
  const { store, mock } = await setup(t);
  await store.toggleSteam();
  assert.equal(store.state.steamOn, false);
  assert.deepEqual(mock.state.workflow.steamSettings, { targetTemperature: 0, duration: 50, flow: 0.8 });
  assert.deepEqual(mock.state.store['de1-glass/steam'], { remembered: 150 });
  await store.toggleSteam();
  assert.equal(store.state.steamOn, true);
  assert.equal(mock.state.workflow.steamSettings.targetTemperature, 150);
});

test('machine disconnect disables start', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.connected);
  mock.control.setMachineConnected(false);
  await until(() => !store.state.connected);
  assert.equal(store.status().text, '연결 끊김');
  await store.start();
  assert.equal(mock.state.machine.state, 'idle');
});

test('sleep toggles between sleeping and idle', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.connected);
  await store.toggleSleep();
  assert.equal(mock.state.machine.state, 'sleeping');
  await until(() => store.state.machine.state === 'sleeping');
  await store.toggleSleep();
  assert.equal(mock.state.machine.state, 'idle');
});

test('flush toggles the flush state', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.connected && store.state.machine.state === 'idle');
  await store.flush();
  assert.equal(mock.state.machine.state, 'flush');
  await until(() => store.state.machine.state === 'flush');
  await store.flush();
  assert.equal(mock.state.machine.state, 'idle');
});

test('an empty install loads, and start still works', async (t) => {
  const { store, mock } = await setup(t, { seed: 'empty' });
  assert.equal(store.state.ready, true);
  assert.deepEqual(store.state.beans, []);
  assert.equal(store.state.beanId, null);
  store.adjust('grind', 1);
  assert.equal(store.state.workflow.context.grinderSetting, '0.5');
  await until(() => store.state.connected);
  await store.start();
  assert.equal(mock.state.machine.state, 'espresso');
});

test('a shot records a series, phases and boundaries, and keeps them afterwards', async (t) => {
  const { store } = await setup(t, { speed: 40 });
  await until(() => store.state.connected);
  await store.adjust('yield', -1);
  await store.start();
  await until(() => store.state.shot.running);
  await until(() => !store.state.shot.running, 6000);
  const shot = store.state.shot;
  assert.ok(shot.series.length > 50);
  assert.deepEqual(Object.keys(shot.series[0]), ['t', 'p', 'f', 'temp', 'w']);
  assert.deepEqual(shot.phases.map(p => p.name), ['프리인퓨전', '압력 상승', '추출']);
  assert.equal(shot.boundaries.length, 2);
  assert.ok(shot.boundaries[0] < shot.boundaries[1]);
  assert.ok(shot.series.at(-1).w > 30);
});

test('addBean registers, selects, and editBean and archiveBean update the workflow', async (t) => {
  const { store, mock } = await setup(t);
  await store.addBean({ roaster: '리브레', name: '에티오피아 구지', roast: 'Light' });
  const bean = store.state.beans.at(-1);
  assert.equal(store.state.beanId, bean.id);
  assert.equal(mock.state.workflow.context.coffeeName, '에티오피아 구지 (Light)');
  assert.equal(mock.state.batches.find(b => b.id === bean.batchId).roastLevel, 'Light');
  await store.editBean(bean.id, { roaster: '리브레', name: '구지', roast: 'Medium' });
  assert.equal(mock.state.workflow.context.coffeeName, '구지 (Medium)');
  await store.archiveBean(bean.id);
  assert.equal(store.state.beans.some(b => b.id === bean.id), false);
  assert.equal(store.state.beanId, null);
  assert.equal(mock.state.beans.find(b => b.id === bean.id).archived, true);
});

test('addGrinder registers with its step and selects it', async (t) => {
  const { store, mock } = await setup(t);
  await store.addGrinder({ model: 'Niche Zero', step: 1 });
  const g = store.state.grinders.at(-1);
  assert.deepEqual({ model: g.model, step: g.step }, { model: 'Niche Zero', step: 1 });
  assert.equal(mock.state.workflow.context.grinderId, g.id);
  assert.equal(mock.state.workflow.context.grinderModel, 'Niche Zero');
  store.adjust('grind', 1);
  assert.equal(store.state.workflow.context.grinderSetting, '3');
});
