import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startMock } from '../tools/mock-decaid.js';
import { createApi } from '../js/api.js';
import { createStore } from '../js/store.js';

const setup = async (t, { before, ...opts } = {}) => {
  const mock = await startMock({ port: 0, skinPort: null, ...opts });
  before?.(mock);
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
  assert.deepEqual(s.beans.find(b => b.id === s.beanId), { id: 'bean-1', roaster: 'COFFEE LIBRE', name: 'Dark Libre', roast: 'Dark', roastDate: null, country: '', processing: '', batchId: 'batch-1' });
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
  await store.runTool('flush');
  assert.equal(mock.state.machine.state, 'flush');
  await until(() => store.state.machine.state === 'flush');
  await store.runTool('flush');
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
  assert.deepEqual(Object.keys(shot.series[0]), ['t', 'p', 'f', 'temp', 'w', 'wf']);
  assert.ok(shot.series.some(d => d.wf > 1), 'weight flow from the scale is recorded');
  assert.equal(shot.series[0].wf, 0);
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
  assert.equal(mock.state.batches.find(b => b.id === bean.batchId).roastLevel, 'light', 'stored the way DYE2 stores it');
  await store.editBean(bean.id, { roaster: '리브레', name: '구지', roast: 'Medium Dark' });
  assert.equal(mock.state.workflow.context.coffeeName, '구지 (Medium Dark)');
  assert.equal(mock.state.batches.find(b => b.id === bean.batchId).roastLevel, 'medium-dark');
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
  assert.equal(store.state.workflow.context.grinderSetting, '2.8');
});

// ---- final review fixes ----
const slowPuts = (api, ms, log = []) => {
  const put = api.put;
  api.put = async (...a) => {
    if (a[0] === '/workflow') { await new Promise(r => setTimeout(r, ms)); const r = await put(...a); log.push('workflow'); return r; }
    log.push(a[0]);
    return put(...a);
  };
  return log;
};

test('a scheduled wake (schedIdle) counts as ready', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.connected);
  mock.control.setMachineState('schedIdle');
  await new Promise(r => setTimeout(r, 250)); // a few snapshots carry the new state
  assert.equal(store.status().text, '준비됨');
  assert.equal(store.status().canStart, true);
  await store.start();
  await until(() => mock.state.machine.state === 'espresso');
});

test('the shot clock ignores pre-shot heating and the tail after pouring', async (t) => {
  const { store, mock } = await setup(t, { speed: 40 });
  await until(() => store.state.connected);
  let early = 0, sawPrep = false, atDone = null, afterDone = null;
  store.subscribe((s) => {
    if (s.machine.state !== 'espresso') return;
    if (s.machine.substate === 'preparingForShot') { sawPrep = true; if (s.shot.series.length) early++; }
    if (s.machine.substate === 'pouringDone') { atDone ??= s.shot.series.length; afterDone = s.shot.series.length; }
  });
  await store.start();
  await until(() => store.state.shot.running);
  await until(() => !store.state.shot.running, 8000);
  assert.equal(sawPrep, true, 'mock went through preparingForShot');
  assert.equal(early, 0, 'no samples while heating');
  assert.ok(atDone > 0 && atDone === afterDone, `no samples after pouring is done (${atDone} → ${afterDone})`);
  assert.ok(store.state.shot.series[0].t < 0.05, 'clock starts at the first pour sample');
});

test('a choice shows at once, before Decaid has answered', async (t) => {
  const { store, api } = await setup(t);
  slowPuts(api, 200);
  const leva = store.state.profiles.find(p => p.title === "Damian's LM Leva");
  const saving = [store.selectProfile(leva.id)];
  assert.equal(store.state.workflow.profile.title, leva.title);
  assert.equal(store.state.profileId, leva.id);
  saving.push(store.selectBean('bean-2'));
  assert.equal(store.state.beanId, 'bean-2');
  await saving[0];
  assert.equal(store.state.beanId, 'bean-2', 'the answer to the first choice does not take back the second');
  await saving[1];
  assert.equal(store.state.workflow.profile.title, leva.title);
  assert.equal(store.state.beanId, 'bean-2');
});

test('a choice Decaid refuses is taken back', async (t) => {
  const { store, mock } = await setup(t);
  const was = store.state.workflow.profile.title;
  mock.control.failNext(/\/workflow$/);
  await store.selectProfile(store.state.profiles.find(p => p.title === "Damian's LM Leva").id);
  assert.equal(store.state.workflow.profile.title, was);
  assert.match(store.state.notice, /되돌렸/);
});

test('a refused change does not take back the choice made after it', async (t) => {
  const { store, mock, api } = await setup(t);
  const put = api.put; let n = 0;
  api.put = async (...a) => { if (a[0] === '/workflow' && ++n === 1) { await new Promise(r => setTimeout(r, 60)); throw new Error('refused'); } return put(...a); };
  store.adjust('dose', 1);
  const seen = new Set();
  const done = store.selectBean('bean-2');
  store.subscribe((s) => seen.add(s.beanId));
  await done;
  assert.deepEqual([...seen], ['bean-2']);
  assert.equal(mock.state.workflow.context.beanBatchId, store.state.beans.find(b => b.id === 'bean-2').batchId);
});

test('a tap during a profile change counts, on the new profile', async (t) => {
  const { store, mock, api } = await setup(t);
  slowPuts(api, 150);
  const leva = store.state.profiles.find(p => p.title === "Damian's LM Leva").id;
  const done = store.selectProfile(leva);
  await new Promise(r => setTimeout(r, 40));
  store.adjust('temp', 1);
  await done;
  await new Promise(r => setTimeout(r, 300));
  assert.equal(mock.state.workflow.profile.title, "Damian's LM Leva");
  assert.deepEqual(temps(mock.state.workflow.profile), [88.5, 88.5, 88.5, 88.5]);
  assert.equal(store.state.workflow.profile.title, "Damian's LM Leva");
});

test('start waits for a save that is still in flight', async (t) => {
  const { store, mock, api } = await setup(t);
  await until(() => store.state.connected);
  const log = slowPuts(api, 200);
  store.adjust('dose', 1);
  await new Promise(r => setTimeout(r, 80)); // debounce has fired, PUT is in flight
  await store.start();
  assert.deepEqual(log, ['workflow', '/machine/state/espresso']);
  assert.equal(mock.state.workflow.context.targetDoseWeight, 18.1);
});

