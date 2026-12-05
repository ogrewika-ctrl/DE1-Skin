// Renders the store into the page and turns touches into store actions.
import { profileTemperature, axisMax, reveal, TOOLS, toolSummary, clockText, waterPercent, cupLevel, streamWidth, shotGlow, driftRate, shotSummary } from './logic.js';
import { drawChart, drawPreview } from './chart.js';
import { preview } from './profile-edit.js';

const HOLD_MS = 600;
const REPEAT_DELAY_MS = 400;
const REPEAT_EVERY_MS = 100;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const withUnit = (text, unit) => `${esc(text)}<em>${esc(unit)}</em>`;
const fixed = (n, d = 1) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(d) : '–');

// Tap and long-press on one element. A long-press swallows the click that follows it.
export function press(el, { tap, hold }) {
  let timer = null;
  let held = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (e) => {
    held = false;
    if (hold) timer = setTimeout(() => { held = true; hold(e); }, HOLD_MS);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(type, cancel);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', (e) => {
    if (held) { held = false; return; }
    tap?.(e);
  });
}

// Acts once on touch, then repeats while held.
function repeat(el, fn) {
  let delay = null;
  let every = null;
  const stop = () => { clearTimeout(delay); clearInterval(every); delay = every = null; };
  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    stop();
    fn();
    delay = setTimeout(() => { every = setInterval(fn, REPEAT_EVERY_MS); }, REPEAT_DELAY_MS);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(type, stop);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', (e) => { if (e.detail === 0) fn(); }); // keyboard
}

