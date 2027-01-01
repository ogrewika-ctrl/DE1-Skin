// Renders the store into the page and turns touches into store actions.
import { profileTemperature, reveal, TOOLS, toolSummary, clockText, waterPercent, driftRate, goalShare, roastAge, beanRow, scaleTop } from './logic.js';
import { drawChart } from './chart.js';
import { goalKey } from './profile-edit.js';
import { planTrack, traceAxis, axisTick, goalTop, goalText, limitText } from './trace.js';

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
    profile: $('profile'), grinder: $('grinder'), chart: $('chart'),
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
    const row = beanRow(s.beans, s.recentBeans, s.beanId);
    const beans = row.map((b) => {
      const on = b.id === s.beanId;
      const age = on ? roastAge(b.roastDate) : '';
      return `<button type="button" class="bean${on ? ' on' : ''}" data-id="${esc(b.id)}"><b>${esc(b.name)}</b><span>${esc([b.roaster, b.roast].filter(Boolean).join(' · '))}</span>${age ? `<em>${age}</em>` : ''}</button>`;
    }).join('');
    const add = s.beans.length
      ? '<button type="button" class="bean add" data-add aria-label="원두 추가">+</button>'
      : '<button type="button" class="bean add empty" data-add>+ 원두 추가</button>';
    // every other bean is one tap away, in a list
    const all = s.beans.length > row.length
      ? `<button type="button" class="bean all" data-all aria-label="원두 전체 보기 (${s.beans.length}개)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01"/></svg><span>${s.beans.length}</span></button>` : '';
    html(el.beans, beans + all + add);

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

    // the row of settings
    txt(el.profile.querySelector('b'), s.workflow.profile?.title ?? '–');
    txt(el.grinder.querySelector('b'), c.grinderModel || '선택 안 함');
    const temp = profileTemperature(s.workflow.profile);
    html($('temp').querySelector('.value'), temp === null ? '–' : withUnit(fixed(temp), '°C'));
    txt($('grind').querySelector('.value'), c.grinderSetting ? String(c.grinderSetting) : '–');
    html($('dose').querySelector('.value'), withUnit(fixed(c.targetDoseWeight ?? 0), 'g'));
    html($('yield').querySelector('.value'), c.targetYield > 0 ? withUnit(fixed(c.targetYield), 'g') : '끔');

    // readouts
    const { shot } = s;
    html($('r-pressure').querySelector('.value'), withUnit(fixed(s.machine.pressure), 'bar'));
    html($('r-flow').querySelector('.value'), withUnit(fixed(s.machine.flow), 'mL/s'));
    html($('r-temp').querySelector('.value'), withUnit(fixed(s.machine.mixTemp), '°C'));
    html($('r-weight').querySelector('.value'), !s.scale.connected ? '저울 연결'
      : c.targetYield > 0 ? `${fixed(s.scale.weight)}<span class="goal">/ ${fixed(c.targetYield, c.targetYield % 1 ? 1 : 0)} g</span>`
        : withUnit(fixed(s.scale.weight), 'g'));

    // Time and weight are what is watched while the cup fills: they grow, and the settings step back.
    // The finished shot keeps its large time until another profile is chosen.
    attr(el.app, 'data-shot', s.shot.running ? 'running' : s.shot.series.length ? 'done' : 'none');
    $('r-time').hidden = !(s.shot.running || s.shot.series.length);
    txt($('r-time').querySelector('.value'), fixed(s.shot.seconds));
    attr($('r-weight'), 'data-scale', s.scale.connected ? 'on' : 'off');
    $('r-bar').hidden = !(s.shot.running && s.scale.connected && c.targetYield > 0);
    attr($('r-bar').firstElementChild, 'style', `transform:scaleX(${goalShare(s.scale.weight, c.targetYield).toFixed(3)})`);

    // over the graph: what the profile asks for, while a shot runs the running step and its goal
    const began = shot.series.length > 0;
    const plan = (shot.running || began ? shot.plan : s.workflow.profile?.steps) ?? [];
    const step = plan[shot.boundaries.length];
    const goalsInTurn = plan.map(goalText).filter((t, i, all) => t && t !== all[i - 1]);
    const [title, fact, value] = shot.running && began ? [step?.name || `단계 ${shot.boundaries.length + 1}`, step ? `${goalKey(step) === 'flow' ? '유량' : '압력'} 목표` : '', [goalText(step), limitText(step)].filter(Boolean).join(' · ')]
      : began ? ['추출 결과', '최고 압력', `${fixed(shot.series.reduce((top, d) => Math.max(top, d.p), 0))} bar`]
        : [shot.running ? '추출 준비' : '프로파일 목표', '', goalsInTurn.join(' → ')];
    txt($('phase'), title);
    html($('phase-goal'), `${fact ? `${fact} ` : ''}<b>${esc(value)}</b>`);
    html($('legend'), shot.running || began ? '<span>눈금 bar · mL/s · g/s</span><span><i class="aim"></i>목표</span><span><i></i>실측</span>' : '<span>눈금 bar · mL/s</span><span><i></i>목표</span>');
    attr(el.chart, 'aria-label', `추출 그래프. 단계: ${plan.map((p, i) => `${p.name || `단계 ${i + 1}`} ${goalText(p)}`).join(', ')}`);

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

    // where the background drifts, it drifts quicker while water flows
    const rate = el.app.dataset.fx !== 'off' ? driftRate(s.machine.flow, running) : 1;
    if (Math.abs(rate - skyRate) > 0.05) {
      skyRate = rate;
      for (const light of root.querySelectorAll('.sky i')) for (const a of light.getAnimations?.() ?? []) a.updatePlaybackRate?.(rate);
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
      if (series.length !== shownCount) { shownCount = series.length; arrivedAt = now(); }
      drawShot();
      if (s.shot.running) glide();
    }
  }

  // While a shot runs the newest stretch of the trace is drawn a little further each frame,
  // from the sample before last to the last one, so the line and the shrinking time axis move without jumps.
  let shownCount = 0;
  let skyRate = 1;
  let arrivedAt = 0;
  let gliding = false;
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  function drawShot() {
    const { shot, workflow } = store.state;
    const { series, boundaries, running } = shot;
    const n = series.length;
    let shown = series;
    if (running && n >= 2) {
      const gap = Math.min(1, series[n - 1].t - series[n - 2].t);
      shown = reveal(series, series[n - 1].t - gap + Math.min(gap, (now() - arrivedAt) / 1000));
    }
    const last = shown.length ? shown[shown.length - 1].t : 0;
    const phase = running ? 'running' : n ? 'done' : 'plan';
    const steps = (phase === 'plan' ? workflow.profile?.steps : shot.plan) ?? [];
    // while the group still heats nothing has begun: every goal lies ahead
    const track = running && !n ? planTrack(steps) : planTrack(steps, { phase, boundaries: boundaries.filter((b) => b <= last), now: last });
    // from the whole plan, not from what is left of it: a step that ends early must not make the axis jump
    const axis = traceAxis(planTrack(steps).end, last, phase);
    attr(el.chart, 'data-axis', axis.toFixed(1));
    const fx = el.app.dataset.fx !== 'off';
    attr(el.chart, 'data-live', String(fx && running));
    const top = Math.max(goalTop(track), scaleTop(series));   // from everything measured, not only what is revealed, so it does not hop mid-frame
    attr(el.chart, 'data-top', String(top));
    drawChart(el.chart, { series: shown, track, phase, axisMax: axis, tick: axisTick(axis), top, fill: fx, live: fx && running });
  }
  function glide() {
    if (gliding) return;
    gliding = true;
    const step = () => {
      const s = store.state;
      // one last frame once the shot has ended, so the line ends stop glowing even if no further sample arrives
      if (!s.shot.running || s.shot.series.length === 0) { gliding = false; if (s.shot.series.length) drawShot(); return; }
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
  const beanOf = (e) => e.target.closest?.('.bean');
  press(el.beans, {
    tap: (e) => {
      const b = beanOf(e);
      if (!b) return;
      if (b.hasAttribute('data-add')) handlers.onAddBean?.();
      else if (b.hasAttribute('data-all')) handlers.onPickBean?.();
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
