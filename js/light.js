// Pure calculations of the main screen: where the figures at the ends of the lines and the names of the steps stand,
// and the English words. No DOM, no network.
import { goalKey, number } from './profile-edit.js';
import { goalText } from './trace.js';
import { TOOLS, isSteamOn } from './logic.js';

// Each figure wants to stand beside the end of its line. Where they would lie on each other they make way, as little
// as needed and never out of [top, bottom]. before: the order of the last picture; two that swap places do so
// only once they have clearly passed each other, so that nothing flickers while the lines run together.
const PASSED = 14;
export function spread(items, { top, bottom, before = [] }) {
  const rank = (i) => { const n = before.indexOf(i.name); return n < 0 ? before.length : n; };
  const list = [...items].sort((a, b) => rank(a) - rank(b) || a.y - b.y);
  for (let pass = 0; pass < list.length; pass++) {
    for (let i = 1; i < list.length; i++) {
      const settled = before.includes(list[i].name) && before.includes(list[i - 1].name);
      if (list[i - 1].y > list[i].y + (settled ? PASSED : 0)) [list[i - 1], list[i]] = [list[i], list[i - 1]];
    }
  }
  // groups of figures that touch move together around the middle of their wishes
  let groups = list.map((i) => ({ items: [i], want: i.y, h: i.h }));
  const start = (g) => Math.min(Math.max(g.want - g.h / 2, top), Math.max(top, bottom - g.h));
  for (let i = 1; i < groups.length;) {
    const [a, b] = [groups[i - 1], groups[i]];
    if (start(a) + a.h <= start(b)) { i++; continue; }
    const all = [...a.items, ...b.items];
    const h = a.h + b.h;
    let offset = 0, sum = 0;
    for (const it of all) { sum += it.y - (offset + it.h / 2 - h / 2); offset += it.h; }
    groups.splice(i - 1, 2, { items: all, want: sum / all.length, h });
    i = Math.max(1, i - 1);
  }
  const at = {};
  for (const g of groups) {
    let y = start(g);
    for (const it of g.items) { at[it.name] = y + it.h / 2; y += it.h; }
  }
  return { at, order: list.map((i) => i.name) };
}

export function limitWords(step) {
  const v = number(step.limiter?.value);
  return v > 0 ? `max ${Number(v.toFixed(1))} ${goalKey(step) === 'flow' ? 'bar' : 'mL/s'}` : '';
}

// Name and goal over each step, as much as its width allows: with many steps the goal alone, or nothing.
// The step being poured is always named in full; what stands in its way is left out.
// columns: [{ name, step, x0, x1, now }], width(text, 'name' | 'goal'), right: the edge of the picture
export function headings(columns, width, { right, gap = 14 }) {
  const out = [];
  const now = columns.find((c) => c.now);
  const goals = (c) => { const g = c.step ? goalText(c.step) : ''; const l = c.step ? limitWords(c.step) : ''; return [l && `${g}, ${l}`, g].filter(Boolean); };
  let taken = null;
  if (now) {
    const goal = goals(now)[0] ?? '';
    const w = Math.max(width(now.name, 'name'), width(goal, 'goal'));
    const x = Math.max(0, Math.min(now.x0, right - w - gap));
    out.push({ x, name: now.name, goal, now: true });
    taken = [x - gap, x + w + gap];
  }
  for (const c of columns) {
    if (c === now) continue;
    const room = c.x1 - c.x0 - gap;
    const name = width(c.name, 'name') <= room ? c.name : '';
    const goal = goals(c).find((g) => width(g, 'goal') <= room) ?? '';
    if (!name && !goal) continue;
    const end = c.x0 + Math.max(name ? width(name, 'name') : 0, goal ? width(goal, 'goal') : 0);
    if (taken && end > taken[0] && c.x0 < taken[1]) continue;
    out.push({ x: c.x0, name, goal, now: false });
  }
  return out;
}

// ---- words of the main screen ----
const STATES = {
  idle: 'Ready', booting: 'Starting', sleeping: 'Asleep', heating: 'Heating', preheating: 'Heating', hotWater: 'Hot water', flush: 'Flushing',
  steam: 'Steaming', steamRinse: 'Rinsing wand', cleaning: 'Cleaning', descaling: 'Descaling', needsWater: 'Refill tank', busy: 'Busy',
  airPurge: 'Purging air', skipStep: 'Skipping step', calibration: 'Calibrating', selfTest: 'Self-test', fwUpgrade: 'Updating firmware', error: 'Machine error',
};
export function stateWords({ connected, state, substate, stopping = false }) {
  if (!connected) return 'Disconnected';
  if (state === 'espresso') {
    if (stopping) return 'Stopping';
    if (substate === 'preparingForShot') return 'Preparing';
    if (substate === 'preinfusion') return 'Preinfusion';
    return substate === 'pouringDone' ? 'Finishing' : 'Extracting';
  }
  if (state === 'idle' && substate === 'preparingForShot') return 'Heating';
  return STATES[state] ?? String(state ?? 'Unknown');
}
const plain = (v, digits) => Number(v ?? 0).toFixed(digits);
export function toolWords(kind, data) {
  if (!data || !TOOLS[kind]) return '';
  if (kind === 'flush') return `${plain(data.duration, 0)} s, ${plain(data.flow, 1)} mL/s`;
  if (kind === 'water') return `${plain(data.targetTemperature, 0)} °C, ${plain(data.volume, 0)} mL`;
  return isSteamOn(data) ? `${plain(data.targetTemperature, 0)} °C, ${plain(data.duration, 0)} s` : 'Heater off';
}
// roastAge says it in Korean; the main screen needs the bare number of days
export const ageWords = (text) => (/^\d+/.test(text) ? `day ${parseInt(text, 10)}` : text ? 'roasted today' : '');
export const ratioWords = (out, dose) => (out > 0 && dose > 0 ? `1 : ${(out / dose).toFixed(1)}` : '');
