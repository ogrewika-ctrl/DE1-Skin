import { createApi } from './api.js';
import { createStore } from './store.js';
import { mountUi } from './ui.js';
import { createSheets } from './sheets.js';
import { createProfileEditor } from './profile-editor.js';
import { createSimpleEditor } from './simple-editor.js';
import { copyTitle } from './profile-edit.js';
import { createNumpad } from './numpad.js';
import { dyeUrl } from './logic.js';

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

// Decaid's own plugin that calibrates the flow after each shot has its own page.
const openAutoCal = () => {
  if (!store.state.flowCal.plugin) return store.say('지금 Decaid에는 자동 보정 플러그인(Auto Flow Calibration)이 없거나 꺼져 있어요. Decaid를 업데이트하거나 대시보드의 Plugins에서 켜 주세요.');
  location.href = `http://${api.host}:${api.port}/api/v1/plugins/auto-flow-cal.reaplugin/ui?backName=${encodeURIComponent(SKIN_NAME)}`;
};

// DYE2 is a Decaid plugin with its own pages; it sends the user back to the address it is given.
const openDye = () => {
  if (!store.state.dyeUi) return store.say('DYE2 플러그인이 없습니다. Decaid 대시보드의 Plugins에서 설치하거나 켜 주세요.');
  const decaidServed = Boolean(globalThis.__DECENT_HOST__ || document.querySelector('script[src*="/__decent/skin-api.js"]'));
  location.href = dyeUrl({ host: api.host, port: api.port, href: location.href, decaidServed });
};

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
// The lights of the background can drift. Off unless asked: inside the Decaid app a screen that keeps moving
// makes touches slow to answer. Remembered on this device only.
const MOTIONS = [['off', '꺼짐'], ['calm', '은은하게'], ['on', '뚜렷하게']];
const MOTION_KEY = 'de1-glass-motion';
const motion = {
  name: () => MOTIONS.find(([id]) => id === root.dataset.motion)?.[1] ?? '',
  next() {
    const at = MOTIONS.findIndex(([id]) => id === root.dataset.motion);
    root.dataset.motion = MOTIONS[(at + 1) % MOTIONS.length][0];
    try { localStorage.setItem(MOTION_KEY, root.dataset.motion); } catch { /* private mode: not remembered */ }
  },
};
try {
  const savedMotion = localStorage.getItem(MOTION_KEY);
  if (MOTIONS.some(([id]) => id === savedMotion)) root.dataset.motion = savedMotion;
} catch { /* keep the default */ }
// The filled lines and their glowing ends during a shot. Remembered on this device only.
const FX_KEY = 'de1-glass-fx';
const fx = {
  name: () => (root.dataset.fx === 'off' ? '꺼짐' : '켜짐'),
  next() {
    root.dataset.fx = root.dataset.fx === 'off' ? 'on' : 'off';
    try { localStorage.setItem(FX_KEY, root.dataset.fx); } catch { /* private mode: not remembered */ }
  },
};
try { if (localStorage.getItem(FX_KEY) === 'off') root.dataset.fx = 'off'; } catch { /* keep the default */ }
// How strongly the panels look like glass. Remembered on this device only.
const GLASSES = [['liquid', '리퀴드 글라스'], ['soft', '기본'], ['clear', '선명한 유리'], ['thick', '두꺼운 유리'], ['frost', '서리 유리']];
// the key was renamed when "liquid" became the default look, so everyone sees it once
const GLASS_KEY = 'de1-glass-look';
const glass = {
  name: () => GLASSES.find(([id]) => id === root.dataset.glass)?.[1] ?? '',
  next() {
    const at = GLASSES.findIndex(([id]) => id === root.dataset.glass);
    root.dataset.glass = GLASSES[(at + 1) % GLASSES.length][0];
    try { localStorage.setItem(GLASS_KEY, root.dataset.glass); } catch { /* private mode: not remembered */ }
  },
};
try {
  const savedGlass = new URLSearchParams(location.search).get('glass') ?? localStorage.getItem(GLASS_KEY);
  if (GLASSES.some(([id]) => id === savedGlass)) root.dataset.glass = savedGlass;
} catch { /* keep the default */ }
try {
  const saved = localStorage.getItem(BG_KEY);
  if (BACKGROUNDS.some(([id]) => id === saved)) root.dataset.bg = saved;
} catch { /* keep the default */ }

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
const sheets = createSheets(root.querySelector('#sheet'), store, { onSettings: openSettings, switchToStreamline, exitToDashboard, background, glass, motion, fx, onEditProfile: editProfile, onAutoCal: openAutoCal, pad });
mountUi(root, store, {
  onSettingsMenu: () => sheets.settingsMenu(),
  onDye: openDye,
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
  } catch {
    root.querySelector('#status b').textContent = 'Decaid에 연결하지 못했습니다';
    root.querySelector('#status').dataset.tone = 'off';
    setTimeout(boot, 3000);
  }
}
boot();
