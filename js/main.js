import { createApi } from './api.js';
import { createStore } from './store.js';
import { mountUi } from './ui.js';

const SKIN_NAME = 'DE1 Glass';
const params = new URLSearchParams(location.search);
// `apiPort` exists for development against the mock; Decaid always serves its API on 8080.
const api = createApi({ port: Number(params.get('apiPort')) || 8080 });
const store = createStore(api);
const root = document.getElementById('app');

const openSettings = () => {
  location.href = `http://${api.host}:${api.port}/api/v1/plugins/settings.reaplugin/ui?backName=${encodeURIComponent(SKIN_NAME)}`;
};

mountUi(root, store, { onSettings: openSettings });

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
