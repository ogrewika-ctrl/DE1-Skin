// Application state and actions. No DOM. Talks to Decaid through the api object.
import {
  round, profileTemperature, shiftProfile, comboKey, makeCombo, stepGrind, coffeeNameWithRoast,
  steamOff, steamOn, isSteamOn, machineStatus, createPhaseTracker,
} from './logic.js';

const NS = 'de1-glass';
const STEPS = { temp: 0.5, dose: 0.1, yield: 0.5 };
const TEMP_MIN = 60;
const TEMP_MAX = 105;

export function createStore(api, { debounceMs = 400, noticeMs = 4000 } = {}) {
  const state = {
    ready: false, connected: false, apiUp: true,
    machine: { state: 'idle', substate: 'idle', pressure: 0, flow: 0, mixTemp: 0, groupTemp: 0, frame: 0 },
    scale: { connected: false, weight: 0 },
    water: null,
    workflow: null, profiles: [], beans: [], grinders: [],
    beanId: null, profileId: null, tempDelta: 0,
    visualizerAuto: null, steamOn: false,
    shot: { running: false, seconds: 0, series: [], phases: [], boundaries: [] },
    notice: null,
  };

  const listeners = new Set();
  const emit = () => { for (const fn of listeners) fn(state); };
  let combos = {};
  let steamMemory = null;
  let tracker = createPhaseTracker([]);
  let shotStart = 0;
  let pending = null;      // accumulated workflow patch waiting to be sent
  let pendingTimer = null;
  let noticeTimer = null;
  const closers = [];

  const notify = (text) => {
    state.notice = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { state.notice = null; emit(); }, noticeMs);
    emit();
  };

  const baseProfile = () => state.profiles.find((p) => p.id === state.profileId)?.profile ?? null;
  const profileTitle = () => baseProfile()?.title ?? state.workflow?.profile?.title ?? '';
  const context = () => state.workflow.context ?? (state.workflow.context = {});
  const grinderStep = () => state.grinders.find((g) => g.id === context().grinderId)?.step ?? 0.5;

  function adopt(workflow) {
    state.workflow = workflow;
    if (!workflow.context) workflow.context = {};
    const match = state.profiles.find((p) => p.title === workflow.profile?.title);
    state.profileId = match?.id ?? null;
    const base = profileTemperature(match?.profile);
    const now = profileTemperature(workflow.profile);
    state.tempDelta = base !== null && now !== null ? round(now - base, 0.1) : 0;
    state.beanId = state.beans.find((b) => b.batchId && b.batchId === workflow.context.beanBatchId)?.id ?? null;
    state.steamOn = isSteamOn(workflow.steamSettings);
  }

  async function refetch() {
    try { adopt(await api.get('/workflow')); } catch { /* keep what we have */ }
    emit();
  }

  async function sendWorkflow(patch) {
    try {
      const wf = await api.put('/workflow', patch);
      if (!pending) adopt(wf);
      emit();
      return true;
    } catch {
      pending = null;
      clearTimeout(pendingTimer);
      await refetch();
      notify('저장하지 못했습니다. 값을 되돌렸습니다.');
      return false;
    }
  }

  function queue(patch) {
    pending = pending ?? {};
    if (patch.profile) pending.profile = patch.profile;
    if (patch.context) pending.context = { ...pending.context, ...patch.context };
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(flushPending, debounceMs);
  }

  async function flushPending() {
    clearTimeout(pendingTimer);
    if (!pending) return true;
    const patch = pending;
    pending = null;
    return sendWorkflow(patch);
  }

  function adjust(field, dir) {
    if (!state.workflow) return;
    const c = context();
    if (field === 'temp') {
      const base = baseProfile() ?? state.workflow.profile;
      const baseTemp = profileTemperature(base);
      if (baseTemp === null) return;
      const from = baseProfile() ? state.tempDelta : 0;
      const delta = round(from + dir * STEPS.temp, 0.1);
      const shown = baseTemp + delta;
      if (shown < TEMP_MIN || shown > TEMP_MAX) return;
      const next = baseProfile() ? shiftProfile(base, delta) : shiftProfile(base, dir * STEPS.temp);
      if (baseProfile()) state.tempDelta = delta;
      state.workflow.profile = next;
      queue({ profile: next });
    } else if (field === 'grind') {
      c.grinderSetting = stepGrind(c.grinderSetting, dir, grinderStep());
      queue({ context: { grinderSetting: c.grinderSetting } });
    } else if (field === 'dose') {
      c.targetDoseWeight = Math.max(0, round((c.targetDoseWeight ?? 0) + dir * STEPS.dose, STEPS.dose));
      queue({ context: { targetDoseWeight: c.targetDoseWeight } });
    } else if (field === 'yield') {
      c.targetYield = Math.max(0, round((c.targetYield ?? 0) + dir * STEPS.yield, STEPS.yield));
      queue({ context: { targetYield: c.targetYield } });
    }
    emit();
  }

  // Values remembered for a bean + profile pair, as a workflow patch.
  function recall(beanId, base) {
    const combo = combos[comboKey(beanId, base?.title ?? '')];
    if (!combo) return null;
    const ctx = {};
    if (combo.grinderSetting != null) ctx.grinderSetting = combo.grinderSetting;
    if (combo.dose != null) ctx.targetDoseWeight = combo.dose;
    if (combo.yield != null) ctx.targetYield = combo.yield;
    const grinder = state.grinders.find((g) => g.id === combo.grinderId);
    if (grinder) { ctx.grinderId = grinder.id; ctx.grinderModel = grinder.model; }
    return { tempDelta: combo.tempDelta ?? 0, context: ctx };
  }

  async function selectProfile(id) {
    const entry = state.profiles.find((p) => p.id === id);
    if (!entry) return;
    await flushPending();
    const remembered = recall(state.beanId, entry.profile);
    const tempDelta = remembered?.tempDelta ?? 0;
    const ctx = remembered?.context ?? (entry.profile.target_weight > 0 ? { targetYield: entry.profile.target_weight } : {});
    await sendWorkflow({ profile: shiftProfile(entry.profile, tempDelta), context: ctx });
  }

  async function selectBean(id) {
    const bean = state.beans.find((b) => b.id === id);
    if (!bean) return;
    await flushPending();
    const patch = { context: beanContext(bean) };
    const base = baseProfile();
    const remembered = recall(id, base);
    if (remembered) {
      Object.assign(patch.context, remembered.context);
      if (base) patch.profile = shiftProfile(base, remembered.tempDelta);
    }
    await sendWorkflow(patch);
  }

  const beanContext = (bean) => ({
    beanBatchId: bean.batchId ?? null,
    coffeeName: coffeeNameWithRoast(bean.name, bean.roast),
    coffeeRoaster: bean.roaster,
  });

  async function selectGrinder(id) {
    const g = state.grinders.find((x) => x.id === id);
    if (!g) return;
    await flushPending();
    await sendWorkflow({ context: { grinderId: g.id, grinderModel: g.model } });
  }

  const status = () => machineStatus({
    connected: state.connected && state.apiUp, state: state.machine.state,
    substate: state.machine.substate, shotSeconds: state.shot.seconds,
  });

  async function requestState(next) {
    try { await api.put(`/machine/state/${next}`); return true; }
    catch { notify('머신이 요청을 받지 못했습니다.'); return false; }
  }

  async function start() {
    if (!status().canStart) return;
    if (!(await flushPending())) return;
    await requestState('espresso');
  }
  const stop = () => requestState('idle');
  async function flush() {
    if (state.machine.state === 'flush') return requestState('idle');
    if (status().canFlush) return requestState('flush');
  }
  async function toggleSleep() {
    if (!state.connected) return;
    if (state.machine.state === 'sleeping') return requestState('idle');
    if (state.machine.state === 'idle') return requestState('sleeping');
  }

  async function toggleSteam() {
    if (!state.workflow) return;
    await flushPending();
    const current = state.workflow.steamSettings ?? {};
    let next;
    if (isSteamOn(current)) {
      const off = steamOff(current);
      next = off.next;
      steamMemory = off.remembered;
      api.post(`/store/${NS}/steam`, { remembered: steamMemory }).catch(() => {});
    } else {
      next = steamOn(current, steamMemory);
    }
    await sendWorkflow({ steamSettings: next });
  }

  const toBean = (bean, batch) => ({ id: bean.id, roaster: bean.roaster, name: bean.name, roast: batch?.roastLevel ?? null, batchId: batch?.id ?? null });

  async function addBean({ roaster, name, roast }) {
    try {
      const bean = await api.post('/beans', { roaster, name });
      const batch = await api.post(`/beans/${bean.id}/batches`, { roastLevel: roast || null });
      state.beans.push(toBean(bean, batch));
      await selectBean(bean.id);
    } catch { notify('원두를 등록하지 못했습니다.'); }
  }

  async function editBean(id, { roaster, name, roast }) {
    const bean = state.beans.find((b) => b.id === id);
    if (!bean) return;
    try {
      await api.put(`/beans/${id}`, { roaster, name });
      if (bean.batchId) await api.put(`/bean-batches/${bean.batchId}`, { roastLevel: roast || null });
      else bean.batchId = (await api.post(`/beans/${id}/batches`, { roastLevel: roast || null })).id;
      Object.assign(bean, { roaster, name, roast: roast || null });
      if (state.beanId === id) await sendWorkflow({ context: beanContext(bean) });
      else emit();
    } catch { notify('원두를 수정하지 못했습니다.'); }
  }

  async function archiveBean(id) {
    try {
      await api.put(`/beans/${id}`, { archived: true });
      state.beans = state.beans.filter((b) => b.id !== id);
      if (state.beanId === id) {
        state.beanId = null;
        await sendWorkflow({ context: { beanBatchId: null, coffeeName: null, coffeeRoaster: null } });
      } else emit();
    } catch { notify('원두를 보관하지 못했습니다.'); }
  }

  async function addGrinder({ model, step }) {
    try {
      const g = await api.post('/grinders', { model, settingType: 'numeric', settingSmallStep: step });
      state.grinders.push({ id: g.id, model: g.model, step: g.settingSmallStep ?? 0.5 });
      await selectGrinder(g.id);
    } catch { notify('그라인더를 등록하지 못했습니다.'); }
  }

  function onSnapshot(snap) {
    const m = state.machine;
    const was = m.state;
    m.state = snap.state?.state ?? m.state;
    m.substate = snap.state?.substate ?? m.substate;
    m.pressure = snap.pressure ?? 0;
    m.flow = snap.flow ?? 0;
    m.mixTemp = snap.mixTemperature ?? 0;
    m.groupTemp = snap.groupTemperature ?? 0;
    m.frame = snap.profileFrame ?? 0;
    const at = Date.parse(snap.timestamp) || Date.now();

    if (m.state === 'espresso' && was !== 'espresso') {
      shotStart = at;
      tracker = createPhaseTracker((state.workflow?.profile?.steps ?? []).map((s) => s.name ?? ''));
      state.shot = { running: true, seconds: 0, series: [], phases: [], boundaries: [] };
      if (state.workflow) {
        combos[comboKey(state.beanId, profileTitle())] = makeCombo(state);
        api.post(`/store/${NS}/combos`, combos).catch(() => {});
      }
    }
    if (m.state === 'espresso') {
      const t = (at - shotStart) / 1000;
      tracker.update(m.frame, t);
      state.shot.seconds = t;
      state.shot.series.push({ t, p: m.pressure, f: m.flow, temp: m.mixTemp, w: state.scale.weight });
      state.shot.phases = tracker.phases();
      state.shot.boundaries = tracker.boundaries();
    } else if (was === 'espresso') {
      state.shot.running = false;
      state.shot.phases = tracker.phases().map((p) => (p.status === 'now' ? { ...p, status: 'done' } : p));
    }
    emit();
  }

  async function load() {
    const safe = (p, fallback) => p.catch(() => fallback);
    const [workflow, profiles, beans, grinders, combosStored, steamStored, viz] = await Promise.all([
      api.get('/workflow'),
      safe(api.get('/profiles'), []),
      safe(api.get('/beans'), []),
      safe(api.get('/grinders'), []),
      safe(api.get(`/store/${NS}/combos`), {}),
      safe(api.get(`/store/${NS}/steam`), null),
      safe(api.get('/plugins/visualizer.reaplugin/settings'), null),
    ]);
    state.profiles = (profiles ?? []).map((p) => ({ id: p.id, title: p.profile?.title ?? '이름 없음', profile: p.profile }));
    const batches = await Promise.all((beans ?? []).map((b) => safe(api.get(`/beans/${b.id}/batches`), [])));
    state.beans = (beans ?? []).map((b, i) => toBean(b, (batches[i] ?? []).at(-1)));
    state.grinders = (grinders ?? []).map((g) => ({ id: g.id, model: g.model, step: g.settingSmallStep ?? 0.5 }));
    combos = combosStored && typeof combosStored === 'object' ? combosStored : {};
    steamMemory = steamStored?.remembered ?? null;
    state.visualizerAuto = viz && typeof viz.AutoUpload === 'boolean' ? viz.AutoUpload : null;
    adopt(workflow);
    state.ready = true;

    closers.push(api.stream('/machine/snapshot', onSnapshot, (s) => { state.apiUp = s === 'open'; emit(); }));
    closers.push(api.stream('/scale/snapshot', (msg) => {
      if ('status' in msg) state.scale.connected = msg.status === 'connected';
      else if ('weight' in msg) { state.scale.connected = true; state.scale.weight = msg.weight; }
      emit();
    }));
    closers.push(api.stream('/devices', (msg) => {
      if (!Array.isArray(msg.devices)) return;
      state.connected = msg.devices.some((d) => d.type === 'machine' && d.state === 'connected');
      emit();
    }));
    closers.push(api.stream('/machine/waterLevels', (msg) => { state.water = msg.currentLevel ?? null; emit(); }));
    emit();
  }

  function close() {
    clearTimeout(pendingTimer);
    clearTimeout(noticeTimer);
    for (const c of closers) c();
  }

  return {
    state, status,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    load, close, adjust, selectBean, selectProfile, selectGrinder,
    start, stop, flush, toggleSleep, toggleSteam,
    addBean, editBean, archiveBean, addGrinder,
  };
}
