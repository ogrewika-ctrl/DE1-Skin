// Pickers, menus and registration dialogs shown over the main screen.
import { ROAST_LEVELS, profileTemperature, TOOLS, toolText, isSteamOn, chargingText, waterPercent } from './logic.js';
import { drawPreview } from './chart.js';
import { preview } from './profile-edit.js';
import { readSimple } from './simple-profile.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const icon = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const PENCIL = icon('<path d="M4 20l1-5L16 4l4 4L9 19z"/><path d="M13.5 6.500l4 4"/>');
const COPY = icon('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4V6a2 2 0 0 1 2-2h9v1"/>');

export function createSheets(sheet, store, { onSettings, switchToStreamline, exitToDashboard, background, glass, motion, fx, onEditProfile, pad }) {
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
  function pickProfile() {
    const s = store.state;
    const sorted = [...s.profiles].sort((a, b) => a.title.localeCompare(b.title));
    const panel = open(`<h2>프로파일</h2><div class="pp-body"><div class="pp-side">${
      sorted.length > 8 ? '<input id="list-search" type="search" placeholder="이름으로 찾기" autocomplete="off" autocapitalize="off">' : ''
    }<div class="list">${
      sorted.map((p) => item(p.title, `data-id="${esc(p.id)}"`, p.id === s.profileId ? 'on' : '')).join('')
    }</div></div><section id="pp" class="pp"><h3 id="pp-title"></h3><div class="pp-graph"><canvas id="pp-graph"></canvas></div><p id="pp-key" class="pp-key"><i class="k-pressure"></i>압력 <i class="k-flow"></i>유량 <i class="k-temp"></i>온도 ÷10</p><p id="pp-facts" class="pp-facts"></p><p id="pp-notes" class="pp-notes"></p><div class="row pp-do"><button type="button" class="btn" id="pp-edit">${PENCIL}원본 수정</button><button type="button" class="btn" id="pp-copy">${COPY}복사해서 수정</button><button type="button" class="btn primary" id="pp-use">✓ 이 프로파일 쓰기</button></div></section></div>`, 'profiles');
    let shown = null;
    const show = (id) => {
      const entry = s.profiles.find((p) => p.id === id);
      if (!entry) return;
      shown = id;
      for (const b of panel.querySelectorAll('.list .item')) b.classList.toggle('looking', b.dataset.id === id);
      const profile = entry.profile ?? {};
      const kind = readSimple(profile)?.kind;
      const temperature = profileTemperature(profile);
      const weight = Number(profile.target_weight);
      const view = preview(profile);
      panel.querySelector('#pp-title').textContent = entry.title;
      panel.querySelector('#pp-facts').textContent = [
        `단계 ${profile.steps?.length ?? 0}개`,
        view.total > 0 ? `약 ${Math.round(view.total)}초` : null,
        temperature != null ? `${temperature.toFixed(1)}°C` : null,
        weight > 0 ? `${weight.toFixed(1)} g에서 정지` : null,
        kind === 'pressure' ? '압력 프로파일' : kind === 'flow' ? '유량 프로파일' : '고급 프로파일',
      ].filter(Boolean).join(' · ');
      const notes = String(profile.notes ?? '').trim();
      const notesEl = panel.querySelector('#pp-notes');
      notesEl.textContent = notes || '설명이 없어요.';
      notesEl.classList.toggle('empty', !notes);
      notesEl.scrollTop = 0;
      panel.querySelector('#pp-edit').hidden = entry.isDefault; // Decaid does not let a built-in profile be changed
      drawPreview(panel.querySelector('#pp-graph'), view);
    };
    const use = (id) => { close(); store.selectProfile(id); };
    panel.querySelector('#list-search')?.addEventListener('input', (e) => {
      const want = e.target.value.trim().toLowerCase();
      for (const b of panel.querySelectorAll('.item')) b.hidden = !b.textContent.toLowerCase().includes(want);
    });
    panel.querySelector('.item.on')?.scrollIntoView({ block: 'center' });
    show(s.profileId ?? sorted[0]?.id);
    if (!shown) for (const b of panel.querySelectorAll('.pp-do .btn')) b.disabled = true;
    panel.addEventListener('click', (e) => {
      const edit = e.target.closest('#pp-edit, #pp-copy');
      if (edit) { close(); return shown && onEditProfile(shown, edit.id === 'pp-copy'); }
      if (e.target.closest('#pp-use')) return shown && use(shown);
      const id = e.target.closest('.item')?.dataset.id;
      if (!id) return;
      if (id === shown) return use(id);
      show(id);
    });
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
        ROAST_LEVELS.map((r) => `<option${r === bean?.roast ? ' selected' : ''}>${r}</option>`).join('')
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

  const OUTSIDE = '이 기능은 Decaid 앱 안에서만 됩니다.';

  // `intro` explains why the menu opened (for example from the Visualizer chip).
  function settingsMenu(intro = '') {
    const panel = open(`<h2>설정</h2>${intro ? `<p class="hint">${esc(intro)}</p>` : ''}<div class="list">${
      store.state.settingsUi ? item('설정 화면 열기', 'data-act="settings"') : ''}${
      item('Decaid 대시보드로 나가기 (스킨, 플러그인, 기기 관리)', 'data-act="dashboard"')}${
      item('Streamline으로 전환 (그쪽 Settings 사용 · 돌아올 때는 Settings의 스킨 선택에서 DE1 Glass)', 'data-act="streamline"')}${
      store.state.charging === null ? '' : item(`태블릿 충전: ${chargingText(store.state.charging)} (눌러서 바꾸기)`, 'data-act="charging"')}${
      item(store.state.scale.connected ? '저울: 연결됨' : '저울 연결 시도', 'data-act="scale"')}${
      item(`Visualizer: ${store.state.visualizerAuto === null ? '확인 안 됨' : store.state.visualizerAuto ? '자동 업로드 켜짐' : '자동 업로드 꺼짐'}`, 'data-act="visualizer"')}${
      store.state.water === null ? '' : item(`물탱크 보정: 지금 ${waterPercent(store.state.water, store.state.tankFull)}% (다르면 눌러서 맞추기)`, 'data-act="tank"')}${
      item(`배경: ${background.name()} (눌러서 바꾸기)`, 'data-act="background"')}${
      item(`배경 움직임: ${motion.name()} (눌러서 바꾸기)`, 'data-act="motion"')}${
      item(`추출 연출: ${fx.name()} (배경 반응 · 그래프 채움 · 끝 반짝임)`, 'data-act="fx"')}${
      item(`유리 느낌: ${glass.name()} (눌러서 바꾸기)`, 'data-act="glass"')}</div><p class="hint" id="menu-note"></p>`);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('.item')?.dataset.act;
      if (act === 'settings') onSettings();
      if (act === 'glass') { glass.next(); e.target.closest('.item').textContent = `유리 느낌: ${glass.name()} (눌러서 바꾸기)`; return; }
      if (act === 'fx') { fx.next(); e.target.closest('.item').textContent = `추출 연출: ${fx.name()} (배경 반응 · 그래프 채움 · 끝 반짝임)`; return; }
      if (act === 'motion') { motion.next(); e.target.closest('.item').textContent = `배경 움직임: ${motion.name()} (눌러서 바꾸기)`; return; }
      if (act === 'background') { background.next(); e.target.closest('.item').textContent = `배경: ${background.name()} (눌러서 바꾸기)`; return; }
      if (act === 'charging') { const el = e.target.closest('.item'); store.nextCharging().then(() => { el.textContent = `태블릿 충전: ${chargingText(store.state.charging)} (눌러서 바꾸기)`; }); return; }
      if (act === 'visualizer') return visualizerForm();
      if (act === 'tank') {
        return pad.open({
          title: '지금 물탱크가 실제로 몇 %인가요?', hint: '10–100 · 눈으로 본 수위를 넣으면 표시를 거기에 맞춥니다', step: 5, decimal: false,
          value: String(waterPercent(store.state.water, store.state.tankFull)),
          onSave: async (v) => { if (!(await store.calibrateTank(v))) return '10–100 사이로 입력해 주세요.'; settingsMenu(); return true; },
        });
      }
      if (act === 'scale') { close(); store.connectScale(); return; }
      if ((act === 'dashboard' && exitToDashboard() === false) || (act === 'streamline' && switchToStreamline() === false)) {
        panel.querySelector('#menu-note').textContent = OUTSIDE;
      }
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
    panel.querySelector('#tool-heater')?.addEventListener('click', async () => { await store.toggleSteam(); toolPanel(kind); });
    for (const f of tool.fields) {
      panel.querySelector(`#tool-${f.id}`).addEventListener('click', () => pad.open({
        title: `${tool.title} ${f.label} (${f.unit.trim()})`, hint: `${f.min}–${f.max}`, step: f.step, decimal: f.digits > 0,
        value: kind === 'steam' && f.id === 'targetTemperature' && !heater ? '150' : Number(data[f.id] ?? 0).toFixed(f.digits),
        onSave: async (v) => {
          if (!(await store.setTool(kind, f.id, v))) return `${f.min}–${f.max} 사이로 입력해 주세요.`;
          toolPanel(kind); // show the saved values
          return true;
        },
      }));
    }
  }

  const grinderStep = (s) => s.grinders.find((g) => g.id === s.workflow.context?.grinderId)?.step ?? 0.5;
  const FIELDS = {
    temp: { title: '온도 (°C)', error: '0–105 사이의 숫자를 입력해 주세요.', hint: '0–105 사이의 숫자', step: () => 0.5, read: (s) => profileTemperature(s.workflow.profile)?.toFixed(1) ?? '' },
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

  return { pickProfile, pickGrinder, beanForm, beanMenu, settingsMenu, visualizerForm, valueForm, toolPanel, close };
}
