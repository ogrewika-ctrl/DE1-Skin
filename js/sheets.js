// Pickers, menus and registration dialogs shown over the main screen.
import { ROAST_LEVELS } from './logic.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createSheets(sheet, store, { onSettings, switchToStreamline }) {
  const close = () => { sheet.hidden = true; sheet.innerHTML = ''; };

  function open(inner) {
    sheet.innerHTML = `<div class="panel" role="dialog" aria-modal="true">${inner}</div>`;
    sheet.hidden = false;
    return sheet.querySelector('.panel');
  }
  sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });

  const item = (label, attrs, cls = '') => `<button type="button" class="item ${cls}" ${attrs}>${esc(label)}</button>`;
  const actions = (saveId) => `<div class="row"><button type="button" class="btn" data-act="cancel">취소</button><button type="button" class="btn primary" id="${saveId}">저장</button></div>`;

  function pickProfile() {
    const s = store.state;
    const panel = open(`<h2>프로파일</h2><div class="list">${
      s.profiles.map((p) => item(p.title, `data-id="${esc(p.id)}"`, p.id === s.profileId ? 'on' : '')).join('')
    }</div>`);
    panel.addEventListener('click', (e) => {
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
      <label>분쇄도를 한 번 누를 때 바뀌는 폭<input id="grinder-step" type="number" inputmode="decimal" min="0.01" step="any" value="0.5"></label>
      ${actions('grinder-save')}`);
    panel.querySelector('[data-act="cancel"]').addEventListener('click', close);
    panel.querySelector('#grinder-save').addEventListener('click', () => {
      const model = panel.querySelector('#grinder-model').value.trim();
      const step = Number(panel.querySelector('#grinder-step').value);
      if (!model) return panel.querySelector('#grinder-model').focus();
      if (!(step > 0)) return panel.querySelector('#grinder-step').focus();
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

  function settingsMenu() {
    const panel = open(`<h2>더 보기</h2><div class="list">${
      item('설정 열기', 'data-act="settings"')}${item('Streamline 스킨으로 전환 (프로파일 편집, 샷 기록)', 'data-act="streamline"')}</div><small id="menu-note"></small>`);
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('.item')?.dataset.act;
      if (act === 'settings') onSettings();
      if (act === 'streamline' && switchToStreamline() === false) {
        panel.querySelector('#menu-note').textContent = '스킨 전환은 Decaid 앱 안에서만 됩니다. 브라우저에서는 Decaid 설정에서 스킨을 바꿔 주세요.';
      }
    });
  }

  return { pickProfile, pickGrinder, beanForm, beanMenu, settingsMenu, close };
}
