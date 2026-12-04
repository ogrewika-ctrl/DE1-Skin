// The skin's own number keypad. It replaces the system keyboard, which covers half of a tablet screen.
const MAX_LENGTH = 8;
const decimals = (v) => (String(v).split('.')[1] ?? '').length;

// Pure: the next { text, fresh } after one key. `fresh` means the text is a value that was shown, not typed yet.
export function press(state, key, { step, decimal = true } = {}) {
  const { text, fresh } = state;
  if (key === '+' || key === '-') {
    if (!(step > 0)) return state;
    const n = Number(text) || 0;
    const next = Math.max(0, n + (key === '+' ? step : -step));
    return { text: next.toFixed(Math.max(decimals(step), decimals(text))), fresh: true };
  }
  if (key === 'back') return { text: text.slice(0, -1), fresh: false };
  if (key === '.') {
    if (!decimal) return { text, fresh };
    if (fresh || text === '') return { text: '0.', fresh: false };
    return text.includes('.') || text.length >= MAX_LENGTH ? state : { text: `${text}.`, fresh: false };
  }
  if (!/^\d$/.test(key)) return state;
  if (fresh || text === '0') return { text: key, fresh: false };
  return text.length >= MAX_LENGTH ? state : { text: text + key, fresh: false };
}

const KEYS = ['7', '8', '9', '4', '5', '6', '1', '2', '3', '.', '0', 'back'];

// open({ title, hint, value, step, decimal, onSave }): onSave(text) returns true to close, or a message to show.
export function createNumpad(root) {
  root.innerHTML = `<div class="panel pad-box" role="dialog" aria-modal="true">
    <div class="pad-left">
      <h2 id="pad-title"></h2>
      <div class="pad-row"><button type="button" class="pad-step" data-key="-" aria-label="내리기">−</button><b id="pad-value"></b><button type="button" class="pad-step" data-key="+" aria-label="올리기">+</button></div>
      <p class="hint" id="pad-hint"></p>
      <p class="pad-note" id="pad-note" role="alert"></p>
      <div class="row"><button type="button" class="btn" id="pad-cancel">취소</button><button type="button" class="btn primary" id="pad-save">저장</button></div>
    </div>
    <div class="pad-keys">${KEYS.map((k) => `<button type="button" data-key="${k}"${k === 'back' ? ' aria-label="지우기"' : ''}>${k === 'back' ? '⌫' : k}</button>`).join('')}</div>
  </div>`;
  const $ = (id) => root.querySelector(`#${id}`);
  let state = { text: '', fresh: true };
  let opts = null;

  const show = () => { $('pad-value').textContent = state.text === '' ? ' ' : state.text; };
  const close = () => { root.hidden = true; opts = null; };

  function open(next) {
    opts = next;
    state = { text: String(next.value ?? ''), fresh: true };
    $('pad-title').textContent = next.title ?? '';
    $('pad-hint').textContent = next.hint ?? '';
    $('pad-note').textContent = '';
    for (const b of root.querySelectorAll('.pad-step')) b.style.visibility = next.step > 0 ? 'visible' : 'hidden';
    root.querySelector('[data-key="."]').disabled = next.decimal === false;
    document.activeElement?.blur?.(); // a text field left focused would keep the system keyboard up
    root.hidden = false;
    show();
  }

  async function save() {
    if (!opts) return;
    const current = opts;
    const result = await current.onSave(state.text);
    if (opts !== current) return;
    if (result === true) return close();
    $('pad-note').textContent = typeof result === 'string' ? result : '숫자를 입력해 주세요.';
  }

  root.addEventListener('click', (e) => {
    if (e.target === root || e.target.closest('#pad-cancel')) return close();
    if (e.target.closest('#pad-save')) return save();
    const key = e.target.closest('[data-key]')?.dataset.key;
    if (!key || !opts) return;
    state = press(state, key, opts);
    $('pad-note').textContent = '';
    show();
  });

  return { open, close };
}