test('a failed read of the remembered values does not wipe them on the next shot', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null, speed: 40 });
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api, { debounceMs: 30, noticeMs: 10000 });
  t.after(async () => { store.close(); await mock.close(); });
  mock.state.store['de1-glass/combos'] = { 'bean-2|Filter 3': { dose: 15 }, 'bean-3|Turbo Shot': { dose: 17 } };
  mock.control.failNext(/combos/);
  await store.load();
  await until(() => store.state.connected);
  await store.start();
  await until(() => 'bean-1|Turbo Shot' in mock.state.store['de1-glass/combos']);
  assert.deepEqual(Object.keys(mock.state.store['de1-glass/combos']).sort(), ['bean-1|Turbo Shot', 'bean-2|Filter 3', 'bean-3|Turbo Shot']);
});

test('load fails as a whole when the bean list cannot be read', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null });
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api);
  t.after(async () => { store.close(); await mock.close(); });
  mock.control.failNext(/\/beans$/);
  await assert.rejects(store.load());
  assert.equal(store.state.ready, false);
  await store.load();
  assert.equal(store.state.beans.length, 3);
});

test('start is held back briefly after a shot ends, and a stop right after start is ignored', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null });
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api, { debounceMs: 30, cooldownMs: 400, stopGuardMs: 300 });
  t.after(async () => { store.close(); await mock.close(); });
  await store.load();
  await until(() => store.state.connected);
  await store.start();
  await until(() => store.state.machine.state === 'espresso');
  await store.stop();
  assert.equal(mock.state.machine.state, 'espresso', 'double tap does not stop the shot');
  await new Promise(r => setTimeout(r, 320));
  await store.stop();
  await until(() => store.state.machine.state === 'idle');
  assert.equal(store.status().canStart, false);
  await store.start();
  assert.equal(mock.state.machine.state, 'idle', 'no second shot during the cooldown');
  await until(() => store.status().canStart, 1500);
});

// ---- typed values and settings plugin ----
test('set writes a typed value for each field', async (t) => {
  const { store, mock } = await setup(t);
  assert.equal(store.set('dose', '17,35'), true);
  assert.equal(store.set('yield', '40'), true);
  assert.equal(store.set('grind', ' 2.25 '), true);
  assert.equal(store.set('temp', '94.2'), true);
  assert.equal(store.state.workflow.context.targetDoseWeight, 17.4);
  assert.equal(store.state.workflow.context.targetYield, 40);
  assert.equal(store.state.workflow.context.grinderSetting, '2.25');
  assert.equal(store.state.tempDelta, 1.2);
  await until(() => mock.state.workflow.context.grinderSetting === '2.25');
  assert.deepEqual(temps(mock.state.workflow.profile), [94.2, 94.2, 94.2]);
  assert.equal(mock.state.workflow.context.targetDoseWeight, 17.4);
  assert.deepEqual(temps(mock.state.profiles[0].profile), [93, 93, 93]);
});

test('set refuses values that are not numbers or are out of range', async (t) => {
  const { store } = await setup(t);
  for (const [f, v] of [['dose', 'abc'], ['dose', ''], ['dose', '-1'], ['dose', '500'], ['yield', '1e9'], ['temp', '200'], ['temp', '105.5'], ['temp', 'x'], ['grind', '   ']]) {
    assert.equal(store.set(f, v), false, `${f}=${v}`);
  }
  assert.equal(store.state.workflow.context.targetDoseWeight, 18);
  assert.equal(store.state.tempDelta, 0);
});

test('the settings screen is offered only when its plugin is loaded', async (t) => {
  const a = await setup(t);
  assert.equal(a.store.state.settingsUi, false);
  const b = await setup(t, { settingsPlugin: true });
  assert.equal(b.store.state.settingsUi, true);
});

// ---- profile editor ----
const edited = (store, change) => { const p = structuredClone(store.state.workflow.profile); change(p); return p; };

test('saveProfile stores an edited default profile as a new one and selects it', async (t) => {
  const { store, mock } = await setup(t);
  const original = store.state.profileId;
  const res = await store.saveProfile(edited(store, (p) => { p.title = 'Turbo 7'; p.steps[1].pressure = 7; }));
  assert.deepEqual(res, { ok: true });
  assert.equal(mock.state.profiles.length, 4);
  assert.equal(mock.state.profiles.at(-1).parentId, original);
  assert.equal(mock.state.profiles[0].profile.steps[1].pressure, 9, 'the original is untouched');
  assert.equal(mock.state.workflow.profile.steps[1].pressure, 7);
  assert.equal(store.state.profiles.find(p => p.id === store.state.profileId).title, 'Turbo 7');
  assert.equal(store.state.tempDelta, 0);
});

test('saveProfile updates a profile of your own in place when the name is kept', async (t) => {
  const { store, mock } = await setup(t);
  await store.saveProfile(edited(store, (p) => { p.title = 'Mine'; p.steps[0].seconds = 11; }));
  const res = await store.saveProfile(edited(store, (p) => { p.steps[0].seconds = 9; }));
  assert.deepEqual(res, { ok: true });
  assert.equal(mock.state.profiles.length, 4, 'no second copy');
  assert.equal(mock.state.profiles.at(-1).profile.steps[0].seconds, 9);
  assert.equal(store.state.profiles.find(p => p.title === 'Mine').profile.steps[0].seconds, 9);
  assert.equal(mock.state.workflow.profile.steps[0].seconds, 9);
});

test('saveProfile refuses to overwrite a built-in profile or to reuse another name', async (t) => {
  const { store, mock } = await setup(t);
  assert.match((await store.saveProfile(edited(store, (p) => { p.steps[1].pressure = 7; }))).error, /기본 프로파일/);
  assert.match((await store.saveProfile(edited(store, (p) => { p.title = 'Filter 3'; }))).error, /이미/);
  assert.match((await store.saveProfile(edited(store, (p) => { p.title = '  '; }))).error, /이름/);
  assert.equal(mock.state.profiles.length, 3);
  assert.equal(mock.state.workflow.profile.steps[1].pressure, 9);
});

test('changing only the name of your own profile renames it', async (t) => {
  const { store, mock } = await setup(t);
  await store.saveProfile(edited(store, (p) => { p.title = 'Mine'; p.steps[0].seconds = 11; }));
  const mine = store.state.profileId;
  assert.deepEqual(await store.saveProfile(edited(store, (p) => { p.title = 'Renamed'; }), { sourceId: mine }), { ok: true });
  assert.deepEqual(mock.state.profiles.slice(3).map((p) => p.profile.title), ['Renamed']);
  assert.deepEqual(store.state.profiles.slice(3).map((p) => p.title), ['Renamed']);
  assert.match((await store.saveProfile(edited(store, (p) => { p.title = 'Filter 3'; }), { sourceId: mine })).error, /이미/);
});

