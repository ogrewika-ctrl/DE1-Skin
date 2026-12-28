// Renders the store into the page and turns touches into store actions.
import { profileTemperature, reveal, TOOLS, toolSummary, clockText, waterPercent, roastAge, scaleTop } from './logic.js';
import { goalKey } from './profile-edit.js';
import { planTrack, traceAxis, goalTop, goalText, limitText, shotResult } from './trace.js';
import { drawTrace } from './trace-chart.js';

const HOLD_MS = 600;
const REPEAT_DELAY_MS = 400;
const REPEAT_EVERY_MS = 100;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const withUnit = (text, unit) => `${esc(text)}<em>${esc(unit)}</em>`;
const fixed = (n, d = 1) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(d).replace(/^-(0(\.0+)?)$/, '$1') : '–');
const signed = (n) => (n >= 0.05 ? `+${fixed(n)}` : fixed(n));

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
  const act = () => { if (el.disabled) stop(); else fn(); }; // a shot may begin while the finger is still down
  el.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    stop();
    act();
    delay = setTimeout(() => { every = setInterval(act, REPEAT_EVERY_MS); }, REPEAT_DELAY_MS);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(type, stop);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('click', (e) => { if (e.detail === 0) act(); }); // keyboard
}

// lines: which readings are drawn in the graph, { shown: { pressure, … }, toggle(name) }
export function mountUi(root, store, lines, handlers = {}) {
  const $ = (id) => root.querySelector(`#${id}`);
  const el = {
    app: root, status: $('status'), power: $('power'), saver: $('saver'), settings: $('settings'),
    profile: $('profile'), bean: $('bean'), grinder: $('grinder'), chart: $('chart'), go: $('go'), notice: $('notice'),
  };
  const cache = new Map();
  const html = (node, value) => { if (cache.get(node) !== value) { cache.set(node, value); node.innerHTML = value; } };
  const txt = (node, value) => { if (cache.get(node) !== value) { cache.set(node, value); node.textContent = value; } };
  const attr = (node, name, value) => { if (node.getAttribute(name) !== value) node.setAttribute(name, value); };
  const off = (node, value) => { if (node.disabled !== value) node.disabled = value; };
  const read = (id, label, value, note = '') => {
    html($(id).querySelector('small'), `${label}${note ? `<i>${note}</i>` : ''}`);
    html($(id).querySelector('.value'), value);
  };

  const lockable = ['profile', 'bean', 'grinder', 'dye', 'settings', 'tool-flush', 'tool-water', 'tool-steam'].map($)
    .concat([...$('set').querySelectorAll('.step button')]);
  const raf = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 16));
  let chartKey = '';
  let wasRunning = false;

  function render() {
    const s = store.state;
    if (!s.ready) return;
    attr(el.app, 'data-ready', 'true');
    const c = s.workflow.context ?? {};
    const st = store.status();
    const espresso = s.machine.state === 'espresso';
    const { shot } = s;
    const phase = shot.running ? 'running' : shot.series.length ? 'done' : 'plan';
    if (shot.running && !wasRunning) handlers.onShotStart?.();
    wasRunning = shot.running;
    attr(el.app, 'data-shot', phase === 'plan' ? 'none' : phase);
    attr(el.app, 'data-start', s.ghc === false ? 'screen' : 'machine');

    // top row
    txt(el.status.querySelector('b'), st.text.split(' · ')[0]); // the time has its own place
    attr(el.status, 'data-tone', st.tone);
    const facts = [];
    if (s.connected) facts.push(`그룹 ${fixed(s.machine.groupTemp)}°C`);
    if (s.simulated) facts.push('가상 기기');
    txt(el.status.querySelector('span'), facts.join(' · '));
    const tank = waterPercent(s.water, s.tankFull);
    $('water').hidden = tank === null;
    if (tank !== null) { txt($('water').querySelector('b'), `${tank}%`); attr($('water'), 'data-low', String(tank <= 15)); attr($('water'), 'aria-label', `물탱크 ${tank}%`); }
    off(el.power, !(s.connected && s.machine.state === 'idle')); // sleep is offered only when nothing is running
    const asleep = s.connected && st.sleeping;
    if (el.saver.hidden === asleep) { el.saver.hidden = !asleep; if (asleep) tick(); }

    // what is brewed
    const title = s.workflow.profile?.title ?? '–';
    txt(el.profile.querySelector('b'), title);
    attr(el.profile, 'data-long', String([...title].length > 18));
    const bean = s.beans.find((b) => b.id === s.beanId);
    txt(el.bean.querySelector('span'), bean ? [bean.roaster, bean.roast].filter(Boolean).join(' · ') : '');
    txt(el.bean.querySelector('b'), bean?.name ?? (s.beans.length ? '원두 고르기' : '+ 원두 추가'));
    txt(el.bean.querySelector('em'), bean ? roastAge(bean.roastDate) : '');

    // settings
    txt(el.grinder.querySelector('b'), c.grinderModel || '선택 안 함');
    const temp = profileTemperature(s.workflow.profile);
    html($('temp').querySelector('.value'), temp === null ? '–' : withUnit(fixed(temp), '°C'));
    txt($('grind').querySelector('.value'), c.grinderSetting ? String(c.grinderSetting) : '–');
    html($('dose').querySelector('.value'), withUnit(fixed(c.targetDoseWeight ?? 0), 'g'));
    html($('yield').querySelector('.value'), c.targetYield > 0 ? withUnit(fixed(c.targetYield), 'g') : '끔');
    for (const node of lockable) off(node, espresso);

    // readings: live, or as they were when the shot ended
    const result = phase === 'done' ? shotResult(shot) : null;
    const live = s.connected ? { p: s.machine.pressure, f: s.machine.flow, temp: s.machine.mixTemp } : {};
    const now = result ?? live;
    const ended = result ? '종료 시점' : '';
    read('r-pressure', '압력', withUnit(fixed(now.p), 'bar'), ended);
    read('r-flow', '유량', withUnit(fixed(now.f), 'mL/s'), ended);
    read('r-temp', '온도', withUnit(fixed(now.temp), '°C'), ended);
    const goal = phase === 'plan' ? c.targetYield : shot.plan?.goal;
    const weight = result ? result.weight : s.scale.connected ? s.scale.weight : null;
    const ask = !result && !s.scale.connected;
    read('r-weight', result ? '최종 무게' : '무게', ask ? '저울 연결'
      : goal > 0 ? `${fixed(weight)}<span class="goal">/ ${fixed(goal, goal % 1 ? 1 : 0)} g</span>` : withUnit(fixed(weight), 'g'));
    $('r-weight').querySelector('.value').classList.toggle('ask', ask);
    for (const node of $('reads').querySelectorAll('[data-line]')) attr(node, 'aria-pressed', String(Boolean(lines.shown[node.dataset.line])));
    read('r-time', '시간', withUnit(fixed(shot.seconds), '초'));

    // over the graph
    const step = shot.plan?.steps?.[shot.boundaries.length];
    const began = shot.series.length > 0;
    txt($('phase'), phase === 'plan' ? '프로파일 미리보기' : phase === 'done' ? (result.early ? '목표 전에 멈춤' : '추출 결과')
      : began ? step?.name || `단계 ${shot.boundaries.length + 1}` : '추출 준비');
    const fact = (label, value) => `<span>${label}<b>${value}</b></span>`;
    html($('facts'), phase === 'done'
      ? fact('비율', result.ratio === null ? '–' : `1 : ${result.ratio.toFixed(2)}`) + fact('최고 압력', `${fixed(result.peak)} bar`)
        + (result.goal === null ? '' : fact('목표 대비', result.off === null ? '–' : `${signed(result.off)} g`))
      : phase === 'running' && began && step ? fact(goalKey(step) === 'flow' ? '유량 목표' : '압력 목표', esc([goalText(step), limitText(step)].filter(Boolean).join(' · '))) : '');
    html($('legend'), phase === 'plan' ? '<span>눈금 bar · mL/s</span><span><i></i>목표</span>' : '<span>눈금 bar · mL/s · g/s</span><span><i class="goal"></i>목표</span><span><i></i>실측</span>');
    $('reset').hidden = phase !== 'done';

    // actions
    el.go.hidden = s.ghc !== false;
    txt(el.go, espresso ? '정지' : '추출 시작');
    attr(el.go, 'data-running', String(espresso));
    off(el.go, !(espresso || st.canStart));
    // flush, hot water, steam: a tap opens its settings; while it runs the same button stops it
    for (const [kind, tool] of Object.entries(TOOLS)) {
      const btn = $(`tool-${kind}`);
      const on = s.machine.state === tool.state;
      txt(btn.querySelector('b'), on ? '정지' : tool.title);
      txt(btn.querySelector('small'), toolSummary(kind, s.workflow[tool.key]));
      attr(btn, 'data-running', String(on));
    }

    // notice
    el.notice.hidden = !s.notice;
    txt(el.notice, s.notice ?? '');

    // chart: redraw only when its inputs changed
    const steps = phase === 'plan' ? JSON.stringify(s.workflow.profile?.steps ?? []) : '';
    const key = `${phase}|${steps}|${shot.series.length}|${shot.boundaries.length}|${el.chart.clientWidth}x${el.chart.clientHeight}|${JSON.stringify(lines.shown)}`;
    if (key !== chartKey) {
      chartKey = key;
      if (shot.series.length !== shownCount) { shownCount = shot.series.length; arrivedAt = clock(); }
      draw();
      if (shot.running) glide();
    }
  }

  // While a shot runs the newest stretch of the trace is drawn a little further each frame,
  // from the sample before last to the last one, so the line moves without jumps.
  let shownCount = 0;
  let arrivedAt = 0;
  let gliding = false;
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  function draw() {
    const { shot, workflow } = store.state;
    const { series, boundaries, running } = shot;
    const n = series.length;
    const phase = running ? 'running' : n ? 'done' : 'plan';
    const steps = (phase === 'plan' ? workflow.profile?.steps : shot.plan?.steps) ?? [];
    let shown = series;
    if (running && n >= 2) {
      const gap = Math.min(1, series[n - 1].t - series[n - 2].t);
      shown = reveal(series, series[n - 1].t - gap + Math.min(gap, (clock() - arrivedAt) / 1000));
    }
    const now = shown.length ? shown[shown.length - 1].t : 0;
    const track = running && !n ? planTrack(steps) : planTrack(steps, { phase, boundaries: boundaries.filter((b) => b <= now), now });
    // from the whole plan, not from what is left of it: a step that ends early must not make the axis jump
    const axis = traceAxis(phase === 'done' ? 0 : planTrack(steps).end, now, phase);
    const top = Math.max(goalTop(track), scaleTop(series));
    attr(el.chart, 'data-mode', phase);
    attr(el.chart, 'data-axis', axis.toFixed(1));
    attr(el.chart, 'data-top', String(top));
    attr(el.chart, 'data-steps', String(track.segments.length));
    drawTrace(el.chart, { track, phase, axis, top, series: shown, now, shown: lines.shown });
  }
  function glide() {
    if (gliding) return;
    gliding = true;
    const next = () => {
      draw(); // once more after the end, so nothing of the running shot is left standing
      if (!store.state.shot.running) { gliding = false; return; }
      raf(next);
    };
    raf(next);
  }

  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    raf(() => { queued = false; render(); });
  };
  store.subscribe(schedule);
  // the graph gets more or less room as a shot begins and ends, and with the size of the window
  new ResizeObserver(schedule).observe(el.chart);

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
  press(el.profile, { tap: () => handlers.onPickProfile?.() });
  press(el.bean, {
    tap: () => (store.state.beans.length ? handlers.onPickBean?.() : handlers.onAddBean?.()),
    hold: () => { if (store.state.beanId) handlers.onBeanMenu?.(store.state.beanId); },
  });
  press($('dye'), { tap: () => handlers.onDye?.() });
  press(el.power, { tap: () => store.toggleSleep() });
  press(el.saver, { tap: () => store.toggleSleep() });
  setInterval(tick, 1000);
  press(el.settings, { tap: () => handlers.onSettingsMenu?.() });
  press(el.grinder, { tap: () => handlers.onPickGrinder?.() });
  for (const field of ['temp', 'grind', 'dose', 'yield']) {
    press($(field).querySelector('.mid'), { tap: () => handlers.onEditValue?.(field) }); // tap the number to type it
    repeat($(field).querySelector('.minus'), () => store.adjust(field, -1));
    repeat($(field).querySelector('.plus'), () => store.adjust(field, 1));
  }
  for (const node of $('reads').querySelectorAll('[data-line]')) {
    press(node, { tap: () => {
      const { scale, shot } = store.state;
      if (node.id === 'r-weight' && !scale.connected && (shot.running || !shot.series.length)) return store.connectScale();
      lines.toggle(node.dataset.line);
      schedule();
    } });
  }
  press($('reset'), { tap: () => store.clearShot() });
  press(el.go, { tap: () => (store.state.machine.state === 'espresso' ? store.stop() : store.start()) });
  for (const [kind, tool] of Object.entries(TOOLS)) {
    press($(`tool-${kind}`), { tap: () => (store.state.machine.state === tool.state ? store.runTool(kind) : handlers.onTool?.(kind)) });
  }

  schedule();
  return { render: schedule };
}
