import { createApi } from './api.js';
import { createStore } from './store.js';
import { mountUi } from './ui.js';
import { createSheets } from './sheets.js';
import { createProfileEditor } from './profile-editor.js';

const SKIN_NAME = 'DE1 Glass';
const params = new URLSearchParams(location.search);
// `apiPort` exists for development against the mock; Decaid always serves its API on 8080.
const api = createApi({ port: Number(params.get('apiPort')) || 8080 });
const store = createStore(api);
const root = document.getElementById('app');

const openSettings = () => {
  location.href = `http://${api.host}:${api.port}/api/v1/plugins/settings.reaplugin/ui?backName=${encodeURIComponent(SKIN_NAME)}`;
};

// Inside the Decaid app `window.decentApp.switchSkin` performs the switch; in a plain browser it does nothing.
const switchToStreamline = () => (globalThis.decentApp?.switchSkin ? globalThis.decentApp.switchSkin('streamline.js') : false);

const exitToDashboard = () => (globalThis.__DECENT_HOST__ && globalThis.decentApp?.exitToDashboard ? globalThis.decentApp.exitToDashboard() : false);

// Background behind the glass. Remembered on this device only.
const BACKGROUNDS = [['dawn', '새벽'], ['espresso', '에스프레소'], ['aurora', '오로라'], ['plain', '단색']];
const BG_KEY = 'de1-glass-bg';
const background = {
  name: () => BACKGROUNDS.find(([id]) => id === root.dataset.bg)?.[1] ?? '',
  next() {
    const at = BACKGROUNDS.findIndex(([id]) => id === root.dataset.bg);
    root.dataset.bg = BACKGROUNDS[(at + 1) % BACKGROUNDS.length][0];
    try { localStorage.setItem(BG_KEY, root.dataset.bg); } catch { /* private mode: not remembered */ }
  },
};
try {
  const saved = localStorage.getItem(BG_KEY);
  if (BACKGROUNDS.some(([id]) => id === saved)) root.dataset.bg = saved;
} catch { /* keep the default */ }

const editor = createProfileEditor(root.querySelector('#editor'), store);
const sheets = createSheets(root.querySelector('#sheet'), store, { onSettings: openSettings, switchToStreamline, exitToDashboard, background, onEditProfile: editor.open });
mountUi(root, store, {
  onSettingsMenu: () => sheets.settingsMenu(),
  onVisualizer: sheets.visualizerMenu,
  onEditValue: sheets.valueForm,
  onFlushSettings: sheets.flushForm,
  onPower: sheets.powerMenu,
  onPickProfile: sheets.pickProfile,
  onPickGrinder: sheets.pickGrinder,
  onAddBean: () => sheets.beanForm(),
  onBeanMenu: sheets.beanMenu,
});

async function boot() {
  try {
    await store.load();
  } catch {
    root.querySelector('#status b').textContent = 'Decaid에 연결하지 못했습니다';
    root.querySelector('#status').dataset.tone = 'off';
    setTimeout(boot, 3000);
  }
}
boot();
