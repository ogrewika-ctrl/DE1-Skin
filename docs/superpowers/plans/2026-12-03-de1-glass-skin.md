# DE1 Glass Skin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A single-screen Decaid skin ("DE1 Glass") for one user's espresso routine, in an iOS glass look.

**Architecture:** Plain ES modules, no build step; the repository root is the installable skin. Pure logic (`js/logic.js`) and a state store (`js/store.js`) are DOM-free and unit-tested with `node --test`; `js/ui.js` and `js/chart.js` render the store. A dev-only mock of the Decaid API (`tools/mock-decaid.js`) backs a Playwright end-to-end check.

**Tech Stack:** HTML, CSS, vanilla JS (ES modules), Canvas 2D. Dev only: Node 22 (`node --test`), `ws`, Playwright (preinstalled).

**Spec:** `docs/superpowers/specs/2026-12-02-de1-glass-skin-design.md` (mockup: `docs/superpowers/specs/2026-12-02-mockups.html`, variant D). API reference: `decentespresso/decaid` `doc/Skins.md`.

## Global Constraints

- Target: iPad Pro 12.9 (1st gen), iPadOS 16.7 WebKit, landscape 4:3. No syntax or CSS newer than Safari 16.4. Use `-webkit-backdrop-filter` alongside `backdrop-filter`.
- No build step. `index.html` and `manifest.json` at the repository root. No runtime network dependency outside Decaid (no CDN, no web fonts).
- API base is `http://${location.hostname}:8080/api/v1`, WebSocket `ws://${location.hostname}:8080/ws/v1`. Never same-origin.
- UI copy is Korean. Units: °C, g, bar, mL/s.
- Steps: temperature 0.5 °C, dose 0.1 g, yield 0.5 g, grind = grinder `settingSmallStep` (default 0.5).
- Steam, hot water, profile editing, shot history, tasting notes: not built.
- Glass intensity is controlled by CSS custom properties in one `:root` block (`--glass-blur`, `--glass-fill`, `--chart-fill`).
- Skin id `de1-glass`, name `DE1 Glass`. KV namespace `de1-glass`.
- Nothing may be claimed as verified on a real machine.

## Review Focus

1. **Fresh install, nothing registered** (no beans, no grinders): the screen renders, prompts to add a bean, and Start still works.
2. **Rapid repeated −/+ taps**: the display updates immediately, one coalesced PUT is sent, and the last value wins.
3. **Request failure** (PUT workflow or state change returns an error): the shown value reverts to the server value and a short notice appears.
4. **Odd data**: profile steps with no `name`, a non-numeric `grinderSetting`, `targetYield` 0, very long bean or profile names. Nothing throws; names truncate.
5. **Machine drops mid-shot / page reloaded after iOS background unload**: controls disable with "연결 끊김"; on reload the state is rebuilt from the API.

---

### Task 1: Pure logic

**Files:** Create `package.json`, `js/logic.js`, `test/logic.test.js`

**Interfaces — Produces (all exported from `js/logic.js`):**

- `round(n: number, step: number): number` — snap to step, no float noise.
- `profileTemperature(profile): number|null` — first step's `temperature`.
- `shiftProfile(profile, delta: number): profile` — deep copy, every step `temperature += delta`, rounded to 0.1; input untouched.
- `comboKey(beanId: string|null, profileTitle: string): string`
- `makeCombo(state): {tempDelta, grinderSetting, dose, yield, grinderId}`
- `stepGrind(setting: string, dir: 1|-1, step: number): string` — numeric strings step and keep one decimal when step is fractional; non-numeric strings are returned unchanged.
- `coffeeNameWithRoast(name: string, roast: string|null): string` — `"Dark Libre (Dark)"`; no suffix when roast is empty.
- `ROAST_LEVELS = ['Light','Medium Light','Medium','Medium Dark','Dark']`
- `steamOff(steamSettings): {next, remembered}` and `steamOn(steamSettings, remembered: number|null): next` — on uses remembered, else 148, clamped 135–160; duration and flow preserved.
- `isSteamOn(steamSettings): boolean` — `targetTemperature >= 135`.
- `machineStatus({connected, state, substate, shotSeconds}): {text: string, tone: 'ok'|'busy'|'warn'|'off', canStart: boolean, canFlush: boolean, sleeping: boolean}` — Korean text per spec 6.6/6.8.
- `createPhaseTracker(stepNames: string[])` → `{update(frame: number, tSeconds: number), reset(), phases(): [{name, seconds, status: 'done'|'now'|'todo'}], boundaries(): number[]}`. Missing names become `단계 N`.
- `axisMax(tSeconds: number): number` — 30, then grows in 10 s increments.

