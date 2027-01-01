import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startMock } from '../tools/mock-decaid.js';
import { createApi } from '../js/api.js';
import { createStore } from '../js/store.js';
import { createHistory, pastShot, whenWords } from '../js/history.js';

const START = Date.parse('2026-12-30T08:12:00Z');
// A stored shot: 3 s heating, then `seconds` of water, then a moment of tail while the last drops fall.
const record = (id, { back = 0, title = 'Turbo Shot', batch = 'batch-1', grind = '1.8', dose = 18, goal = 36, temp = 93, grinderId = 'grinder-1', seconds = 20, scale = true, yielded = null } = {}) => {
  const at = START - back * 3600e3;
  return {
    id, timestamp: new Date(at).toISOString(),
    workflow: {
      profile: { title, steps: [{ name: 'a', pump: 'flow', flow: 4, seconds: 5, temperature: temp }, { name: 'b', pump: 'pressure', pressure: 9, seconds: 20, temperature: temp }] },
      context: { beanBatchId: batch, coffeeName: 'Dark Libre (Dark)', coffeeRoaster: 'COFFEE LIBRE', grinderId, grinderModel: 'OZIK BOLD MK2', grinderSetting: grind, targetDoseWeight: dose, targetYield: goal },
    },
    annotations: yielded === null ? undefined : { actualYield: yielded },
    measurements: Array.from({ length: (seconds + 5) * 4 }, (_, i) => {
      const t = i / 4 - 3, sub = t < 0 ? 'preparingForShot' : t < 5 ? 'preinfusion' : t <= seconds ? 'pouring' : 'pouringDone';
      return {
        machine: { timestamp: new Date(at + i * 250).toISOString(), state: { state: 'espresso', substate: sub }, pressure: t < 5 ? 3 : 9, flow: 2, mixTemperature: temp, profileFrame: t < 5 ? 0 : 1 },
        scale: scale ? { weight: Math.max(0, t * 1.8), weightFlow: 1.8 } : null,
      };
    }),
  };
};

test('a stored shot takes the shape of one just pulled', () => {
  const shot = pastShot(record('x', { seconds: 20 }));
  assert.equal(shot.running, false);
  assert.equal(shot.seconds, 20);
  assert.equal(shot.series[0].t, 0, 'the clock begins with the water, not with the heating');
  assert.deepEqual(shot.boundaries, [5]);
  assert.deepEqual([shot.plan.dose, shot.plan.goal, shot.plan.steps.length], [18, 36, 2]);
  assert.ok(shot.final > 36, 'the last drops count');
  assert.equal(pastShot(record('x', { yielded: 35.4 })).final, 35.4, 'what Decaid noted goes first');
  assert.equal(pastShot(record('x', { scale: false })).final, null);
});

test('taking the cup away does not change the weight of a stored shot', () => {
  const r = record('x', { seconds: 20 });
  const last = r.measurements.at(-1).scale.weight;
  r.measurements.push({ ...r.measurements.at(-1), scale: { weight: -120, weightFlow: 0 } }, { ...r.measurements.at(-1), scale: { weight: 300, weightFlow: 0 } });
  assert.equal(pastShot(r).final, last);
});

test('a broken record is an empty shot, not a crash', () => {
  for (const r of [null, {}, { measurements: [] }, { measurements: [{ machine: null }], workflow: {} }]) {
    const s = pastShot(r);
    assert.deepEqual([s.series, s.boundaries, s.final, s.seconds], [[], [], null, 0]);
  }
});

test('when a shot was pulled', () => {
  const now = new Date(2026, 11, 30, 20, 0);
  assert.equal(whenWords(new Date(2026, 11, 30, 8, 2), now), 'today 08:02');
  assert.equal(whenWords(new Date(2026, 11, 29, 18, 40), now), 'Dec 29 18:40');
  assert.equal(whenWords(new Date(2025, 2, 3, 18, 40), now), 'Mar 3, 2025');
  assert.equal(whenWords(null, now), '');
  assert.equal(whenWords('nonsense', now), '');
});