test('saveProfile as a copy leaves your own original alone and refuses its name', async (t) => {
  const { store, mock } = await setup(t);
  await store.saveProfile(edited(store, (p) => { p.title = 'Mine'; p.steps[0].seconds = 11; }));
  const mine = store.state.profileId;
  const seconds = mock.state.profiles.at(-1).profile.steps[0].seconds;
  const change = (title) => edited(store, (p) => { p.title = title; p.steps[0].seconds = 9; });
  assert.match((await store.saveProfile(change('Mine'), { sourceId: mine, copy: true })).error, /다른 이름/);
  assert.equal(mock.state.profiles.length, 4);
  assert.deepEqual(await store.saveProfile(change('Mine (수정)'), { sourceId: mine, copy: true }), { ok: true });
  assert.equal(mock.state.profiles.length, 5);
  assert.equal(mock.state.profiles[3].profile.steps[0].seconds, seconds, 'the original keeps its steps');
  assert.equal(mock.state.profiles[4].parentId, mine);
});

test('a copy with nothing changed is refused: Decaid would hand the original back instead of storing it', async (t) => {
  const { store, mock } = await setup(t);
  const res = await store.saveProfile(edited(store, (p) => { p.title = 'Same'; }), { sourceId: store.state.profileId, copy: true });
  assert.match(res.error, /값이 똑같은/);
  assert.equal(mock.state.profiles.length, 3);
  assert.equal(store.state.profiles.length, 3, 'no made-up entry in the list');
});

test('saveProfile changes the profile that was opened, not the one in use', async (t) => {
  const { store, mock } = await setup(t);
  await store.saveProfile(edited(store, (p) => { p.title = 'Mine'; p.steps[0].seconds = 11; }));
  const mine = store.state.profileId;
  await store.saveProfile(edited(store, (p) => { p.title = 'Other'; p.steps[0].seconds = 12; }), { sourceId: mine, copy: true });
  const profile = structuredClone(store.state.profiles.find((p) => p.id === mine).profile);
  profile.steps[0].seconds = 9;
  assert.deepEqual(await store.saveProfile(profile, { sourceId: mine }), { ok: true });
  assert.equal(mock.state.profiles.length, 5, 'no extra copy');
  assert.equal(mock.state.profiles[3].profile.steps[0].seconds, 9);
  assert.notEqual(mock.state.profiles[4].profile.steps[0].seconds, 9, 'the one that was in use is untouched');
});

test('of two profiles with one name, the one whose steps are in use counts as current', async (t) => {
  const { store, mock } = await setup(t);
  const twin = structuredClone(mock.state.profiles[0]);
  twin.id = 'twin'; twin.profile.steps[0].seconds = 17;
  mock.state.profiles.push(twin);
  await store.load();
  await store.selectProfile('twin');
  assert.equal(store.state.profileId, 'twin');
});

test('removeGrinder hides it, and clears the workflow when it was the one in use', async (t) => {
  const { store, mock } = await setup(t);
  await store.addGrinder({ model: 'Niche Zero', step: 1 });
  const g = store.state.grinders.at(-1);
  assert.equal(mock.state.workflow.context.grinderId, g.id);
  await store.removeGrinder(g.id);
  assert.equal(store.state.grinders.some((x) => x.id === g.id), false);
  assert.equal(mock.state.grinders.find((x) => x.id === g.id).archived, true);
  assert.equal(mock.state.workflow.context.grinderId, null);
  assert.equal(mock.state.workflow.context.grinderModel, null);
  await store.removeGrinder('grinder-1');
  assert.equal(store.state.grinders.length, 0);
});

test('editGrinder changes the name and the step of +/-', async (t) => {
  const { store, mock } = await setup(t);
  await store.addGrinder({ model: 'Niche', step: 1.8 });
  const g = store.state.grinders.at(-1);
  await store.editGrinder(g.id, { model: 'Niche Zero', step: 0.5 });
  assert.deepEqual(store.state.grinders.at(-1), { id: g.id, model: 'Niche Zero', step: 0.5 });
  assert.equal(mock.state.grinders.at(-1).settingSmallStep, 0.5);
  assert.equal(mock.state.workflow.context.grinderModel, 'Niche Zero');
});

test('setTool saves one value of flush, hot water or steam, and refuses values outside the ranges', async (t) => {
  const { store, mock } = await setup(t);
  assert.equal(await store.setTool('flush', 'duration', '5'), true);
  assert.equal(await store.setTool('flush', 'flow', '4,5'), true);
  assert.deepEqual(mock.state.workflow.rinseData, { targetTemperature: 90, duration: 5, flow: 4.5 });
  assert.equal(await store.setTool('water', 'volume', '120'), true);
  assert.equal(await store.setTool('water', 'targetTemperature', '85'), true);
  assert.deepEqual(mock.state.workflow.hotWaterData, { targetTemperature: 85, duration: 30, volume: 120, flow: 10 });
  assert.equal(await store.setTool('steam', 'flow', '1.2'), true);
  assert.equal(await store.setTool('steam', 'targetTemperature', '160'), true);
  assert.deepEqual(mock.state.workflow.steamSettings, { targetTemperature: 160, duration: 50, flow: 1.2 });
  for (const [kind, field, bad] of [['flush', 'duration', '61'], ['flush', 'duration', '0'], ['flush', 'duration', '5.5'], ['flush', 'flow', '9'], ['flush', 'flow', 'x'],
    ['water', 'volume', '300'], ['water', 'targetTemperature', '120'], ['steam', 'targetTemperature', '100'], ['steam', 'flow', '3'], ['nope', 'flow', '1'], ['flush', 'nope', '1']]) {
    assert.equal(await store.setTool(kind, field, bad), false, `${kind}.${field}=${bad}`);
  }
  assert.deepEqual(mock.state.workflow.rinseData, { targetTemperature: 90, duration: 5, flow: 4.5 });
});

