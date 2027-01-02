// Pure calculations. No DOM, no network.

export const ROAST_LEVELS = ['Light', 'Medium Light', 'Medium', 'Medium Dark', 'Dark'];
// DYE2 stores the level as 'medium-dark'; this skin shows 'Medium Dark'. Both spellings are read.
const roastKey = (text) => String(text ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
export const roastValue = (label) => (label ? roastKey(label) : null);
export function roastLabel(stored) {
  if (!stored) return null;
  return ROAST_LEVELS.find((l) => roastKey(l) === roastKey(stored)) ?? String(stored);
}

const decimals = (step) => {
  const s = String(step);
  return s.includes('.') ? s.split('.')[1].length : 0;
};

export function round(n, step) {
  return Number((Math.round(n / step) * step).toFixed(decimals(step)));
}

export function profileTemperature(profile) {
  const t = profile?.steps?.[0]?.temperature;
  return typeof t === 'number' ? t : null;
}

export function shiftProfile(profile, delta) {
  const copy = JSON.parse(JSON.stringify(profile));
  for (const step of copy.steps ?? []) {
    if (typeof step.temperature === 'number') step.temperature = round(step.temperature + delta, 0.1);
  }
  return copy;
}

export function comboKey(beanId, profileTitle) {
  return `${beanId ?? '-'}|${profileTitle}`;
}

export function makeCombo(state) {
  const c = state.workflow?.context ?? {};
  return {
    tempDelta: state.tempDelta ?? 0,
    grinderSetting: c.grinderSetting ?? null,
    dose: c.targetDoseWeight ?? null,
    yield: c.targetYield ?? null,
    grinderId: c.grinderId ?? null,
  };
}

export function stepGrind(setting, dir, step) {
  const text = String(setting ?? '').trim();
  const n = text === '' ? 0 : Number(text);
  if (!Number.isFinite(n)) return text;
  // Add the step exactly; do not snap to multiples of it (1.8 + 0.5 is 2.3, not 2.5).
  const digits = Math.max(decimals(step), decimals(n));
  return Math.max(0, n + dir * step).toFixed(digits);
}

export function coffeeNameWithRoast(name, roast) {
  return roast ? `${name} (${roast})` : name;
}

const STEAM_MIN = 135;
const STEAM_MAX = 170;
const STEAM_DEFAULT = 148;

export function isSteamOn(steamSettings) {
  return (steamSettings?.targetTemperature ?? 0) >= STEAM_MIN;
}

export function steamOff(steamSettings) {
  return {
    next: { ...steamSettings, targetTemperature: 0 },
    remembered: isSteamOn(steamSettings) ? steamSettings.targetTemperature : null,
  };
}

export function steamOn(steamSettings, remembered) {
  const target = Math.min(STEAM_MAX, Math.max(STEAM_MIN, remembered ?? STEAM_DEFAULT));
  return { ...steamSettings, targetTemperature: target };
}

const STATE_TEXT = {
  idle: ['준비됨', 'ok'],
  booting: ['시작하는 중', 'busy'],
  sleeping: ['절전 중', 'off'],
  heating: ['예열 중', 'busy'],
  preheating: ['예열 중', 'busy'],
  hotWater: ['온수 나오는 중', 'busy'],
  flush: ['물흘리기 중', 'busy'],
  steam: ['스팀 중', 'busy'],
  steamRinse: ['스팀 완드 세척 중', 'busy'],
  cleaning: ['세척 중', 'busy'],
  descaling: ['디스케일링 중', 'busy'],
  needsWater: ['물 부족', 'warn'],
  busy: ['머신 작업 중', 'busy'],
  airPurge: ['공기 빼는 중', 'busy'],
  skipStep: ['단계 건너뛰는 중', 'busy'],
  calibration: ['보정 중', 'busy'],
  selfTest: ['자가 점검 중', 'busy'],
  fwUpgrade: ['펌웨어 업데이트 중', 'busy'],
  error: ['머신 오류', 'warn'],
};

export function machineStatus({ connected, state, substate, shotSeconds }) {
  if (!connected) return { text: '연결 끊김', tone: 'off', canStart: false, canFlush: false, sleeping: false };
  if (state === 'espresso') {
    const label = substate === 'preinfusion' ? '프리인퓨전' : substate === 'preparingForShot' ? '추출 준비' : '추출 중';
    return { text: `${label} · ${Math.floor(shotSeconds ?? 0)}초`, tone: 'busy', canStart: false, canFlush: false, sleeping: false };
  }
  // A DE1 that is still warming up reports idle with this substate.
  if (state === 'idle' && substate === 'preparingForShot') {
    return { text: '예열 중', tone: 'busy', canStart: false, canFlush: true, sleeping: false };
  }
  const [text, tone] = STATE_TEXT[state] ?? [String(state ?? '상태 모름'), 'busy'];
  const idle = state === 'idle';
  return { text, tone, canStart: idle, canFlush: idle, sleeping: state === 'sleeping' };
}

export function createPhaseTracker(stepNames) {
  const names = [...stepNames];
  let starts = []; // starts[i] = time frame i began
  let current = -1;
  let last = 0;
  const nameOf = (i) => names[i] || `단계 ${i + 1}`;
  return {
    update(frame, tSeconds) {
      last = tSeconds;
      if (frame === current) return;
      for (let i = Math.max(current + 1, 0); i <= frame; i++) starts[i] = tSeconds;
      current = frame;
    },
    reset() { starts = []; current = -1; last = 0; },
    phases() {
      const count = Math.max(names.length, current + 1);
      return Array.from({ length: count }, (_, i) => {
        if (i > current) return { name: nameOf(i), seconds: 0, status: 'todo' };
        const end = i < current ? starts[i + 1] : last;
        return { name: nameOf(i), seconds: round(end - starts[i], 0.1), status: i < current ? 'done' : 'now' };
      });
    },
    boundaries() { return starts.slice(1, current + 1); },
  };
}

// The time axis of a finished shot: it fills the width.
export function axisMax(tSeconds) {
  return Math.max(0.5, tSeconds);
}
// Seconds between two time labels, as in Streamline.
export function timeTick(tSeconds) {
  return tSeconds < 15 ? 1 : tSeconds < 60 ? 5 : tSeconds < 100 ? 20 : 30;
}

// The left scale (bar, mL/s, g/s) ends at 10 for an ordinary shot and grows in steps of 2 when a reading goes above it.
// The machine can be asked for up to 12 bar and flow steps may push it a little further; 16 keeps a wild reading from flattening the chart.
export function scaleTop(series) {
  let peak = 0;
  for (const d of series) for (const v of [d.p, d.f, d.wf]) if (Number.isFinite(v) && v > peak) peak = v;
  return Math.min(16, Math.max(10, Math.ceil(peak / 2) * 2));
}

// The trace up to a moment between two samples, ending in a point on the straight line between them.
// Drawing a little further each frame makes the line glide instead of jumping from sample to sample.
export function reveal(series, t) {
  const n = series.length;
  if (n === 0 || t >= series[n - 1].t) return series;
  const i = series.findIndex((d) => d.t >= t);
  if (i <= 0) return series.slice(0, 1);
  const a = series[i - 1], b = series[i];
  if (b.t === t) return series.slice(0, i + 1);
  const k = (t - a.t) / (b.t - a.t);
  const mix = (key) => (typeof a[key] === 'number' && typeof b[key] === 'number' ? a[key] + (b[key] - a[key]) * k : a[key]);
  return [...series.slice(0, i), { t, p: mix('p'), f: mix('f'), temp: mix('temp'), w: mix('w'), wf: mix('wf') }];
}

// Flush, hot water and steam: where each lives in the workflow and what can be set.
// Ranges are the ones Decaid's own editor offers (doc/workflow-numeric-limits.md); they are not machine limits.
export const TOOLS = {
  flush: { title: '물흘리기', state: 'flush', key: 'rinseData', fields: [
    { id: 'duration', label: '시간', unit: '초', min: 1, max: 60, step: 1, digits: 0 },
    { id: 'flow', label: '유량', unit: ' mL/s', min: 1, max: 8, step: 0.5, digits: 1 },
  ] },
  water: { title: '물공급', state: 'hotWater', key: 'hotWaterData', fields: [
    { id: 'targetTemperature', label: '온도', unit: '°C', min: 50, max: 95, step: 1, digits: 0 },
    { id: 'volume', label: '양', unit: ' mL', min: 1, max: 250, step: 5, digits: 0 },
    { id: 'duration', label: '최대 시간', unit: '초', min: 1, max: 60, step: 1, digits: 0 },
    { id: 'flow', label: '유량', unit: ' mL/s', min: 1, max: 10, step: 0.5, digits: 1 },
  ] },
  steam: { title: '스팀', state: 'steam', key: 'steamSettings', fields: [
    { id: 'targetTemperature', label: '온도', unit: '°C', min: STEAM_MIN, max: STEAM_MAX, step: 1, digits: 0 },
    { id: 'duration', label: '시간', unit: '초', min: 1, max: 120, step: 5, digits: 0 },
    { id: 'flow', label: '유량', unit: ' mL/s', min: 0.4, max: 2.5, step: 0.1, digits: 1 },
  ] },
};

export const toolField = (kind, id) => TOOLS[kind]?.fields.find((f) => f.id === id) ?? null;
export const toolText = (field, value) => `${Number(value ?? 0).toFixed(field.digits)}${field.unit}`;

// A typed value, or null when it is not a number inside the field's range.
export function toolValue(kind, id, raw) {
  const f = toolField(kind, id);
  const t = String(raw ?? '').trim().replace(',', '.');
  if (!f || !/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  if (n < f.min || n > f.max) return null;
  if (f.digits === 0) return Number.isInteger(n) ? n : null;
  return Math.round(n * 10) / 10;
}

export function toolSummary(kind, data) {
  if (!data || !TOOLS[kind]) return '';
  const show = (id) => toolText(toolField(kind, id), data[id]);
  if (kind === 'flush') return `${show('duration')} · ${show('flow')}`;
  if (kind === 'water') return `${show('targetTemperature')} · ${show('volume')}`;
  return isSteamOn(data) ? `${show('targetTemperature')} · ${show('duration')}` : '히터 꺼짐';
}

// ---- sleep screen ----
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const two = (n) => String(n).padStart(2, '0');
export function clockText(d) {
  return { time: `${two(d.getHours())}:${two(d.getMinutes())}`, date: `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEKDAYS[d.getDay()]}요일` };
}

// ---- DYE2 (Decaid's plugin for beans, grinders and shot notes) ----
// `return` is where DYE2 sends the user back: the skin's own address, not port 3000 (see app-requests.js).
export const dyeUrl = ({ host, port, href }) => `http://${host}:${port}/api/v1/plugins/dye2.reaplugin/dashboard?return=${encodeURIComponent(href)}`;

// ---- how the machine's USB port charges the tablet (Decaid switches the port by battery level) ----
const CHARGING = [['disabled', '항상 충전'], ['balanced', '40–80% 사이로 유지'], ['longevity', '45–55% 사이로 유지'], ['highAvailability', '80–95% 사이로 유지']];
export const chargingText = (mode) => CHARGING.find(([id]) => id === mode)?.[1] ?? String(mode ?? '확인 안 됨');
export const nextCharging = (mode) => CHARGING[(CHARGING.findIndex(([id]) => id === mode) + 1) % CHARGING.length][0];

// ---- water tank ----
// The machine reports the level in mm. A full tank reads about 67 mm (the top of the classic app's mm-to-mL table);
// the tank is close to straight-sided, so the share of that height is shown as the share of water.
const TANK_FULL_MM = 67;
export function waterPercent(mm, fullMm = null) {
  if (typeof mm !== 'number' || !Number.isFinite(mm)) return null;
  return Math.round(100 * Math.min(1, Math.max(0, mm / (fullMm > 0 ? fullMm : TANK_FULL_MM))));
}

// Tanks and sensors differ, so the user can say how full the tank is right now; the height of a full tank follows from that.
// Below 10 % the reading is too small to judge by. A height no tank has means that something else was typed, such as the
// level of the low-water warning.
export const tankFullFits = (fullMm) => fullMm >= 35 && fullMm <= 100;
export function tankFullMm(mm, percentNow) {
  const pct = Number(percentNow);
  if (typeof mm !== 'number' || !(mm > 0) || !(pct >= 10 && pct <= 100)) return null;
  const full = Math.round(mm * 1000 / pct) / 10;
  return tankFullFits(full) ? full : null;
}

// The machine compares the level in mm with one of its own and asks for water below it; the share beside it is only for reading.
export const REFILL_MM = [3, 40];
export function refillText(refill, now, fullMm = null) {
  const level = refill === null ? '확인 안 됨' : `${Math.round(refill * 10) / 10} mm, 약 ${waterPercent(refill, fullMm)}%`;
  return `물 부족 기준: ${level} (지금 수위 ${Math.round(now)} mm, ${waterPercent(now, fullMm)}%)`;
}


// ---- temperature scale of the shot chart ----
export function tempScale(series) {
  const cool = series.some((d) => typeof d.temp === 'number' && d.temp < 80);
  return { min: cool ? 0 : 80, max: 100 };
}

// ---- the shot as an experience ----
// The lights behind the glass drift faster as water flows (only where the drift is switched on).
export function driftRate(flow, running) {
  return running ? 1 + Math.min(6, Math.max(0, flow)) * 0.5 : 1;
}
// How full the cup is on its way to the goal weight, 0 to 1.
export function goalShare(weight, goal) {
  return weight > 0 && goal > 0 ? Math.min(1, weight / goal) : 0;
}

// ---- beans ----
// Days since roasting, from the date alone: the day after roasting is the first.
export function roastAge(date, now = new Date()) {
  const [y, m, d] = String(date ?? '').split('-').map(Number);
  if (!(y > 0 && m > 0 && d > 0)) return '';
  const days = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(y, m - 1, d)) / 86400000);
  return days > 0 ? `${days}일째` : days === 0 ? '오늘 로스팅' : '';
}
// The beans chosen last, newest first. More are kept than are shown, so putting one away brings back the one before it.
export function touchRecent(recent, id, keep = 20) {
  return id ? [id, ...recent.filter((x) => x !== id)].slice(0, keep) : recent;
}
// The few beans on the main screen: the one in use, those chosen last, then others from the list if there is room.
// They stay in the order of the list, so choosing one does not move the buttons under the finger.
export const BEANS_SHOWN = 5;
export function beanRow(beans, recent, currentId, max = BEANS_SHOWN) {
  const known = new Set(beans.map((b) => b.id));
  const order = new Set([currentId, ...recent, ...known].filter((id) => known.has(id)));
  const shown = new Set([...order].slice(0, max));
  return beans.filter((b) => shown.has(b.id));
}