const setup = async (t, shots, opts = {}) => {
  const mock = await startMock({ port: 0, skinPort: null, speed: 20, ...opts });
  mock.state.shots = shots;
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api, { debounceMs: 30, noticeMs: 10000, settleMs: 100 });
  const history = createHistory(api, store, { waits: [60, 120, 300] });
  t.after(async () => { history.close(); store.close(); await mock.close(); });
  await store.load();
  await history.load();
  return { mock, api, store, history };
};
const until = async (fn, what = '', ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error(`timed out waiting ${what}`);
};
const LEVA = "Damian's LM Leva";

test('recent setups: one for each bean and profile, the one used last first', async (t) => {
  const { history } = await setup(t, [
    record('1', { grind: '1.9' }), record('2', { back: 1, grind: '1.7' }), record('3', { back: 2, title: LEVA, goal: 37, temp: 90 }),
    record('4', { back: 3, batch: 'batch-2' }), record('5', { back: 4, batch: 'gone', title: 'Turbo Shot' }), record('6', { back: 5, title: 'no longer there' }),
  ]);
  // number 5 has no batch any more but the name of its bean; it is the first setup again
  assert.deepEqual(history.setups().map((s) => [s.id, s.bean, s.title, s.grind, s.goal]), [['1', 'Dark Libre', 'Turbo Shot', '1.9', 36], ['3', 'Dark Libre', LEVA, '1.8', 37], ['4', '에스쇼콜라', 'Turbo Shot', '1.8', 36]]);
});

test('older shots are read on until there are four setups, but not without end', async (t) => {
  const many = Array.from({ length: 200 }, (_, i) => record(`s${i}`, { back: i }));
  many[70] = record('s70', { back: 70, title: LEVA });
  const { history, mock } = await setup(t, many);
  assert.equal(history.setups().length, 2);
  assert.equal(mock.state.shotReads, 3);
});

test('a setup brings back bean, profile, grinder, grind, dose, yield and temperature in one request', async (t) => {
  const { history, store, mock, api } = await setup(t, [record('1'), record('2', { back: 2, title: LEVA, batch: 'batch-2', grind: '2.4', dose: 18.5, goal: 40, temp: 90 })]);
  let puts = 0; const put = api.put; api.put = (...a) => { if (a[0] === '/workflow') puts++; return put(...a); };
  const [now, other] = history.setups();
  assert.equal(history.inUse(now), true);
  assert.equal(history.inUse(other), false);
  await store.useSetup(other);
  assert.equal(puts, 1);
  const { profile, context } = mock.state.workflow;
  assert.equal(profile.title, LEVA);
  assert.deepEqual(profile.steps.map((s) => s.temperature), [90, 90, 90, 90]);
  assert.deepEqual([context.beanBatchId, context.coffeeRoaster, context.grinderId, context.grinderSetting, context.targetDoseWeight, context.targetYield], ['batch-2', '모모스', 'grinder-1', '2.4', 18.5, 40]);
  assert.equal(store.state.tempDelta, 2);
  assert.equal(store.state.recentBeans[0], 'bean-2');
  assert.equal(history.inUse(other), true);
  store.adjust('grind', 1);
  assert.equal(history.inUse(other), false, 'changed since: a tap brings the values back');
});

test('a bean with a new name has it in the setups too', async (t) => {
  const { history, store } = await setup(t, [record('1')]);
  assert.equal(history.setups()[0].bean, 'Dark Libre');
  await store.editBean('bean-1', { roaster: 'COFFEE LIBRE', name: 'Dark Libre 2', roast: 'Dark' });
  assert.equal(history.setups()[0].bean, 'Dark Libre 2');
});

test('a setup whose grinder was removed leaves the grinder alone', async (t) => {
  const { history, store } = await setup(t, [record('1', { grinderId: 'gone', grind: '2' })]);
  await store.useSetup(history.setups()[0]);
  assert.equal(store.state.workflow.context.grinderId, 'grinder-1');
  assert.equal(store.state.workflow.context.grinderSetting, '2');
});