test('runTool starts flush, hot water or steam from idle and stops it when it is running', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.status().canFlush);
  for (const [kind, state] of [['flush', 'flush'], ['water', 'hotWater'], ['steam', 'steam']]) {
    await store.runTool(kind);
    assert.equal(mock.state.machine.state, state);
    await until(() => store.state.machine.state === state);
    await store.runTool(kind);
    assert.equal(mock.state.machine.state, 'idle');
    await until(() => store.status().canFlush);
  }
});

test('choosing another profile clears the last shot so its preview can be shown', async (t) => {
  const { store } = await setup(t, { speed: 20 });
  await until(() => store.status().canStart);
  await store.start();
  await until(() => store.state.shot.series.length > 5);
  await new Promise((r) => setTimeout(r, 800));
  await store.stop();
  await until(() => store.state.machine.state === 'idle');
  assert.ok(store.state.shot.series.length > 0, 'the shot stays on screen after it ends');
  await store.selectProfile(store.state.profiles.find((p) => p.id !== store.state.profileId).id);
  assert.equal(store.state.shot.series.length, 0);
  assert.equal(store.state.shot.phases.length, 0);
});

test('a machine with group-head buttons: start and flush are left to the buttons, stop still works', async (t) => {
  const { store, mock } = await setup(t, { ghc: true });
  assert.equal(store.state.ghc, true);
  await until(() => store.status().text === '준비됨');
  assert.equal(store.status().canStart, false);
  assert.equal(store.status().canFlush, false);
  await store.start();
  await store.runTool('flush');
  assert.equal(mock.state.machine.state, 'idle');
  mock.control.setMachineState('flush'); // the button on the group head
  await until(() => store.state.machine.state === 'flush');
  await store.runTool('flush');
  await until(() => mock.state.machine.state === 'idle');
});

test('a machine without group-head buttons starts from the screen', async (t) => {
  const { store } = await setup(t);
  assert.equal(store.state.ghc, false);
  await until(() => store.status().canStart === true);
});

test('Visualizer settings are read, and saved without sending an empty password', async (t) => {
  const { store, mock } = await setup(t);
  assert.deepEqual(store.state.visualizer, { auto: true, username: 'me@example.com', passwordSet: true });
  assert.deepEqual(await store.saveVisualizer({ auto: false, username: 'you@example.com', password: '' }), { ok: true });
  assert.deepEqual(mock.state.visualizer, { AutoUpload: false, Username: 'you@example.com', Password: 'secret' });
  assert.equal(store.state.visualizerAuto, false);
  assert.deepEqual(await store.saveVisualizer({ auto: true, username: 'you@example.com', password: 'new' }), { ok: true });
  assert.equal(mock.state.visualizer.Password, 'new');
});

test('saving Visualizer settings reports when Decaid asks for authorisation', async (t) => {
  const { store, mock } = await setup(t, { protect: true });
  const res = await store.saveVisualizer({ auto: false, username: 'x', password: '' });
  assert.match(res.error, /Plugins/);
  assert.equal(mock.state.visualizer.AutoUpload, true);
});

test('a bean carries the DYE2 details: roast date, origin and processing, shared through Decaid', async (t) => {
  const { store, mock } = await setup(t);
  await store.addBean({ roaster: '리브레', name: '구지', roast: 'Light', roastDate: '2026-11-20', country: '에티오피아', processing: 'washed' });
  const bean = store.state.beans.at(-1);
  assert.deepEqual({ roastDate: bean.roastDate, country: bean.country, processing: bean.processing }, { roastDate: '2026-11-20', country: '에티오피아', processing: 'washed' });
  const stored = mock.state.beans.find(b => b.id === bean.id);
  assert.equal(stored.country, '에티오피아');
  assert.equal(stored.processing, 'washed');
  assert.equal(mock.state.batches.find(b => b.id === bean.batchId).roastDate, '2026-11-20T00:00:00Z');
  // clearing a detail clears it in Decaid too
  await store.editBean(bean.id, { roaster: '리브레', name: '구지', roast: 'Light', roastDate: '', country: '', processing: 'natural' });
  assert.equal(mock.state.beans.find(b => b.id === bean.id).country, null);
  assert.equal(mock.state.beans.find(b => b.id === bean.id).processing, 'natural');
  assert.equal(mock.state.batches.find(b => b.id === bean.batchId).roastDate, null);
});

test('beans entered in DYE2 are read with their details', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null });
  Object.assign(mock.state.beans[1], { country: 'Brazil', processing: 'natural' });
  Object.assign(mock.state.batches[1], { roastLevel: 'medium-dark', roastDate: '2026-11-02T00:00:00Z' });
  const store = createStore(createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket }), { debounceMs: 30 });
  t.after(async () => { store.close(); await mock.close(); });
  await store.load();
  const b = store.state.beans.find((x) => x.id === 'bean-2');
  assert.deepEqual({ roast: b.roast, roastDate: b.roastDate, country: b.country, processing: b.processing }, { roast: 'Medium Dark', roastDate: '2026-11-02', country: 'Brazil', processing: 'natural' });
});

test('the tablet charging rule is read and can be stepped through', async (t) => {
  const { store, mock } = await setup(t);
  assert.equal(store.state.charging, 'balanced');
  await store.nextCharging();
  assert.equal(store.state.charging, 'longevity');
  assert.equal(mock.state.settings.chargingMode, 'longevity');
  await store.nextCharging();
  await store.nextCharging();
  assert.equal(mock.state.settings.chargingMode, 'disabled', 'disabled means the machine always charges the tablet');
});

test('the temperature can be set below 60, down to 0 as in the classic app', async (t) => {
  const { store, mock } = await setup(t);
  assert.equal(store.set('temp', '40'), true);
  await until(() => mock.state.workflow.profile.steps.every((s) => s.temperature === 40));
  assert.equal(store.set('temp', '0'), true);
  store.adjust('temp', -1);
  await until(() => mock.state.workflow.profile.steps.every((s) => s.temperature === 0));
  assert.equal(store.state.workflow.profile.steps[0].temperature, 0, 'never below zero');
});

test('the tank is calibrated from the level the user reports and remembered', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.water === 45.2);
  assert.equal(store.state.tankFull, null);
  assert.equal(await store.calibrateTank('90'), true);
  assert.equal(store.state.tankFull, 50.2);
  await until(() => mock.state.store['de1-glass/tank']?.fullMm === 50.2);
  assert.equal(await store.calibrateTank('3'), false);
  assert.equal(store.state.tankFull, 50.2);
});

