// Development stand-in for the Decaid API. Shapes follow decentespresso/decaid doc/Skins.md.
// It is NOT Decaid: behaviour here is an approximation used for tests and screenshots.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

// Same shape Decaid returns for a step.
const step = (name, temperature, pump, value, seconds) => ({
  name, pump, transition: 'fast', exit: null, volume: 0, seconds, weight: 0, temperature, sensor: 'coffee',
  [pump === 'flow' ? 'flow' : 'pressure']: value, limiter: null,
});
const content = (p) => JSON.stringify([p.beverage_type, p.steps, p.tank_temperature, p.target_weight, p.target_volume, p.target_volume_count_start]);
const profile = (title, temp, steps, weight) => ({
  version: '2', title, author: 'Decent', notes: '', beverage_type: 'espresso',
  steps: steps.map(([n, p, v, s]) => step(n, temp, p, v, s)), target_volume: 0, target_weight: weight, target_volume_count_start: 0, tank_temperature: 0,
});

function seedState(seed) {
  const profiles = [
    profile('Turbo Shot', 93, [['프리인퓨전', 'flow', 4, 5], ['압력 상승', 'pressure', 9, 3], ['추출', 'pressure', 6, 20]], 36),
    profile("Damian's LM Leva", 88, [['fill', 'flow', 7.5, 6], ['soak', 'pressure', 2.2, 6], ['ramp', 'pressure', 8, 3], ['decline', 'pressure', 6, 30]], 37),
    profile('Filter 3', 92, [['prewet', 'flow', 3, 10], ['', 'flow', 3, 60]], 250),
  ].map((p, i) => ({ id: `profile:${i + 1}`, profile: p, visibility: 'visible', isDefault: true, parentId: null, metadata: {} }));
  const empty = seed === 'empty';
  const beans = empty ? [] : [
    { id: 'bean-1', roaster: 'COFFEE LIBRE', name: 'Dark Libre', archived: false },
    { id: 'bean-2', roaster: '모모스', name: '에스쇼콜라', archived: false },
    { id: 'bean-3', roaster: '프릳츠', name: '디카페인 콜롬비아', archived: false },
  ];
  const batches = empty ? [] : [
    { id: 'batch-1', beanId: 'bean-1', roastLevel: 'Dark', archived: false },
    { id: 'batch-2', beanId: 'bean-2', roastLevel: 'Medium Dark', archived: false },
    { id: 'batch-3', beanId: 'bean-3', roastLevel: 'Medium', archived: false },
  ];
  const grinders = empty ? [] : [
    { id: 'grinder-1', model: 'OZIK BOLD MK2', settingType: 'numeric', settingSmallStep: 0.1, settingBigStep: 1, archived: false },
  ];
  return {
    profiles, beans, batches, grinders, store: {}, shots: [], flowCal: 1, flowWrites: [],
    workflow: {
      id: 'workflow-1', name: 'Workflow', description: '',
      profile: structuredClone(profiles[0].profile),
      context: empty
        ? { targetDoseWeight: 18, targetYield: 36, finalBeverageType: 'espresso' }
        : { targetDoseWeight: 18, targetYield: 36, grinderId: 'grinder-1', grinderModel: 'OZIK BOLD MK2', grinderSetting: '1.8',
            beanBatchId: 'batch-1', coffeeName: 'Dark Libre (Dark)', coffeeRoaster: 'COFFEE LIBRE', finalBeverageType: 'espresso' },
      steamSettings: { targetTemperature: 150, duration: 50, flow: 0.8 },
      hotWaterData: { targetTemperature: 75, duration: 30, volume: 50, flow: 10 },
      rinseData: { targetTemperature: 90, duration: 10, flow: 6 },
    },
    machine: { connected: true, state: 'idle', substate: 'idle', t: 0, frame: 0, pressure: 0, flow: 0 },
    scale: { connected: true, weight: 0 },
    water: { currentLevel: 45.2, refillLevel: 10 },
    visualizer: { AutoUpload: true, Username: 'me@example.com', Password: 'secret' },
  };
}

const merge = (base, patch) => {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && k !== 'profile' && base[k] && typeof base[k] === 'object') merge(base[k], v);
    else base[k] = v;
  }
  return base;
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