test('the last shot with the chosen bean and profile is shown, older and newer ones by paging', async (t) => {
  const { history, store } = await setup(t, [record('1'), record('2', { back: 1, title: LEVA }), record('3', { back: 2 })]);
  const at = () => [history.view().kind, history.view().entry?.id];
  assert.deepEqual(at(), ['past', '1']);
  await until(() => history.view().shot, 'its curves');
  assert.equal(history.view().shot.series.length > 50, true);
  assert.equal(history.canPage(1), true);
  history.page(1); assert.deepEqual(at(), ['past', '2']);
  history.page(1); assert.deepEqual(at(), ['past', '3']);
  assert.equal(history.canPage(1), false);
  history.page(1); assert.deepEqual(at(), ['past', '3']);
  history.page(-1); history.page(-1); assert.deepEqual(at(), ['past', '1']);
  history.page(-1); assert.deepEqual(at(), ['next', undefined], 'after the last shot comes the next one');
  assert.equal(history.canPage(-1), false);
  // another profile: its own last shot; one never used: what is planned
  await store.selectProfile(store.state.profiles.find((p) => p.title === LEVA).id);
  assert.deepEqual(at(), ['past', '2']);
  await store.selectProfile(store.state.profiles.find((p) => p.title === 'Filter 3').id);
  assert.deepEqual(at(), ['next', undefined]);
});

test('a shot just pulled stays, and is not listed twice once it is stored', async (t) => {
  const { history, store, mock } = await setup(t, [record('1'), record('2', { back: 1, title: LEVA })]);
  await until(() => store.state.connected && store.state.machine.state === 'idle' && store.state.scale.connected, 'machine');
  mock.control.setMachineState('espresso');
  await until(() => store.state.shot.running && store.state.shot.series.length > 20, 'running');
  assert.equal(history.view().kind, 'live');
  await until(() => !store.state.shot.running, 'ended');
  assert.equal(history.view().kind, 'own');
  assert.equal(history.view().shot, store.state.shot);
  assert.equal(history.view().entry.title, 'Turbo Shot');
  await until(() => history.entries().length === 3, 'stored');
  assert.equal(history.view().kind, 'own', 'and nothing moves');
  history.page(1);
  assert.equal(history.view().entry.id, '1', 'the one before it, not its own record');
  history.page(-1);
  assert.equal(history.view().kind, 'own');
  // with another bean chosen it is an older shot like the others
  await store.selectBean('bean-2');
  assert.equal(history.view().kind, 'next');
  history.page(1);
  assert.equal(history.view().entry.id, history.entries()[0].id);
});

test('a shot that cannot be read says so and can be tried again', async (t) => {
  const { history, mock } = await setup(t, [record('1'), record('2', { back: 1 })]);
  mock.control.failNext(/shots\/2/);
  history.page(1);
  await until(() => history.view().failed, 'failure');
  history.page(-1); history.page(1);
  await until(() => history.view().shot, 'second try');
});

test('without any shot there is nothing to page to', async (t) => {
  const { history } = await setup(t, []);
  assert.equal(history.view().kind, 'next');
  assert.deepEqual([history.canPage(1), history.canPage(-1), history.setups()], [false, false, []]);
});

test('a setup with another grinder does not keep the burrs of the one before, and uses the newest bag of its bean', async (t) => {
  const mock = await startMock({ port: 0, skinPort: null });
  mock.state.grinders.push({ id: 'grinder-9', model: 'Other', archived: false });
  mock.state.workflow.context.grinderBurrs = 'SSP';
  const old = mock.state.batches.find((b) => b.id === 'batch-2');
  mock.state.batches.push({ ...old, id: 'batch-2-new', updatedAt: 99 });
  const api = createApi({ host: '127.0.0.1', port: mock.port, fetch, WebSocket });
  const store = createStore(api, { debounceMs: 20 });
  t.after(async () => { store.close(); await mock.close(); });
  await store.load();
  assert.equal(store.beanOf({ beanBatchId: 'batch-2' }).id, old.beanId, 'a shot from an older bag still finds its bean');
  await store.useSetup({ beanId: old.beanId, profileId: store.state.profiles[0].id, context: { grinderId: 'grinder-9', grinderModel: 'Other' } });
  const c = mock.state.workflow.context;
  assert.equal(c.grinderId, 'grinder-9');
  assert.equal(c.grinderBurrs ?? null, null);
  assert.equal(c.beanBatchId, 'batch-2-new');
});