- [ ] **Step 1:** Write `test/logic.test.js` covering each function with the spec values above (shift by +0.5 and −1.0 across 3 steps and original unchanged; grind `"12.5"`+0.5 → `"13.0"`, `"Fine"` unchanged; steam on with remembered 150 → 150, with null → 148, with 170 → 160; phase tracker frame 0→1→2 at t=5, 8 gives seconds 5, 3 and boundaries `[5, 8]`; status for sleeping, heating, needsWater, espresso, disconnected).
- [ ] **Step 2:** Run `node --test test/` — expect failures (module missing).
- [ ] **Step 3:** Implement `js/logic.js`. `package.json`: `"type": "module"`, scripts `test`, `mock`, `e2e`; devDependency `ws`.
- [ ] **Step 4:** Run `node --test test/` — expect pass.
- [ ] **Step 5:** Commit.

### Task 2: Mock Decaid and API client

**Files:** Create `tools/mock-decaid.js`, `js/api.js`, `test/api.test.js`

**Interfaces — Produces:**

- `tools/mock-decaid.js`: `startMock({port = 8080, skinDir, skinPort = 3000, seed = 'default'|'empty'}) → {close(), state, control}`. Serves the endpoints the skin uses with the shapes in `doc/Skins.md`: `GET/PUT /workflow`, `GET /profiles`, `GET/POST/PUT /beans`, `GET/POST /beans/{id}/batches`, `PUT /bean-batches/{id}`, `GET/POST/PUT /grinders`, `GET/POST/DELETE /store/{ns}/{key}`, `PUT /machine/state/{s}`, `GET /machine/state`, `GET /machine/waterLevels`, `GET /devices`, `GET /plugins/visualizer.reaplugin/settings`, `PUT /scale/tare`; WebSockets `machine/snapshot`, `scale/snapshot`, `devices`, `machine/waterLevels`. A requested `espresso` state runs a scripted 25 s shot (frames 0→1→2, pressure/flow/weight curves) at 10 Hz and stops at `context.targetYield`. `control` exposes `failNext(pathRegex)`, `setMachineConnected(bool)`, `setScaleConnected(bool)`, `setMachineState(state)`. Also serves `skinDir` statically on `skinPort` with CORS open on the API. Runs standalone via `npm run mock`.
- `js/api.js`: `createApi({host = location.hostname, fetch, WebSocket}) → { get(path), put(path, body), post(path, body), del(path), stream(path, onMessage, onStatus) → close() }`. `stream` reconnects with backoff (1 s → 10 s cap) and reports `'open'|'closed'`. Non-2xx rejects with `Error` carrying `status`.

- [ ] **Step 1:** Write `test/api.test.js`: start the mock on an ephemeral port, assert `get('/workflow')` shape, a PUT round-trip, a rejected request after `failNext`, and that `stream('/machine/snapshot')` delivers a snapshot and reconnects after the server drops the socket.
- [ ] **Step 2:** Run — expect fail. **Step 3:** Implement both files. **Step 4:** Run — expect pass. **Step 5:** Commit.

### Task 3: State store

**Files:** Create `js/store.js`, `test/store.test.js`

**Interfaces — Consumes:** `createApi` (Task 2), everything in `logic.js` (Task 1).

**Produces:** `createStore(api, {now, setTimeout}) → store` with:

- `store.state`: `{ready, connected, apiUp, machine: {state, substate, pressure, flow, mixTemp, groupTemp, frame}, scale: {connected, weight}, water, workflow, profiles: [{id, title, profile}], beans: [{id, roaster, name, roast, batchId}], grinders: [{id, model, step}], beanId, profileId, tempDelta, visualizerAuto: boolean|null, steamOn, shot: {running, seconds, series: [{t, p, f, temp, w}], phases, boundaries}, notice: string|null}`
- `store.subscribe(fn) → unsubscribe`
- `store.load()` — reads everything, opens streams, restores selection from the workflow.
- `store.selectBean(id)`, `store.selectProfile(id)` — apply the remembered combo (spec 6.2) and PUT one workflow update.
- `store.adjust(field: 'temp'|'grind'|'dose'|'yield', dir: 1|-1)` — optimistic, coalesced PUT after 400 ms idle.
- `store.selectGrinder(id)`
- `store.start()`, `store.stop()`, `store.flush()`, `store.toggleSleep()`, `store.toggleSteam()`
- `store.addBean({roaster, name, roast})`, `store.editBean(id, {...})`, `store.archiveBean(id)`, `store.addGrinder({model, step})`
- Combo memory: saved on the transition into `espresso` to KV key `combos` (one JSON object keyed by `comboKey`). Steam's remembered temperature in KV key `steam`.
- Shot recording: series cleared when `espresso` begins, kept after it ends.

