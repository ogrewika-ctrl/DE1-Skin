// Renders the store into the page and turns touches into store actions.
import { profileTemperature, reveal, TOOLS, clockText, waterPercent, roastAge, scaleTop } from './logic.js';
import { goalKey } from './profile-edit.js';
import { planTrack, traceAxis, goalTop, goalText, shotResult } from './trace.js';
import {
  dialAngle, timeAngle, PRESSURE_MAX, flowMax, tempGauge, setTemperature, TEMP_SPAN, yieldShare, yieldTicks, YIELD_TICKS,
  symbolBars, SYMBOL_BARS, stateWords, toolWords, limitWords, ageWords,
} from './instrument.js';
import { gaugeFace, clockFace, needle, hub, tempFace, yieldFace } from './dial.js';
import { drawShot } from './shot-chart.js';

const HOLD_MS = 600;
const REPEAT_DELAY_MS = 400;
const REPEAT_EVERY_MS = 100;

const STOP_WAIT_MS = 6000; // after this long without an answer the machine may be asked again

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
  const attr = (node, name, value) => {
    if (value === null) { if (node.hasAttribute(name)) node.removeAttribute(name); } else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  };
  const off = (node, value) => { if (node.disabled !== value) node.disabled = value; };

  const lockable = ['profile', 'bean', 'grinder', 'dye', 'settings', 'tool-flush', 'tool-water', 'tool-steam'].map($)
    .concat([...$('set').querySelectorAll('.step button')]);
  const raf = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 16));
  let chartKey = '';
  let wasRunning = false;
  let stopAsked = 0; // when Stop was pressed; the shot has ended only once the machine says so

  // ---- what never moves is built once ----
  const part = (id, name) => $(id).querySelector(name);
  part('r-pressure', '.face').innerHTML = gaugeFace('d1', PRESSURE_MAX);
  part('r-time', '.face').innerHTML = clockFace('d3');
  part('r-pressure', '.needle').innerHTML = needle('d1', 65, 3.4, 2.6);
  part('r-flow', '.needle').innerHTML = needle('d2', 65, 3.4, 2.6);
  part('r-time', '.needle').innerHTML = needle('d3', 76, 3, 1.8);
  for (const [id, d] of [['r-pressure', 'd1'], ['r-flow', 'd2'], ['r-time', 'd3']]) part(id, '.hub').innerHTML = hub(d);
  const unit = () => root.querySelector('.top').getBoundingClientRect().height / 56; // pixels to one unit of the design
  const length = (id) => Math.round(part(id, '.ruler').clientWidth / unit()) || 600;
  const degrees = (set) => (set === null ? '' : Array.from({ length: 2 * TEMP_SPAN + 1 }, (_, i) => `<span style="left:${100 * i / (2 * TEMP_SPAN)}%">${+(set - TEMP_SPAN + i).toFixed(1)}</span>`).join(''));

  function readings(phase, result) {
    const s = store.state;
    const { shot } = s;
    const c = s.workflow.context ?? {};
    // before a shot the profile as it is set now, from its start on the one it was begun with
    const steps = (phase === 'plan' ? s.workflow.profile?.steps : shot.plan?.steps) ?? [];
    const now = result ?? (s.connected ? { p: s.machine.pressure, f: s.machine.flow, temp: s.machine.mixTemp } : {});
    const dial = (id, value, max, unit) => {
      const node = $(id);
      const known = typeof value === 'number' && Number.isFinite(value);
      attr(node, 'data-off', String(!known));
      const deg = known ? dialAngle(value, max) : -135;
      attr(node, 'data-deg', deg.toFixed(2));
      part(id, '.needle').style.setProperty('--deg', `${deg.toFixed(2)}deg`);
      txt(part(id, '.value'), `${fixed(value)} ${unit}`);
      attr(part(id, '.value'), 'data-over', known && value > max ? 'high' : null);
      txt(part(id, 'em'), result ? 'at end' : '');
    };
    const most = flowMax(steps);
    html(part('r-flow', '.face'), gaugeFace('d2', most));
    attr($('r-flow'), 'data-max', String(most));
    dial('r-pressure', now.p, PRESSURE_MAX, 'bar');
    dial('r-flow', now.f, most, 'mL/s');
    attr($('r-time'), 'data-deg', timeAngle(shot.seconds).toFixed(2));
    part('r-time', '.needle').style.setProperty('--deg', `${(6 * shot.seconds).toFixed(2)}deg`); // on past the full turn, never back through it
    txt(part('r-time', '.value'), `${fixed(shot.seconds)} s`);

    const set = setTemperature(steps, phase === 'plan' ? 0 : shot.boundaries.length);
    const heat = tempGauge(now.temp, set);
    html(part('r-temp', '.ruler'), tempFace(length('r-temp'), TEMP_SPAN) + degrees(set));
    const pointer = part('r-temp', '.pointer');
    pointer.hidden = heat.at === null;
    pointer.style.setProperty('--at', String(heat.at ?? 0.5));
    attr(pointer, 'data-over', heat.over);
    html(part('r-temp', '.value'), `${result ? '<em>at end</em>' : ''}${fixed(now.temp)} °C`);

    const goal = phase === 'plan' ? c.targetYield : shot.plan?.goal;
    const weight = result ? result.weight : s.scale.connected ? s.scale.weight : null;
    const share = yieldShare(weight, goal);
    const { lit, tip } = yieldTicks(share);
    html(part('r-weight', '.ruler'), yieldFace(length('r-weight'), YIELD_TICKS));
    part('r-weight', '.ruler').querySelectorAll('rect').forEach((d, i) => attr(d, 'class', i === tip ? 'tip' : i < lit ? 'lit' : ''));
    part('r-weight', '.ruler').style.visibility = goal > 0 ? '' : 'hidden'; // still measured
    attr($('r-weight'), 'data-share', share === null ? '' : share.toFixed(4));
    const ask = !result && !s.scale.connected;
    html(part('r-weight', '.value'), `${ask ? '<span class="ask">Connect scale</span>' : result ? '<em>final</em>' : ''}${fixed(weight)}${goal > 0 ? ` / ${fixed(goal)}` : ''} g`);
    for (const node of $('reads').querySelectorAll('[data-line]')) attr(node, 'aria-pressed', String(Boolean(lines.shown[node.dataset.line])));
  }

  function render() {
    const s = store.state;
    if (!s.ready) return;
    attr(el.app, 'data-ready', 'true');
    const c = s.workflow.context ?? {};
    const st = store.status();
    const online = s.connected && s.apiUp;
    const espresso = s.machine.state === 'espresso';
    const { shot } = s;
    const phase = shot.running ? 'running' : shot.series.length ? 'done' : 'plan';
    if (shot.running && !wasRunning) handlers.onShotStart?.();
    wasRunning = shot.running;
    if (!espresso) stopAsked = 0;
    attr(el.app, 'data-shot', phase === 'plan' ? 'none' : phase);

    // top row
    txt(el.status.querySelector('b'), stateWords({ connected: online, state: s.machine.state, substate: s.machine.substate, stopping: stopAsked > 0 }));
    attr(el.status, 'data-tone', online && espresso ? 'shot' : st.tone);
    const facts = [];
    if (s.connected && !espresso) facts.push(`Group ${fixed(s.machine.groupTemp)} °C`);
    if (s.simulated) facts.push('Simulated machine');
    txt(el.status.querySelector('span'), facts.join(' · '));
    const tank = waterPercent(s.water, s.tankFull);
    $('water').hidden = tank === null;
    if (tank !== null) { txt($('water').querySelector('b'), `${tank}%`); attr($('water'), 'data-low', String(tank <= 15)); attr($('water'), 'aria-label', `Water tank ${tank}%`); }
    off(el.power, !(s.connected && s.machine.state === 'idle')); // sleep is offered only when nothing is running
    const asleep = s.connected && st.sleeping;
    if (el.saver.hidden === asleep) { el.saver.hidden = !asleep; if (asleep) tick(); }

    // what is brewed
    const title = s.workflow.profile?.title ?? '–';
    txt(el.profile.querySelector('b'), title);
    attr(el.profile, 'data-long', String([...title].length > 16));
    const symbol = $('symbol');
    const bars = symbolBars(s.workflow.profile);
    symbol.toggleAttribute('hidden', !bars);
    // the first bar begins at 2, the last at 234 of 238; all stand on one line, 52 high at most
    html(symbol, bars ? `<defs><linearGradient id="copper" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="53"><stop offset="0" stop-color="#f6c5a1"/><stop offset=".45" stop-color="#ebb58d"/><stop offset="1" stop-color="#e9b189"/></linearGradient></defs><path fill="url(#copper)" d="${
      bars.map((v, i) => { const h = Math.max(4, 52 * v / 100); /* the lowest still a bar, not a dot */ return `M${(0.75 + 234 * i / (SYMBOL_BARS - 1)).toFixed(2)} ${(53 - h).toFixed(2)}h2.5v${h.toFixed(2)}h-2.5z`; }).join('')}"/>` : '');
    const bean = s.beans.find((b) => b.id === s.beanId);
    txt(el.bean.querySelector('small'), bean?.roaster ?? '');
    txt(el.bean.querySelector('b'), bean?.name ?? (s.beans.length ? 'Choose bean' : '+ Add bean'));
    txt($('about').firstElementChild, bean ? [bean.roast, ageWords(roastAge(bean.roastDate))].filter(Boolean).join(' · ') : '');

    // settings
    txt(el.grinder.querySelector('b'), c.grinderModel || 'None');
    const temp = profileTemperature(s.workflow.profile);
    txt(part('temp', '.value'), temp === null ? '–' : `${fixed(temp)} °C`);
    txt(part('grind', '.value'), c.grinderSetting ? String(c.grinderSetting) : '–');
    txt(part('dose', '.value'), `${fixed(c.targetDoseWeight ?? 0)} g`);
    txt(part('yield', '.value'), c.targetYield > 0 ? `${fixed(c.targetYield)} g` : 'Off');
    for (const node of lockable) off(node, espresso);

    // readings: live, or as they were when the shot ended
    const result = phase === 'done' ? shotResult(shot) : null;
    readings(phase, result);

    // under the graph
    const step = shot.plan?.steps?.[shot.boundaries.length];
    const began = shot.series.length > 0;
    const fact = (value, label = '') => `<span>${label ? `<em>${label}</em> ` : ''}${value}</span>`;
    if (phase === 'plan') {
      const steps = s.workflow.profile?.steps ?? [];
      txt($('phase'), 'Preview');
      html($('facts'), steps.length ? fact(`${steps.length} step${steps.length > 1 ? 's' : ''}`) + fact(`up to ${Math.round(planTrack(steps).end)} s`) : '');
    } else if (phase === 'done') {
      txt($('phase'), result.off === null ? 'Ended' : result.early ? 'Stopped early' : 'Complete'); // without a weight or a goal nobody can say which
      html($('facts'), (result.ratio === null ? '' : fact(`1 : ${result.ratio.toFixed(2)}`)) + fact(`${fixed(result.peak)} bar`, 'Peak')
        + (result.off === null ? '' : fact(`${signed(result.off)} g`, 'Off target')));
    } else {
      txt($('phase'), began ? step?.name || `Step ${shot.boundaries.length + 1}` : 'Preparing');
      html($('facts'), began && step ? fact(`Target ${esc([goalText(step), limitWords(step)].filter(Boolean).join(' · '))}`) + fact(`${fixed(Math.max(0, shot.seconds - (shot.boundaries.at(-1) ?? 0)))} s`, 'Step') : '');
    }
    const units = [...new Set([lines.shown.pressure && 'bar', lines.shown.flow && 'mL/s', lines.shown.weight && 'g/s'].filter(Boolean))].join(' · ');
    html($('legend'), `${phase !== 'running' || lines.shown.weight ? `<em>${units}</em>` : ''}${phase === 'plan' ? '' : '<span>Actual<i></i></span>'}<span>Target<i class="goal"></i></span>`);
    $('reset').hidden = phase !== 'done';

    // actions. One place: Stop for whatever is running, else Start where the screen may start
    const running = Object.entries(TOOLS).find(([, tool]) => online && s.machine.state === tool.state)?.[0];
    const stops = online && (espresso || Boolean(running));
    el.go.hidden = !(stops || s.ghc === false);
    attr(el.go, 'data-stop', String(stops));
    txt(el.go.querySelector('b'), stops ? (stopAsked ? 'STOPPING' : 'STOP') : 'START');
    off(el.go, stops ? stopAsked > 0 : !st.canStart);
    $('hint').hidden = !el.go.hidden || !(online && s.machine.state === 'idle');
    txt($('hint'), 'Start at the group head');
    // flush, hot water, steam: a tap opens its settings; while it runs the same button stops it too
    for (const [kind, tool] of Object.entries(TOOLS)) {
      const btn = $(`tool-${kind}`);
      txt(btn.querySelector('small'), toolWords(kind, s.workflow[tool.key]));
      attr(btn, 'data-running', String(kind === running));
    }

    // notice
    el.notice.hidden = !s.notice;
    txt(el.notice, s.notice ?? '');

    // chart: redraw only when its inputs changed
    const steps = phase === 'plan' ? JSON.stringify(s.workflow.profile?.steps ?? []) : '';
    const key = `${phase}|${steps}|${shot.series.length}|${shot.boundaries.length}|${el.chart.clientWidth}x${el.chart.clientHeight}|${JSON.stringify(lines.shown)}|${fonts}`;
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
    drawShot(el.chart, { track, phase, axis, top, series: shown, now, shown: lines.shown, k: unit() });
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

  // the graph is a drawing: it has to be drawn again once the letters have loaded
  let fonts = 0;
  document.fonts?.ready.then(() => { fonts++; schedule(); });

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
  press(el.go, { tap: async () => {
    const { machine } = store.state;
    if (machine.state !== 'espresso') {
      const kind = Object.keys(TOOLS).find((k) => TOOLS[k].state === machine.state);
      return kind ? store.runTool(kind) : store.start();
    }
    if (stopAsked) return;
    const asked = stopAsked = Date.now();
    schedule();
    const again = () => { if (stopAsked === asked) { stopAsked = 0; schedule(); } };
    if (await store.stop()) setTimeout(again, STOP_WAIT_MS); else again();
  } });
  for (const [kind, tool] of Object.entries(TOOLS)) {
    press($(`tool-${kind}`), { tap: () => (store.state.machine.state === tool.state ? store.runTool(kind) : handlers.onTool?.(kind)) });
  }

  schedule();
  return { render: schedule };
}
