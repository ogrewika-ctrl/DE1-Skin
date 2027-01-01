// Application state and actions. No DOM. Talks to Decaid through the api object.
import { problem as profileProblem } from './profile-edit.js';
import {
  round, profileTemperature, shiftProfile, comboKey, makeCombo, stepGrind, coffeeNameWithRoast, roastValue, roastLabel, nextCharging as chargingAfter,
  steamOff, steamOn, isSteamOn, machineStatus, createPhaseTracker, TOOLS, toolValue, tankFullMm, REFILL_MM, touchRecent, BEANS_SHOWN,
} from './logic.js';
import { calValue, calText, shotCurve } from './flow-cal.js';

const NS = 'de1-glass'; // shared with the DE1 Glass skin on purpose: remembered values, recent beans, tank and flow calibration are the same in both
const AUTO_CAL = 'auto-flow-cal.reaplugin'; // Decaid's own plugin that calibrates the flow by itself
const STEPS = { temp: 0.5, dose: 0.1, yield: 0.5 };
const TEMP_MIN = 0; // the classic app allows 0–105
const TEMP_MAX = 105;
const DOSE_MAX = 100;
const YIELD_MAX = 2000;
const GRIND_MAX_LENGTH = 12;

// plan: the profile's steps, the dose and the goal weight the shot was pulled with. final: the weight in the cup.
const freshShot = () => ({ running: false, seconds: 0, series: [], phases: [], boundaries: [], plan: null, final: null });
const SETTLE_MAX = 10; // g: more than this after the end is not coffee still dripping