test('the level at which the machine asks for water is read and set', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.refill === 10);
  assert.equal(await store.setRefill('7.9'), true);
  assert.equal(mock.state.water.refillLevel, 7, 'whole millimetres, as Decaid sends them on');
  await until(() => store.state.refill === 7);
  for (const bad of ['2', '41', '', 'x', null]) assert.equal(await store.setRefill(bad), false, String(bad));
  assert.equal(mock.state.water.refillLevel, 7);
  mock.control.failNext(/waterLevels/);
  assert.equal(await store.setRefill('5'), null, 'refused by Decaid');
  assert.equal(store.state.refill, 7, 'and the old level still shows');
});

test('a stored tank calibration is loaded', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null });
  mock.state.store['de1-glass/tank'] = { fullMm: 48.4 };
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api, { debounceMs: 30 });
  t.after(async () => { store.close(); await mock.close(); });
  await store.load();
  assert.equal(store.state.tankFull, 48.4);
});

// ---- the beans chosen last ----
const RECENT = 'de1-glass/recent-beans';
const manyBeans = (mock, n = 12) => {
  for (let i = 4; i <= n; i++) {
    mock.state.beans.push({ id: `bean-${i}`, roaster: 'Roaster', name: `Bean ${i}`, archived: false });
    mock.state.batches.push({ id: `batch-${i}`, beanId: `bean-${i}`, roastLevel: null, archived: false });
  }
};
const shotOf = (context) => ({ id: 'shot', timestamp: '2026-12-01T00:00:00Z', workflow: { context } });

test('choosing a bean is remembered as the latest one, across a reload', async (t) => {
  const { store, mock } = await setup(t);
  assert.deepEqual(store.state.recentBeans, ['bean-1'], 'the bean in use counts');
  await store.selectBean('bean-3');
  assert.deepEqual(store.state.recentBeans, ['bean-3', 'bean-1']);
  await until(() => mock.state.store[RECENT]?.ids?.[0] === 'bean-3');
  const again = createStore(createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket }));
  t.after(() => again.close());
  await again.load();
  assert.deepEqual(again.state.recentBeans, ['bean-3', 'bean-1']);
});

test('a bean that could not be chosen is not remembered', async (t) => {
  const { store, mock } = await setup(t);
  mock.control.failNext(/workflow/);
  await store.selectBean('bean-3');
  assert.deepEqual(store.state.recentBeans, ['bean-1']);
});

test('the first time, the beans of the latest shots count as chosen last', async (t) => {
  const { store, mock } = await setup(t, { before: (m) => {
    manyBeans(m);
    m.state.shots = [
      shotOf({ beanBatchId: 'batch-9' }), shotOf({ beanBatchId: 'batch-9' }),
      shotOf({ beanBatchId: null, coffeeName: 'Bean 7', coffeeRoaster: 'Roaster' }), // an older record without the link
      shotOf({ beanBatchId: 'batch-gone', coffeeName: 'Unknown' }), shotOf(undefined), shotOf({ beanBatchId: 'batch-4' }),
    ];
  } });
  await until(() => store.state.recentBeans.length === 4);
  assert.deepEqual(store.state.recentBeans, ['bean-1', 'bean-9', 'bean-7', 'bean-4']);
  await until(() => mock.state.store[RECENT]?.ids?.length === 4);
  const again = createStore(createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket }));
  t.after(() => again.close());
  await again.load();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(mock.state.shotReads, 1, 'the shots are read only that once');
});

test('remembered beans that could not be read are not written over', async (t) => {
  const { store, mock } = await setup(t, { before: (m) => { m.state.store[RECENT] = { ids: ['bean-2'] }; m.control.failNext(/recent-beans/); } });
  await store.selectBean('bean-3');
  await until(() => mock.state.store[RECENT].ids[0] === 'bean-3');
  assert.deepEqual(mock.state.store[RECENT].ids, ['bean-3', 'bean-1', 'bean-2']);
});

test('profiles can be hidden in Decaid and shown again, the built-in ones too, but not the one in use', async (t) => {
  const { store, mock } = await setup(t);
  mock.state.profiles[1].isDefault = true;
  const [used, other, third] = store.state.profiles.map((p) => p.id);
  assert.equal(store.state.profileId, used);
  assert.equal(await store.showProfiles([used, other, third], false), 2);
  assert.deepEqual(store.state.profiles.map((p) => p.id), [used]);
  assert.equal(mock.state.profiles.find((p) => p.id === other).visibility, 'hidden');
  assert.deepEqual((await store.hiddenProfiles()).map((p) => p.id).sort(), [other, third].sort());
  assert.equal(await store.showProfiles([other], true), 1);
  assert.deepEqual(store.state.profiles.map((p) => p.id), [used, other]);
  assert.equal(mock.state.profiles.find((p) => p.id === other).visibility, 'visible');
  assert.deepEqual((await store.hiddenProfiles()).map((p) => p.id), [third]);
});
test('a profile that could not be hidden stays in the list, and that is said', async (t) => {
  const { store, mock } = await setup(t);
  const [, other, third] = store.state.profiles.map((p) => p.id);
  mock.control.failNext(/visibility/);
  assert.equal(await store.showProfiles([other, third], false), 1);
  assert.equal(store.state.profiles.some((p) => p.id === other), true);
  assert.equal(store.state.profiles.some((p) => p.id === third), false);
  assert.match(store.state.notice, /1개/);
});
test('saving something equal to a hidden profile says where it is', async (t) => {
  const { store } = await setup(t);
  const other = store.state.profiles[1];
  await store.showProfiles([other.id], false);
  const result = await store.saveProfile({ ...structuredClone(other.profile), title: 'New name' }, { copy: true });
  assert.match(result.error, /숨김/);
});

// ---- flow calibration, by profile ----
const FLOWCAL = 'de1-glass/flow-cal';
const pause = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const calSetup = async (t, before) => {
  const got = await setup(t, { before: (m) => { m.state.flowCal = 0.95; before?.(m); } });
  await until(() => got.store.state.connected);
  await pause();
  return got;
};