export async function startMock({ port = 8080, skinDir = null, skinPort = 3000, seed = 'default', speed = 1, settingsPlugin = false, ghc = false, protect = false, scaleInReach = true, dyePlugin = true, peak = 9 } = {}) {
  const state = seedState(seed);
  state.settings = { simulatedDevices: [], chargingMode: 'balanced' };
  state.scans = 0;
  state.plugins = [{ id: 'visualizer.reaplugin', loaded: true }, ...(settingsPlugin ? [{ id: 'settings.reaplugin', loaded: true }] : []), ...(dyePlugin ? [{ id: 'dye2.reaplugin', loaded: true }] : [])];
  const fail = [];
  let touched = 1000; // stands in for the time a bag was changed
  const sockets = { snapshot: new Set(), scale: new Set(), devices: new Set(), water: new Set() };
  const send = (set, msg) => { const s = JSON.stringify(msg); for (const ws of set) if (ws.readyState === 1) ws.send(s); };

  const snapshot = () => {
    const m = state.machine;
    const target = state.workflow.profile.steps[Math.min(m.frame, state.workflow.profile.steps.length - 1)]?.temperature ?? 93;
    return {
      timestamp: new Date().toISOString(), state: { state: m.state, substate: m.substate },
      flow: m.flow, pressure: m.pressure, targetFlow: m.flow, targetPressure: m.pressure,
      mixTemperature: target - 0.2, groupTemperature: target - 0.3, targetMixTemperature: target, targetGroupTemperature: target,
      profileFrame: m.frame, steamTemperature: state.workflow.steamSettings.targetTemperature >= 135 ? state.workflow.steamSettings.targetTemperature : 30,
    };
  };
  const devices = () => ({
    connectionStatus: { phase: 'ready', error: null },
    devices: [
      { name: 'DE1', id: 'F4:12:FA:5C:3D:8E', state: state.machine.connected ? 'connected' : 'disconnected', type: 'machine' },
      { name: 'Decent Scale', id: 'AA:BB:CC:DD:EE:FF', state: state.scale.connected ? 'connected' : 'disconnected', type: 'scale' },
    ],
  });

  // Like Decaid: once a shot has ended it is stored with the workflow it was pulled with and everything measured.
  let recording = null;
  const storeShot = () => {
    const { at, measurements, workflow } = recording;
    recording = null;
    if (!measurements.some((d) => ['preinfusion', 'pouring'].includes(d.machine.state.substate))) return;
    state.shots.unshift({
      id: randomUUID(), timestamp: at, measurements, workflow: { ...workflow, machine: { flowCalibration: state.flowCal } },
      annotations: { actualDoseWeight: workflow.context.targetDoseWeight, actualYield: measurements.at(-1).scale?.weight ?? null },
    });
  };

  const setMachineState = (s) => {
    const m = state.machine;
    if (m.state === 'espresso' && s !== 'espresso' && recording) setTimeout(storeShot, 300 / speed);
    if (s === 'espresso') recording = { at: new Date().toISOString(), measurements: [], workflow: structuredClone(state.workflow) };
    m.state = s; m.t = 0; m.frame = 0; m.pressure = 0; m.flow = 0; m.ending = 0;
    m.substate = s === 'espresso' ? 'preparingForShot' : 'idle';
    if (s === 'espresso') state.scale.weight = 0;
  };

  const tick = () => {
    const m = state.machine;
    if (m.state === 'espresso') {
      m.t += 0.1;
      // Like a real DE1: 2 s of heating before water flows, 1 s of tail after pouring is done.
      const t = m.t - 2;
      if (m.ending) { m.substate = 'pouringDone'; m.pressure = 0; m.flow = 0; if (m.t - m.ending >= 1) setMachineState('idle'); }
      else if (t < 0) { m.frame = 0; m.substate = 'preparingForShot'; }
      else if (t < 5) { m.frame = 0; m.substate = 'preinfusion'; m.pressure = 3.2 * (1 - Math.exp(-t / 1.2)); m.flow = 4.2 * Math.exp(-t / 2.2) + 0.3; }
      else if (t < 8) { m.frame = 1; m.substate = 'pouring'; m.pressure = 3.2 + (peak - 3.2) * (1 - Math.exp(-(t - 5) / 0.8)); m.flow = 0.6 + 0.5 * (t - 5); }
      else { m.frame = Math.min(2, state.workflow.profile.steps.length - 1); m.substate = 'pouring'; m.pressure = peak - 0.16 * (t - 8); m.flow = 2.1; }
      const pouringIntoCup = t > 6 && !m.ending && m.state === 'espresso';
      if (pouringIntoCup) state.scale.weight += 0.19;
      state.scale.weightFlow = pouringIntoCup ? 1.9 : 0;
      const target = state.workflow.context.targetYield;
      if (m.state === 'espresso' && !m.ending && ((target > 0 && state.scale.weight >= target) || t >= 45)) m.ending = m.t;
    } else if (m.state === 'flush') {
      m.t += 0.1; m.flow = 6;
      if (m.t >= 10) setMachineState('idle');
    }
    if (recording && m.state === 'espresso') recording.measurements.push({ machine: snapshot(), scale: state.scale.connected ? { weight: Number(state.scale.weight.toFixed(1)), weightFlow: state.scale.weightFlow ?? 0 } : null });
    if (m.connected) send(sockets.snapshot, snapshot());
    if (state.scale.connected) send(sockets.scale, { timestamp: new Date().toISOString(), weight: Number(state.scale.weight.toFixed(1)), weightFlow: state.scale.weightFlow ?? 0, batteryLevel: 85 });
  };
  const timer = setInterval(tick, 100 / speed);

  const json = (res, code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(body === undefined ? '' : JSON.stringify(body));
  };
  const visible = (list, url) => url.searchParams.get('includeArchived') === 'true' ? list : list.filter(x => !x.archived);

  const handle = (method, url, body) => {
    const p = url.pathname.replace(/^\/api\/v1/, '');
    let m;
    if (p === '/workflow' && method === 'GET') return [200, state.workflow];
    if (p === '/workflow' && method === 'PUT') {
      if (body?.context === null || body?.context?.targetYield === null) return [400, { error: 'targetYield' }];
      merge(state.workflow, body ?? {}); return [200, state.workflow];
    }
    if (p === '/profiles' && method === 'GET') {
      const want = url.searchParams.get('visibility') ?? 'visible';
      return [200, state.profiles.filter((x) => (x.visibility ?? 'visible') === want)];
    }
    if ((m = p.match(/^\/profiles\/([^/]+)\/visibility$/)) && method === 'PUT') {
      const rec = state.profiles.find(x => x.id === decodeURIComponent(m[1]));
      if (!rec || !['visible', 'hidden', 'deleted'].includes(body?.visibility)) return [400, { error: 'Invalid request' }];
      if (rec.isDefault && body.visibility === 'deleted') return [400, { error: 'Cannot delete default profiles, only hide them' }];
      rec.visibility = body.visibility;
      return [200, rec];
    }
    if ((m = p.match(/^\/profiles\/([^/]+)$/)) && method === 'PUT') {
      const rec = state.profiles.find(x => x.id === decodeURIComponent(m[1]));
      if (!rec) return [404, { error: 'not found' }];
      if (rec.isDefault) return [400, { error: 'Cannot modify default profile content' }];
      if (!body?.profile?.title || !Array.isArray(body.profile.steps)) return [400, { error: 'invalid profile' }];
      if (state.profiles.some((x) => x !== rec && content(x.profile) === content(body.profile))) return [400, { error: 'Profile already exists' }];
      rec.profile = body.profile;
      return [200, rec];
    }
    if (p === '/profiles' && method === 'POST') {
      if (!body?.profile?.title || !Array.isArray(body.profile.steps)) return [400, { error: 'invalid profile' }];
      const same = state.profiles.find((x) => content(x.profile) === content(body.profile));
      if (same) return [201, same]; // as Decaid: the id is a hash of the content without the name, so an equal profile is not stored twice
      const rec = { id: `profile:new-${state.profiles.length + 1}`, profile: body.profile, parentId: body.parentId ?? null, isDefault: false, visibility: 'visible' };
      state.profiles.push(rec);
      return [201, rec];
    }
    if (p === '/shots' && method === 'GET') { // newest first, as Decaid
      const limit = Number(url.searchParams.get('limit') ?? 20);
      state.shotReads = (state.shotReads ?? 0) + 1;
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return [200, { items: state.shots.slice(offset, offset + limit).map(({ measurements, ...rest }) => rest), total: state.shots.length, limit, offset }];
    }
    if ((m = p.match(/^\/shots\/([^/]+)$/)) && method === 'GET') {
      const shot = state.shots.find((x) => x.id === decodeURIComponent(m[1]));
      return shot ? [200, shot] : [404, { error: 'not found' }];
    }
    if (p === '/machine/heartbeat' && method === 'POST') { state.heartbeats = (state.heartbeats ?? 0) + 1; return [200, { timeout: 1800 }]; }
    if (p === '/machine/calibration') {
      if (!state.machine.connected) return [503, { error: 'machine not connected' }];
      if (method === 'GET') return [200, { flowMultiplier: state.flowCal }];
      if (method === 'POST') {
        state.flowCal = Math.min(2, Math.max(0.13, Number(body.flowMultiplier))); // the machine keeps it within its range
        state.flowWrites.push({ value: state.flowCal, during: state.machine.state });
        return [202, null];
      }
    }
    if (p === '/plugins/auto-flow-cal.reaplugin/ui' && method === 'GET') return state.autoFlowCal ? [200, { mock: 'auto calibration page' }] : [404, { error: 'not loaded' }];
    if (p === '/plugins/auto-flow-cal.reaplugin/settings' && method === 'GET') return [200, state.autoFlowCal ?? {}];
    if (p === '/beans' && method === 'GET') return [200, visible(state.beans, url)];
    if (p === '/beans' && method === 'POST') {
      if (!body?.roaster || !body?.name) return [400, { error: 'roaster and name required' }];
      const b = { id: randomUUID(), archived: false, ...body }; state.beans.push(b); return [201, b];
    }
    if ((m = p.match(/^\/beans\/([^/]+)$/)) && method === 'PUT') {
      const b = state.beans.find(x => x.id === m[1]); if (!b) return [404, {}]; Object.assign(b, body); return [200, b];
    }
    if ((m = p.match(/^\/beans\/([^/]+)\/batches$/))) {
      if (method === 'GET') return [200, visible(state.batches.filter(x => x.beanId === m[1]), url).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))]; // the one changed last comes first, as in Decaid
      if (method === 'POST') { const b = { id: randomUUID(), beanId: m[1], archived: false, updatedAt: ++touched, ...body }; state.batches.push(b); return [201, b]; }
    }
    if ((m = p.match(/^\/bean-batches\/([^/]+)$/)) && method === 'PUT') {
      const b = state.batches.find(x => x.id === m[1]); if (!b) return [404, {}]; Object.assign(b, body, { updatedAt: ++touched }); return [200, b];
    }
    if (p === '/grinders' && method === 'GET') return [200, visible(state.grinders, url)];
    if (p === '/grinders' && method === 'POST') {
      if (!body?.model) return [400, { error: 'model required' }];
      const g = { id: randomUUID(), settingType: 'numeric', archived: false, ...body }; state.grinders.push(g); return [201, g];
    }
    if ((m = p.match(/^\/grinders\/([^/]+)$/)) && method === 'PUT') {
      const g = state.grinders.find(x => x.id === m[1]); if (!g) return [404, {}]; Object.assign(g, body); return [200, g];
    }
    if ((m = p.match(/^\/store\/([^/]+)\/([^/]+)$/))) {
      const key = `${m[1]}/${m[2]}`;
      if (method === 'GET') return key in state.store ? [200, state.store[key]] : [200, null]; // real Decaid answers a missing key with null
      if (method === 'POST') { state.store[key] = body; return [200, body]; }
      if (method === 'DELETE') { delete state.store[key]; return [200, { deleted: true }]; }
    }
    if ((m = p.match(/^\/machine\/state\/(\w+)$/)) && method === 'PUT') {
      if (!state.machine.connected) return [503, { error: 'machine not connected' }];
      if (!['idle', 'sleeping', 'espresso', 'steam', 'hotWater', 'flush'].includes(m[1])) return [400, { error: 'bad state' }];
      // Assumed from the DE1's behaviour: with group-head buttons, a start asked for by the app is accepted but does nothing.
      if (ghc && ['espresso', 'steam', 'hotWater', 'flush'].includes(m[1])) return [200, {}];
      setMachineState(m[1]); return [200, {}];
    }
    if (p === '/machine/state' && method === 'GET') return [200, snapshot()];
    if (p === '/machine/info' && method === 'GET') return state.machine.connected ? [200, { version: '1.5.0', model: 'DE1+', GHC: ghc, extra: {} }] : [503, { error: 'machine not connected' }];
    if (p === '/machine/waterLevels' && method === 'GET') return [200, state.water];
    if (p === '/machine/waterLevels' && method === 'POST') { // Decaid cuts the value to whole millimetres; the machine then reports it
      if (!state.machine.connected) return [500, { error: 'no machine' }];
      if (body?.refillLevel != null) { state.water.refillLevel = Math.trunc(body.refillLevel); for (const ws of sockets.water) ws.send(JSON.stringify(state.water)); }
      return [202, null];
    }
    if (p === '/devices' && method === 'GET') return [200, devices().devices];
    // Secure fields are never sent back: only whether they are set.
    const redacted = () => ({ ...state.visualizer, Password: { isSet: Boolean(state.visualizer.Password) } });
    if (p === '/plugins/visualizer.reaplugin/settings' && method === 'GET') return [200, redacted()];
    if (p === '/plugins/visualizer.reaplugin/settings' && method === 'POST') {
      if (protect) return [401, { error: 'Missing bearer token' }]; // "Require authorization for extension management" is on
      for (const [k, v] of Object.entries(body ?? {})) { if (v === null) delete state.visualizer[k]; else state.visualizer[k] = v; }
      return [200, redacted()];
    }
    if (p === '/plugins' && method === 'GET') return [200, state.plugins];
    if (p === '/settings' && method === 'GET') return [200, state.settings];
    if (p === '/settings' && method === 'POST') { Object.assign(state.settings, body); return [200, state.settings]; }
    if (p === '/devices/scan' && method === 'GET') {
      state.scans++;
      if (scaleInReach && !state.scale.connected) control.setScaleConnected(true); // a scan fills the empty scale slot
      return [200, []];
    }
    if (p === '/plugins/dye2.reaplugin/dashboard' && method === 'GET') return dyePlugin ? [200, { mock: 'dye2 dashboard' }] : [404, { error: 'not loaded' }];
    if (p === '/plugins/settings.reaplugin/ui' && method === 'GET') {
      return state.plugins.some(x => x.id === 'settings.reaplugin' && x.loaded) ? [200, { mock: 'settings page' }] : [404, { error: 'plugin with settings.reaplugin not loaded' }];
    }
    if (p === '/scale/tare' && method === 'PUT') { state.scale.weight = 0; return [200, {}]; }
    return [404, { error: `no route ${method} ${p}` }];
  };

  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,PUT,POST,DELETE', 'Access-Control-Allow-Headers': 'Content-Type' });
      return res.end();
    }
    const url = new URL(req.url, 'http://x');
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const i = fail.findIndex((re) => re.test(url.pathname));
      if (i >= 0) { fail.splice(i, 1); return json(res, 500, { error: 'mock failure' }); }
      let body;
      try { body = raw ? JSON.parse(raw) : undefined; } catch { return json(res, 400, { error: 'bad json' }); }
      const [code, out] = handle(req.method, url, body);
      json(res, code, out);
    });
  });

  const wss = new WebSocketServer({ noServer: true });
  const all = new Set();
  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/ws\/v1/, '');
    const set = { '/machine/snapshot': sockets.snapshot, '/scale/snapshot': sockets.scale, '/devices': sockets.devices, '/machine/waterLevels': sockets.water }[p];
    if (!set) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      set.add(ws); all.add(ws);
      ws.on('close', () => { set.delete(ws); all.delete(ws); });
      if (set === sockets.devices) ws.send(JSON.stringify(devices()));
      if (set === sockets.scale) ws.send(JSON.stringify({ status: state.scale.connected ? 'connected' : 'disconnected' }));
      if (set === sockets.water) ws.send(JSON.stringify(state.water));
      if (set === sockets.snapshot && state.machine.connected) ws.send(JSON.stringify(snapshot()));
    });
  });
  await new Promise((r) => server.listen(port, r));

  let skinServer = null;
  if (skinDir && skinPort !== null) {
    skinServer = http.createServer((req, res) => {
      const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.join(skinDir, rel === '/' ? 'index.html' : rel);
      if (!file.startsWith(path.resolve(skinDir))) { res.writeHead(403); return res.end(); }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('not found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    });
    await new Promise((r) => skinServer.listen(skinPort, r));
  }

  const control = {
    failNext: (re) => fail.push(re),
    setMachineConnected: (on) => { state.machine.connected = on; if (!on) setMachineState('idle'); send(sockets.devices, devices()); },
    setScaleConnected: (on) => { state.scale.connected = on; send(sockets.scale, { status: on ? 'connected' : 'disconnected' }); send(sockets.devices, devices()); },
    setMachineState,
    dropSockets: () => { for (const ws of all) ws.terminate(); },
  };

  return {
    state, control,
    port: server.address().port,
    skinPort: skinServer ? skinServer.address().port : null,
    close: () => new Promise((r) => {
      clearInterval(timer);
      for (const ws of all) ws.terminate();
      skinServer?.close();
      server.close(() => r());
      server.closeAllConnections?.();
      skinServer?.closeAllConnections?.();
    }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const mock = await startMock({ skinDir: root, seed: process.argv[2] ?? 'default' });
  console.log(`mock Decaid API on :${mock.port}, skin on http://localhost:${mock.skinPort}`);
}
