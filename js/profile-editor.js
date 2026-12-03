// The profile editor. Layout follows the classic DE1 "Advanced" editor:
// steps and a preview graph on the left, four numbered panels on the right, Steps / Limits tabs below.
import * as E from './profile-edit.js';
import { drawPreview } from './chart.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const REPEAT_DELAY_MS = 400;
const REPEAT_EVERY_MS = 90;

// Line icons drawn for this skin. `c` is the accent colour of the value they stand for.
const svg = (body, c = 'var(--fg)') => `<svg viewBox="0 0 48 48" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const T = 'var(--c-temp)', P = 'var(--c-pressure)', F = 'var(--c-flow)', W = 'var(--c-weight)';
const gauge = (mark) => `<path d="M10 34a16 16 0 1 1 28 0"/><path d="M8 40h32"/><circle cx="24" cy="26" r="2.4" fill="currentColor" stroke="none"/>${mark}`;
const cup = (mark) => `<path d="M11 14h26l-3 24H14z"/><path d="M13.5 26c4-3 7 3 10.500 0s7-3 10.500 0" opacity=".9"/>${mark}`;
const ICON = {
  temperature: svg('<path d="M21 8a3 3 0 0 1 6 0v18.500a8 8 0 1 1-6 0z"/><path d="M24 20v12"/><circle cx="24" cy="33" r="3.600" fill="' + T + '" stroke="none"/>', T),
  coffee: svg('<path d="M6 16h24a4 4 0 0 1 0 8H18l-3-4H6z"/><path d="M30 20h12"/><path d="M19 30c0 5 3 8 6 8s6-3 6-8z" fill="' + T + '" fill-opacity=".35"/>', T),
  water: svg('<rect x="8" y="14" width="32" height="20" rx="5"/><path d="M24 19c3 4 4.500 6 4.500 8a4.500 4.500 0 0 1-9 0c0-2 1.500-4 4.500-8z" fill="' + T + '" fill-opacity=".35"/>', T),
  pressure: svg(gauge('<path d="M24 26l8-9"/>'), P),
  flow: svg(cup('<path d="M8 6c2 2.600 3 4 3 5.400a3 3 0 0 1-6 0c0-1.400 1-2.800 3-5.400z" fill="' + F + '" fill-opacity=".5"/>'), F),
  fast: svg('<path d="M8 40V12h8v28M20 40V12h8v28M32 40V12h8v28"/>', 'var(--ok)'),
  smooth: svg('<path d="M8 40V30h8v10M20 40V21h8v19M32 40V12h8v28"/>', 'var(--ok)'),
  seconds: svg('<circle cx="24" cy="26" r="15"/><path d="M24 26V16M24 26l7 5"/><path d="M20 6h8"/>'),
  volume: svg('<path d="M12 8h24M14 8v28a4 4 0 0 0 4 4h12a4 4 0 0 0 4-4V8"/><path d="M14 22h20" opacity=".9"/><path d="M28 28h6M28 34h6" opacity=".7"/>', F),
  weight: svg('<path d="M10 40h28l-3-18H13z"/><circle cx="24" cy="31" r="5"/><path d="M24 31l3-3"/><path d="M16 16h16M24 16v6"/>', W),
  pressure_over: svg(gauge('<path d="M24 26V14"/><path d="M20 17l4-4 4 4"/>'), P),
  pressure_under: svg(gauge('<path d="M24 26V14"/><path d="M20 13l4 4 4-4" transform="translate(0 4)"/>'), P),
  flow_over: svg(cup('<path d="M24 22V8"/><path d="M20 12l4-4 4 4"/>'), F),
  flow_under: svg(cup('<path d="M24 8v14"/><path d="M20 18l4 4 4-4"/>'), F),
  tank: svg('<path d="M10 12h28v24a4 4 0 0 1-4 4H14a4 4 0 0 1-4-4z"/><path d="M10 22c5-3 9 3 14 0s9-3 14 0"/><path d="M24 4v4"/>', T),
  count: svg('<path d="M8 38h32"/><path d="M12 38V26M20 38V18M28 38V26M36 38V12"/><path d="M6 10h10" opacity=".8"/>'),
  trash: svg('<path d="M10 14h28M19 14v-4h10v4M14 14l2 26h16l2-26M21 21v13M27 21v13"/>'),
  plus: svg('<path d="M24 10v28M10 24h28"/>'),
};

const EXIT_LABEL = { pressure_over: '압력이<br>이상', pressure_under: '압력이<br>이하', flow_over: '유량이<br>이상', flow_under: '유량이<br>이하' };

export function createProfileEditor(root, store) {
  let draft = null;     // the profile being edited (a private copy)
  let at = 0;           // selected step
  let tab = 'steps';
  let typing = null;    // { apply(text) } while the number box is open
  let repeatDelay = null;
  let repeatEvery = null;

  const $ = (sel) => root.querySelector(sel);
  const step = () => draft.steps[at];

  const knob = (name, label, icon, value, { buttons = true, on = true } = {}) => `
    <div class="knob${on ? '' : ' idle'}" data-knob="${name}">
      ${buttons ? '<button type="button" class="k-plus" aria-label="올리기">+</button>' : '<span class="k-gap"></span>'}
      <div class="k-icon">${icon}</div>
      ${buttons ? '<button type="button" class="k-minus" aria-label="내리기">−</button>' : '<span class="k-gap"></span>'}
      <small>${label}</small>
      <button type="button" class="k-value">${esc(value)}</button>
    </div>`;

  function panelsHtml() {
    if (tab === 'limits') {
      return `<section class="ed-panel glass wide"><h3>전체 한계</h3><div class="knobs">
        ${knob('target_weight', '무게에서 정지', ICON.weight, E.limitText(draft, 'target_weight'))}
        ${knob('target_volume', '부피에서 정지', ICON.volume, E.limitText(draft, 'target_volume'))}
        ${knob('target_volume_count_start', '부피 세기 시작', ICON.count, E.limitText(draft, 'target_volume_count_start'))}
        ${knob('tank_temperature', '물탱크 온도', ICON.tank, E.limitText(draft, 'tank_temperature'))}
      </div><p class="hint">무게에서 정지는 프로파일에 적힌 기본값입니다. 메인 화면의 추출무게가 실제 정지 무게로 쓰입니다.</p></section>`;
    }
    const s = step();
    const flow = s.pump === 'flow';
    const kind = E.exitKind(s);
    return `
      <section class="ed-panel glass"><h3>1: 온도</h3><div class="knobs">
        ${knob('temperature', '목표', ICON.temperature, E.text(s, 'temperature'))}
        ${knob('sensor', '센서', s.sensor === 'water' ? ICON.water : ICON.coffee, s.sensor === 'water' ? '물' : '커피', { buttons: false })}
      </div></section>
      <section class="ed-panel glass"><h3>2: ${flow ? '유량' : '압력'} 목표</h3>
        <div class="seg" role="group" aria-label="목표 종류"><button type="button" data-pump="pressure" class="${flow ? '' : 'on'}">압력</button><button type="button" data-pump="flow" class="${flow ? 'on' : ''}">유량</button></div>
        <div class="knobs">
        ${knob('limiter', flow ? '압력 제한' : '유량 제한', flow ? ICON.pressure : ICON.flow, E.text(s, 'limiter'))}
        ${knob('goal', flow ? '유량' : '압력', flow ? ICON.flow : ICON.pressure, E.text(s, 'goal'))}
        ${knob('transition', '전환', s.transition === 'smooth' ? ICON.smooth : ICON.fast, s.transition === 'smooth' ? '부드럽게' : '빠르게', { buttons: false })}
      </div></section>
      <section class="ed-panel glass"><h3>3: 최대</h3><div class="knobs">
        ${knob('seconds', '시간', ICON.seconds, E.text(s, 'seconds'))}
        ${knob('volume', '부피', ICON.volume, E.text(s, 'volume'))}
        ${knob('weight', '무게', ICON.weight, E.text(s, 'weight'))}
      </div></section>
      <section class="ed-panel glass"><h3><button type="button" id="ed-exit-on" class="switch${kind ? ' on' : ''}" role="switch" aria-checked="${kind ? 'true' : 'false'}" aria-label="조건 사용"><i></i></button>4: 다음 단계로 넘어가는 조건</h3><div class="knobs">
        ${E.EXIT_KINDS.map((k) => knob(k, EXIT_LABEL[k], ICON[k], E.exitText(s, k), { on: kind === k })).join('')}
      </div></section>`;
  }

  function render() {
    $('#ed-list').innerHTML = draft.steps.map((s, i) =>
      `<button type="button" class="ed-step${i === at ? ' on' : ''}" data-i="${i}">${i + 1}. ${esc(s.name || `단계 ${i + 1}`)}</button>`).join('');
    const name = $('#ed-step-name');
    if (document.activeElement !== name) name.value = step().name ?? '';
    $('#ed-del').disabled = draft.steps.length <= 1;
    $('#ed-panels').innerHTML = panelsHtml();
    $('#ed-panels').dataset.tab = tab;
    $('#ed-tab-steps').classList.toggle('on', tab === 'steps');
    $('#ed-tab-limits').classList.toggle('on', tab === 'limits');
    drawPreview($('#ed-preview'), E.preview(draft), at);
  }

  const isLimit = (name) => tab === 'limits';
  const isExit = (name) => E.EXIT_KINDS.includes(name);
  function nudge(name, dir) {
    if (isLimit(name)) E.nudgeLimit(draft, name, dir);
    else if (isExit(name)) E.nudgeExit(step(), name, dir);
    else E.nudge(step(), name, dir);
    render();
  }

  const stopRepeat = () => { clearTimeout(repeatDelay); clearInterval(repeatEvery); repeatDelay = repeatEvery = null; };

  // The small box for typing a number, opened by tapping a value.
  function openInput(label, current, apply) {
    typing = { apply };
    $('#ed-type-label').textContent = label;
    $('#ed-type').hidden = false;
    const input = $('#ed-input');
    input.value = current;
    input.focus();
    input.select();
  }
  function closeInput(commit) {
    if (!typing) return;
    const { apply } = typing;
    typing = null;
    $('#ed-type').hidden = true;
    if (commit) apply($('#ed-input').value);
    render();
  }

  function onValueTap(name, label) {
    if (name === 'sensor' || name === 'transition') { E.toggle(step(), name); return render(); }
    if (isLimit(name)) return openInput(label, E.limitRaw(draft, name), (v) => E.writeLimit(draft, name, v));
    if (isExit(name)) return openInput(label, E.exitRaw(step(), name), (v) => E.writeExit(step(), name, v));
    openInput(label, E.raw(step(), name), (v) => E.write(step(), name, v));
  }

  root.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest?.('.k-plus, .k-minus');
    if (!btn || e.button > 0) return;
    const name = btn.closest('.knob').dataset.knob;
    const dir = btn.classList.contains('k-plus') ? 1 : -1;
    stopRepeat();
    nudge(name, dir);
    repeatDelay = setTimeout(() => { repeatEvery = setInterval(() => nudge(name, dir), REPEAT_EVERY_MS); }, REPEAT_DELAY_MS);
  });
  for (const type of ['pointerup', 'pointercancel', 'blur']) globalThis.addEventListener?.(type, stopRepeat);
  document.addEventListener('visibilitychange', stopRepeat);
  root.addEventListener('contextmenu', (e) => e.preventDefault());

  root.addEventListener('click', (e) => {
    const t = e.target;
    const stepBtn = t.closest('.ed-step');
    if (stepBtn) { at = Number(stepBtn.dataset.i); return render(); }
    const knobEl = t.closest('.knob');
    if (knobEl && (t.closest('.k-value') || t.closest('.k-icon'))) {
      return onValueTap(knobEl.dataset.knob, knobEl.querySelector('small').textContent);
    }
    const pump = t.closest('[data-pump]');
    if (pump) { E.setPump(step(), pump.dataset.pump); return render(); }
    if (t.closest('#ed-exit-on')) { E.setExitOn(step(), !E.exitKind(step())); return render(); }
    if (t.closest('#ed-add')) { at = E.addStep(draft, at); return render(); }
    if (t.closest('#ed-del')) { at = E.removeStep(draft, at); return render(); }
    if (t.closest('#ed-tab-steps')) { tab = 'steps'; return render(); }
    if (t.closest('#ed-tab-limits')) { tab = 'limits'; return render(); }
    if (t.closest('#ed-type-ok')) return closeInput(true);
    if (t.closest('#ed-type-cancel') || t === $('#ed-type')) return closeInput(false);
    if (t.closest('#ed-cancel')) return close();
    if (t.closest('#ed-ok')) return save();
  });
  $('#ed-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') closeInput(true);
    if (e.key === 'Escape') closeInput(false);
  });
  $('#ed-step-name').addEventListener('input', (e) => { step().name = e.target.value; render(); });
  globalThis.addEventListener?.('resize', () => { if (draft) render(); });

  async function save() {
    const ok = $('#ed-ok');
    ok.disabled = true;
    draft.title = $('#ed-title').value;
    const res = await store.saveProfile(draft);
    ok.disabled = false;
    if (res.ok) return close();
    $('#ed-error').textContent = res.error;
  }

  function close() {
    stopRepeat();
    draft = null;
    typing = null;
    root.hidden = true;
  }

  function open() {
    const profile = store.state.workflow?.profile;
    if (!profile?.steps?.length) return;
    draft = JSON.parse(JSON.stringify(profile));
    at = 0;
    tab = 'steps';
    // A built-in profile cannot be overwritten, so its edit starts under a new name.
    const current = store.state.profiles.find((p) => p.id === store.state.profileId);
    let title = draft.title ?? '';
    if (!current || current.isDefault) {
      const taken = new Set(store.state.profiles.map((p) => p.title));
      title = `${draft.title} (수정)`;
      for (let n = 2; taken.has(title); n++) title = `${draft.title} (수정 ${n})`;
    }
    $('#ed-title').value = title;
    $('#ed-error').textContent = '';
    $('#ed-type').hidden = true;
    root.hidden = false;
    render();
  }

  root.querySelector('#ed-del').innerHTML = ICON.trash;
  root.querySelector('#ed-add').innerHTML = ICON.plus;
  return { open, close };
}
