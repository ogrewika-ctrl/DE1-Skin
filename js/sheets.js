// Pickers, menus and registration dialogs shown over the main screen.
import { ROAST_LEVELS, beanRow, profileTemperature, TOOLS, roastAge, toolText, isSteamOn, chargingText, waterPercent, refillText, REFILL_MM } from './logic.js';
import { drawPreview } from './chart.js';
import { preview } from './profile-edit.js';
import { readSimple } from './simple-profile.js';
import { twins } from './profile-list.js';
import { openFlowCal } from './flow-cal-view.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const icon = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const PENCIL = icon('<path d="M4 20l1-5L16 4l4 4L9 19z"/><path d="M13.5 6.500l4 4"/>');
const MORE = icon('<path d="M5 12h.01M12 12h.01M19 12h.01"/>');
const HIDE = icon('<path d="M10 5.200A9.600 9.600 0 0 1 12 5c5 0 8.500 4.500 9.500 7a13 13 0 0 1-2.600 3.700M6.500 6.700A13.500 13.500 0 0 0 2.500 12c1 2.500 4.500 7 9.500 7a9.600 9.600 0 0 0 5-1.500"/><path d="M4 4l16 16"/>');
const COPY = icon('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4V6a2 2 0 0 1 2-2h9v1"/>');