export function createStore(api, { debounceMs = 400, noticeMs = 4000, cooldownMs = 2500, stopGuardMs = 700, settleMs = 4000 } = {}) {
  const state = {
    ready: false, connected: false, apiUp: true,
    machine: { state: 'idle', substate: 'idle', pressure: 0, flow: 0, mixTemp: 0, groupTemp: 0, frame: 0 },
    scale: { connected: false, weight: 0, weightFlow: null },
    water: null, tankFull: null, refill: null, // refill: the level (mm) at which the machine itself asks for water
    workflow: null, profiles: [], beans: [], grinders: [],
    beanId: null, profileId: null, tempDelta: 0, recentBeans: [],
    visualizerAuto: null, visualizer: null, steamOn: false, settingsUi: false, dyeUi: false, charging: null, simulated: null,
    // machine: the value read last; base: for every profile without its own; auto: the plugin looks after it
    flowCal: { machine: null, base: null, profiles: {}, since: 0, plugin: false, auto: false },
    ghc: null,              // true: the machine has buttons on the group head, and starts only from them
    shot: freshShot(),
    notice: null,
  };

  const listeners = new Set();
  const emit = () => { for (const fn of listeners) fn(state); };
  let combos = {};
  const bags = new Map();  // bean id → its bags (Decaid: batches), the one changed last first
  let touchedAt = 0;
  let steamMemory = null;
  let tracker = createPhaseTracker([]);
  let shotStart = null;    // time of the first pour sample of the running shot
  let shotEndedAt = 0;
  let startedAt = 0;
  let combosLoaded = false;
  let recentLoaded = false;
  let calLoaded = false;
  let heard = false;       // the machine has said what it is doing
  let calChain = Promise.resolve();
  let chain = Promise.resolve(true); // workflow requests go out one at a time, in order
  let inflight = 0;
  let calChecked = null;   // the flow calibration last seen or put on the machine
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

  // Decaid can hold two profiles with one name (an edited one and its re-imported original): the steps tell which is in use.
  // The temperature may have been shifted on the main screen, so it is compared first but not required.
  function currentAmong(named, profile) {
    if (named.length < 2) return named[0];
    const shape = (p, heat) => JSON.stringify((p?.steps ?? []).map((s) => [s.name, s.pump, s.transition, s.flow, s.pressure, s.seconds, s.volume, s.weight, heat ? s.temperature : 0]));
    const like = (heat) => named.find((p) => shape(p.profile, heat) === shape(profile, heat));
    return like(true) ?? like(false) ?? named[0];
  }

  function adopt(workflow) {
    state.workflow = workflow;
    if (!workflow.context) workflow.context = {};
    const match = currentAmong(state.profiles.filter((p) => p.title === workflow.profile?.title), workflow.profile);
    state.profileId = match?.id ?? null;
    const base = profileTemperature(match?.profile);
    const now = profileTemperature(workflow.profile);
    state.tempDelta = base !== null && now !== null ? round(now - base, 0.1) : 0;
    const { beanBatchId, coffeeName, coffeeRoaster } = workflow.context;
    const bean = beanBatchId
      ? state.beans.find((b) => bags.get(b.id)?.some((bag) => bag.id === beanBatchId))
      : coffeeName && state.beans.find((b) => !b.batchId && b.roaster === coffeeRoaster && beanContext(b).coffeeName === coffeeName); // a bean without a bag goes by its name
    if (bean && beanBatchId && bean.batchId !== beanBatchId) Object.assign(bean, bagFields(bags.get(bean.id).find((bag) => bag.id === beanBatchId)));
    state.beanId = bean?.id ?? null;
    state.steamOn = isSteamOn(workflow.steamSettings);
  }

  async function refetch() {
    try { adopt(await api.get('/workflow')); followFlowCal({ known: true }); } catch { /* keep what we have */ }
    emit();
  }

  // Something else may have changed the workflow while this screen was away. A value still on its way here comes first.
  async function resync() {
    const busy = () => pending || inflight;
    if (!state.ready || busy()) return;
    try { const wf = await api.get('/workflow'); if (busy()) return; adopt(wf); followFlowCal({ known: true }); emit(); } catch { /* keep what we have */ }
  }

  // Decaid puts the machine to sleep after a while without use; touches on a skin count only when it is told of them.
  function touched() {
    if (!state.connected || state.machine.state === 'sleeping' || Date.now() - touchedAt < 60_000) return;
    touchedAt = Date.now();
    api.post('/machine/heartbeat').catch(() => {});
  }

  function sendWorkflow(patch) {
    inflight++;
    const sent = chain.then(() => putWorkflow(patch)).finally(() => { inflight--; });
    chain = sent;
    return sent;
  }

  async function putWorkflow(patch) {
    try {
      const wf = await api.put('/workflow', patch);
      // with something newer on its way this answer is already out of date
      if (!pending && inflight === 1) { adopt(wf); followFlowCal({ known: true }); }
      emit();
      return true;
    } catch {
      if (inflight > 1) { notify('저장하지 못한 값이 있습니다. 화면의 값을 확인해 주세요.'); return false; } // the answer to the newer one shows what holds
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
    if (!pending) return inflight ? chain : true;
    const patch = pending;
    pending = null;
    return sendWorkflow(patch);
  }

  const heatFits = (profile) => profile.steps.every((s) => typeof s.temperature !== 'number' || (s.temperature >= TEMP_MIN && s.temperature <= TEMP_MAX));

  function adjust(field, dir) {
    if (!state.workflow) return;
    const c = context();
    if (field === 'temp') {
      const base = baseProfile() ?? state.workflow.profile;
      const baseTemp = profileTemperature(base);
      if (baseTemp === null) return;
      const from = baseProfile() ? state.tempDelta : 0;
      const delta = round(from + dir * STEPS.temp, 0.1);
      const next = baseProfile() ? shiftProfile(base, delta) : shiftProfile(base, dir * STEPS.temp);
      if (!heatFits(next)) return;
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

  // A value typed by hand. Returns false, changing nothing, when it is not usable.
  function set(field, raw) {
    if (!state.workflow) return false;
    const text = String(raw ?? '').trim().replace(',', '.');
    const c = context();
    if (field === 'grind') {
      if (!text || text.length > GRIND_MAX_LENGTH) return false;
      c.grinderSetting = text;
      queue({ context: { grinderSetting: text } });
      emit();
      return true;
    }
    if (!/^\d+(\.\d+)?$/.test(text)) return false;
    const n = round(Number(text), 0.1);
    if (field === 'temp') {
      if (n < TEMP_MIN || n > TEMP_MAX) return false;
      const base = baseProfile();
      const from = profileTemperature(base ?? state.workflow.profile);
      if (from === null) return false;
      const delta = round(n - from, 0.1);
      const next = shiftProfile(base ?? state.workflow.profile, delta);
      if (!heatFits(next)) return false;
      if (base) state.tempDelta = delta;
      state.workflow.profile = next;
      queue({ profile: next });
    } else if (field === 'dose') {
      if (n > DOSE_MAX) return false;
      c.targetDoseWeight = n;
      queue({ context: { targetDoseWeight: n } });
    } else if (field === 'yield') {
      if (n > YIELD_MAX) return false;
      c.targetYield = n;
      queue({ context: { targetYield: n } });
    } else return false;
    emit();
    return true;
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

  // A choice shows at once and is saved behind it. Values changed before it are sent first; those changed
  // after it build on what was chosen. A refused choice is taken back by putWorkflow.
  function choose(patch) {
    flushPending();
    adopt({ ...state.workflow, ...patch, context: { ...state.workflow.context, ...patch.context } });
    emit();
    return sendWorkflow(patch);
  }

  // The last shot's graph makes way for the profile's own shape once another profile is chosen.
  function clearShot() {
    if (state.machine.state === 'espresso') return;
    state.shot = freshShot();
    emit();
  }

  // 0 switches the stop at a weight off: the weight of the profile before must not stay in force.
  const goalWeight = (profile) => Number(profile?.target_weight) || 0;

  async function selectProfile(id) {
    const entry = state.profiles.find((p) => p.id === id);
    if (!entry) return;
    const remembered = recall(state.beanId, entry.profile);
    const tempDelta = remembered?.tempDelta ?? 0;
    const ctx = remembered?.context ?? { targetYield: goalWeight(entry.profile) };
    clearShot();
    await choose({ profile: shiftProfile(entry.profile, tempDelta), context: ctx });
  }

  // Everything of an earlier shot at once: bean, profile and the values it was pulled with.
  async function useSetup({ beanId, profileId, tempDelta = 0, context: values = {} }) {
    const bean = state.beans.find((b) => b.id === beanId);
    const entry = state.profiles.find((p) => p.id === profileId);
    if (!bean || !entry) return;
    if (beanId !== state.beanId || profileId !== state.profileId) clearShot();
    const burrs = values.grinderId && values.grinderId !== context().grinderId ? { grinderBurrs: null } : {};
    if (await choose({ profile: shiftProfile(entry.profile, tempDelta), context: { ...beanContext(bean), ...burrs, ...values } })) rememberBean(beanId);
  }

  async function selectBean(id) {
    const bean = state.beans.find((b) => b.id === id);
    if (!bean) return;
    if (id !== state.beanId) clearShot(); // the result on screen was another bean's
    const patch = { context: beanContext(bean) };
    const base = baseProfile();
    const remembered = recall(id, base);
    if (remembered) {
      Object.assign(patch.context, remembered.context);
      if (base) patch.profile = shiftProfile(base, remembered.tempDelta);
    }
    if (await choose(patch)) rememberBean(id);
  }

  // Saves a profile from the editor and puts it in use. Returns { ok: true } or { error }.
  // A built-in profile is never changed: its edit is saved as a new profile under a new name.
  // sourceId is the profile that was opened; with copy it is left alone and the edit must have another name.
  async function saveProfile(edited, { sourceId = state.profileId, copy = false } = {}) {
    const profile = JSON.parse(JSON.stringify(edited ?? {}));
    profile.title = String(profile.title ?? '').trim();
    const bad = profileProblem(profile);
    if (bad) return { error: bad };
    const current = state.profiles.find((p) => p.id === sourceId) ?? null;
    const sameName = current?.title === profile.title;
    if (sameName && copy) return { error: '복사본은 원본과 다른 이름으로 저장해 주세요.' };
    if (sameName && current.isDefault) return { error: '기본 프로파일은 덮어쓸 수 없습니다. 이름을 바꿔서 저장해 주세요.' };
    if (!sameName && state.profiles.some((p) => p.title === profile.title)) return { error: '이미 같은 이름의 프로파일이 있습니다. 다른 이름을 적어 주세요.' };
    const inPlace = Boolean(current) && !copy && !current.isDefault; // a new name then renames it
    try {
      await flushPending();
      const inUse = sourceId === state.profileId;
      const shift = inUse ? state.tempDelta : 0; // the editor opened with this already added
      const rec = inPlace
        ? await api.put(`/profiles/${current.id}`, { profile })
        : await api.post('/profiles', { profile, parentId: current?.id ?? null });
      if (!inPlace && rec?.visibility && rec.visibility !== 'visible') {
        return { error: `값이 똑같은 프로파일이 숨김 목록에 있습니다 (${rec.profile?.title ?? ''}). 프로파일 목록의 "숨김"에서 다시 보이게 하거나 값을 바꿔 주세요.` };
      }
      const same = !inPlace && state.profiles.find((p) => p.id === rec?.id);
      if (same || (rec?.profile?.title && rec.profile.title !== profile.title)) {
        return { error: `값이 똑같은 프로파일이 이미 있습니다 (${same ? same.title : rec.profile.title}). 값을 하나 이상 바꾼 뒤 저장해 주세요.` };
      }
      const entry = { id: rec?.id ?? current?.id, title: profile.title, profile: rec?.profile ?? profile, isDefault: false };
      if (inPlace) state.profiles[state.profiles.indexOf(current)] = entry; // the id changes with the content
      else state.profiles.push(entry);
      if (inPlace && !sameName) renameFlowCal(current.title, profile.title);
      if (inPlace) await carryCombos(current.title, profile.title, shift);
      const remembered = inUse ? null : recall(state.beanId, current?.profile);
      const weight = goalWeight(profile) !== goalWeight(current?.profile) || (!inUse && !remembered) ? { targetYield: goalWeight(profile) } : {};
      clearShot();
      const sent = await choose({ profile: entry.profile, context: { ...remembered?.context, ...weight } });
      return sent ? { ok: true } : { error: '프로파일은 저장했지만 머신에 적용하지 못했습니다. 목록에서 다시 골라 주세요.' };
    } catch (err) {
      return { error: `프로파일을 저장하지 못했습니다.${err?.status === 400 ? ' 값이 똑같은 다른 프로파일이 이미 있을 수 있습니다.' : ''}` };
    }
  }

  const toEntry = (p) => ({ id: p.id, title: p.profile?.title ?? '이름 없음', profile: p.profile, isDefault: p.isDefault === true });

  // Hiding is Decaid's own mark on a profile: nothing is erased, and it leaves the lists of the other skins too.
  // Returns how many were changed. The profile in use stays.
  async function showProfiles(ids, visible) {
    let done = 0, failed = 0;
    for (const id of ids) {
      if (!visible && id === state.profileId) continue;
      try {
        const rec = await api.put(`/profiles/${encodeURIComponent(id)}/visibility`, { visibility: visible ? 'visible' : 'hidden' });
        state.profiles = state.profiles.filter((p) => p.id !== id);
        if (visible) state.profiles.push(toEntry(rec));
        done++;
      } catch { failed++; }
    }
    if (failed) notify(`프로파일 ${failed}개를 ${visible ? '다시 보이게 하지' : '숨기지'} 못했습니다.`);
    emit();
    return done;
  }
  const hiddenProfiles = async () => ((await api.get('/profiles?visibility=hidden')) ?? []).map(toEntry);

  const beanContext = (bean) => ({
    beanBatchId: bean.batchId ?? null,
    coffeeName: coffeeNameWithRoast(bean.name, bean.roast),
    coffeeRoaster: bean.roaster,
  });

  async function selectGrinder(id) {
    const g = state.grinders.find((x) => x.id === id);
    if (!g) return;
    await choose({ context: { grinderId: g.id, grinderModel: g.model, ...(g.id === context().grinderId ? {} : { grinderBurrs: null }) } });
  }

  const status = () => {
    const st = machineStatus({
      connected: state.connected && state.apiUp, state: state.machine.state,
      substate: state.machine.substate, shotSeconds: state.shot.seconds,
    });
    // Just after a shot ends the button under the finger turns from Stop into Start; hold it back briefly.
    if (Date.now() - shotEndedAt < cooldownMs) st.canStart = false;
    if (state.ghc) { st.canStart = false; st.canFlush = false; }
    return st;
  };

  async function requestState(next) {
    try { await api.put(`/machine/state/${next}`); return true; }
    catch { notify('머신이 요청을 받지 못했습니다.'); return false; }
  }

  async function start() {
    if (!status().canStart) return;
    if (!(await flushPending())) return;
    startedAt = Date.now();
    await requestState('espresso');
  }
  // A second tap landing right after Start is a double tap, not a stop.
  const stop = async () => (Date.now() - startedAt < stopGuardMs ? false : requestState('idle'));
  async function toggleSleep() {
    if (!state.connected) return;
    if (state.machine.state === 'sleeping') return requestState('idle');
    if (state.machine.state === 'idle') return requestState('sleeping');
  }

  // One value of flush, hot water or steam. Returns false, changing nothing, when it is not usable, and null when it could not be saved.
  async function setTool(kind, id, raw) {
    const tool = TOOLS[kind];
    const value = toolValue(kind, id, raw);
    if (!state.workflow || !tool || value === null) return false;
    await flushPending();
    return (await sendWorkflow({ [tool.key]: { ...(state.workflow[tool.key] ?? {}), [id]: value } })) || null;
  }

  // Start it from idle, or stop it when it is the thing running.
  async function runTool(kind) {
    const tool = TOOLS[kind];
    if (!tool) return false;
    if (state.machine.state === tool.state) return requestState('idle');
    return status().canFlush ? requestState(tool.state) : false;
  }

  function adoptVisualizer(viz) {
    state.visualizerAuto = viz && typeof viz.AutoUpload === 'boolean' ? viz.AutoUpload : null;
    state.visualizer = viz && typeof viz === 'object'
      ? { auto: viz.AutoUpload !== false, username: typeof viz.Username === 'string' ? viz.Username : '', passwordSet: viz.Password?.isSet === true }
      : null;
  }

  // The password is sent only when a new one was typed; leaving it out keeps the stored one.
  async function saveVisualizer({ auto, username, password }) {
    const patch = { AutoUpload: auto === true, Username: String(username ?? '').trim() };
    if (password) patch.Password = password;
    try {
      adoptVisualizer(await api.post('/plugins/visualizer.reaplugin/settings', patch));
      emit();
      return { ok: true };
    } catch (e) {
      return { error: e.status === 401 || e.status === 403
        ? 'Decaid가 스킨의 설정 변경을 막고 있습니다. 대시보드의 Plugins에서 바꿔 주세요.'
        : '저장하지 못했습니다. 대시보드의 Plugins에서 바꿔 주세요.' };
    }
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

  // Ask Decaid to look for a scale. The scan itself answers before the scale reports in, so wait a little for it.
  let scaleSearch = null;
  function connectScale({ waitMs = 4000 } = {}) {
    if (state.scale.connected) { notify('저울이 이미 연결되어 있습니다.'); emit(); return Promise.resolve(true); }
    if (scaleSearch) return scaleSearch;
    notify('저울을 찾는 중입니다…'); emit();
    scaleSearch = (async () => {
      try {
        await api.get('/devices/scan?connect=true');
        const until = Date.now() + waitMs;
        while (!state.scale.connected && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
        notify(state.scale.connected ? '저울이 연결되었습니다.' : '저울을 찾지 못했습니다. 저울 전원이 켜져 있는지 확인해 주세요.');
      } catch { notify('저울을 찾지 못했습니다. Decaid가 요청을 받지 못했습니다.'); }
      scaleSearch = null;
      emit();
      return state.scale.connected;
    })();
    return scaleSearch;
  }

  async function nextCharging() {
    if (state.charging === null) return;
    const mode = chargingAfter(state.charging);
    try { await api.post('/settings', { chargingMode: mode }); state.charging = mode; }
    catch { notify('충전 설정을 바꾸지 못했습니다.'); }
    emit();
  }

  const say = (text) => { notify(text); emit(); };

  // The user says how full the tank is now; the height of a full tank is worked out from that and kept.
  async function calibrateTank(percentNow) {
    const full = tankFullMm(state.water, percentNow);
    if (full === null) return false;
    state.tankFull = full;
    emit();
    api.post(`/store/${NS}/tank`, { fullMm: full }).catch(() => { notify('물탱크 보정 값을 저장하지 못했습니다. 다시 켜면 처음 값으로 돌아갑니다.'); emit(); });
    return true;
  }
  async function resetTank() {
    state.tankFull = null;
    emit();
    api.post(`/store/${NS}/tank`, { fullMm: null }).catch(() => {});
  }

  // The machine asks for water by itself, below a level it is told in whole millimetres. Decaid keeps the value and
  // sends it again after every reconnect. true: set; false: not a level to use; null: Decaid did not take it.
  async function setRefill(mm) {
    const n = Math.trunc(Number(mm));
    if (!(n >= REFILL_MM[0] && n <= REFILL_MM[1])) return false;
    try { await api.post('/machine/waterLevels', { refillLevel: n }); } catch { return null; }
    state.refill = n;
    emit();
    return true;
  }

  // Beans live in Decaid's own list, the one DYE2 edits too, so an entry made on either side shows on the other.
  const toBean = (bean, batch) => ({
    id: bean.id, roaster: bean.roaster, name: bean.name, country: bean.country ?? '', processing: bean.processing ?? '', ...bagFields(batch),
  });
  const bagFields = (batch) => ({
    roast: roastLabel(batch?.roastLevel), roastDate: batch?.roastDate ? String(batch.roastDate).slice(0, 10) : null, batchId: batch?.id ?? null,
  });
  const keepBag = (beanId, batch) => bags.set(beanId, [batch, ...(bags.get(beanId) ?? []).filter((b) => b.id !== batch.id)]);
  const text = (v) => String(v ?? '').trim() || null;
  const beanFields = ({ roaster, name, country, processing }) => ({ roaster, name, country: text(country), processing: text(processing) });
  const batchFields = ({ roast, roastDate }) => ({ roastLevel: roastValue(roast), roastDate: roastDate ? `${roastDate}T00:00:00Z` : null });

  async function addBean(entry) {
    try {
      const bean = await api.post('/beans', beanFields(entry));
      // the bean is there now: without its bag it is still shown, or registering it again would make a second one
      const batch = await api.post(`/beans/${bean.id}/batches`, batchFields(entry)).catch(() => null);
      if (batch) keepBag(bean.id, batch);
      state.beans.push(toBean(bean, batch));
      await selectBean(bean.id);
      if (!batch) notify('원두는 등록했지만 배전도와 로스팅 날짜를 저장하지 못했습니다. 원두를 길게 눌러 "수정"에서 다시 저장해 주세요.');
    } catch { notify('원두를 등록하지 못했습니다.'); }
  }

  async function editBean(id, entry) {
    const bean = state.beans.find((b) => b.id === id);
    if (!bean) return;
    try {
      const saved = await api.put(`/beans/${id}`, beanFields(entry));
      const batch = bean.batchId ? await api.put(`/bean-batches/${bean.batchId}`, batchFields(entry)) : await api.post(`/beans/${id}/batches`, batchFields(entry));
      keepBag(id, batch);
      Object.assign(bean, toBean(saved, batch));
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

  async function editGrinder(id, { model, step }) {
    try {
      const g = await api.put(`/grinders/${id}`, { model, settingSmallStep: step });
      state.grinders = state.grinders.map((x) => (x.id === id ? { id, model: g.model ?? model, step: g.settingSmallStep ?? step } : x));
      if (state.workflow?.context?.grinderId === id) await sendWorkflow({ context: { grinderId: id, grinderModel: g.model ?? model } });
      else emit();
    } catch { notify('그라인더를 수정하지 못했습니다.'); }
  }

  // Removing archives the grinder in Decaid (hidden, not erased), like a bean.
  async function removeGrinder(id) {
    try {
      await api.put(`/grinders/${id}`, { archived: true });
      state.grinders = state.grinders.filter((g) => g.id !== id);
      if (state.workflow?.context?.grinderId === id) await sendWorkflow({ context: { grinderId: null, grinderModel: null } });
      else emit();
    } catch { notify('그라인더를 제거하지 못했습니다.'); }
  }

  // A missing key is "nothing stored" (404 or null); any other failure is "unknown".
  async function readKv(key) {
    try { return { ok: true, value: await api.get(`/store/${NS}/${key}`) }; }
    catch (e) { return e.status === 404 ? { ok: true, value: null } : { ok: false, value: null }; }
  }
  const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

  // The beans chosen last, for the short row on the main screen.
  function rememberBean(id) {
    if (state.recentBeans[0] === id) return;
    state.recentBeans = touchRecent(state.recentBeans, id);
    emit();
    return saveRecent();
  }
  async function saveRecent() {
    if (!recentLoaded) {
      // as with the remembered values: never write over what could not be read
      const stored = await readKv('recent-beans');
      if (!stored.ok) return;
      state.recentBeans = [...new Set([...state.recentBeans, ...asIds(stored.value)])];
      recentLoaded = true;
    }
    api.post(`/store/${NS}/recent-beans`, { ids: state.recentBeans }).catch(() => {});
  }
  const asIds = (v) => (Array.isArray(v?.ids) ? v.ids.filter((id) => typeof id === 'string') : []);
  // The bean a shot was pulled with: by its batch, or by its name when that is gone.
  const beanOf = (c = {}) => state.beans.find((b) => c.beanBatchId && bags.get(b.id)?.some((bag) => bag.id === c.beanBatchId))
    ?? state.beans.find((b) => c.coffeeName && b.roaster === c.coffeeRoaster && (b.name === c.coffeeName || beanContext(b).coffeeName === c.coffeeName));
  const profileLike = (profile) => currentAmong(state.profiles.filter((p) => p.title === profile?.title), profile);

  // Nothing remembered yet: the beans of the latest shots are the ones used last. Read once, then remembered.
  async function recentFromShots() {
    let shots;
    try { shots = (await api.get('/shots?limit=100'))?.items ?? []; } catch { return; }
    const used = shots.map((shot) => beanOf(shot?.workflow?.context)?.id).filter(Boolean);
    state.recentBeans = [...new Set([...state.recentBeans, ...used])].slice(0, 20);
    emit();
    saveRecent();
  }

  // The stored values may not have been readable earlier. Never write over them unseen.
  async function combosReady() {
    if (combosLoaded) return true;
    const stored = await readKv('combos');
    if (!stored.ok) return false;
    combos = { ...asObject(stored.value), ...combos };
    combosLoaded = true;
    return true;
  }
  async function saveCombo() {
    combos[comboKey(state.beanId, profileTitle())] = makeCombo(state);
    if (await combosReady()) api.post(`/store/${NS}/combos`, combos).catch(() => {});
  }
  // What was remembered with a profile goes with it to its new name, and the temperature that is now part of its steps is taken off.
  async function carryCombos(from, to, shift) {
    if ((from === to && !shift) || !(await combosReady())) return;
    const shared = state.profiles.some((p) => p.title === from);
    for (const [key, combo] of Object.entries(combos)) {
      if (!key.endsWith(`|${from}`)) continue;
      if (from !== to && !shared) delete combos[key];
      combos[key.slice(0, -from.length) + to] = { ...combo, tempDelta: round((combo.tempDelta ?? 0) - shift, 0.1) };
    }
    api.post(`/store/${NS}/combos`, combos).catch(() => {});
  }

  function onSnapshot(snap) {
    const m = state.machine;
    const was = m.state;
    const raw = snap.state?.state ?? m.state;
    m.state = raw === 'schedIdle' ? 'idle' : raw; // schedIdle: idle after a scheduled wake
    m.substate = snap.state?.substate ?? m.substate;
    m.pressure = snap.pressure ?? 0;
    m.flow = snap.flow ?? 0;
    m.mixTemp = snap.mixTemperature ?? 0;
    m.groupTemp = snap.groupTemperature ?? 0;
    m.frame = snap.profileFrame ?? 0;
    const at = Date.parse(snap.timestamp) || Date.now();

    if (m.state === 'espresso' && was !== 'espresso') {
      shotStart = null;
      tracker = createPhaseTracker((state.workflow?.profile?.steps ?? []).map((s) => s.name ?? ''));
      const c = state.workflow?.context ?? {};
      state.shot = { ...freshShot(), running: true, plan: { steps: state.workflow?.profile?.steps ?? [], dose: c.targetDoseWeight ?? null, goal: c.targetYield ?? null } };
      if (state.workflow) saveCombo();
    }
    // The clock runs only while water is on the puck: not during the heating before, nor the tail after.
    if (m.state === 'espresso' && (m.substate === 'preinfusion' || m.substate === 'pouring')) {
      if (shotStart === null) shotStart = at;
      const t = (at - shotStart) / 1000;
      tracker.update(m.frame, t);
      state.shot.seconds = t;
      state.shot.series.push({ t, p: m.pressure, f: m.flow, temp: m.mixTemp, w: state.scale.connected ? state.scale.weight : null, wf: state.scale.connected ? state.scale.weightFlow : null });
      state.shot.phases = tracker.phases();
      state.shot.boundaries = tracker.boundaries();
    } else if (m.state !== 'espresso' && was === 'espresso') {
      shotEndedAt = Date.now();
      setTimeout(emit, cooldownMs + 20);
      state.shot.running = false;
      state.shot.final = state.scale.connected ? state.scale.weight : null;
      state.shot.phases = tracker.phases().map((p) => (p.status === 'now' ? { ...p, status: 'done' } : p));
    }
    const first = !heard;
    heard = true;
    if (m.state === 'idle' && (first || was !== 'idle')) followFlowCal(); // after waking, or a profile chosen during a shot
    emit();
  }

  // Coffee drips on for a moment after the end. The weight follows it up, but not down: then the cup is being taken away.
  function settle() {
    const { shot, scale } = state;
    if (shot.running || shot.final === null || Date.now() - shotEndedAt > settleMs) return;
    if (scale.weight > shot.final && scale.weight - shot.final <= SETTLE_MAX) shot.final = scale.weight;
  }

  // ---- flow calibration ----
  // Nothing is written to the machine before a value was saved here. From then on the profile in use decides:
  // its own value, or the general one. Only while the machine rests, never under a running shot.
  const calWanted = () => state.flowCal.profiles[state.workflow?.profile?.title] ?? state.flowCal.base;
  const calReady = () => state.ready && heard && state.connected && state.machine.state === 'idle' && !state.flowCal.auto;
  const readCalStore = async () => {
    const stored = await readKv('flow-cal');
    if (!stored.ok) return false;
    const { base, profiles, since } = asObject(stored.value);
    state.flowCal.base = calValue(base);
    state.flowCal.profiles = Object.fromEntries(Object.entries(asObject(profiles)).map(([k, v]) => [k, calValue(v)]).filter(([, v]) => v !== null));
    state.flowCal.since = since > 0 ? since : 0;
    calLoaded = true;
    return true;
  };
  async function readMachineCal() {
    const got = (await api.get('/machine/calibration'))?.flowMultiplier;
    if (!(got > 0)) throw new Error('no flow calibration');
    return (state.flowCal.machine = got);
  }
  const storeCal = ({ base, profiles, since }) => api.post(`/store/${NS}/flow-cal`, { base, profiles, since });

  // Puts the wanted value on the machine if another one is there. One at a time, always for the profile of that moment.
  // Asking the machine goes over Bluetooth, next to the profile being sent: with `known` it is asked only when another
  // value is wanted than the one last seen there. After each shot, wake-up and connection it is asked in any case.
  function followFlowCal({ quiet = false, known = false } = {}) {
    if (state.flowCal.base === null || !calReady()) return calChain;
    if (known && calWanted() === calChecked) return calChain;
    calChain = calChain.then(async () => {
      const want = calWanted();
      if (want === null || !calReady()) return true;
      try {
        calChecked = null;
        if (Math.abs(await readMachineCal() - want) < 0.0015) { calChecked = want; return true; }
        if (!calReady() || want !== calWanted()) return true; // a shot began or another profile was chosen: that one asks again
        await api.post('/machine/calibration', { flowMultiplier: want });
        state.flowCal.since = Date.now();
        storeCal(state.flowCal).catch(() => {});
        if (Math.abs(await readMachineCal() - want) >= 0.0015) throw new Error('not taken over');
        calChecked = want;
        if (!quiet) notify(`유량 보정을 ${calText(want)}로 바꿨어요.`);
        emit();
        return true;
      } catch {
        notify('유량 보정 값을 머신에 쓰지 못했습니다.');
        return false;
      }
    });
    return calChain;
  }

  // What the calibration screen shows, read afresh.
  async function readFlowCal() {
    try {
      const plugin = (await api.get('/plugins'))?.find?.((p) => p?.id === AUTO_CAL && p.loaded);
      const settings = plugin ? await api.get(`/plugins/${AUTO_CAL}/settings`).catch(() => null) : null;
      state.flowCal.plugin = Boolean(plugin);
      // when it cannot be told whether the plugin is at work, it is taken to be: two hands on one value is worse
      state.flowCal.auto = Boolean(plugin) && (settings?.Enabled ?? plugin.settings?.Enabled?.default ?? true) !== false;
    } catch { /* as it was */ }
    if (state.connected) await readMachineCal().catch(() => {});
    emit();
  }

  // One value: for the profile with this title, or (title null) for all without their own. value null takes a profile's own away.
  async function changeFlowCal(title, value) {
    await readFlowCal();
    const cal = state.flowCal;
    if (cal.auto) return { error: '자동 보정 플러그인이 켜져 있어요. 직접 저장하려면 플러그인을 먼저 꺼 주세요.' };
    if (!state.connected) return { error: '머신이 연결되어 있어야 저장할 수 있어요.' };
    if (state.machine.state !== 'idle') return { error: '머신이 켜진 채 쉬고 있을 때만 저장할 수 있어요.' };
    if (!calLoaded && !(await readCalStore())) return { error: '저장해 둔 보정값을 읽지 못했어요. 잠시 뒤 다시 해 주세요.' };
    const base = cal.base ?? calValue(cal.machine);
    if (base === null) return { error: '머신의 지금 보정값을 읽지 못했어요. 잠시 뒤 다시 해 주세요.' };
    const profiles = { ...cal.profiles };
    if (title !== null) { if (value === null) delete profiles[title]; else profiles[title] = value; }
    const next = { base: title === null ? value : base, profiles, since: cal.since };
    try { await storeCal(next); } catch { return { error: '저장하지 못했어요. 잠시 뒤 다시 해 주세요.' }; }
    Object.assign(cal, next);
    const done = await followFlowCal({ quiet: true });
    emit();
    return done === false ? { error: '값은 저장했지만 머신에 쓰지 못했어요. 머신이 쉴 때 다시 써 볼게요.' } : { ok: true };
  }
  async function saveFlowCal(input, title) {
    const value = calValue(input);
    return value === null ? { error: '0.35–2.00 사이로 넣어 주세요.' } : changeFlowCal(title, value);
  }
  // A profile's own value goes with it to its new name.
  function renameFlowCal(from, to) {
    const { [from]: value, ...rest } = state.flowCal.profiles;
    if (value === undefined || state.profiles.some((p) => p.title === from)) return;
    state.flowCal.profiles = { ...rest, [to]: value };
    storeCal(state.flowCal).catch(() => notify('유량 보정 값을 새 이름으로 옮기지 못했습니다.'));
  }
  const clearFlowCal = (title) => changeFlowCal(title, null);

  // A shot without its value recorded ran with today's, as long as this skin has not changed that since
  // (one brought over from the old app may have had any).
  const sinceLastChange = (id, at) => !String(id).startsWith('de1app-') && Date.parse(at) > state.flowCal.since;
  // The latest shots, newest first. known: whether the value they ran with can be told.
  async function flowShots() {
    const items = (await api.get('/shots?limit=30'))?.items ?? [];
    return items.map((s) => ({ id: s.id, title: s.workflow?.profile?.title ?? '', at: s.timestamp, known: s.workflow?.machine?.flowCalibration > 0 || sinceLastChange(s.id, s.timestamp) }));
  }
  async function flowShot(id) {
    const curve = shotCurve(await api.get(`/shots/${encodeURIComponent(id)}`));
    if (curve.used !== null) return { ...curve, assumed: false };
    const same = sinceLastChange(id, curve.at);
    return { ...curve, used: same ? state.flowCal.machine : null, assumed: same };
  }

  async function load() {
    const safe = (p, fallback) => p.catch(() => fallback);
    // The lists must load: showing "no beans" after a failed read would invite registering them again.
    const [workflow, profiles, beans, grinders, combosStored, recentStored, steamStored, tankStored, viz, plugins, settings, info] = await Promise.all([
      api.get('/workflow'),
      api.get('/profiles'),
      api.get('/beans'),
      api.get('/grinders'),
      readKv('combos'),
      readKv('recent-beans'),
      readKv('steam'),
      readKv('tank'),
      safe(api.get('/plugins/visualizer.reaplugin/settings'), null),
      safe(api.get('/plugins'), []),
      safe(api.get('/settings'), null),
      safe(api.get('/machine/info'), null),
    ]);
    state.profiles = (profiles ?? []).map(toEntry);
    const batches = await Promise.all((beans ?? []).map((b) => safe(api.get(`/beans/${b.id}/batches`), [])));
    (beans ?? []).forEach((b, i) => bags.set(b.id, batches[i] ?? []));
    state.beans = (beans ?? []).map((b) => toBean(b, bags.get(b.id)[0]));
    state.grinders = (grinders ?? []).map((g) => ({ id: g.id, model: g.model, step: g.settingSmallStep ?? 0.5 }));
    combos = asObject(combosStored.value);
    combosLoaded = combosStored.ok;
    state.recentBeans = asIds(recentStored.value);
    recentLoaded = recentStored.ok;
    steamMemory = steamStored.value?.remembered ?? null;
    state.tankFull = tankStored.value?.fullMm > 0 ? tankStored.value.fullMm : null;
    // The settings screen is a separate plugin and is not always installed.
    state.settingsUi = Array.isArray(plugins) && plugins.some((p) => p?.id === 'settings.reaplugin' && p.loaded);
    state.charging = typeof settings?.chargingMode === 'string' ? settings.chargingMode : null;
    state.dyeUi = Array.isArray(plugins) && plugins.some((p) => p?.id === 'dye2.reaplugin' && p.loaded);
    state.simulated = Array.isArray(settings?.simulatedDevices) ? settings.simulatedDevices.includes('machine') : null;
    adoptVisualizer(viz);
    state.ghc = typeof info?.GHC === 'boolean' ? info.GHC : null;
    adopt(workflow);
    // the bean in use counts too: it may have been chosen in DYE2
    state.recentBeans = touchRecent(state.recentBeans, state.beanId);
    state.ready = true;
    if (recentStored.ok && !recentStored.value && state.beans.length > BEANS_SHOWN) {
      recentFromShots();
    }

    readCalStore().then(readFlowCal).then(() => followFlowCal());
    let lost = false;
    closers.push(api.stream('/machine/snapshot', onSnapshot, (s) => {
      state.apiUp = s === 'open';
      if (state.apiUp && lost) resync();
      lost = !state.apiUp;
      emit();
    }));
    closers.push(api.stream('/scale/snapshot', (msg) => {
      if ('status' in msg) state.scale.connected = msg.status === 'connected';
      else if ('weight' in msg) { state.scale.connected = true; state.scale.weight = msg.weight; state.scale.weightFlow = msg.weightFlow ?? null; settle(); }
      emit();
    }));
    closers.push(api.stream('/devices', (msg) => {
      if (!Array.isArray(msg.devices)) return;
      const had = state.connected;
      state.connected = msg.devices.some((d) => d.type === 'machine' && d.state === 'connected');
      if (state.connected && !had) readFlowCal().then(() => followFlowCal());
      // The machine may connect after the screen loads; ask once it is there.
      if (state.connected && state.ghc === null) api.get('/machine/info').then((i) => { if (typeof i?.GHC === 'boolean') { state.ghc = i.GHC; emit(); } }).catch(() => {});
      emit();
    }));
    closers.push(api.stream('/machine/waterLevels', (msg) => { state.water = msg.currentLevel ?? null; state.refill = msg.refillLevel > 0 ? msg.refillLevel : null; emit(); }));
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
    load, close, clearShot, resync, touched, adjust, set, saveProfile, selectBean, showProfiles, hiddenProfiles, selectProfile, selectGrinder, useSetup, beanOf, profileLike, profileTitle,
    start, stop, setTool, runTool, saveVisualizer, toggleSleep, toggleSteam, connectScale, say, readFlowCal, saveFlowCal, clearFlowCal, flowShots, flowShot, nextCharging, calibrateTank, resetTank, setRefill,
    addBean, editBean, archiveBean, addGrinder, editGrinder, removeGrinder,
  };
}