- [ ] **Step 1:** Write `test/store.test.js` against the mock: load restores selection; `adjust('temp', 1)` sends a profile shifted +0.5 and leaves the stored profile intact; three quick `adjust('dose', 1)` calls produce one PUT with +0.3; start → combo saved; switching profile then back restores grind/dose/yield/tempDelta; `selectBean` writes `coffeeName` with roast suffix and `beanBatchId`; failed PUT reverts and sets `notice`; `toggleSteam` off then on restores the previous temperature; machine disconnect sets `connected=false` and `start()` is a no-op; seed `'empty'` loads without throwing; phases and boundaries after a mock shot.
- [ ] **Step 2:** Run — expect fail. **Step 3:** Implement. **Step 4:** Run — expect pass. **Step 5:** Commit.

### Task 4: Screen, glass styling, chart

**Files:** Create `index.html`, `manifest.json`, `css/skin.css`, `js/chart.js`, `js/ui.js`, `js/main.js`, `tools/e2e.js`

**Interfaces — Consumes:** `createStore`, `createApi`.

**Produces:** `drawChart(canvas, {series, boundaries, axisMax})`; `mountUi(root, store)`; element ids used by the e2e script: `#beans`, `#status`, `#steam`, `#viz`, `#settings`, `#profile`, `#grinder`, `#temp`, `#grind`, `#dose`, `#yield` (each with `.minus`/`.plus`/`.value`), `#reads`, `#phases`, `#chart`, `#flush`, `#go`, `#notice`.

- Layout and look follow mockup variant D: top row, left column ≈ 1/6 width, readouts, phase strip, chart, action row. Sized in viewport units so it fills a 4:3 landscape screen with safe-area padding; no page scroll.
- Hold-to-repeat on −/+ (400 ms delay, then 100 ms repeat). Long-press 600 ms on a bean (edit/archive), on status (sleep), on settings (menu: Streamline으로 전환).
- Settings and Visualizer open `http://${host}:8080/api/v1/plugins/settings.reaplugin/ui?backName=DE1%20Glass`. Streamline switch calls `window.decentApp?.switchSkin('streamline.js')`.
- Chart: Canvas 2D, redraw on `requestAnimationFrame` only when the series changed; pressure green, flow blue, temperature red (temperature drawn against a right-hand 80–100 °C scale), dashed phase boundaries.

- [ ] **Step 1:** Write `tools/e2e.js` (Playwright, WebKit-sized 1366×1024 viewport, against `startMock`): asserts the ids exist and show workflow values; tapping `#temp .plus` changes the value and the mock's workflow; tapping `#go` starts a shot, `#go` reads 정지, `#phases` shows a `now` phase, readouts change; tapping `#steam` flips its label; with seed `'empty'` the page shows the add-bean prompt; `control.setMachineConnected(false)` shows 연결 끊김 and disables `#go`; no console errors. Saves screenshots to `test-results/`.
- [ ] **Step 2:** Run `npm run e2e` — expect fail. **Step 3:** Implement. **Step 4:** Run — expect pass; look at the screenshots once against the mockup. **Step 5:** Commit.

### Task 5: Pickers and registration dialogs

**Files:** Modify `index.html`, `css/skin.css`, `js/ui.js`, `tools/e2e.js`

- Profile picker and grinder picker as glass sheets listing items; grinder list ends with 그라인더 추가 (model, step).
- Bean dialog (roaster, name, roast level from `ROAST_LEVELS`) for add and edit; archive from the long-press menu.
- Bean row scrolls horizontally when it overflows; long names truncate with ellipsis.

- [ ] **Step 1:** Extend `tools/e2e.js`: add a bean through the dialog and see it selected with `coffeeName` = `"<name> (<roast>)"` in the mock; pick another profile and see the temperature value change; add a grinder with step 0.1 and see grind step by 0.1; archive a bean and see it leave the row; a 60-character bean name does not widen the page.
- [ ] **Step 2:** Run — expect fail. **Step 3:** Implement. **Step 4:** Run — expect pass. **Step 5:** Commit.

### Task 6: Install instructions and final check

**Files:** Create `README.md`, `.gitignore`

- `README.md` in Korean: what the skin is, how to install it in Decaid from this repository's branch, what is and is not verified (mock only, not a real machine, not on an iPad), how to turn the glass effect down.
- [ ] **Step 1:** Write both files. **Step 2:** Run `npm test` and `npm run e2e` — expect pass. **Step 3:** Commit and push.