export function createSheets(sheet, store, { onSettings, onApp, onEditProfile, onAutoCal, pad, lines }) {
  const close = () => { sheet.hidden = true; sheet.innerHTML = ''; };

  function open(inner, cls = '') {
    sheet.innerHTML = `<div class="panel ${cls}" role="dialog" aria-modal="true">${inner}</div>`;
    sheet.hidden = false;
    return sheet.querySelector('.panel');
  }
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });

  const item = (label, attrs, cls = '') => `<button type="button" class="item ${cls}" ${attrs}>${esc(label)}</button>`;
  const actions = (saveId) => `<div class="row"><button type="button" class="btn" data-act="cancel">취소</button><button type="button" class="btn primary" id="${saveId}">저장</button></div>`;

  // The list on the left; the tapped profile's planned graph, notes and a few facts on the right.
  // Tapping only shows a profile: "이 프로파일 쓰기", or a second tap on it, loads it.
  // Profiles not wanted can be hidden, one by one or several at once, and brought back from "숨김".
  const FILTERS = [['all', '전체'], ['own', '내 것'], ['default', '기본'], ['twins', '겹침'], ['hidden', '숨김']];
  const NOTHING = { own: '직접 만들거나 가져온 프로파일이 없어요.', default: '기본 프로파일이 없어요.', twins: '겹치는 프로파일이 없어요.', hidden: '숨긴 프로파일이 없어요.' };
  function pickProfile() {
    const s = store.state;
    const panel = open(`<div class="pp-top"><h2>프로파일</h2><button type="button" class="btn" id="pp-many">여러 개 정리</button></div><div class="pp-body"><div class="pp-side">${
      s.profiles.length > 8 ? '<input id="list-search" type="search" placeholder="이름으로 찾기" autocomplete="off" autocapitalize="off">' : ''
    }<div id="pp-filter" class="seg" role="group" aria-label="목록 고르기">${FILTERS.map(([id, name]) => `<button type="button" data-filter="${id}">${name}</button>`).join('')}</div><div class="list"></div></div><section id="pp" class="pp"><h3 id="pp-title"></h3><div class="pp-graph"><canvas id="pp-graph"></canvas></div><p id="pp-key" class="pp-key"><i class="k-pressure"></i>압력 <i class="k-flow"></i>유량 <i class="k-temp"></i>온도 ÷10</p><p id="pp-facts" class="pp-facts"></p><p id="pp-twin" class="pp-twin"></p><p id="pp-notes" class="pp-notes"></p><div class="row pp-do"><button type="button" class="btn" id="pp-hide" aria-label="이 프로파일을 목록에서 숨기기">${HIDE}</button><button type="button" class="btn" id="pp-edit">${PENCIL}원본 수정</button><button type="button" class="btn" id="pp-copy">${COPY}복사해서 수정</button><button type="button" class="btn primary" id="pp-use">✓ 이 프로파일 쓰기</button><button type="button" class="btn" id="pp-all">모두 고르기</button><button type="button" class="btn primary" id="pp-apply"></button></div></section></div>`, 'profiles');
    const $ = (id) => panel.querySelector(`#${id}`);
    const list = panel.querySelector('.list');
    let filter = 'all';
    let hidden = [];
    let alike = new Map();
    let shown = null;
    let tapped = null;        // a second tap loads only what was tapped before, not what came up by itself
    let many = false;          // choosing several to hide or bring back
    const chosen = new Set();
    let busy = false;

    const entries = () => {
      const sorted = [...(filter === 'hidden' ? hidden : s.profiles)].sort((a, b) => a.title.localeCompare(b.title));
      if (filter === 'own') return sorted.filter((p) => !p.isDefault);
      if (filter === 'default') return sorted.filter((p) => p.isDefault);
      if (filter !== 'twins') return sorted;
      // overlapping ones stand together, the groups in the order of their first name
      const first = new Map();
      for (const p of sorted) { const g = alike.get(p.id)?.group; if (g !== undefined && !first.has(g)) first.set(g, first.size); }
      return sorted.filter((p) => alike.has(p.id)).sort((a, b) => first.get(alike.get(a.id).group) - first.get(alike.get(b.id).group));
    };
    const find = (id) => (filter === 'hidden' ? hidden : s.profiles).find((p) => p.id === id);

    const bar = () => {
      const picking = many || filter === 'hidden'; // hidden profiles are only ever brought back
      const entry = find(shown);
      for (const id of ['pp-hide', 'pp-copy', 'pp-use']) { $(id).hidden = picking; $(id).disabled = !entry; }
      $('pp-edit').hidden = picking || !entry || entry.isDefault; // Decaid does not let a built-in profile be changed
      // no "all" among overlapping ones: that would hide both of a pair
      $('pp-all').hidden = !picking || filter === 'twins' || !list.querySelector('.item');
      $('pp-apply').hidden = !picking;
      $('pp-apply').disabled = busy || chosen.size === 0;
      $('pp-apply').textContent = `${chosen.size}개 ${filter === 'hidden' ? '다시 보이기' : '숨기기'}`;
      $('pp-many').hidden = filter === 'hidden';
      $('pp-many').textContent = many ? '정리 끝내기' : '여러 개 정리';
      for (const b of list.querySelectorAll('.item')) {
        b.classList.toggle('looking', b.dataset.id === shown);
        b.classList.toggle('picked', chosen.has(b.dataset.id));
      }
    };
    const search = () => {
      const want = ($('list-search')?.value ?? '').trim().toLowerCase();
      for (const b of list.querySelectorAll('.item')) b.hidden = !b.dataset.title.includes(want);
    };
    const show = (id) => {
      const entry = find(id);
      shown = entry ? id : null;
      const profile = entry?.profile ?? {};
      const kind = readSimple(profile)?.kind;
      const temperature = profileTemperature(profile);
      const weight = Number(profile.target_weight);
      const view = preview(profile);
      $('pp-title').textContent = entry?.title ?? '';
      $('pp-facts').textContent = !entry ? '' : [
        `단계 ${profile.steps?.length ?? 0}개`,
        view.total > 0 ? `약 ${Math.round(view.total)}초` : null,
        temperature != null ? `${temperature.toFixed(1)}°C` : null,
        weight > 0 ? `${weight.toFixed(1)} g에서 정지` : null,
        kind === 'pressure' ? '압력 프로파일' : kind === 'flow' ? '유량 프로파일' : '고급 프로파일',
        entry.isDefault ? '기본 제공' : null,
      ].filter(Boolean).join(' · ');
      const twin = filter === 'hidden' ? null : alike.get(id);
      $('pp-twin').textContent = twin ? `겹침: ${twin.others.map((o) => s.profiles.find((p) => p.id === o)?.title).join(', ')} — ${twin.why === 'steps' ? '추출 단계가 같아요' : '이름이 같아요'}` : '';
      const notes = String(profile.notes ?? '').trim();
      $('pp-notes').textContent = entry ? notes || '설명이 없어요.' : '';
      $('pp-notes').classList.toggle('empty', !notes);
      $('pp-notes').scrollTop = 0;
      drawPreview($('pp-graph'), view);
      bar();
    };
    // Draws the list again; what was shown stays shown while it is still there, otherwise the one that took its place.
    const refresh = (near = 0) => {
      alike = twins(s.profiles);
      const rows = entries();
      for (const id of [...chosen]) if (!rows.some((p) => p.id === id)) chosen.delete(id);
      for (const b of panel.querySelectorAll('[data-filter]')) b.classList.toggle('on', b.dataset.filter === filter);
      let group = null;
      list.innerHTML = rows.map((p) => {
        const g = filter === 'twins' ? alike.get(p.id).group : null;
        const starts = g !== null && group !== null && g !== group;
        group = g;
        return `<button type="button" class="item${p.id === s.profileId ? ' on' : ''}${starts ? ' starts' : ''}" data-id="${esc(p.id)}" data-title="${esc(p.title.toLowerCase())}">${esc(p.title)}</button>`;
      }).join('') || `<p class="hint">${NOTHING[filter] ?? ''}</p>`;
      search();
      show(rows.some((p) => p.id === shown) ? shown : (rows[Math.min(near, rows.length - 1)]?.id ?? null));
    };
    const turnTo = async (next) => {
      filter = next;
      tapped = null;
      chosen.clear();
      if (next === 'hidden') {
        try { hidden = await store.hiddenProfiles(); } catch { hidden = []; store.say('숨긴 프로파일을 불러오지 못했습니다.'); }
        if (filter !== 'hidden' || sheet.hidden) return; // another list was chosen meanwhile
      }
      refresh();
      list.scrollTop = 0;
    };
    const apply = async (ids, visible) => {
      if (busy) return;
      busy = true;
      tapped = null;
      bar();
      const near = [...list.querySelectorAll('.item')].findIndex((b) => b.dataset.id === ids[0]);
      const done = await store.showProfiles(ids, visible);
      busy = false;
      if (visible) hidden = hidden.filter((h) => !s.profiles.some((p) => p.id === h.id));
      if (!panel.isConnected) return;
      const at = list.scrollTop;
      refresh(Math.max(0, near));
      list.scrollTop = at;
      if (done === ids.length) store.say(visible ? `${done}개를 다시 목록에 넣었어요.` : `${done}개를 숨겼어요. "숨김"에서 되돌릴 수 있어요.`);
    };
    const inUse = () => store.say('지금 쓰는 프로파일은 숨길 수 없어요. 다른 프로파일로 바꾼 뒤 숨겨 주세요.');
    const use = (id) => { close(); store.selectProfile(id); };

    $('list-search')?.addEventListener('input', search);
    panel.addEventListener('click', (e) => {
      const next = e.target.closest('[data-filter]')?.dataset.filter;
      if (next) return turnTo(next);
      const edit = e.target.closest('#pp-edit, #pp-copy');
      if (edit) { close(); return shown && onEditProfile(shown, edit.id === 'pp-copy'); }
      if (e.target.closest('#pp-use')) return shown && use(shown);
      if (e.target.closest('#pp-hide')) return shown && (shown === s.profileId ? inUse() : apply([shown], false));
      if (e.target.closest('#pp-many')) { many = !many; chosen.clear(); return bar(); }
      if (e.target.closest('#pp-apply')) return apply([...chosen], filter === 'hidden');
      if (e.target.closest('#pp-all')) {
        for (const b of list.querySelectorAll('.item:not([hidden])')) if (filter === 'hidden' || b.dataset.id !== s.profileId) chosen.add(b.dataset.id);
        return bar();
      }
      const id = e.target.closest('.item')?.dataset.id;
      if (!id) return;
      if (many || filter === 'hidden') {
        if (chosen.has(id)) chosen.delete(id);
        else if (filter !== 'hidden' && id === s.profileId) inUse();
        else chosen.add(id);
        return show(id);
      }
      if (id === tapped) return use(id);
      tapped = id;
      show(id);
    });
    shown = s.profileId;
    refresh();
    list.querySelector('.item.on')?.scrollIntoView({ block: 'center' });
  }

  function pickGrinder() {
    const s = store.state;
    const current = s.workflow?.context?.grinderId;
    const panel = open(`<h2>그라인더</h2><div class="list">${
      s.grinders.map((g) => `<div class="item-row">${item(g.model, `data-id="${esc(g.id)}"`, g.id === current ? 'on' : '')}<button type="button" class="item" data-edit="${esc(g.id)}" aria-label="${esc(g.model)} 수정">수정</button><button type="button" class="item remove" data-remove="${esc(g.id)}" aria-label="${esc(g.model)} 제거">제거</button></div>`).join('')
    }${item('+ 그라인더 추가', 'data-act="add-grinder"')}</div>`);
    panel.addEventListener('click', (e) => {
      const remove = e.target.closest('[data-remove]')?.dataset.remove;
      if (remove) return grinderRemove(s.grinders.find((g) => g.id === remove));
      const edit = e.target.closest('[data-edit]')?.dataset.edit;
      if (edit) return grinderForm(s.grinders.find((g) => g.id === edit));
      const b = e.target.closest('.item');
      if (!b) return;
      if (b.dataset.act === 'add-grinder') return grinderForm();
      close();
      store.selectGrinder(b.dataset.id);
    });
  }

  function grinderRemove(g) {
    if (!g) return;
    const panel = open(`<h2>${esc(g.model)} 제거</h2>
      <p class="hint">그라인더 목록에서 숨깁니다. 지난 샷 기록은 그대로 남습니다.</p>
      <div class="row"><button type="button" class="btn" data-act="cancel">취소</button><button type="button" class="btn danger" id="grinder-remove">제거</button></div>`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#grinder-remove').addEventListener('click', () => { close(); store.removeGrinder(g.id); });
  }

  function grinderForm(grinder = null) {
    const panel = open(`<h2>${grinder ? '그라인더 수정' : '그라인더 추가'}</h2>
      <label>이름<input id="grinder-model" type="text" autocomplete="off" autocapitalize="off" value="${esc(grinder?.model)}"></label>
      <label>+/− 한 번에 움직이는 크기 (예: 1, 0.5, 0.1)<button type="button" class="item field" id="grinder-step"><b>${esc(grinder?.step ?? 0.5)}</b></button></label>
      <p class="hint">지금 분쇄도를 적는 칸이 아닙니다. 분쇄도는 메인 화면의 분쇄도 숫자를 눌러 입력합니다.</p>
      <p class="hint" id="grinder-note"></p>
      ${actions('grinder-save')}`);
    let step = grinder?.step ?? 0.5;
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#grinder-step').addEventListener('click', () => pad.open({
      title: '+/− 한 번에 움직이는 크기', hint: '예: 1, 0.5, 0.1', value: step,
      onSave: (v) => {
        const n = /^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN;
        if (!(n > 0 && n <= 100)) return '0보다 큰 숫자를 입력해 주세요. 소수점도 됩니다.';
        step = n;
        panel.querySelector('#grinder-step b').textContent = String(n);
        return true;
      },
    }));
    panel.querySelector('#grinder-save').addEventListener('click', () => {
      const model = panel.querySelector('#grinder-model').value.trim();
      if (!model) return panel.querySelector('#grinder-model').focus();
      close();
      if (grinder) store.editGrinder(grinder.id, { model, step });
      else store.addGrinder({ model, step });
    });
  }

  function beanForm(bean = null) {
    const panel = open(`<h2>${bean ? '원두 수정' : '원두 추가'}</h2>
      <div class="grid2"><label>로스터리<input id="bean-roaster" type="text" autocomplete="off" value="${esc(bean?.roaster)}"></label>
      <label>원두명<input id="bean-name" type="text" autocomplete="off" value="${esc(bean?.name)}"></label>
      <label>배전도<select id="bean-roast"><option value="">선택 안 함</option>${
        [...ROAST_LEVELS, ...(bean?.roast && !ROAST_LEVELS.includes(bean.roast) ? [bean.roast] : [])].map((r) => `<option${r === bean?.roast ? ' selected' : ''}>${esc(r)}</option>`).join('')
      }</select></label>
      <label>로스팅 날짜<input id="bean-date" type="date" value="${esc(bean?.roastDate ?? '')}"></label>
      <label>산지<input id="bean-country" type="text" autocomplete="off" placeholder="예: 에티오피아" value="${esc(bean?.country)}"></label>
      <label>가공<input id="bean-processing" type="text" autocomplete="off" placeholder="예: washed, natural" value="${esc(bean?.processing)}"></label></div>
      <p class="hint">DYE2와 같은 목록에 저장됩니다. 여기서 넣으면 DYE2에도 보입니다.</p>
      ${actions('bean-save')}`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#bean-save').addEventListener('click', () => {
      const roaster = panel.querySelector('#bean-roaster').value.trim();
      const name = panel.querySelector('#bean-name').value.trim();
      const roast = panel.querySelector('#bean-roast').value;
      const more = { roastDate: panel.querySelector('#bean-date').value, country: panel.querySelector('#bean-country').value, processing: panel.querySelector('#bean-processing').value };
      if (!roaster) return panel.querySelector('#bean-roaster').focus();
      if (!name) return panel.querySelector('#bean-name').focus();
      close();
      if (bean) store.editBean(bean.id, { roaster, name, roast, ...more });
      else store.addBean({ roaster, name, roast, ...more });
    });
  }

  // The beans used last on top, then every other one by roaster and name. The dots beside one open its own menu (edit, put away).
  function pickBean() {
    const s = store.state;
    const byName = (a, b) => a.roaster.localeCompare(b.roaster) || a.name.localeCompare(b.name);
    const recent = beanRow(s.beans, s.recentBeans, s.beanId);
    const order = [s.beanId, ...s.recentBeans];
    const place = (b) => (order.includes(b.id) ? order.indexOf(b.id) : order.length);
    recent.sort((a, b) => place(a) - place(b) || byName(a, b));
    const rest = s.beans.filter((b) => !recent.includes(b)).sort(byName);
    const row = (b) => `<div class="item-row"><button type="button" class="item two${b.id === s.beanId ? ' on' : ''}" data-id="${esc(b.id)}"><b>${esc(b.name)}</b><span>${
      esc([b.roaster, b.roast, roastAge(b.roastDate)].filter(Boolean).join(' · '))}</span></button><button type="button" class="item more" data-more="${esc(b.id)}" aria-label="${esc(b.name)} 수정 · 보관">${MORE}</button></div>`;
    const panel = open(`<div class="pp-top"><h2>원두 <small class="count">${s.beans.length}개</small></h2><button type="button" class="btn" data-add>+ 원두 추가</button></div>${
      rest.length ? '<input id="list-search" type="search" placeholder="원두 이름이나 로스터리로 찾기" autocomplete="off" autocapitalize="off">' : ''
    }<div class="list">${rest.length ? '<p class="hint part">최근에 쓴 원두</p>' : ''}${recent.map(row).join('')}${rest.length ? '<p class="hint part">나머지</p>' : ''}${rest.map(row).join('')}</div>`);
    panel.querySelector('#list-search')?.addEventListener('input', (e) => {
      const want = e.target.value.trim().toLowerCase();
      for (const part of panel.querySelectorAll('.part')) part.hidden = want !== '';
      for (const row of panel.querySelectorAll('.item-row')) row.hidden = !row.textContent.toLowerCase().includes(want);
    });
    panel.addEventListener('click', (e) => {
      if (e.target.closest('[data-add]')) return beanForm();
      const more = e.target.closest('[data-more]')?.dataset.more;
      if (more) return beanMenu(more);
      const id = e.target.closest('[data-id]')?.dataset.id;
      if (!id) return;
      close();
      store.selectBean(id);
    });
  }

  function beanMenu(id) {
    const bean = store.state.beans.find((b) => b.id === id);
    if (!bean) return;
    const panel = open(`<h2>${esc(bean.name)}</h2><div class="list">${
      item('수정', 'data-act="edit"')}${item('보관 (목록에서 숨기기)', 'data-act="archive"', 'danger')}</div>`);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('.item')?.dataset.act;
      if (act === 'edit') beanForm(bean);
      if (act === 'archive') { close(); store.archiveBean(id); }
    });
  }

  // Which readings the graph shows.
  const LINES = [['pressure', '압력'], ['flow', '유량'], ['temp', '온도'], ['weight', '무게가 느는 속도 (g/s)']];
  function linesMenu() {
    const panel = open(`<h2>그래프에 그릴 선</h2><div class="list">${LINES.map(([id, name]) => `<button type="button" class="item field line" data-line="${id}"><span><i class="k-${id}"></i>${name}</span><span class="switch"><i></i></span></button>`).join('')}</div><div class="row"><button type="button" class="btn primary" data-act="cancel">닫기</button></div>`);
    const mark = () => panel.querySelectorAll('.line').forEach((n) => { n.setAttribute('aria-pressed', String(lines.shown[n.dataset.line])); n.querySelector('.switch').classList.toggle('on', lines.shown[n.dataset.line]); });
    mark();
    panel.addEventListener('click', (e) => {
      const line = e.target.closest('.line');
      if (line) { lines.toggle(line.dataset.line); mark(); }
      if (e.target.closest('[data-act="cancel"]')) close();
    });
  }

  // `intro` explains why the menu opened (for example from the Visualizer chip).
  function settingsMenu(intro = '') {
    const panel = open(`<h2>설정</h2>${intro ? `<p class="hint">${esc(intro)}</p>` : ''}<div class="list">${
      store.state.settingsUi ? item('설정 화면 열기', 'data-act="settings"') : ''}${
      item('Decaid 대시보드로 나가기 (스킨, 플러그인, 기기 관리)', 'data-act="dashboard"')}${
      item('Streamline으로 전환 (그쪽 Settings 사용 · 돌아올 때는 Settings의 스킨 선택에서 DE1 Trace Light)', 'data-act="streamline"')}${
      store.state.charging === null ? '' : item(`태블릿 충전: ${chargingText(store.state.charging)} (눌러서 바꾸기)`, 'data-act="charging"')}${
      item(store.state.scale.connected ? '저울: 연결됨' : '저울 연결 시도', 'data-act="scale"')}${
      item(`Visualizer: ${store.state.visualizerAuto === null ? '확인 안 됨' : store.state.visualizerAuto ? '자동 업로드 켜짐' : '자동 업로드 꺼짐'}`, 'data-act="visualizer"')}${
      item('그래프에 그릴 선', 'data-act="lines"')}${
      item('유량 보정 (지난 추출 그래프로 맞추기 · GFC)', 'data-act="flowcal"')}${
      store.state.water === null ? '' : item(`물탱크 보정: 지금 ${waterPercent(store.state.water, store.state.tankFull)}% (다르면 눌러서 맞추기)`, 'data-act="tank"')}${
      store.state.water === null ? '' : item(refillText(store.state.refill, store.state.water), 'data-act="refill"')}</div>`);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('.item')?.dataset.act;
      if (act === 'settings') onSettings();
      if (act === 'charging') { const el = e.target.closest('.item'); store.nextCharging().then(() => { el.textContent = `태블릿 충전: ${chargingText(store.state.charging)} (눌러서 바꾸기)`; }); return; }
      if (act === 'visualizer') return visualizerForm();
      if (act === 'lines') return linesMenu();
      if (act === 'flowcal') return openFlowCal(open, store, { pad, close, onAuto: onAutoCal });
      if (act === 'tank') {
        return pad.open({
          title: '지금 물탱크가 실제로 몇 %인가요?', hint: '10–100 · 눈으로 본 수위를 넣으면 표시를 거기에 맞춥니다', step: 5, decimal: false,
          value: String(waterPercent(store.state.water, store.state.tankFull)),
          onSave: async (v) => { if (!(await store.calibrateTank(v))) return '10–100 사이로 입력해 주세요.'; settingsMenu(); return true; },
        });
      }
      if (act === 'refill') {
        return pad.open({
          title: '물 부족을 알릴 수위 (mm)', step: 1, decimal: false,
          hint: `${REFILL_MM[0]}–${REFILL_MM[1]} · 지금 수위는 ${Math.round(store.state.water)} mm입니다. 수위가 이 값보다 낮아지면 머신이 물 부족을 알립니다. 너무 낮추면 추출 중에 물이 떨어질 수 있으니 조금씩 내려 보세요.`,
          value: store.state.refill === null ? '' : String(Math.trunc(store.state.refill)),
          onSave: async (v) => {
            const done = await store.setRefill(v);
            if (!done) return done === false ? `${REFILL_MM[0]}–${REFILL_MM[1]} 사이로 입력해 주세요.` : '머신에 저장하지 못했습니다. 머신이 연결되어 있는지 확인해 주세요.';
            settingsMenu();
            return true;
          },
        });
      }
      if (act === 'scale') { close(); store.connectScale(); return; }
      if (act === 'dashboard' || act === 'streamline') { close(); onApp(act); }
    });
  }

  function visualizerForm() {
    const v = store.state.visualizer;
    if (!v) return settingsMenu('Visualizer 설정을 읽지 못했습니다. Decaid 대시보드의 Plugins에서 확인해 주세요.');
    let auto = v.auto;
    const panel = open(`<h2>Visualizer</h2>
      <button type="button" class="item toggle" id="viz-auto" role="switch"></button>
      <label>계정 (이메일)<input id="viz-user" type="email" autocomplete="off" autocapitalize="off" value="${esc(v.username)}"></label>
      <label>비밀번호<input id="viz-pass" type="password" autocomplete="off" placeholder="${v.passwordSet ? '저장되어 있음 (바꿀 때만 입력)' : '입력해 주세요'}"></label>
      <p class="hint" id="viz-note"></p>
      ${actions('viz-save')}`);
    const toggle = panel.querySelector('#viz-auto');
    const paint = () => { toggle.textContent = `추출 후 자동 업로드: ${auto ? '켜짐' : '꺼짐'}`; toggle.setAttribute('aria-checked', String(auto)); toggle.classList.toggle('on', auto); };
    paint();
    toggle.addEventListener('click', () => { auto = !auto; paint(); });
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#viz-save').addEventListener('click', async () => {
      const res = await store.saveVisualizer({ auto, username: panel.querySelector('#viz-user').value, password: panel.querySelector('#viz-pass').value });
      if (!panel.isConnected) { if (!res.ok) store.say(res.error); return; } // something else is open by now
      if (res.ok) return close();
      const note = panel.querySelector('#viz-note');
      if (note) note.textContent = res.error;
    });
  }

  // The small window of flush, hot water or steam: its values, and a start button where the screen may start it.
  function toolPanel(kind) {
    const tool = TOOLS[kind];
    const data = store.state.workflow?.[tool?.key];
    if (!tool || !data) return;
    const ghc = store.state.ghc === true;
    const heater = kind === 'steam' ? isSteamOn(data) : null;
    const panel = open(`<h2>${tool.title} 설정</h2>
      <div class="list">
        ${heater === null ? '' : `<button type="button" class="item toggle${heater ? ' on' : ''}" id="tool-heater" role="switch" aria-checked="${heater}">스팀 히터: ${heater ? '켜짐' : '꺼짐'}</button>`}
        ${tool.fields.map((f) => `<button type="button" class="item field" id="tool-${f.id}"><small>${f.label}</small><b>${
          kind === 'steam' && f.id === 'targetTemperature' && !heater ? '꺼짐' : esc(toolText(f, data[f.id]))}</b></button>`).join('')}
      </div>
      ${ghc ? `<p class="hint" id="tool-ghc">이 머신은 그룹헤드의 버튼으로 시작합니다. 여기서는 값만 정합니다.</p>` : ''}
      <div class="row">${ghc ? '' : '<button type="button" class="btn" id="tool-run">지금 시작</button>'}<button type="button" class="btn primary" data-act="cancel">닫기</button></div>`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#tool-run')?.addEventListener('click', () => { close(); store.runTool(kind); });
    panel.querySelector('#tool-heater')?.addEventListener('click', async () => { await store.toggleSteam(); if (panel.isConnected) toolPanel(kind); });
    for (const f of tool.fields) {
      panel.querySelector(`#tool-${f.id}`).addEventListener('click', () => pad.open({
        title: `${tool.title} ${f.label} (${f.unit.trim()})`, hint: `${f.min}–${f.max}`, step: f.step, decimal: f.digits > 0,
        value: kind === 'steam' && f.id === 'targetTemperature' && !heater ? '150' : Number(data[f.id] ?? 0).toFixed(f.digits),
        onSave: async (v) => {
          const saved = await store.setTool(kind, f.id, v);
          if (!saved) return saved === false ? `${f.min}–${f.max} 사이로 입력해 주세요.` : '저장하지 못했습니다. 잠시 뒤 다시 해 주세요.';
          if (panel.isConnected) toolPanel(kind); // show the saved values
          return true;
        },
      }));
    }
  }

  const grinderStep = (s) => s.grinders.find((g) => g.id === s.workflow.context?.grinderId)?.step ?? 0.5;
  const FIELDS = {
    temp: { title: '온도 (°C)', error: '모든 단계가 0–105°C 안에 들어야 합니다.', hint: '0–105 사이의 숫자', step: () => 0.5, read: (s) => profileTemperature(s.workflow.profile)?.toFixed(1) ?? '' },
    grind: { title: '분쇄도', error: '값을 입력해 주세요.', hint: '그라인더 눈금 그대로', step: grinderStep, read: (s) => s.workflow.context?.grinderSetting ?? '' },
    dose: { title: '원두량 (g)', error: '0–100 사이의 숫자를 입력해 주세요.', hint: '0–100 사이의 숫자', step: () => 0.1, read: (s) => (s.workflow.context?.targetDoseWeight ?? 0).toFixed(1) },
    yield: { title: '추출무게 (g)', error: '숫자를 입력해 주세요.', hint: '숫자. 0이면 저울 자동 정지를 끕니다', step: () => 0.5, read: (s) => (s.workflow.context?.targetYield ?? 0).toFixed(1) },
  };

  // Tapping a number on the main screen opens the keypad for it.
  function valueForm(field) {
    const f = FIELDS[field];
    if (!f || !store.state.workflow) return;
    pad.open({
      title: f.title, hint: f.hint, value: f.read(store.state), step: f.step(store.state),
      onSave: (v) => (store.set(field, v) ? true : f.error),
    });
  }

  return { pickProfile, pickGrinder, beanForm, pickBean, beanMenu, settingsMenu, linesMenu, visualizerForm, valueForm, toolPanel, close };
}
