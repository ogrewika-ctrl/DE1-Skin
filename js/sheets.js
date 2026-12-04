// Pickers, menus and registration dialogs shown over the main screen.
import { ROAST_LEVELS, profileTemperature } from './logic.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createSheets(sheet, store, { onSettings, switchToStreamline, exitToDashboard, background, onEditProfile }) {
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
    }<button type="button" class="btn" data-act="edit-profile">지금 프로파일 편집</button><div class="list">${
      sorted.map((p) => item(p.title, `data-id="${esc(p.id)}"`, p.id === s.profileId ? 'on' : '')).join('')
    }</div>`);
    panel.querySelector('#list-search')?.addEventListener('input', (e) => {
      const want = e.target.value.trim().toLowerCase();
      for (const b of panel.querySelectorAll('.item')) b.hidden = !b.textContent.toLowerCase().includes(want);
    });
    panel.querySelector('.item.on')?.scrollIntoView({ block: 'center' });
    panel.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="edit-profile"]')) { close(); return onEditProfile(); }
      const id = e.target.closest('.item')?.dataset.id;
      if (!id) return;
      close();
      store.selectProfile(id);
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
      <label>+/− 한 번에 움직이는 크기 (예: 1, 0.5, 0.1)<input id="grinder-step" type="text" inputmode="decimal" autocomplete="off" value="${esc(grinder?.step ?? 0.5)}"></label>
      <p class="hint">지금 분쇄도를 적는 칸이 아닙니다. 분쇄도는 메인 화면의 분쇄도 숫자를 눌러 입력합니다.</p>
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
      if (grinder) store.editGrinder(grinder.id, { model, step });
      else store.addGrinder({ model, step });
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
      store.state.workflow?.rinseData ? item('플러시 시간 · 유량', 'data-act="flush"') : ''}${
      item(`배경: ${background.name()} (눌러서 바꾸기)`, 'data-act="background"')}</div><p class="hint" id="menu-note"></p>`);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('.item')?.dataset.act;
      if (act === 'settings') onSettings();
      if (act === 'flush') return flushForm();
      if (act === 'background') { background.next(); e.target.closest('.item').textContent = `배경: ${background.name()} (눌러서 바꾸기)`; return; }
      if (act === 'simulate') { close(); store.toggleSimulation(); return; }
      if ((act === 'dashboard' && exitToDashboard() === false) || (act === 'streamline' && switchToStreamline() === false)) {
        panel.querySelector('#menu-note').textContent = OUTSIDE;
      }
    });
  }

  const visualizerMenu = () => settingsMenu('Visualizer 계정과 자동 업로드는 Decaid 대시보드의 Plugins에서 설정합니다.');

  function powerMenu() {
    if (store.state.machine.state !== 'idle' || !store.state.connected) return;
    const panel = open(`<h2>머신</h2><div class="list">${item('머신 끄기 (절전)', 'data-act="sleep"')}</div><p class="hint">절전 중에는 같은 자리를 누르면 다시 켜집니다.</p>`);
    panel.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="sleep"]')) { close(); store.toggleSleep(); }
    });
  }

  function flushForm() {
    const rinse = store.state.workflow?.rinseData;
    if (!rinse) return;
    const panel = open(`<h2>플러시 설정</h2>
      <label>시간 (초, 1–60)<input id="flush-seconds" type="text" inputmode="numeric" autocomplete="off" value="${esc(rinse.duration)}"></label>
      <label>유량 (mL/s, 1–8)<input id="flush-flow" type="text" inputmode="decimal" autocomplete="off" value="${esc(rinse.flow)}"></label>
      ${store.state.ghc ? '<p class="hint" id="flush-ghc">이 머신은 그룹헤드의 플러시 버튼으로 시작합니다. 여기서는 시간과 유량만 정합니다.</p>' : ''}
      <p class="hint" id="flush-note"></p>
      ${actions('flush-save')}`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#flush-save').addEventListener('click', async () => {
      const ok = await store.setFlush({ duration: panel.querySelector('#flush-seconds').value, flow: panel.querySelector('#flush-flow').value });
      if (ok) return close();
      const note = panel.querySelector('#flush-note');
      if (note) note.textContent = '시간은 1–60 사이의 정수, 유량은 1–8 사이의 숫자로 입력해 주세요.';
    });
  }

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

  return { pickProfile, pickGrinder, beanForm, beanMenu, settingsMenu, visualizerMenu, valueForm, flushForm, powerMenu, close };
}