test('the machine\'s flow calibration is left alone until something was saved here', async (t) => {
  const { store, mock } = await calSetup(t);
  await store.selectProfile(store.state.profiles[1].id);
  await pause();
  assert.deepEqual(mock.state.flowWrites, []);
});
test('a value for one profile is used with it, and the value from before with the others', async (t) => {
  const { store, mock } = await calSetup(t);
  const [turbo, other] = store.state.profiles;
  assert.deepEqual(await store.saveFlowCal(0.9, turbo.title), { ok: true });
  assert.equal(mock.state.flowCal, 0.9, 'in use at once: it is the profile of the moment');
  assert.equal(mock.state.store[FLOWCAL].base, 0.95, 'the value found on the machine is the one for the rest');
  await store.selectProfile(other.id);
  await until(() => mock.state.flowCal === 0.95);
  await store.selectProfile(turbo.id);
  await until(() => mock.state.flowCal === 0.9);
  const again = createStore(createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket }));
  t.after(() => again.close());
  mock.state.flowCal = 1;            // for example after the machine was off
  await again.load();
  await until(() => mock.state.flowCal === 0.9);
});
test('a value for a profile not in use waits until that is chosen; a general one leaves the profile\'s own', async (t) => {
  const { store, mock } = await calSetup(t);
  const [turbo, other] = store.state.profiles;
  await store.saveFlowCal(0.8, other.title);
  assert.equal(mock.state.flowCal, 0.95);
  await store.saveFlowCal(1.1, null);
  assert.equal(mock.state.flowCal, 1.1);
  await store.selectProfile(other.id);
  await until(() => mock.state.flowCal === 0.8);
  assert.deepEqual(await store.clearFlowCal(other.title), { ok: true });
  assert.equal(mock.state.flowCal, 1.1);
  assert.equal(store.state.workflow.profile.title === turbo.title, false);
});
test('the machine is not asked for its calibration again with every changed value', async (t) => {
  const { store, api, mock } = await calSetup(t);
  const [turbo, other] = store.state.profiles;
  await store.saveFlowCal(0.9, turbo.title);
  let asked = 0; const get = api.get; api.get = (p) => { if (p === '/machine/calibration') asked++; return get(p); };
  for (const field of ['dose', 'yield', 'grind', 'temp']) { store.adjust(field, 1); await pause(80); }
  await store.selectBean('bean-2');
  await pause();
  assert.equal(asked, 0);
  await store.selectProfile(other.id);
  await until(() => mock.state.flowCal === 0.95);
  mock.state.flowCal = 1.3;          // changed elsewhere: noticed at the next rest
  mock.control.setMachineState('sleeping');
  await until(() => store.state.machine.state === 'sleeping');
  mock.control.setMachineState('idle');
  await until(() => mock.state.flowCal === 0.95);
});
test('nothing is written to the machine while it brews; it follows when it rests', async (t) => {
  const { store, mock } = await calSetup(t);
  const [turbo, other] = store.state.profiles;
  await store.saveFlowCal(0.8, other.title);
  mock.control.setMachineState('espresso');
  await until(() => store.state.machine.state === 'espresso');
  assert.match((await store.saveFlowCal(0.7, turbo.title)).error, /쉬고/);
  await store.selectProfile(other.id);
  await pause();
  assert.equal(mock.state.flowCal, 0.95);
  mock.control.setMachineState('idle');
  await until(() => mock.state.flowCal === 0.8);
  assert.ok(mock.state.flowWrites.every((w) => w.during === 'idle'));
});
test('a refused save changes nothing', async (t) => {
  const { store, mock } = await calSetup(t);
  const { title } = store.state.profiles[0];
  assert.match((await store.saveFlowCal(3, title)).error, /0\.35/);
  mock.control.failNext(/store\/de1-glass\/flow-cal/);
  assert.ok((await store.saveFlowCal(0.9, title)).error);
  await pause();
  assert.deepEqual(mock.state.flowWrites, []);
  assert.deepEqual(store.state.flowCal.profiles, {});
  mock.control.setMachineConnected(false);
  await until(() => !store.state.connected);
  assert.match((await store.saveFlowCal(0.9, title)).error, /연결/);
});
test('stored values that could not be read are not written over', async (t) => {
  const { store, mock } = await calSetup(t, (m) => { m.state.store[FLOWCAL] = { base: 0.95, profiles: { Elsewhere: 0.7 } }; m.control.failNext(/flow-cal/); });
  await store.saveFlowCal(0.9, store.state.profiles[0].title);
  assert.equal(mock.state.store[FLOWCAL].profiles.Elsewhere, 0.7);
});
test('while the automatic plugin looks after the calibration this skin keeps off it', async (t) => {
  const { store, mock } = await calSetup(t, (m) => {
    m.state.plugins.push({ id: 'auto-flow-cal.reaplugin', loaded: true }); m.state.autoFlowCal = { Enabled: true };
    m.state.store[FLOWCAL] = { base: 0.8, profiles: {} };
  });
  await pause();
  assert.match((await store.saveFlowCal(0.9, null)).error, /플러그인/);
  assert.deepEqual(mock.state.flowWrites, []);
  mock.state.autoFlowCal = { Enabled: false };
  await store.readFlowCal();
  assert.deepEqual(await store.saveFlowCal(0.9, null), { ok: true });
});
test('renaming a profile keeps its flow calibration', async (t) => {
  const { store, mock } = await calSetup(t, (m) => { m.state.profiles[0].isDefault = false; });
  const { title, id, profile } = store.state.profiles[0];
  await store.saveFlowCal(0.9, title);
  assert.deepEqual(await store.saveProfile({ ...structuredClone(profile), title: 'New name' }, { sourceId: id }), { ok: true });
  assert.deepEqual(store.state.flowCal.profiles, { 'New name': 0.9 });
  await until(() => mock.state.store[FLOWCAL].profiles['New name'] === 0.9);
  await pause();
  assert.equal(mock.state.flowCal, 0.9);
});
test('shots of the old app are listed too, their value stays unknown; a missing value is only assumed while it cannot have changed', async (t) => {
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const one = (id, h, machine) => ({ id, timestamp: at(h), measurements: [], workflow: { profile: { title: 'Turbo Shot' }, machine } });
  const { store } = await calSetup(t, (m) => { m.state.shots = [one('new', 1, { flowCalibration: 0.88 }), one('plain', 2), one('de1app-123', 3)]; });
  assert.deepEqual((await store.flowShots()).map((x) => x.id), ['new', 'plain', 'de1app-123']);
  assert.deepEqual((await store.flowShots()).map((x) => x.known), [true, true, false], 'told without reading the whole shot');
  assert.deepEqual((({ used, assumed }) => ({ used, assumed }))(await store.flowShot('de1app-123')), { used: null, assumed: false }, 'the old app may have had another value');
  assert.deepEqual((({ used, assumed }) => ({ used, assumed }))(await store.flowShot('new')), { used: 0.88, assumed: false });
  assert.deepEqual((({ used, assumed }) => ({ used, assumed }))(await store.flowShot('plain')), { used: 0.95, assumed: true });
  await store.saveFlowCal(0.9, null);
  assert.equal((await store.flowShot('plain')).used, null);
});
test('the plugin as Decaid ships it, there but never switched on, does not stand in the way', async (t) => {
  const { store } = await calSetup(t, (m) => {
    m.state.plugins.push({ id: 'auto-flow-cal.reaplugin', loaded: true, settings: { Enabled: { type: 'boolean', default: false } } });
    m.state.autoFlowCal = {}; // Decaid reports only what was ever saved
  });
  assert.deepEqual(await store.saveFlowCal(0.9, null), { ok: true });
});
test('the skin opened in the middle of a shot does not touch the calibration before the shot is over', async (t) => {
  const { mock } = await calSetup(t, (m) => { m.state.store[FLOWCAL] = { base: 0.8, profiles: {} }; m.control.setMachineState('espresso'); });
  await until(() => mock.state.flowCal === 0.8, 60000);
  assert.ok(mock.state.flowWrites.every((w) => w.during === 'idle'), JSON.stringify(mock.state.flowWrites));
});
test('as long as the machine has not said what it is doing, its calibration is not written', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null });
  mock.state.flowCal = 0.95;
  mock.state.store[FLOWCAL] = { base: 0.8, profiles: {} };
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  let tell = null;
  const stream = api.stream;
  api.stream = (path, fn, ...rest) => (path === '/machine/snapshot' ? ((tell = fn), () => {}) : stream(path, fn, ...rest));
  const store = createStore(api);
  t.after(async () => { store.close(); await mock.close(); });
  await store.load();
  await until(() => store.state.connected);
  await pause(200);
  assert.deepEqual(mock.state.flowWrites, []);
  tell({ timestamp: new Date().toISOString(), state: { state: 'idle', substate: 'idle' } });
  await until(() => mock.state.flowCal === 0.8);
});

