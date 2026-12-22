// The classic Insight PRESSURE / FLOW editor: a preview graph with the temperature beside it,
// and four panels of sliders below (preinfuse, hold, decline, stop at weight).
// The goal of the profile's kind stands upright; times and limits lie flat, as in Insight.
import * as S from './simple-profile.js';
import { preview } from './profile-edit.js';
import { drawPreview } from './chart.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Panels for each kind: [title, flat sliders, upright slider]; a slider is [key, label].
const PANELS = {
  pressure: [
    ['1: 예열', [['pre.seconds', '시간'], ['pre.flow', '유량']], ['pre.pressure', '넘어가는 압력']],
    ['2: 올리고 유지', [['hold.seconds', '시간'], ['hold.limit', '유량 제한']], ['hold.goal', '압력']],
    ['3: 내리기', [['decline.seconds', '시간']], ['decline.goal', '끝 압력']],
    ['4: 무게에서 정지', [['weight', '무게']], null],
  ],
  flow: [
    ['1: 예열', [['pre.seconds', '시간'], ['pre.pressure', '넘어가는 압력']], ['pre.flow', '유량']],
    ['2: 유지', [['hold.seconds', '시간'], ['hold.limit', '압력 제한']], ['hold.goal', '유량']],
    ['3: 내리기', [['decline.seconds', '시간']], ['decline.goal', '끝 유량']],
    ['4: 무게에서 정지', [['weight', '무게']], null],
  ],
};
const COLOUR = { ' bar': 'var(--c-pressure)', ' mL/s': 'var(--c-flow)', ' g': 'var(--c-weight)' };
// A slider whose step takes no time is shown faded, as Insight did.
const TIMED_BY = { 'pre.flow': 'pre.seconds', 'pre.pressure': 'pre.seconds', 'hold.goal': 'hold.seconds', 'hold.limit': 'hold.seconds', 'decline.goal': 'decline.seconds' };

export function createSimpleEditor(root, store, pad, { onAdvanced }) {
  let base = null;   // the profile as it came, for everything the simple values do not cover
  let simple = null; // the values being edited
  let target = {};   // { sourceId, copy }: which profile was opened and whether to leave it alone
  const labels = {};
  const $ = (sel) => root.querySelector(sel);

  const slider = (key, label, upright) => {
    labels[key] = label;
    const colour = COLOUR[S.spec(simple, key).unit] ?? 'var(--fg)';
    return `<div class="sl-item ${upright ? 'up' : 'flat'}" data-for="${key}" style="--c: ${colour}">
      <div class="sl ${upright ? 'v' : 'h'}" data-key="${key}"><i class="sl-fill"></i><b class="sl-thumb"></b></div>
      <div class="sl-text"><small>${esc(label)}</small><button type="button" class="sl-value" data-key="${key}"></button></div>
    </div>`;
  };

  // Built once per kind, so a slider keeps its finger while it moves; update() only changes numbers.
  function build() {
    $('#sp-panels').innerHTML = PANELS[simple.kind].map(([title, flat, upright], i) => `
      <section class="sp-panel glass" data-panel="${i + 1}"><h3>${esc(title)}</h3>
        <div class="sp-sliders">
          <div class="sp-flat">${flat.map(([k, l]) => slider(k, l, false)).join('')}</div>
          ${upright ? slider(upright[0], upright[1], true) : ''}
        </div>
      </section>`).join('');
    for (const b of root.querySelectorAll('[data-kind]')) b.classList.toggle('on', b.dataset.kind === simple.kind);
    update();
  }

  function update() {
    for (const el of root.querySelectorAll('.sl')) el.style.setProperty('--f', S.fraction(simple, el.dataset.key).toFixed(4));
    for (const el of root.querySelectorAll('.sl-value')) el.textContent = S.text(simple, el.dataset.key);
    for (const el of root.querySelectorAll('.sl-item')) {
      const by = TIMED_BY[el.dataset.for];
      el.classList.toggle('idle', Boolean(by) && !(S.get(simple, by) > 0));
    }
    drawPreview($('#sp-preview'), preview({ steps: S.buildSteps(simple).steps }));
  }

  // ---- dragging: the value follows the finger along the track ----
  let held = null;
  let finger = null; // one finger at a time: a second touch elsewhere does not take the slider over
  function follow(e) {
    const el = held;
    const r = el.getBoundingClientRect();
    const upright = el.classList.contains('v');
    const size = el.querySelector('.sl-thumb').offsetWidth; // unscaled; the thumb's centre follows the finger
    const f = upright ? (r.bottom - size / 2 - e.clientY) / (r.height - size) : (e.clientX - r.left - size / 2) / (r.width - size);
    S.set(simple, el.dataset.key, S.fromFraction(simple, el.dataset.key, f));
    update();
  }
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest?.('.sl');
    if (!el || e.button > 0 || held) return;
    e.preventDefault();
    held = el;
    finger = e.pointerId;
    el.setPointerCapture?.(e.pointerId);
    el.classList.add('held');
    follow(e);
  });
  root.addEventListener('pointermove', (e) => { if (held && e.pointerId === finger) follow(e); });
  const release = () => { held?.classList.remove('held'); held = finger = null; };
  const lift = (e) => { if (e.pointerId === finger) release(); };
  root.addEventListener('pointerup', lift);
  root.addEventListener('pointercancel', lift);

  root.addEventListener('click', (e) => {
    const t = e.target;
    const value = t.closest('.sl-value');
    if (value) {
      const key = value.dataset.key;
      return pad.open({
        title: labels[key] ?? '온도', value: String(S.get(simple, key)),
        onSave: (v) => {
          const n = Number(String(v ?? '').trim().replace(',', '.'));
          if (!simple || String(v ?? '').trim() === '' || !Number.isFinite(n)) return '숫자를 입력해 주세요.';
          S.set(simple, key, n);
          update();
          return true;
        },
      });
    }
    const kind = t.closest('[data-kind]');
    if (kind) { S.switchKind(simple, kind.dataset.kind); return build(); }
    if (t.closest('#sp-temp-up') || t.closest('#sp-temp-down')) {
      S.set(simple, 'temperature', simple.temperature + (t.closest('#sp-temp-up') ? 1 : -1) * S.spec(simple, 'temperature').step);
      return update();
    }
    if (t.closest('#sp-advanced')) {
      const handed = { profile: { ...S.applySimple(base, simple), title: $('#sp-title').value }, title: $('#sp-title').value, target };
      close();
      return onAdvanced(handed);
    }
    if (t.closest('#sp-cancel')) return close();
    if (t.closest('#sp-ok')) return save();
  });
  root.addEventListener('contextmenu', (e) => e.preventDefault());
  globalThis.addEventListener?.('resize', () => { if (simple) update(); });

  async function save() {
    const ok = $('#sp-ok');
    ok.disabled = true;
    const res = await store.saveProfile({ ...S.applySimple(base, simple), title: $('#sp-title').value }, target);
    ok.disabled = false;
    if (res.ok) return close();
    $('#sp-error').textContent = res.error;
  }

  function close() {
    release();
    base = simple = null;
    pad.close();
    root.hidden = true;
  }

  // Returns false when the profile is not a classic pressure or flow profile.
  function open(from) {
    const { profile } = from;
    const read = S.readSimple(profile);
    if (!read) return false;
    base = JSON.parse(JSON.stringify(profile));
    simple = read;
    target = from.target;
    $('h2').textContent = target.copy ? '복사해서 수정' : '원본 수정';
    $('#sp-title').value = from.title;
    $('#sp-error').textContent = '';
    root.hidden = false;
    build();
    return true;
  }

  return { open, close };
}
