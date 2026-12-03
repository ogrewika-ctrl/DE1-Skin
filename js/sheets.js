// Pickers, menus and registration dialogs shown over the main screen.
import { ROAST_LEVELS, profileTemperature } from './logic.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createSheets(sheet, store, { onSettings, switchToStreamline, exitToDashboard, background }) {
  const close = () => { sheet.hidden = true; sheet.innerHTML = ''; };

  function open(inner, cls = '') {
    sheet.innerHTML = `<div class="panel ${cls}" role="dialog" aria-modal="true">${inner}</div>`;
    sheet.hidden = false;
    return sheet.querySelector('.panel');
  }
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });

  const item = (label, attrs, cls = '') => `<button type="button" class="item ${cls}" ${attrs}>${esc(label)}</button>`;
  const actions = (saveId) => `<div class="row"><button type="button" class="btn" data-act="cancel">취소</button><button type="button" class="btn primary" id="${saveId}">저장</button></div>`;

  function pickProfile() {
    const s = store.state;
    const sorted = [...s.profiles].sort((a, b) => a.title.localeCompare(b.title));
    const panel = open(`<h2>프로파일</h2>${
      sorted.length > 8 ? '<input id="list-search" type="search" placeholder="이름으로 찾기" autocomplete="off" autocapitalize="off">' : ''
    }<button type="button" class="btn" data-act="edit-profile">지금 프로파일 편집 (새 이름으로 저장)</button><div class="list">${
      sorted.map((p) => item(p.title, `data-id="${esc(p.id)}"`, p.id === s.profileId ? 'on' : '')).join('')
    }</div>`);
    panel.querySelector('#list-search')?.addEventListener('input', (e) => {
      const want = e.target.value.trim().toLowerCase();
      for (const b of panel.querySelectorAll('.item')) b.hidden = !b.textContent.toLowerCase().includes(want);
    });
    panel.querySelector('.item.on')?.scrollIntoView({ block: 'center' });
    panel.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="edit-profile"]')) return profileEditor();
      const id = e.target.closest('.item')?.dataset.id;
      if (!id) return;
      close();
      store.selectProfile(id);
    });
  }

  // Step targets, times and temperatures of the profile in use. Saved as a new profile.
  function profileEditor() {
    const profile = store.state.workflow?.profile;
    if (!profile) return;
    const taken = new Set(store.state.profiles.map((p) => p.title));
    let title = `${profile.title} (수정)`;
    for (let n = 2; taken.has(title); n++) title = `${profile.title} (수정 ${n})`;
    const cell = (cls, value, label) => `<input class="${cls}" type="text" inputmode="decimal" autocomplete="off" aria-label="${label}" value="${esc(value ?? '')}">`;
    const panel = open(`<h2>프로파일 편집</h2>
      <label>새 이름<input id="pe-title" type="text" autocomplete="off" value="${esc(title)}"></label>
      <p class="hint">원본은 그대로 두고 새 프로파일로 저장합니다. 단계 추가·삭제와 종료 조건은 Streamline에서 합니다.</p>
      <div class="pe-head"><span>단계</span><span>목표</span><span>시간 (초)</span><span>온도 (°C)</span></div>
      <div class="list">${(profile.steps ?? []).map((s, i) => {
        const flow = s.pump === 'flow';
        return `<div class="pe-row"><span class="pe-name"><b>${i + 1}. ${esc(s.name || `단계 ${i + 1}`)}</b><small>${flow ? '유량 mL/s' : '압력 bar'}</small></span>${
          cell('pe-value', flow ? s.flow : s.pressure, flow ? '유량' : '압력')}${cell('pe-seconds', s.seconds, '시간')}${cell('pe-temp', s.temperature, '온도')}</div>`;
      }).join('')}</div>
      <p class="hint" id="pe-note"></p>
      ${actions('pe-save')}`, 'wide');
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    const save = panel.querySelector('#pe-save');
    save.addEventListener('click', async () => {
      const steps = [...panel.querySelectorAll('.pe-row')].map((row) => ({
        value: row.querySelector('.pe-value').value, seconds: row.querySelector('.pe-seconds').value, temperature: row.querySelector('.pe-temp').value,
      }));
      save.disabled = true;
      const res = await store.saveProfileCopy({ title: panel.querySelector('#pe-title').value, steps });
      if (res.ok) return close();
      save.disabled = false;
      const note = panel.querySelector('#pe-note');
      if (note) note.textContent = res.error;
    });
  }

  function pickGrinder() {
    const s = store.state;
    const current = s.workflow?.context?.grinderId;
    const panel = open(`<h2>그라인더</h2><div class="list">${
      s.grinders.map((g) => item(g.model, `data-id="${esc(g.id)}"`, g.id === current ? 'on' : '')).join('')
    }${item('+ 그라인더 추가', 'data-act="add-grinder"')}</div>`);
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('.item');
      if (!b) return;
      if (b.dataset.act === 'add-grinder') return grinderForm();
      close();
      store.selectGrinder(b.dataset.id);
    });
  }

  function grinderForm() {
    const panel = open(`<h2>그라인더 추가</h2>
      <label>이름<input id="grinder-model" type="text" autocomplete="off" autocapitalize="off"></label>
      <label>+/−를 한 번 누를 때 바뀌는 분쇄도 (예: 1, 0.5, 0.1, 0.25)<input id="grinder-step" type="text" inputmode="decimal" autocomplete="off" value="0.5"></label>
      <p class="hint" id="grinder-note"></p>
      ${actions('grinder-save')}`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#grinder-save').addEventListener('click', () => {
      const model = panel.querySelector('#grinder-model').value.trim();
      // A plain text field: number fields reject a comma or a dot depending on the device's language.
      const typed = panel.querySelector('#grinder-step').value.trim().replace(',', '.');
      const step = /^\d+(\.\d+)?$/.test(typed) ? Number(typed) : NaN;
      if (!model) return panel.querySelector('#grinder-model').focus();
      if (!(step > 0 && step <= 100)) {
        panel.querySelector('#grinder-note').textContent = '0보다 큰 숫자를 입력해 주세요. 소수점도 됩니다.';
        return panel.querySelector('#grinder-step').focus();
      }
      close();
      store.addGrinder({ model, step });
    });
  }

  function beanForm(bean = null) {
    const panel = open(`<h2>${bean ? '원두 수정' : '원두 추가'}</h2>
      <label>로스터리<input id="bean-roaster" type="text" autocomplete="off" value="${esc(bean?.roaster)}"></label>
      <label>원두명<input id="bean-name" type="text" autocomplete="off" value="${esc(bean?.name)}"></label>
      <label>배전도<select id="bean-roast"><option value="">선택 안 함</option>${
        ROAST_LEVELS.map((r) => `<option${r === bean?.roast ? ' selected' : ''}>${r}</option>`).join('')
      }</select></label>
      ${actions('bean-save')}`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#bean-save').addEventListener('click', () => {
      const roaster = panel.querySelector('#bean-roaster').value.trim();
      const name = panel.querySelector('#bean-name').value.trim();
      const roast = panel.querySelector('#bean-roast').value;
      if (!roaster) return panel.querySelector('#bean-roaster').focus();
      if (!name) return panel.querySelector('#bean-name').focus();
      close();
      if (bean) store.editBean(bean.id, { roaster, name, roast });
      else store.addBean({ roaster, name, roast });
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
      item('Streamline 스킨으로 전환 (프로파일 편집, 샷 기록)', 'data-act="streamline"')}${
      store.state.simulated === null ? '' : item(store.state.simulated ? '가상 머신·저울 끄기' : '가상 머신·저울 켜기 (머신 없이 시험)', 'data-act="simulate"')}${
      item(`배경: ${background.name()} (눌러서 바꾸기)`, 'data-act="background"')}</div><p class="hint" id="menu-note"></p>`);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('.item')?.dataset.act;
      if (act === 'settings') onSettings();
      if (act === 'background') { background.next(); e.target.closest('.item').textContent = `배경: ${background.name()} (눌러서 바꾸기)`; return; }
      if (act === 'simulate') { close(); store.toggleSimulation(); return; }
      if ((act === 'dashboard' && exitToDashboard() === false) || (act === 'streamline' && switchToStreamline() === false)) {
        panel.querySelector('#menu-note').textContent = OUTSIDE;
      }
    });
  }

  const visualizerMenu = () => settingsMenu('Visualizer 계정과 자동 업로드는 Decaid 대시보드의 Plugins에서 설정합니다.');

  const FIELDS = {
    temp: { title: '온도 (°C)', hint: '60–105 사이의 숫자', read: (s) => profileTemperature(s.workflow.profile)?.toFixed(1) ?? '' },
    grind: { title: '분쇄도', hint: '그라인더 눈금 그대로', read: (s) => s.workflow.context?.grinderSetting ?? '' },
    dose: { title: '원두량 (g)', hint: '0–100 사이의 숫자', read: (s) => (s.workflow.context?.targetDoseWeight ?? 0).toFixed(1) },
    yield: { title: '추출무게 (g)', hint: '숫자. 0이면 저울 자동 정지를 끕니다', read: (s) => (s.workflow.context?.targetYield ?? 0).toFixed(1) },
  };

  function valueForm(field) {
    const f = FIELDS[field];
    if (!f || !store.state.workflow) return;
    const panel = open(`<h2>${f.title}</h2>
      <label>${f.hint}<input id="value-input" type="text" inputmode="decimal" autocomplete="off" value="${esc(f.read(store.state))}"></label>
      <p class="hint" id="value-note"></p>
      ${actions('value-save')}`);
    const input = panel.querySelector('#value-input');
    input.focus();
    input.select();
    const save = () => {
      if (store.set(field, input.value)) return close();
      panel.querySelector('#value-note').textContent = field === 'grind' ? '값을 입력해 주세요.' : `${f.hint}를 입력해 주세요.`;
      input.focus();
    };
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#value-save').addEventListener('click', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  }

  return { pickProfile, pickGrinder, beanForm, beanMenu, settingsMenu, visualizerMenu, valueForm, close };
}