export function mountUi(root, store, handlers = {}) {
  const $ = (id) => root.querySelector(`#${id}`);
  const el = {
    app: root, beans: $('beans'), status: $('status'), power: $('power'), saver: $('saver'), settings: $('settings'),
    profile: $('profile'), grinder: $('grinder'), phases: $('phases'), chart: $('chart'),
    go: $('go'), notice: $('notice'),
  };
  const cache = new Map();
  const html = (node, value) => { if (cache.get(node) !== value) { cache.set(node, value); node.innerHTML = value; } };
  const txt = (node, value) => { if (cache.get(node) !== value) { cache.set(node, value); node.textContent = value; } };
  const attr = (node, name, value) => { if (node.getAttribute(name) !== value) node.setAttribute(name, value); };

  let chartKey = '';

  const raf = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 16));

  function render() {
    const s = store.state;
    if (!s.ready) return;
    attr(el.app, 'data-ready', 'true');
    const c = s.workflow.context ?? {};
    const st = store.status();
    const running = s.machine.state === 'espresso';

    // beans
    const beans = s.beans.map((b) =>
      `<button type="button" class="bean${b.id === s.beanId ? ' on' : ''}" data-id="${esc(b.id)}"><b>${esc(b.name)}</b><span>${esc([b.roaster, b.roast].filter(Boolean).join(' · '))}</span></button>`).join('');
    const add = s.beans.length
      ? '<button type="button" class="bean add" data-add aria-label="원두 추가">+</button>'
      : '<button type="button" class="bean add empty" data-add>+ 원두 추가</button>';
    html(el.beans, beans + add);

    // top row
    txt(el.status.querySelector('b'), st.text);
    attr(el.status, 'data-tone', st.tone);
    const facts = [];
    if (s.connected) facts.push(`그룹 ${fixed(s.machine.groupTemp)}°C`);
    if (s.simulated) facts.push('가상 기기');
    txt(el.status.querySelector('span'), facts.join(' · '));
    const tank = waterPercent(s.water, s.tankFull);
    $('water').hidden = tank === null;
    if (tank !== null) { txt($('water').querySelector('b'), `${tank}%`); attr($('water'), 'data-low', String(tank <= 15)); attr($('water'), 'aria-label', `물탱크 ${tank}%`); }
    el.power.disabled = !(s.connected && s.machine.state === 'idle'); // sleep is offered only when nothing is running
    const asleep = s.connected && st.sleeping;
    if (el.saver.hidden === asleep) { el.saver.hidden = !asleep; if (asleep) tick(); }

    // left column
    txt(el.profile.querySelector('b'), s.workflow.profile?.title ?? '–');
    txt(el.grinder.querySelector('b'), c.grinderModel || '선택 안 함');
    const temp = profileTemperature(s.workflow.profile);
    html($('temp').querySelector('.value'), temp === null ? '–' : withUnit(fixed(temp), '°C'));
    txt($('grind').querySelector('.value'), c.grinderSetting ? String(c.grinderSetting) : '–');
    html($('dose').querySelector('.value'), withUnit(fixed(c.targetDoseWeight ?? 0), 'g'));
    html($('yield').querySelector('.value'), c.targetYield > 0 ? withUnit(fixed(c.targetYield), 'g') : '끔');

    // readouts
    html($('r-pressure').querySelector('.value'), withUnit(fixed(s.machine.pressure), 'bar'));
    html($('r-flow').querySelector('.value'), withUnit(fixed(s.machine.flow), 'mL/s'));
    html($('r-temp').querySelector('.value'), withUnit(fixed(s.machine.mixTemp), '°C'));
    html($('r-weight').querySelector('.value'), !s.scale.connected ? '저울 연결'
      : c.targetYield > 0 ? `${fixed(s.scale.weight)}<span class="goal">/ ${fixed(c.targetYield, c.targetYield % 1 ? 1 : 0)} g</span>`
        : withUnit(fixed(s.scale.weight), 'g'));

    // phases
    const phases = s.shot.phases.length
      ? s.shot.phases
      : (s.workflow.profile?.steps ?? []).map((step, i) => ({ name: step.name || `단계 ${i + 1}`, seconds: 0, status: 'todo' }));
    attr(el.phases, 'data-many', String(phases.length > 5)); // many steps: the name sits above its time so both stay readable
    html(el.phases, phases.map((p) =>
      `<div class="ph ${p.status}"><small>${esc(p.name)}</small><b>${p.status === 'todo' ? '' : `${fixed(p.seconds)}초`}</b></div>`).join('')
      // the whole shot, kept after it ends
      + `<div class="tot"><small>총</small><b>${s.shot.series.length ? `${fixed(s.shot.seconds)}초` : ''}</b></div>`);

    // actions
    txt(el.go, running ? '정지' : (s.ghc ? '그룹헤드 버튼으로 시작' : '추출 시작'));
    attr(el.go, 'data-running', String(running));
    el.go.disabled = !(running || st.canStart);
    // flush, hot water, steam: a tap opens its settings; while it runs the same button stops it
    for (const [kind, tool] of Object.entries(TOOLS)) {
      const btn = $(`tool-${kind}`);
      const on = s.machine.state === tool.state;
      txt(btn.querySelector('b'), on ? '정지' : tool.title);
      txt(btn.querySelector('small'), toolSummary(kind, s.workflow[tool.key]));
      attr(btn, 'data-running', String(on));
    }

    // the shot as an experience: a cup that fills, lights that answer, and a word at the end
    const fx = el.app.dataset.fx !== 'off';
    const cup = $('cup');
    const level = s.scale.connected ? cupLevel(s.scale.weight, c.targetYield) : 0;
    attr(cup, 'data-level', level.toFixed(2));
    cup.style.setProperty('--level', level.toFixed(3));
    const stream = running && s.scale.connected ? streamWidth(s.scale.weightFlow) : 0;
    cup.style.setProperty('--stream', stream.toFixed(2));
    attr(cup, 'data-pouring', String(stream > 0));
    txt($('cup-now'), s.scale.connected ? `${fixed(s.scale.weight)} g` : '저울 없음');
    txt($('cup-goal'), c.targetYield > 0 ? `${fixed(c.targetYield, c.targetYield % 1 ? 1 : 0)} g` : '');
    el.app.style.setProperty('--glow', String(fx ? shotGlow(s.machine.pressure, running) : 0));
    const rate = fx ? driftRate(s.machine.flow, running) : 1;
    if (Math.abs(rate - skyRate) > 0.05) {
      skyRate = rate;
      for (const light of root.querySelectorAll('.sky i')) for (const a of light.getAnimations?.() ?? []) a.updatePlaybackRate?.(rate);
    }
    const done = $('done');
    if (running) { shotSeen = true; done.hidden = true; }
    else if (shotSeen && fx && s.shot.series.length) { shotSeen = false; done.hidden = false; }
    if (!done.hidden) {
      const sum = shotSummary({ weight: s.scale.weight, seconds: s.shot.seconds, dose: c.targetDoseWeight ?? 0, scale: s.scale.connected });
      txt(done.querySelector('b'), sum.main);
      txt(done.querySelector('small'), sum.ratio);
    }

    // notice
    el.notice.hidden = !s.notice;
    txt(el.notice, s.notice ?? '');

    // chart: redraw only when its inputs changed
    const series = s.shot.series;
    // Before a shot there is nothing measured, so the chart shows what the profile asks for.
    const planned = series.length === 0 && !s.shot.running;
    const size = `${el.chart.clientWidth}x${el.chart.clientHeight}`;
    const key = planned ? `plan|${JSON.stringify(s.workflow.profile?.steps ?? [])}|${size}` : `${series.length}|${s.shot.boundaries.length}|${size}`;
    if (key !== chartKey) {
      chartKey = key;
      attr(el.chart, 'data-mode', planned ? 'preview' : 'shot');
      if (planned) drawPreview(el.chart, preview(s.workflow.profile ?? {}), -1, '프로파일 미리보기 (목표값)');
      else {
        if (series.length !== shownCount) { shownCount = series.length; arrivedAt = now(); }
        drawShot();
        if (s.shot.running) glide();
      }
    }
  }

  // While a shot runs the newest stretch of the trace is drawn a little further each frame,
  // from the sample before last to the last one, so the line and the shrinking time axis move without jumps.
  let shownCount = 0;
  let skyRate = 1;
  let shotSeen = false;
  let arrivedAt = 0;
  let gliding = false;
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  function drawShot() {
    const { series, boundaries, running } = store.state.shot;
    const n = series.length;
    let shown = series;
    if (running && n >= 2) {
      const gap = Math.min(1, series[n - 1].t - series[n - 2].t);
      shown = reveal(series, series[n - 1].t - gap + Math.min(gap, (now() - arrivedAt) / 1000));
    }
    const axis = axisMax(shown.length ? shown[shown.length - 1].t : 0);
    attr(el.chart, 'data-axis', axis.toFixed(1));
    const fx = el.app.dataset.fx !== 'off';
    drawChart(el.chart, { series: shown, boundaries: boundaries.filter((b) => b <= axis), axisMax: axis, fill: fx, live: fx && running });
  }
  function glide() {
    if (gliding) return;
    gliding = true;
    const step = () => {
      const s = store.state;
      if (!s.shot.running || s.shot.series.length === 0) { gliding = false; return; }
      drawShot();
      raf(step);
    };
    raf(step);
  }

  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    raf(() => { queued = false; render(); });
  };
  store.subscribe(schedule);
  globalThis.addEventListener?.('resize', schedule);

  // The sleep screen: a clock that moves a little each minute so nothing burns into the display.
  function tick() {
    if (el.saver.hidden) return;
    const now = new Date();
    const { time, date } = clockText(now);
    txt($('saver-time'), time);
    txt($('saver-date'), date);
    const m = now.getMinutes();
    el.saver.style.setProperty('--dx', String(((m * 7) % 11) - 5));
    el.saver.style.setProperty('--dy', String(((m * 3) % 7) - 3));
  }

  // ---- touches ----
  $('done').addEventListener('click', () => { $('done').hidden = true; });
  const beanOf = (e) => e.target.closest?.('.bean');
  press(el.beans, {
    tap: (e) => {
      const b = beanOf(e);
      if (!b) return;
      if (b.hasAttribute('data-add')) handlers.onAddBean?.();
      else store.selectBean(b.dataset.id);
    },
    hold: (e) => { const b = beanOf(e); if (b?.dataset.id) handlers.onBeanMenu?.(b.dataset.id); },
  });
  press($('dye'), { tap: () => handlers.onDye?.() });
  press(el.power, { tap: () => store.toggleSleep() });
  press($('r-weight'), { tap: () => { if (!store.state.scale.connected) store.connectScale(); } });
  press(el.saver, { tap: () => store.toggleSleep() });
  setInterval(tick, 1000);
  press(el.settings, { tap: () => handlers.onSettingsMenu?.(), hold: () => handlers.onSettingsMenu?.() });
  press(el.profile, { tap: () => handlers.onPickProfile?.() });
  press(el.grinder, { tap: () => handlers.onPickGrinder?.() });
  for (const field of ['temp', 'grind', 'dose', 'yield']) {
    press($(field).querySelector('.mid'), { tap: () => handlers.onEditValue?.(field) }); // tap the number to type it
    repeat($(field).querySelector('.minus'), () => store.adjust(field, -1));
    repeat($(field).querySelector('.plus'), () => store.adjust(field, 1));
  }
  press(el.go, { tap: () => (store.state.machine.state === 'espresso' ? store.stop() : store.start()) });
  for (const [kind, tool] of Object.entries(TOOLS)) {
    press($(`tool-${kind}`), { tap: () => (store.state.machine.state === tool.state ? store.runTool(kind) : handlers.onTool?.(kind)) });
  }

  schedule();
  return { render: schedule };
}
