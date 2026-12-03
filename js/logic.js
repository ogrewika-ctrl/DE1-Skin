// Pure calculations. No DOM, no network.

export const ROAST_LEVELS = ['Light', 'Medium Light', 'Medium', 'Medium Dark', 'Dark'];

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
  const next = Math.max(0, round(n + dir * step, step));
  return next.toFixed(decimals(step));
}

export function coffeeNameWithRoast(name, roast) {
  return roast ? `${name} (${roast})` : name;
}

const STEAM_MIN = 135;
const STEAM_MAX = 160;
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
  sleeping: ['절전 중 · 눌러서 깨우기', 'off'],
  heating: ['예열 중', 'busy'],
  preheating: ['예열 중', 'busy'],
  hotWater: ['온수 나오는 중', 'busy'],
  flush: ['플러시 중', 'busy'],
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

export function axisMax(tSeconds) {
  return Math.max(30, (Math.floor(tSeconds / 10) + 1) * 10);
}

// ---- profile editing ----
// What a DE1 step accepts. [min, max, label, unit]
const STEP_LIMITS = {
  pressure: [0, 12, '압력', 'bar'],
  flow: [0, 10, '유량', 'mL/s'],
  seconds: [0, 127, '시간', '초'],
  temperature: [20, 105, '온도', '°C'],
};
const typedNumber = (raw) => {
  const text = String(raw ?? '').trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(text) ? round(Number(text), 0.1) : NaN;
};

// Returns { profile } with a new title and each step's target, time and temperature replaced,
// or { error } naming the first value that cannot be used. Every other field is kept as it is.
export function applyProfileEdits(profile, { title, steps }) {
  const name = String(title ?? '').trim();
  if (!name) return { error: '프로파일 이름을 입력해 주세요.' };
  const copy = JSON.parse(JSON.stringify(profile));
  copy.title = name;
  for (let i = 0; i < (copy.steps ?? []).length; i++) {
    const step = copy.steps[i];
    const target = step.pump === 'flow' ? 'flow' : 'pressure';
    const typed = { [target]: steps?.[i]?.value, seconds: steps?.[i]?.seconds, temperature: steps?.[i]?.temperature };
    for (const [field, raw] of Object.entries(typed)) {
      const [min, max, label, unit] = STEP_LIMITS[field];
      const n = typedNumber(raw);
      if (!(n >= min && n <= max)) return { error: `${i + 1}단계 ${label}: ${min}–${max} ${unit} 사이의 숫자를 입력해 주세요.` };
      step[field] = n;
    }
  }
  return { profile: copy };
}