// ---- the result of a shot ----
// pulls a shot from the group head and stops it once some coffee is in the cup
const pull = async (store, mock) => {
  await until(() => store.state.connected && store.state.scale.connected);
  mock.control.setMachineState('espresso');
  await until(() => store.state.shot.series.at(-1)?.w > 5, 8000);
  mock.control.setMachineState('idle');
  await until(() => !store.state.shot.running);
};

test('the result keeps the plan the shot was pulled with, whatever is set for the next one', async (t) => {
  const { store, mock } = await setup(t, { speed: 20, ghc: true });
  await pull(store, mock);
  store.adjust('dose', 1); store.adjust('yield', 1); store.adjust('temp', 1);
  const { plan } = store.state.shot;
  assert.deepEqual([plan.dose, plan.goal], [18, 36]);
  assert.deepEqual(plan.steps.map((s) => s.temperature), [93, 93, 93]);
});

test('the final weight takes in the last drops, and never the cup being taken away', async (t) => {
  const { store, mock } = await setup(t, { speed: 20, ghc: true });
  await pull(store, mock);
  const ended = store.state.shot.final;
  assert.ok(ended > 5);
  const reads = async (w) => { mock.state.scale.weight = w; await until(() => store.state.scale.weight === w); };
  await reads(ended + 2);
  assert.equal(store.state.shot.final, ended + 2);
  await reads(0);
  assert.equal(store.state.shot.final, ended + 2);
  await reads(ended + 200);
  assert.equal(store.state.shot.final, ended + 2, 'something put on the scale is not coffee');
});

test('without a scale there is no final weight', async (t) => {
  const { store, mock } = await setup(t, { speed: 20, ghc: true });
  await until(() => store.state.connected && store.state.scale.connected);
  mock.control.setMachineState('espresso');
  await until(() => store.state.shot.series.length > 3, 8000);
  mock.control.setScaleConnected(false);
  await until(() => !store.state.scale.connected);
  await until(() => store.state.shot.series.at(-1).w === null);
  mock.control.setMachineState('idle');
  await until(() => !store.state.shot.running);
  assert.equal(store.state.shot.final, null);
});

test('another bean clears the result; the same bean again keeps it', async (t) => {
  const { store, mock } = await setup(t, { speed: 20, ghc: true });
  await pull(store, mock);
  await store.selectBean('bean-1');
  assert.ok(store.state.shot.series.length > 0);
  await store.selectBean('bean-2');
  assert.equal(store.state.shot.series.length, 0);
  assert.equal(store.state.shot.plan, null);
});

// ---- found in the check of the whole skin ----
test('of several bags of a bean the one changed last counts, and the one in use when it is another', async (t) => {
  const before = (mock) => mock.state.batches.push(
    { id: 'june', beanId: 'bean-2', roastLevel: 'light', roastDate: '2026-06-01T00:00:00Z', archived: false, updatedAt: 1 },
    { id: 'december', beanId: 'bean-2', roastLevel: 'dark', roastDate: '2026-12-01T00:00:00Z', archived: false, updatedAt: 2 });
  const { store, mock } = await setup(t, { before });
  await store.selectBean('bean-2');
  assert.equal(mock.state.workflow.context.beanBatchId, 'december');
  assert.equal(store.state.beans.find((b) => b.id === 'bean-2').roastDate, '2026-12-01');

  mock.state.workflow.context.beanBatchId = 'june'; // chosen in DYE2
  await store.resync();
  assert.equal(store.state.beanId, 'bean-2');
  assert.equal(store.state.beans.find((b) => b.id === 'bean-2').roastDate, '2026-06-01');
  await store.editBean('bean-2', { roaster: '모모스', name: '에스쇼콜라', roast: 'Medium', roastDate: '2026-06-02' });
  assert.equal(mock.state.batches.find((b) => b.id === 'june').roastDate, '2026-06-02T00:00:00Z');
  assert.equal(mock.state.batches.find((b) => b.id === 'december').roastLevel, 'dark', 'the other bag is left alone');
});

