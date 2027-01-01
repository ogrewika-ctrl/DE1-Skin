// The shots Decaid has stored: which one the main screen shows, and the setups used last. No DOM.
// The list comes without the measurements; those are read for the one shot that is looked at.
import { createPhaseTracker, profileTemperature, comboKey, round } from './logic.js';

const SETUPS = 4;
const SETTLE_MAX = 10; // g, as in the store: a bigger step after the end is not coffee still dripping
const KEEP = 12;       // shots kept with their curves
const POURING = ['preinfusion', 'pouring'];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// A stored shot in the shape of the store's own `shot`, so that both are drawn alike.
export function pastShot(record) {
  const steps = record?.workflow?.profile?.steps ?? [];
  const c = record?.workflow?.context ?? {};
  const tracker = createPhaseTracker(steps.map((s) => s.name ?? ''));
  const series = [];
  let start = null;
  let weight = null;
  for (const { machine, scale } of record?.measurements ?? []) {
    const at = Date.parse(machine?.timestamp);
    if (!Number.isFinite(at)) continue;
    const w = num(scale?.weight);
    if (POURING.includes(machine.state?.substate)) {
      start ??= at;
      const t = (at - start) / 1000;
      if (Number.isInteger(machine.profileFrame)) tracker.update(machine.profileFrame, t);
      series.push({ t, p: num(machine.pressure), f: num(machine.flow), temp: num(machine.mixTemperature), w, wf: num(scale?.weightFlow) });
      weight = w;
    } else if (series.length && weight !== null && w > weight && w - weight <= SETTLE_MAX) weight = w;
  }
  const noted = num(record?.annotations?.actualYield);
  return {
    running: false, seconds: series.at(-1)?.t ?? 0, series, phases: tracker.phases(), boundaries: tracker.boundaries(),
    plan: { steps, dose: num(c.targetDoseWeight), goal: num(c.targetYield) }, final: noted > 0 ? noted : weight,
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function whenWords(at, now = new Date()) {
  const d = new Date(at ?? NaN);
  if (Number.isNaN(d.getTime())) return '';
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  if (d.getFullYear() !== now.getFullYear()) return `${day}, ${d.getFullYear()}`;
  const time = [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  return `${d.toDateString() === now.toDateString() ? 'today' : day} ${time}`;
}

// perRead × reads: how far back setups are looked for. waits: when to look for a shot that has just ended.
export function createHistory(api, store, { perRead = 40, reads = 3, waits = [1500, 4000, 10000] } = {}) {
  const { state } = store;
  let entries = [];            // newest first
  let at = { kind: 'next' };   // what is shown: the coming shot, the one just pulled ('own'), or a stored one ('past', with its id)
  let own = null;              // about the shot just pulled: its workflow, when it began, and the id it was stored under
  let pair = null;             // the bean and profile in use
  let wasRunning = false;
  const curves = new Map();    // id → shot, or false when it could not be read
  const listeners = new Set();
  const timers = new Set();
  const emit = () => { for (const fn of listeners) fn(); };

  const toEntry = (s) => ({ id: s.id, at: s.timestamp ?? null, title: s.workflow?.profile?.title ?? '', profile: s.workflow?.profile ?? null, context: s.workflow?.context ?? {} });
  const pairOf = (e) => comboKey(store.beanOf(e.context)?.id, e.title);
  const hasOwn = () => own !== null && !state.shot.running && state.shot.series.length > 0;
  const stored = () => (hasOwn() && own.id ? entries.filter((e) => e.id !== own.id) : entries);
  const pages = () => [...(hasOwn() ? [{ kind: 'own' }] : []), ...stored().map((e) => ({ kind: 'past', id: e.id }))];
  const place = () => (at.kind === 'next' ? -1 : pages().findIndex((p) => p.kind === at.kind && p.id === at.id));

  async function read(id) {
    if (curves.get(id)) return;
    curves.delete(id);
    let shot = false;
    try { shot = pastShot(await api.get(`/shots/${encodeURIComponent(id)}`)); } catch { /* said on the screen */ }
    curves.set(id, shot);
    if (curves.size > KEEP) curves.delete([...curves.keys()].find((k) => k !== at.id));
    emit();
  }
  function show(next) {
    at = next;
    if (at.kind === 'past') read(at.id);
    emit();
  }
  // What belongs to the bean and profile in use: the shot just pulled, else the last one with them, else what is planned.
  function latest() {
    const e = hasOwn() ? null : entries.find((x) => pairOf(x) === pair);
    show(hasOwn() ? { kind: 'own' } : e ? { kind: 'past', id: e.id } : { kind: 'next' });
  }

  async function readList(limit, offset = 0) {
    const got = ((await api.get(`/shots?limit=${limit}&offset=${offset}`))?.items ?? []).filter((s) => s?.id).map(toEntry);
    const known = new Set(entries.map((e) => e.id));
    return { got, fresh: got.filter((e) => !known.has(e.id)) };
  }
  async function load() {
    try {
      for (let i = 0; i < reads; i++) {
        const { got, fresh } = await readList(perRead, i * perRead);
        entries = [...entries, ...fresh];
        if (i === 0) latest(); else emit();
        if (got.length < perRead || setups().length >= SETUPS) break;
      }
    } catch { /* the screen works without past shots */ }
  }
  // The shot just pulled, once Decaid has stored it.
  async function lookForOwn(mine) {
    if (mine.id || mine !== own) return;
    try {
      const { fresh } = await readList(5);
      if (!fresh.length || mine !== own) return;
      mine.id = fresh[0].id;
      entries = [...fresh, ...entries];
      emit();
    } catch { /* asked again, or with the next shot */ }
  }

  function follow() {
    if (!state.ready) return;
    const { shot } = state;
    if (shot.running && !wasRunning) own = { id: null, at: new Date(), title: state.workflow.profile?.title ?? '', profile: state.workflow.profile, context: { ...state.workflow.context } };
    if (!shot.running && wasRunning) {
      const mine = own;
      for (const ms of waits) { const t = setTimeout(() => { timers.delete(t); lookForOwn(mine); }, ms); timers.add(t); }
      wasRunning = false;
      latest();
    }
    wasRunning = shot.running;
    const now = comboKey(state.beanId, store.profileTitle());
    if (now !== pair || (at.kind === 'own' && !shot.running && !hasOwn())) { pair = now; latest(); }
  }

  // ---- setups: bean, profile and values of the last shot with each pair ----
  let made = { from: [], list: [] };
  function setups() {
    // worked out again only when something in it changed: this is asked with every reading of the machine
    const from = [entries, [...state.beans.map((b) => [b.id, b.name, b.batchId]), ...state.profiles.map((p) => [p.id, p.title, profileTemperature(p.profile)]), ...state.grinders.map((g) => [g.id, g.model])].join()];
    if (from.every((x, i) => x === made.from[i])) return made.list;
    const list = [];
    const seen = new Set();
    for (const e of entries) {
      const bean = store.beanOf(e.context);
      const profile = store.profileLike(e.profile);
      if (!bean || !profile || seen.has(`${bean.id}|${profile.id}`)) continue;
      seen.add(`${bean.id}|${profile.id}`);
      const c = e.context;
      const grinder = state.grinders.find((g) => g.id === c.grinderId);
      const [was, base] = [profileTemperature(e.profile), profileTemperature(profile.profile)];
      const dose = num(c.targetDoseWeight), goal = num(c.targetYield);
      const values = { targetYield: goal ?? 0 };
      if (c.grinderSetting != null) values.grinderSetting = String(c.grinderSetting);
      if (dose !== null) values.targetDoseWeight = dose;
      if (grinder) { values.grinderId = grinder.id; values.grinderModel = grinder.model; }
      list.push({
        id: e.id, beanId: bean.id, bean: bean.name, profileId: profile.id, title: profile.title, grind: values.grinderSetting ?? '', dose, goal,
        tempDelta: was !== null && base !== null ? round(was - base, 0.1) : 0, context: values,
      });
      if (list.length === SETUPS) break;
    }
    made = { from, list };
    return list;
  }
  function inUse(setup) {
    const c = state.workflow?.context ?? {};
    return setup.beanId === state.beanId && setup.profileId === state.profileId && Math.abs(setup.tempDelta - state.tempDelta) < 0.05
      && Object.entries(setup.context).every(([k, v]) => String(c[k] ?? '') === String(v) || (k === 'targetYield' && !v && !c[k]));
  }

  const unsubscribe = store.subscribe(follow);
  return {
    load, setups, inUse,
    entries: () => entries,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // kind, the shot to draw (null while it is being read) and what it was pulled with
    view() {
      if (state.shot.running) return { kind: 'live', shot: state.shot, entry: own, last: true };
      if (at.kind === 'own') return { kind: 'own', shot: state.shot, entry: own, last: true };
      if (at.kind === 'next') return { kind: 'next', shot: null };
      const shot = curves.get(at.id);
      return { kind: 'past', shot: shot || null, failed: shot === false, entry: entries.find((e) => e.id === at.id), last: place() === 0 };
    },
    canPage: (by) => (by > 0 ? place() + 1 < pages().length : place() > -1),
    page(by) { // +1: one shot back in time
      const to = place() + by;
      if (to < -1 || to >= pages().length) return;
      show(to === -1 ? { kind: 'next' } : pages()[to]);
    },
    close() { unsubscribe(); for (const t of timers) clearTimeout(t); },
  };
}
