// Flow calibration as in the old app's GFC: past shots, the flow line moved by the value until it lies on the weight line.
// Trying values changes only the drawing. The machine gets a value when it is saved.
import { calText, stepCal, withCal, matchOf, calValue, CAL_MIN, CAL_MAX } from './flow-cal.js';
import { drawChart } from './chart.js';
import { axisMax, timeTick, scaleTop } from './logic.js';

const arrow = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const NO_SHOTS = '아직 비교할 추출이 없어요. 저울을 연결하고 한 잔 내린 뒤 다시 열어 주세요.';
// Decaid refuses a plugin's writes to the machine until "Allow machine control" is on, whatever the plugin's own setting
const AUTO_OFF = '자동 보정은 꺼져 있어요. Decaid의 Plugins → Auto Flow Calibration에서 두 가지를 켜세요. ① Allow machine control ② ⋮ → Settings → Enable flow calibration, 그리고 Save.';
const AUTO_MISSING = '지금 Decaid에는 자동 보정 플러그인(Auto Flow Calibration)이 없거나 멈춰 있어요. Decaid를 업데이트하거나 대시보드의 Plugins에서 불러와 주세요.';
const when = (at) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export async function openFlowCal(open, store, { pad, close, onAuto }) {
  const cal = store.state.flowCal;
  const panel = open(`<div class="pp-top"><h2>유량 보정</h2><div class="fc-nav"><button type="button" class="btn" id="fc-older" aria-label="이전 추출">${arrow('M15 5l-7 7 7 7')}</button><span id="fc-when"></span><button type="button" class="btn" id="fc-newer" aria-label="다음 추출">${arrow('M9 5l7 7-7 7')}</button></div><div class="fc-end"><button type="button" class="btn" id="fc-auto">자동 보정</button><button type="button" class="btn" data-act="close">닫기</button></div></div>
    <h3 id="fc-title"></h3>
    <div class="fc-graph"><canvas id="fc-graph"></canvas></div>
    <p class="pp-key"><i class="k-pressure"></i>압력 <i class="k-flow"></i>유량 (움직이는 선) <i class="k-weight"></i>저울 무게</p>
    <div class="fc-read"><div class="fc-gauge"><b id="fc-match"></b><small id="fc-means"></small></div><p class="fc-note" id="fc-note" role="status"></p></div>
    <div class="fc-do"><div class="fc-step"><button type="button" id="fc-minus" aria-label="내리기">−</button><button type="button" id="fc-value" aria-label="숫자로 넣기"></button><button type="button" id="fc-plus" aria-label="올리기">+</button></div>
      <div class="fc-facts"><p id="fc-used"></p><p id="fc-now"></p></div>
      <div class="fc-save"><button type="button" class="btn" id="fc-clear">이 프로파일 값 지우기</button><button type="button" class="btn" id="fc-all">기본값으로 저장</button><button type="button" class="btn primary" id="fc-own">이 프로파일에만 저장</button></div></div>`, 'flowcal');
  const $ = (id) => panel.querySelector(`#${id}`);
  const HINT = '파란 선이 갈색 선에 겹치도록 맞추세요. 차이가 3% 이내면 값으로도 일치한다고 봐요.';
  // The difference a shot had is known without its calibration value; what another value would do to it is not.
  const THEN = {
    match: (m) => `✓ 그때 일치 · 차이 ${m.percent}%`,
    high: (m) => `그때 유량이 ${m.percent}% 높았어요`,
    low: (m) => `그때 유량이 ${m.percent}% 낮았어요`,
  };
  const VERDICT = {
    match: (m) => `✓ 일치 · 차이 ${m.percent}%`,
    high: (m) => `유량이 ${m.percent}% 높아요`,
    low: (m) => `유량이 ${m.percent}% 낮아요`,
    uneven: () => '두 선의 모양이 달라요',
    short: () => '비교할 구간이 짧아요',
  };
  const MEANS = { uneven: '이 추출로는 값을 믿기 어려워요', short: '압력이 안정된 구간이 5초는 있어야 해요' };
  let shots = [];
  let at = 0;
  let shot = null;
  let value = null;
  let busy = true;
  let message = '불러오는 중이에요.';
  let hint = '';           // stays until something else is done

  // what this profile runs with now
  const current = (title) => cal.profiles[title] ?? cal.base ?? calValue(cal.machine);
  const curves = new Map();
  const read = (id) => {
    if (!curves.has(id)) curves.set(id, store.flowShot(id).catch((e) => { curves.delete(id); throw e; }));
    return curves.get(id);
  };
  const usable = () => Boolean(shot?.weighed && shot.used !== null && value !== null);

  function paint() {
    $('fc-older').disabled = busy || at >= shots.length - 1;
    $('fc-newer').disabled = busy || at <= 0;
    $('fc-when').textContent = shots[at] ? when(shots[at].at) : '';
    $('fc-title').textContent = shots[at]?.title ?? '';
    $('fc-value').textContent = value === null ? '–' : calText(value);
    for (const id of ['fc-minus', 'fc-plus', 'fc-value']) $(id).disabled = busy || !usable();
    for (const id of ['fc-own', 'fc-all']) $(id).disabled = busy || !usable() || cal.auto;
    const own = shot ? cal.profiles[shot.title] : undefined;
    $('fc-clear').hidden = own === undefined;
    $('fc-clear').disabled = busy || cal.auto;
    $('fc-used').textContent = shot?.used ? `이 추출 때 ${calText(shot.used)}` : '';
    const base = cal.base ?? calValue(cal.machine);
    $('fc-now').textContent = [own !== undefined ? `이 프로파일 ${calText(own)}` : '', base !== null ? `기본값 ${calText(base)}` : ''].filter(Boolean).join(' · ');
    $('fc-note').textContent = message || hint || (cal.auto ? '자동 보정 플러그인이 켜져 있어서 여기서는 저장하지 않아요. 직접 맞추려면 "자동 보정"에서 플러그인을 꺼 주세요.'
      : !shots.length ? NO_SHOTS
      : !shot ? '이 추출을 불러오지 못했어요.'
      : !shot.weighed ? '이 추출에는 무게 기록이 없어서 비교할 수 없어요. 저울을 연결하고 내린 추출을 골라 주세요.'
      : shot.used === null ? '그때의 보정값이 기록되지 않은 추출이라, 그때 얼마나 맞았는지만 보여요. 값을 맞추려면 저울을 연결하고 새로 내린 추출을 써 주세요.'
      : shot.assumed ? `${HINT} 그때의 보정값이 기록되지 않아 지금 머신 값으로 내렸다고 보고 계산해요.` : HINT);
    const series = shot ? (usable() ? withCal(shot.series, shot.used, value) : shot.series) : [];
    const match = shot?.weighed ? matchOf(series) : null;
    // the place of the number is never left empty: without one it says why
    $('fc-match').textContent = match ? ((usable() ? null : THEN[match.state]) ?? VERDICT[match.state])(match) : busy ? '…'
      : !shots.length ? (message ? '불러오지 못했어요' : '비교할 추출이 없어요') : !shot ? '불러오지 못했어요' : '무게 기록이 없어요';
    $('fc-match').dataset.state = match?.state ?? '';
    $('fc-means').textContent = match ? MEANS[match.state] ?? `밝은 구간 평균: 유량 ${match.flow.toFixed(2)} · 저울 ${match.weight.toFixed(2)}` : '';
    const last = series.at(-1)?.t ?? 0;
    drawChart($('fc-graph'), { series, boundaries: [], axisMax: axisMax(last), tick: timeTick(last), top: scaleTop(shot?.series ?? []), heat: false, bands: match?.bands ?? [] });
  }

  // The latest shot is not always one to compare: brewed without the scale, or stopped early. Start from the latest that is,
  // or, with none to adjust, from the latest that at least shows a difference.
  // A whole shot is a lot to read, so those that can be adjusted are tried first, and none is read twice.
  async function latestUsable() {
    let shown = null;
    const recent = shots.slice(0, 7).map((s, i) => ({ ...s, i }));
    for (const { id, i, known } of [...recent.filter((s) => s.known), ...recent.filter((s) => !s.known)]) {
      if (!known && shown !== null) break;
      const curve = await read(id).catch(() => null);
      if (!panel.isConnected) return 0;
      if (!curve?.weighed || ['short', 'uneven'].includes(matchOf(curve.series).state)) continue;
      if (curve.used !== null) return i;
      shown ??= i;
    }
    return shown ?? 0;
  }

  async function show(index) {
    at = index;
    shot = null;
    busy = true;
    message = '불러오는 중이에요.';
    hint = '';
    paint();
    try { shot = await read(shots[index].id); } catch { /* said in the note */ }
    if (!panel.isConnected || at !== index) return;
    busy = false;
    message = '';
    value = shot ? current(shot.title) ?? shot.used : null;
    paint();
  }

  async function save(work, done) {
    busy = true;
    paint();
    const result = await work();
    if (!panel.isConnected) return;
    busy = false;
    message = result.error ?? done;
    paint();
    message = '';
  }
  const later = () => (shot.title === store.state.workflow?.profile?.title ? '' : ' 이 프로파일을 고르면 머신에 적용돼요.');

  const step = (dir) => { if (!usable() || busy) return; value = stepCal(value, dir); paint(); };
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    hint = '';
    if (b.dataset.act === 'close') return close();
    if (b.id === 'fc-auto') {
      if (cal.auto) return onAuto(); // its page can only show values while it is off
      hint = cal.plugin ? AUTO_OFF : AUTO_MISSING;
      return paint();
    }
    if (b.id === 'fc-older') return show(at + 1);
    if (b.id === 'fc-newer') return show(at - 1);
    if (b.id === 'fc-minus') return step(-1);
    if (b.id === 'fc-plus') return step(1);
    if (b.id === 'fc-value') {
      return pad.open({
        title: '유량 보정', hint: `${CAL_MIN.toFixed(2)}–${CAL_MAX.toFixed(2)}`, step: 0.01, value: value.toFixed(2),
        onSave: (v) => { const n = calValue(v); if (n === null) return `${CAL_MIN.toFixed(2)}–${CAL_MAX.toFixed(2)} 사이로 넣어 주세요.`; value = n; paint(); return true; },
      });
    }
    if (b.id === 'fc-own') return save(() => store.saveFlowCal(value, shot.title), `이 프로파일에 ${calText(value)}를 저장했어요.${later()}`);
    if (b.id === 'fc-all') return save(() => store.saveFlowCal(value, null), `기본값을 ${calText(value)}로 저장했어요. 따로 저장하지 않은 모든 프로파일에 쓰여요.`);
    if (b.id === 'fc-clear') return save(() => store.clearFlowCal(shot.title), '이 프로파일 값을 지웠어요. 이제 기본값을 써요.');
  });

  const redraw = new ResizeObserver(() => { if (panel.isConnected) paint(); else redraw.disconnect(); });
  redraw.observe($('fc-graph'));
  paint();
  let failed = false;
  await Promise.all([store.readFlowCal(), store.flowShots().then((list) => { shots = list; }, () => { failed = true; })]);
  const start = await latestUsable();
  if (!panel.isConnected) return;
  busy = false;
  message = failed ? '추출 기록을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요.' : '';
  if (shots.length) await show(start); else paint();
}
