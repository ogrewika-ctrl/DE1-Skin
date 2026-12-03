import { createApi } from './api.js';
import { createStore } from './store.js';
import { mountUi } from './ui.js';
import { createSheets } from './sheets.js';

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

const sheets = createSheets(root.querySelector('#sheet'), store, { onSettings: openSettings, switchToStreamline, exitToDashboard });
mountUi(root, store, {
  onSettingsMenu: () => sheets.settingsMenu(),
  onVisualizer: sheets.visualizerMenu,
  onEditValue: sheets.valueForm,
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