test('a bean without a bag can be chosen and remembers its own values', async (t) => {
  const { store } = await setup(t, { speed: 40, before: (mock) => { mock.state.batches = mock.state.batches.filter((b) => b.beanId === 'bean-1'); } });
  await until(() => store.state.connected);
  await store.selectBean('bean-2');
  assert.equal(store.state.beanId, 'bean-2');
  store.set('grind', '5');
  await store.start();
  await until(() => store.state.shot.running);
  await new Promise((r) => setTimeout(r, 750));
  await store.stop();
  await until(() => !store.state.shot.running);
  await store.selectBean('bean-3');
  store.set('grind', '9');
  await store.selectBean('bean-2');
  assert.equal(store.state.workflow.context.grinderSetting, '5');
});

const remember = (combos) => (mock) => { mock.state.store['de1-glass/combos'] = combos; };
const mine = (mock, change = {}) => {
  const profile = structuredClone(mock.state.profiles[0].profile);
  Object.assign(profile, { title: 'Mine' }, change);
  profile.steps[0].seconds = 11;
  mock.state.profiles.push({ id: 'profile:mine', profile, isDefault: false, visibility: 'visible' });
};

test('editing the profile in use does not add its remembered temperature a second time', async (t) => {
  const before = (mock) => { mine(mock); remember({ 'bean-1|Mine': { tempDelta: 1, grinderSetting: '2' }, 'bean-2|Mine': { tempDelta: 2 } })(mock); };
  const { store, mock } = await setup(t, { before });
  await store.selectProfile('profile:mine');
  assert.deepEqual(temps(store.state.workflow.profile), [94, 94, 94]);
  const changed = structuredClone(store.state.workflow.profile); // the editor opens with what is on the main screen
  changed.steps[0].seconds = 9;
  assert.deepEqual(await store.saveProfile(changed), { ok: true });
  await store.selectProfile(store.state.profileId);
  assert.deepEqual(temps(mock.state.workflow.profile), [94, 94, 94]);
  assert.equal(mock.state.store['de1-glass/combos']['bean-2|Mine'].tempDelta, 1, 'the other bean keeps its 95');
});

test('a renamed profile keeps what was remembered with it', async (t) => {
  const before = (mock) => { mine(mock); remember({ 'bean-1|Mine': { tempDelta: 0, grinderSetting: '3.3', yield: 41 } })(mock); };
  const { store, mock } = await setup(t, { before });
  await store.selectProfile('profile:mine');
  const renamed = { ...structuredClone(store.state.workflow.profile), title: 'New name' };
  assert.deepEqual(await store.saveProfile(renamed), { ok: true });
  assert.deepEqual(Object.keys(mock.state.store['de1-glass/combos']), ['bean-1|New name']);
  await store.selectBean('bean-2'); store.set('grind', '7'); store.set('yield', '30');
  await store.selectBean('bean-1');
  assert.equal(store.state.workflow.context.grinderSetting, '3.3');
  assert.equal(store.state.workflow.context.targetYield, 41);
});

test('a profile without a goal weight does not stop at the weight of the one before', async (t) => {
  const { store, mock } = await setup(t, { before: (mock) => mine(mock, { target_weight: 0 }) });
  assert.equal(store.state.workflow.context.targetYield, 36);
  await store.selectProfile('profile:mine');
  assert.equal(mock.state.workflow.context.targetYield, 0);
});

test('a goal weight changed in the editor is the one the shot stops at; otherwise the main screen keeps its own', async (t) => {
  const { store, mock } = await setup(t, { before: (mock) => mine(mock, { target_weight: 36 }) });
  await store.selectProfile('profile:mine');
  store.set('yield', '40');
  const save = (change) => { const p = structuredClone(store.state.workflow.profile); change(p); return store.saveProfile(p); };
  await save((p) => { p.steps[0].seconds = 9; });
  assert.equal(mock.state.workflow.context.targetYield, 40);
  await save((p) => { p.target_weight = 45; });
  assert.equal(mock.state.workflow.context.targetYield, 45);
});

test('a profile edited from the list while another is in use comes with its own goal weight', async (t) => {
  const { store, mock } = await setup(t, { before: (mock) => mine(mock, { target_weight: 50 }) });
  const p = structuredClone(mock.state.profiles.at(-1).profile);
  p.steps[0].seconds = 9;
  assert.deepEqual(await store.saveProfile(p, { sourceId: 'profile:mine' }), { ok: true });
  assert.equal(mock.state.workflow.context.targetYield, 50);
});

test('touching the screen tells Decaid someone is there, once in a while and not while the machine sleeps', async (t) => {
  const { store, mock } = await setup(t);
  await until(() => store.state.connected);
  store.touched(); store.touched(); store.touched();
  await until(() => mock.state.heartbeats === 1);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(mock.state.heartbeats, 1);
});

test('a workflow changed elsewhere is read again, but never over a value still on its way', async (t) => {
  const { store, mock } = await setup(t);
  mock.state.workflow.profile = structuredClone(mock.state.profiles[1].profile);
  await store.resync();
  assert.equal(store.state.workflow.profile.title, mock.state.profiles[1].profile.title);
  store.adjust('dose', 1);
  const dose = store.state.workflow.context.targetDoseWeight;
  await store.resync();
  assert.equal(store.state.workflow.context.targetDoseWeight, dose);
});

test('another grinder does not keep the burrs of the one before', async (t) => {
  const { store, mock } = await setup(t, { before: (mock) => { Object.assign(mock.state.workflow.context, { grinderId: 'another', grinderBurrs: 'SSP' }); } });
  await store.selectGrinder('grinder-1');
  assert.equal(mock.state.workflow.context.grinderBurrs, null);
});

test('no step may go above 105 degrees', async (t) => {
  const { store } = await setup(t, { before: (mock) => { mock.state.workflow.profile.steps[1].temperature = 103; mock.state.profiles[0].profile.steps[1].temperature = 103; } });
  assert.equal(store.set('temp', '96'), false);
  assert.equal(store.set('temp', '95'), true);
  store.adjust('temp', 1);
  assert.equal(Math.max(...temps(store.state.workflow.profile)), 105);
});

test('a bean whose bag could not be stored is there once, and a tool that could not be saved is told apart from a wrong value', async (t) => {
  const { store, mock } = await setup(t);
  mock.control.failNext(/\/batches$/);
  await store.addBean({ roaster: '리브레', name: '구지', roast: 'Light' });
  assert.equal(store.state.beans.filter((b) => b.name === '구지').length, 1);
  assert.match(store.state.notice, /로스팅/);
  assert.equal(await store.setTool('steam', 'targetTemperature', '500'), false);
  mock.control.failNext(/\/workflow$/);
  assert.equal(await store.setTool('steam', 'targetTemperature', '155'), null);
});
