// Renders the store into the page and turns touches into store actions.
import { profileTemperature, reveal, TOOLS, clockText, waterPercent, roastAge, scaleTop } from './logic.js';
import { planTrack, traceAxis, goalTop } from './trace.js';
import { stateWords, toolWords, ageWords, ratioWords } from './light.js';
import { whenWords } from './history.js';
import { drawShot } from './light-chart.js';

const HOLD_MS = 600;
const REPEAT_DELAY_MS = 400;
const REPEAT_EVERY_MS = 100;
const STOP_WAIT_MS = 6000; // after this long without an answer the machine may be asked again
const FRAME_MS = 30;       // a new picture at most this often: the large graph is a lot of work for an old tablet
const LOW_TANK = 15;       // %

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fixed = (n, d = 1) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(d).replace(/^-(0(\.0+)?)$/, '$1') : '–');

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

// history: the stored shots and the setups made of them. lines: which readings are drawn, { shown: { pressure, … } }
export function mountUi(root, store, history, lines, handlers = {}) {
  const $ = (id) => root.querySelector(`#${id}`);
  const part = (id, name) => $(id).querySelector(name);
  const el = { app: root, status: $('status'), power: $('power'), saver: $('saver'), chart: $('chart'), go: $('go'), notice: $('notice'), acts: root.querySelector('.acts'), tiles: $('setups').querySelector('.tiles') };
  const cache = new Map();
  const html = (node, value) => { if (cache.get(node) === value) return false; cache.set(node, value); node.innerHTML = value; return true; };
  const txt = (node, value) => { if (cache.get(node) === value) return false; cache.set(node, value); node.textContent = value; return true; };
  const attr = (node, name, value) => {
    if (value === null) { if (node.hasAttribute(name)) node.removeAttribute(name); } else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  };
  const off = (node, value) => { if (node.disabled !== value) node.disabled = value; };
  // Long names and numbers get smaller letters, step by step, until they fit.
  const fitted = new Map();
  const fit = (node, most) => {
    const key = `${node.textContent}|${innerWidth}x${innerHeight}|${fonts}`;
    if (fitted.get(node) === key) return;
    fitted.set(node, key);
    for (let i = 0; i <= most; i++) {
      node.dataset.fit = String(i);
      if (node.scrollWidth <= node.clientWidth + 1) break;
    }
  };

  const lockable = ['profile', 'bean', 'grinder', 'dye', 'settings', 'tool-flush', 'tool-water', 'tool-steam'].map($)
    .concat([...$('set').querySelectorAll('.step button')]);
  const raf = globalThis.requestAnimationFrame ?? ((fn) => setTimeout(fn, 16));
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  let fonts = 0;
  let wasRunning = false;
  let stopAsked = 0; // when Stop was pressed; the shot has ended only once the machine says so

  function render() {
    const s = store.state;
    if (!s.ready) return;
    attr(el.app, 'data-ready', 'true');
    const c = s.workflow.context ?? {};
    const st = store.status();
    const online = s.connected && s.apiUp;
    const espresso = s.machine.state === 'espresso';
    const { shot } = s;
    if (shot.running && !wasRunning) handlers.onShotStart?.();
    wasRunning = shot.running;
    if (!espresso) stopAsked = 0;
    attr(el.app, 'data-shot', shot.running ? 'running' : 'none');

    // top row
    txt(part('status', 'b'), stateWords({ connected: online, state: s.machine.state, substate: s.machine.substate, stopping: stopAsked > 0 }) + (s.simulated ? ' (simulated)' : ''));
    attr(el.status, 'data-tone', online && espresso ? 'shot' : st.tone);
    txt(part('group', 'b'), online ? `${fixed(s.machine.groupTemp)} °C` : '–');
    const tank = waterPercent(s.water, s.tankFull);
    $('water').hidden = tank === null;
    if (tank !== null) { txt(part('water', 'b'), `${tank}%`); attr($('water'), 'data-low', String(tank <= LOW_TANK)); }
    txt(part('scale', 'b'), s.scale.connected ? `${fixed(s.scale.weight)} g` : 'Connect');
    attr($('scale'), 'data-off', String(!s.scale.connected));
    off($('scale'), s.scale.connected);
    off(el.power, !(s.connected && s.machine.state === 'idle')); // sleep is offered only when nothing is running
    const asleep = s.connected && st.sleeping;
    if (el.saver.hidden === asleep) { el.saver.hidden = !asleep; if (asleep) tick(); }

    // what is brewed
    txt(part('profile', 'b'), s.workflow.profile?.title ?? '–');
    fit(part('profile', 'b'), 3);
    const bean = s.beans.find((b) => b.id === s.beanId);
    txt(part('bean', 'b'), bean?.name ?? (s.beans.length ? 'Choose bean' : 'Add a bean'));
    txt($('about'), bean ? [bean.roaster, ageWords(roastAge(bean.roastDate)) || bean.roast].filter(Boolean).join(', ') : '');
    txt(part('grinder', 'b'), c.grinderModel || 'None');
    const temp = profileTemperature(s.workflow.profile);
    const value = (id, text, unit) => { const node = part(id, '.value'); html(node, `${esc(text)}${unit ? `<em>${unit}</em>` : ''}`); fit(node, 2); };
    value('grind', c.grinderSetting ? String(c.grinderSetting) : '–');
    value('dose', fixed(c.targetDoseWeight ?? 0), 'g');
    value('yield', c.targetYield > 0 ? fixed(c.targetYield) : 'Off', c.targetYield > 0 ? 'g' : '');
    value('temp', fixed(temp), temp === null ? '' : '°C');
    txt(part('yield', 'small'), ['Yield', ratioWords(c.targetYield, c.targetDoseWeight)].filter(Boolean).join(', '));
    for (const node of lockable) off(node, espresso);

    // below the graph
    const view = history.view();
    if (view.kind === 'live') live(s);
    else past(view, c, s);

    // actions. Stop, for whatever is running, takes the place of the tools; Start is there only where the screen may start
    const running = Object.entries(TOOLS).find(([, tool]) => online && s.machine.state === tool.state)?.[0];
    const stops = online && (espresso || Boolean(running));
    const starts = !stops && s.ghc === false;
    attr(el.acts, 'data-stop', String(stops));
    attr(el.acts, 'data-start', String(starts));
    el.go.hidden = !(stops || starts);
    txt(el.go, stops ? (stopAsked ? 'Stopping' : 'Stop') : 'Start');
    off(el.go, stops ? stopAsked > 0 : !st.canStart);
    // flush, hot water, steam: a tap opens its settings
    for (const [kind, tool] of Object.entries(TOOLS)) txt(part(`tool-${kind}`, 'small'), toolWords(kind, s.workflow[tool.key]));

    el.notice.hidden = !s.notice;
    txt(el.notice, s.notice ?? '');
    picture(view);
  }

  function live({ shot, scale }) {
    txt(part('r-time', '.value'), fixed(shot.seconds));
    const goal = shot.plan?.goal;
    const weight = scale.connected ? scale.weight : null;
    txt(part('r-weight', '.value'), fixed(weight));
    txt(part('r-weight', 'small'), scale.connected ? (goal > 0 ? `of ${fixed(goal)} g` : 'g') : 'Connect scale');
    attr($('r-weight'), 'data-ask', String(!scale.connected));
    const share = weight !== null && goal > 0 ? Math.min(1, Math.max(0, weight / goal)) : null;
    part('r-weight', '.bar').hidden = share === null;
    attr($('r-weight'), 'data-share', share === null ? '' : share.toFixed(4));
    part('r-weight', 'i').style.setProperty('--share', (share ?? 0).toFixed(4));
    attr($('live'), 'data-long', String(shot.seconds >= 99.95 || weight >= 99.95)); // both, so that they stay alike
  }

  function past(view, c, s) {
    const { kind, shot, entry } = view;
    off($('older'), !history.canPage(1));
    off($('newer'), !history.canPage(-1));
    attr($('last'), 'data-planned', String(kind === 'next'));
    if (kind === 'next') {
      const most = planTrack(s.workflow.profile?.steps ?? []).end;
      txt($('when'), 'Next shot');
      txt($('what'), 'As planned');
      txt(part('p-time', '.value'), most > 0 ? String(Math.round(most)) : '–');
      txt(part('p-time', 'small'), most > 0 ? 's at most' : 's');
      txt(part('p-weight', '.value'), c.targetYield > 0 ? fixed(c.targetYield) : '–');
      txt(part('p-weight', 'small'), ['g', ratioWords(c.targetYield, c.targetDoseWeight)].filter(Boolean).join(', '));
    } else {
      const when = whenWords(entry?.at);
      txt($('when'), view.last ? ['Last shot', when].filter(Boolean).join(', ') : when.replace(/^today/, 'Today') || 'Earlier shot');
      const used = entry?.context ?? {};
      const made = [store.beanOf(used)?.name ?? used.coffeeName, entry?.title, used.grinderSetting ? `grind ${used.grinderSetting}` : ''];
      txt($('what'), view.failed ? 'This shot could not be loaded' : made.filter(Boolean).join(', '));
      txt(part('p-time', '.value'), shot?.series.length ? fixed(shot.seconds) : '–');
      txt(part('p-time', 'small'), 's');
      txt(part('p-weight', '.value'), fixed(shot?.final));
      txt(part('p-weight', 'small'), ['g', ratioWords(shot?.final, shot?.plan?.dose)].filter(Boolean).join(', '));
    }
    const list = history.setups();
    html(el.tiles, list.map((t, i) => `<button type="button" class="tile" data-setup="${i}"><span><b>${esc(t.bean)}</b><i>${t.grind ? `Grind ${esc(t.grind)}` : ''}</i></span><span><small>${esc(t.title)}</small><small>${
      [t.dose, t.goal].filter((v) => v > 0).map((v) => Number(v.toFixed(1))).join(' to ')} g</small></span></button>`).join('') || '<p>Each bean and profile you brew with appears here.</p>');
    const locked = s.machine.state === 'espresso';
    for (const node of el.tiles.querySelectorAll('.tile')) { attr(node, 'aria-pressed', String(history.inUse(list[node.dataset.setup]))); off(node, locked); }
  }

  // ---- the graph: drawn again only when something in it changed ----
  let shape = '';      // what the picture shows, apart from a running shot getting longer
  let order = [];      // of the figures at the ends of the lines
  let shownCount = 0;
  let arrivedAt = 0;
  let gliding = false;
  function picture(view) {
    const { shot } = store.state;
    const n = view.shot?.series.length ?? 0;
    const planned = view.kind === 'next' ? JSON.stringify(store.state.workflow.profile?.steps ?? []) : `${view.entry?.id ?? ''}${view.entry?.at ?? ''}${Boolean(view.shot)}`;
    const key = `${view.kind}|${planned}|${n}|${shot.boundaries.length}|${el.chart.clientWidth}x${el.chart.clientHeight}|${JSON.stringify(lines.shown)}|${fonts}`;
    if (key === shape) return;
    shape = key;
    if (view.kind === 'live' && n !== shownCount) { shownCount = n; arrivedAt = clock(); }
    draw(view);
    if (view.kind === 'live') glide();
  }
  // While a shot runs the newest stretch of the lines is drawn a little further each time,
  // from the sample before last to the last one, so they move without jumps.
  function draw(view) {
    const running = view.kind === 'live';
    const series = view.shot?.series ?? [];
    const n = series.length;
    const phase = running ? 'running' : view.kind === 'next' || !n ? 'plan' : 'done';
    // what a shot aimed at is drawn from the profile it was pulled with; while that is still being read, from its record
    const steps = (view.kind === 'next' ? store.state.workflow.profile?.steps : view.shot?.plan?.steps ?? view.entry?.profile?.steps) ?? [];
    let shown = series;
    if (running && n >= 2) {
      const gap = Math.min(1, series[n - 1].t - series[n - 2].t);
      shown = reveal(series, series[n - 1].t - gap + Math.min(gap, (clock() - arrivedAt) / 1000));
    }
    const now = shown.at(-1)?.t ?? 0;
    const track = running && !n ? planTrack(steps) : planTrack(steps, { phase, boundaries: (view.shot?.boundaries ?? []).filter((b) => b <= now), now });
    // from the whole plan, not from what is left of it: a step that ends early must not make the axis jump
    const axis = traceAxis(phase === 'done' ? 0 : planTrack(steps).end, now, phase);
    const top = Math.max(goalTop(track), scaleTop(series));
    attr(el.chart, 'data-mode', phase);
    attr(el.chart, 'data-axis', axis.toFixed(1));
    attr(el.chart, 'data-top', String(top));
    attr(el.chart, 'data-steps', String(track.segments.length));
    const k = el.chart.clientHeight / 674;
    const drawn = drawShot(el.chart, { track, steps, phase, axis, top, series: shown, shown: lines.shown, k, order: running ? order : [] });
    order = drawn.order ?? [];
    attr(el.chart, 'data-ends', JSON.stringify(drawn.ends));
    attr(el.chart, 'data-names', JSON.stringify(drawn.names));
  }
  function glide() {
    if (gliding) return;
    gliding = true;
    let drawnAt = clock();
    const next = () => {
      const view = history.view();
      if (view.kind !== 'live') { gliding = false; shape = ''; schedule(); return; } // the ended shot is drawn as such
      if (clock() - drawnAt >= FRAME_MS) { drawnAt = clock(); draw(view); }
      raf(next);
    };
    raf(next);
  }

  // names are fitted and the graph is drawn again once the letters have loaded
  document.fonts?.ready.then(() => { fonts++; schedule(); });

  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    raf(() => { queued = false; render(); });
  };
  store.subscribe(schedule);
  history.subscribe(schedule);
  lines.subscribe?.(schedule);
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
  press($('profile'), { tap: () => handlers.onPickProfile?.() });
  press($('bean'), {
    tap: () => (store.state.beans.length ? handlers.onPickBean?.() : handlers.onAddBean?.()),
    hold: () => { if (store.state.beanId) handlers.onBeanMenu?.(store.state.beanId); },
  });
  press($('grinder'), { tap: () => handlers.onPickGrinder?.() });
  press($('dye'), { tap: () => handlers.onDye?.() });
  press(el.power, { tap: () => store.toggleSleep() });
  press(el.saver, { tap: () => store.toggleSleep() });
  setInterval(tick, 1000);
  press($('settings'), { tap: () => handlers.onSettingsMenu?.() });
  press($('scale'), { tap: () => store.connectScale() });
  press($('r-weight'), { tap: () => { if (!store.state.scale.connected) store.connectScale(); } });
  press($('graph'), { tap: () => handlers.onLines?.() });
  for (const field of ['temp', 'grind', 'dose', 'yield']) {
    press(part(field, '.mid'), { tap: () => handlers.onEditValue?.(field) }); // tap the number to type it
    repeat(part(field, '.minus'), () => store.adjust(field, -1));
    repeat(part(field, '.plus'), () => store.adjust(field, 1));
  }
  press($('older'), { tap: () => history.page(1) });
  press($('newer'), { tap: () => history.page(-1) });
  press(el.tiles, { tap: (e) => {
    const tile = e.target.closest('.tile');
    const setup = tile && !tile.disabled && history.setups()[tile.dataset.setup];
    if (setup && !history.inUse(setup)) store.useSetup(setup);
  } });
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
  for (const kind of Object.keys(TOOLS)) press($(`tool-${kind}`), { tap: () => handlers.onTool?.(kind) });

  schedule();
  return { render: schedule };
}
