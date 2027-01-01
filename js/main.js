import { createApi } from './api.js';
import { createStore } from './store.js';
import { createHistory } from './history.js';
import { mountUi } from './ui.js';
import { createSheets } from './sheets.js';
import { createProfileEditor } from './profile-editor.js';
import { createSimpleEditor } from './simple-editor.js';
import { copyTitle } from './profile-edit.js';
import { createNumpad } from './numpad.js';
import { dyeUrl } from './logic.js';
import { createAppRequests } from './app-requests.js';

const SKIN_NAME = 'DE1 Trace Light';
const params = new URLSearchParams(location.search);
// `apiPort` exists for development against the mock; Decaid always serves its API on 8080.
const api = createApi({ port: Number(params.get('apiPort')) || 8080 });
const store = createStore(api);
const history = createHistory(api, store);
const root = document.getElementById('app');

const openSettings = () => {
  location.href = `http://${api.host}:${api.port}/api/v1/plugins/settings.reaplugin/ui?backName=${encodeURIComponent(SKIN_NAME)}`;
};

const appRequests = createAppRequests({
  app: () => globalThis.decentApp,
  inApp: () => Boolean(globalThis.__DECENT_HOST__),
  storage: { getItem: (k) => sessionStorage.getItem(k), setItem: (k, v) => sessionStorage.setItem(k, v), removeItem: (k) => sessionStorage.removeItem(k) },
  reload: () => location.reload(),
  say: (text) => store.say(text),
});

// Decaid's own plugin that calibrates the flow after each shot has its own page.
const openAutoCal = () => {
  location.href = `http://${api.host}:${api.port}/api/v1/plugins/auto-flow-cal.reaplugin/ui?backName=${encodeURIComponent(SKIN_NAME)}`;
};

// DYE2 is a Decaid plugin with its own pages; it sends the user back to the address it is given.
const openDye = () => {
  if (!store.state.dyeUi) return store.say('DYE2 플러그인이 없습니다. Decaid 대시보드의 Plugins에서 설치하거나 켜 주세요.');
  location.href = dyeUrl({ host: api.host, port: api.port, href: location.href });
};

// Which readings are drawn in the graph. Remembered on this device only.
const LINES_KEY = 'de1-trace-light-lines';
const lines = {
  shown: { pressure: true, flow: true, temp: true, weight: true },
  changed: () => {},
  subscribe(fn) { this.changed = fn; },
  toggle(name) {
    this.shown[name] = !this.shown[name];
    try { localStorage.setItem(LINES_KEY, JSON.stringify(this.shown)); } catch { /* private mode: not remembered */ }
    this.changed();
  },
};
try {
  const saved = JSON.parse(localStorage.getItem(LINES_KEY));
  for (const name of Object.keys(lines.shown)) if (typeof saved?.[name] === 'boolean') lines.shown[name] = saved[name];
} catch { /* keep all */ }

const pad = createNumpad(root.querySelector('#pad'));
const editor = createProfileEditor(root.querySelector('#editor'), store, pad);
// A classic pressure or flow profile opens in the simple editor; anything else in the advanced one.
const simpleEditor = createSimpleEditor(root.querySelector('#simple'), store, pad, { onAdvanced: (handed) => editor.open(handed) });
// The profile in use is edited as it stands, with the temperature set on the main screen; any other as it is stored.
const editProfile = (id, copy) => {
  const { profiles, profileId, workflow } = store.state;
  const entry = profiles.find((p) => p.id === id);
  if (!entry) return;
  const from = {
    profile: id === profileId ? workflow.profile : entry.profile,
    title: copy ? copyTitle(profiles, entry.title) : entry.title,
    target: { sourceId: id, copy },
  };
  if (!simpleEditor.open(from)) editor.open(from);
};
const sheets = createSheets(root.querySelector('#sheet'), store, { onSettings: openSettings, onApp: appRequests.ask, onEditProfile: editProfile, onAutoCal: openAutoCal, pad, lines });
// A shot begins at the machine whenever the user likes. A list or a value still open then gives way to it;
// a form being filled in, or a profile being edited, stays.
const makeWay = () => {
  if (!root.querySelector('#editor').hidden || !root.querySelector('#simple').hidden) return;
  if (root.querySelector('#sheet').querySelector('input:not([type="search"])')) return;
  pad.close();
  sheets.close();
};
mountUi(root, store, history, lines, {
  onShotStart: makeWay,
  onSettingsMenu: () => sheets.settingsMenu(),
  onDye: openDye,
  onLines: () => sheets.linesMenu(),
  onEditValue: sheets.valueForm,
  onTool: sheets.toolPanel,
  onPickProfile: sheets.pickProfile,
  onPickGrinder: sheets.pickGrinder,
  onAddBean: () => sheets.beanForm(),
  onPickBean: sheets.pickBean,
  onBeanMenu: sheets.beanMenu,
});

async function boot() {
  try {
    await store.load();
    history.load();
  } catch {
    root.querySelector('#status b').textContent = 'Cannot reach Decaid';
    root.querySelector('#status').dataset.tone = 'off';
    setTimeout(boot, 3000);
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) store.resync(); });
document.addEventListener('pointerdown', () => store.touched(), { capture: true, passive: true });

boot();
appRequests.resume();
