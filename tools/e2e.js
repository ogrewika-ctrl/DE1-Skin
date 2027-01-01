// End-to-end check of the skin against the mock Decaid API. Run: npm run e2e
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-decaid.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'test-results');
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const results = [];
let failed = 0;
let seen = 0;
const [shard, shards] = (process.env.SHARD ?? '1/1').split('/').map(Number);

async function scenario(name, opts, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return; // ONLY=<part of a name> runs just those
  if (seen++ % shards !== shard - 1) return; // SHARD=1/3 runs every third scenario, so parts can run side by side
  const { allowFailure, prepare, ...mockOpts } = opts;
  const mock = await startMock({ port: 0, skinPort: 0, skinDir: root, speed: 5, ...mockOpts });
  prepare?.(mock);
  const page = await browser.newPage({ viewport: { width: 1366, height: 1024 } });
  const errors = [];
  // A missing key in the key-value store answers 404 by design; everything else must load.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('response', (r) => {
    const expected = (r.status() === 404 && /\/store\//.test(r.url())) || (r.status() === 500 && opts.allowFailure) || (r.status() === 401 && opts.protect) || (r.status() === 400 && opts.refusesEqual && /\/profiles\//.test(r.url()));
    if (r.status() >= 400 && !expected) errors.push(`${r.status()} ${r.url()}`);
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  try {
    await page.goto(`http://127.0.0.1:${mock.skinPort}/?apiPort=${mock.port}`);
    await page.waitForSelector('#app[data-ready="true"]', { timeout: 5000 });
    await fn({ page, mock });
    assert.deepEqual(errors, [], 'console errors');
    results.push(`ok   ${name}`);
  } catch (e) {
    failed++;
    results.push(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 6).join('\n     ')}`);
    await page.screenshot({ path: path.join(out, `fail-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
  } finally {
    await page.close();
    await mock.close();
  }
}

const text = (page, sel) => (typeof sel === 'string' ? page.locator(sel) : sel).first().innerText(); // a selector or a locator
const expectText = async (page, sel, want, ms = 4000) => {
  const end = Date.now() + ms;
  let got;
  while (Date.now() < end) {
    got = (await text(page, sel)).trim();
    if (want instanceof RegExp ? want.test(got) : got === want) return;
    await page.waitForTimeout(40);
  }
  assert.fail(`${sel}: expected ${want}, got "${got}"`);
};
const until = async (fn, what, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 40)); }
  assert.fail(`timed out: ${what}`);
};
const noOverflow = async (page) => {
  const o = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth, document.documentElement.scrollHeight, innerHeight]);
  assert.ok(o[0] <= o[1] && o[2] <= o[3], `page overflows: ${o}`);
};

const mode = (page) => page.getAttribute('#chart', 'data-mode');
const ends = async (page) => JSON.parse(await page.getAttribute('#chart', 'data-ends') ?? '{}'); // the figures at the ends of the lines
const names = async (page) => JSON.parse(await page.getAttribute('#chart', 'data-names') ?? '[]'); // what stands over the steps
const pouring = async (page) => (await names(page)).find((n) => n.now);
const box = (page, sel) => page.locator(sel).boundingBox();
const num = async (page, sel) => parseFloat(await text(page, sel));

const calShots = (mock) => {
  mock.state.flowCal = 0.95;
  const start = Date.now() - 3600e3;
  const make = (id, back, title, used, scale = true) => ({
    id, timestamp: new Date(start - back).toISOString(), workflow: { profile: { title }, machine: { flowCalibration: used } },
    measurements: Array.from({ length: 120 }, (_, i) => {
      const t = i / 4, soak = t < 8;
      return {
        machine: { timestamp: new Date(start - back + t * 1000).toISOString(), state: { state: 'espresso', substate: soak ? 'preinfusion' : 'pouring' }, pressure: soak ? 3 : 9, flow: soak ? 4 - t / 4 : 2.4 },
        scale: scale ? { weight: t, weightFlow: soak ? 0 : 2.05 + Math.sin(t) / 20 } : null,
      };
    }),
  });
  mock.state.shots = [make('s1', 0, 'Turbo Shot', 0.95), make('s2', 86400e3, "Damian's LM Leva", 0.9), make('s3', 2 * 86400e3, 'Turbo Shot', 0.95, false)];
};
// Four setups, pulled after the shots above; one profile a little warmer than it is stored.
const setupShots = (mock) => {
  const [turbo, leva, filter] = mock.state.profiles.map((p) => p.profile);
  const warm = structuredClone(leva); for (const st of warm.steps) st.temperature += 2;
  const shot = (id, back, profile, batch, context) => ({ ...mock.state.shots[0], id, timestamp: new Date(Date.now() - back * 60e3).toISOString(),
    workflow: { profile, context: { beanBatchId: batch, grinderId: 'grinder-1', grinderModel: 'OZIK BOLD MK2', ...context } } });
  mock.state.shots = [
    shot('u1', 1, turbo, 'batch-1', { grinderSetting: '1.9', targetDoseWeight: 18, targetYield: 36 }),
    shot('u2', 2, warm, 'batch-2', { grinderSetting: '2.4', targetDoseWeight: 18.5, targetYield: 40 }),
    shot('u3', 3, turbo, 'batch-3', { grinderSetting: '1.7', targetDoseWeight: 18, targetYield: 36 }),
    shot('u4', 4, filter, 'batch-1', { grinderSetting: '7', targetDoseWeight: 15, targetYield: 250 }), ...mock.state.shots];
};

await scenario('shows the workflow', {}, async ({ page }) => {
  for (const id of ['bean', 'status', 'water', 'dye', 'power', 'settings', 'profile', 'grinder', 'temp', 'grind', 'dose', 'yield', 'scale', 'group', 'last', 'setups', 'live', 'chart', 'tool-flush', 'tool-water', 'tool-steam', 'go', 'notice']) {
    assert.equal(await page.locator(`#${id}`).count(), 1, `#${id} exists`);
  }
  await expectText(page, '#temp .value', /^93\.0/);
  await expectText(page, '#grind .value', '1.8');
  await expectText(page, '#dose .value', /^18\.0/);
  await expectText(page, '#yield .value', /^36\.0/);
  await expectText(page, '#profile b', 'Turbo Shot');
  await expectText(page, '#grinder b', 'OZIK BOLD MK2');
  await expectText(page, '#bean b', 'Dark Libre');
  await expectText(page, '#about', 'COFFEE LIBRE, Dark');
  await expectText(page, '#status b', 'Ready');
  assert.equal(await page.locator('#steam').count(), 0, 'the heater switch lives in the steam window only');
  await expectText(page, '#water b', '67%');
  await expectText(page, '#group b', /^92\.\d °C$/);
  await expectText(page, '#scale b', '0.0 g');
  await expectText(page, '#yield small', 'Yield, 1 : 2.0');
  await expectText(page, '#when', 'Next shot'); // no shot is stored yet
  await expectText(page, '#p-time', /28\s*s at most/);
  await expectText(page, '#setups', /Each bean and profile you brew with appears here/);
  assert.equal(await page.locator('#power svg').count(), 1, 'the power button is a symbol');
  assert.equal((await text(page, '#power')).trim(), '', 'and carries no words');
  assert.equal(await page.getAttribute('#power', 'aria-label'), 'Sleep');
  assert.equal(await page.locator('#viz').count(), 0, 'no Visualizer button on the main screen');
  await expectText(page, '#go', 'Start');
  assert.equal(await page.getAttribute('#chart', 'data-steps'), '3');
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'idle.png') });
});

await scenario('adjusts values', {}, async ({ page, mock }) => {
  await page.click('#temp .plus');
  await expectText(page, '#temp .value', /^93\.5/);
  await until(() => mock.state.workflow.profile.steps.every((s) => s.temperature === 93.5), 'temperature reached the mock');
  await page.click('#dose .minus');
  await page.click('#yield .plus');
  await page.click('#grind .plus');
  await expectText(page, '#dose .value', /^17\.9/);
  await expectText(page, '#yield .value', /^36\.5/);
  await expectText(page, '#grind .value', '1.9');
  await until(() => mock.state.workflow.context.grinderSetting === '1.9' && mock.state.workflow.context.targetYield === 36.5, 'values reached the mock');
});

// The skin's own keypad: no system keyboard appears. `keys` is typed one key at a time ('<' is backspace).
const pad = async (page, keys, save = true) => {
  await page.waitForSelector('#pad:not([hidden])');
  for (const k of keys) await page.click(`#pad [data-key="${k === '<' ? 'back' : k}"]`);
  if (save) await page.click('#pad-save');
};
const roastedDaysAgo = (days) => (mock) => {
  const d = new Date(Date.now() - days * 86400000);
  mock.state.batches[0].roastDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00Z`;
};
await scenario('the water tank reading is calibrated from the settings menu', {}, async ({ page, mock }) => {
  await expectText(page, '#water b', '67%');
  await page.click('#settings');
  await page.click('#sheet [data-act="tank"]');
  await pad(page, '90');
  await expectText(page, '#water b', '90%');
  await expectText(page, '#sheet [data-act="tank"]', /물탱크 보정: 지금 90%/);
  await until(() => mock.state.store['de1-glass/tank']?.fullMm === 50.2, 'the calibration is stored');
});

await scenario('the level of the low-water warning is changed from the settings menu', {}, async ({ page, mock }) => {
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="refill"]', '물 부족 기준: 10 mm (지금 수위 45 mm)');
  await page.click('#sheet [data-act="refill"]');
  await pad(page, '2');
  await expectText(page, '#pad-note', /3–40/);
  assert.equal(mock.state.water.refillLevel, 10, 'nothing sent');
  await page.click('#pad-cancel');
  await page.click('#sheet [data-act="refill"]');
  await pad(page, '6');
  await expectText(page, '#sheet [data-act="refill"]', /기준: 6 mm/);
  assert.equal(mock.state.water.refillLevel, 6);
});

const hold = async (page, sel) => {
  const box = await page.locator(sel).first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(750);
  await page.mouse.up();
};

await scenario('flush, hot water and steam each open a small window of settings', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', 'Ready');
  await expectText(page, '#tool-flush small', '10 s, 6.0 mL/s');
  await expectText(page, '#tool-water small', '75 °C, 50 mL');
  await expectText(page, '#tool-steam small', '150 °C, 50 s');
  // flush: a tap opens the settings and starts nothing
  await page.click('#tool-flush');
  await expectText(page, '#sheet h2', '물흘리기 설정');
  assert.equal(mock.state.machine.state, 'idle');
  await page.click('#tool-duration');
  await expectText(page, '#pad-value', '10');
  await pad(page, '99');
  await expectText(page, '#pad-note', /1–60/);
  await pad(page, '<<5');
  await expectText(page, '#tool-duration b', '5초');
  await page.click('#tool-flow');
  await pad(page, '4.5');
  await expectText(page, '#tool-flow b', '4.5 mL/s');
  await noOverflow(page);
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#tool-flush small', '5 s, 4.5 mL/s');
  assert.deepEqual(mock.state.workflow.rinseData, { targetTemperature: 90, duration: 5, flow: 4.5 });
  // hot water
  await page.click('#tool-water');
  await expectText(page, '#sheet h2', '물공급 설정');
  await page.click('#tool-volume');
  await pad(page, '120');
  await expectText(page, '#tool-volume b', '120 mL');
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#tool-water small', '75 °C, 120 mL');
  // steam: the heater switch lives here too
  await page.click('#tool-steam');
  await expectText(page, '#sheet h2', '스팀 설정');
  await page.screenshot({ path: path.join(out, 'tools.png') });
  await page.click('#tool-heater');
  await expectText(page, '#tool-heater', /꺼짐/);
  assert.equal(mock.state.workflow.steamSettings.targetTemperature, 0);
  await page.click('#tool-targetTemperature');
  await pad(page, '160');
  await expectText(page, '#tool-heater', /켜짐/);
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#tool-steam small', '160 °C, 50 s');
});

await scenario('without group-head buttons the window can start and the button stops', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', 'Ready');
  await page.click('#tool-flush');
  await page.click('#tool-run');
  await expectText(page, '#go', 'Stop');
  await expectText(page, '#status b', 'Flushing');
  assert.equal(await page.locator('#tool-flush').isVisible(), false, 'one big button to stop it, in the same place');
  assert.equal(mock.state.machine.state, 'flush');
  assert.equal(await page.locator('#sheet').isHidden(), true);
  await page.click('#go');
  await expectText(page, '#go', 'Start');
  assert.equal(mock.state.machine.state, 'idle');
  assert.equal(await page.locator('#tool-flush').isVisible(), true);
});

await scenario('the chart shows the profile until a shot is pulled, and the goal weight is easy to read', {}, async ({ page }) => {
  await expectText(page, '#status b', 'Ready');
  assert.equal(await page.getAttribute('#chart', 'data-mode'), 'plan');
  await page.click('#go');
  await expectText(page, '#go', 'Stop');
  await until(async () => (await page.getAttribute('#chart', 'data-mode')) === 'running', 'chart switched to the shot');
  await expectText(page, '#r-weight small', 'of 36.0 g');
  const sizes = await page.evaluate(() => ['#r-time .value', '#r-weight .value', '#r-weight small'].map((q) => parseFloat(getComputedStyle(document.querySelector(q)).fontSize)));
  assert.ok(sizes[0] > 150 && sizes[1] > 150 && sizes[2] >= 20, `time, weight and goal are ${sizes}px`);
});

await scenario('pressing a button shows at once', {}, async ({ page }) => {
  for (const sel of ['#settings', '#grinder', '.tool', '.step .plus', '#go']) {
    const box = await page.locator(sel).first().boundingBox();
    const look = () => page.locator(sel).first().evaluate((n) => { const c = getComputedStyle(n); return `${c.backgroundColor}|${c.color}|${c.opacity}|${c.filter}`; });
    const before = await look();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const held = await look();
    await page.mouse.move(2, 2);   // slide off before letting go, so nothing is triggered
    await page.mouse.up();
    assert.notEqual(held, before, sel);
  }
});

await scenario('a shot above 10 bar is drawn whole: the scale grows to fit it', { peak: 11.5 }, async ({ page }) => {
  await page.click('#go');
  await until(async () => (await page.getAttribute('#chart', 'data-mode')) === 'running', 'chart switched to the shot');
  assert.equal(await page.getAttribute('#chart', 'data-top'), '10');
  await until(async () => (await ends(page)).pressure?.value > 10.5, 'pressure passes 10 bar', 8000);
  await until(async () => (await page.getAttribute('#chart', 'data-top')) === '12', 'the scale has grown');
});

await scenario('the power button puts the machine to sleep and shows a clock; a tap wakes it', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', 'Ready');
  assert.equal(await page.locator('#saver').isVisible(), false);
  await page.click('#power');
  await page.waitForSelector('#saver', { state: 'visible' });
  assert.equal(mock.state.machine.state, 'sleeping');
  await expectText(page, '#saver-time', /^\d\d:\d\d$/);
  await expectText(page, '#saver-date', /\d+월 \d+일 .요일/);
  // the same arrangement as Streamline's default: its dark Decent picture, the clock low in the middle
  assert.match(await page.locator('#saver').evaluate((n) => getComputedStyle(n).backgroundImage), /img\/saver-decent\.jpg/);
  const clock = await page.locator('#saver-time').boundingBox();
  assert.ok(clock.y > 1024 * 0.6, `clock sits low: ${clock.y}`);
  assert.ok(Math.abs(clock.x + clock.width / 2 - 683) < 40, 'clock is centred');
  await page.screenshot({ path: path.join(out, 'saver.png') });
  await page.click('#saver');
  await page.waitForSelector('#saver', { state: 'hidden' });
  await expectText(page, '#status b', 'Ready');
  assert.equal(mock.state.machine.state, 'idle');
});

await scenario('a missing scale can be looked for from the top row, and during a shot from the weight', { ghc: true }, async ({ page, mock }) => {
  await expectText(page, '#scale b', '0.0 g');
  mock.control.setScaleConnected(false);
  await expectText(page, '#scale b', 'Connect');
  await page.click('#scale');
  await expectText(page, '#scale b', '0.0 g');
  await expectText(page, '#notice', '저울이 연결되었습니다.');
  assert.equal(mock.state.scans, 1);
  mock.control.setMachineState('espresso');
  await until(async () => (await mode(page)) === 'running', 'a shot runs');
  mock.control.setScaleConnected(false);
  await expectText(page, '#r-weight small', 'Connect scale');
  await expectText(page, '#r-weight .value', '–');
  await page.click('#r-weight');
  await expectText(page, '#r-weight small', 'of 36.0 g');
});

await scenario('the settings menu can look for the scale and says when none is found', { scaleInReach: false }, async ({ page, mock }) => {
  mock.control.setScaleConnected(false);
  await expectText(page, '#scale b', 'Connect');
  await page.click('#settings');
  await page.click('#sheet [data-act="scale"]');
  await expectText(page, '#notice', /저울을 찾지 못했습니다/, 8000); // the skin waits a few seconds for the scale to report in
  assert.equal(mock.state.scans, 1);
});

await scenario('the DYE button opens the DYE2 plugin and tells it the way back', {}, async ({ page, mock }) => {
  await expectText(page, '#dye', 'DYE');
  await page.click('#dye');
  await page.waitForURL(/\/api\/v1\/plugins\/dye2\.reaplugin\/dashboard\?return=/);
  const back = new URL(page.url()).searchParams.get('return');
  assert.equal(back, `http://127.0.0.1:${mock.skinPort}/?apiPort=${mock.port}`);
});

await scenario('the DYE button says so when DYE2 is not installed', { dyePlugin: false }, async ({ page }) => {
  await page.click('#dye');
  await expectText(page, '#notice', /DYE2 플러그인이 없습니다/);
  assert.match(page.url(), /apiPort=/, 'stays on the skin');
});

await scenario('the settings menu shows and changes how the machine charges the tablet', {}, async ({ page, mock }) => {
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="charging"]', /태블릿 충전: 40–80% 사이로 유지/);
  await page.click('#sheet [data-act="charging"]');
  await expectText(page, '#sheet [data-act="charging"]', /태블릿 충전: 45–55% 사이로 유지/);
  await until(() => mock.state.settings.chargingMode === 'longevity', 'the rule reached the mock');
});

await scenario('handles a lost machine and sleep', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', 'Ready');
  mock.control.setMachineConnected(false);
  await expectText(page, '#status b', 'Disconnected');
  assert.equal(await page.locator('#go').isDisabled(), true);
  mock.control.setMachineConnected(true);
  await expectText(page, '#status b', 'Ready');
  mock.control.setMachineState('sleeping');
  await page.waitForSelector('#saver', { state: 'visible' }); // also when the machine was put to sleep elsewhere
  await page.click('#saver');
  await expectText(page, '#status b', 'Ready');
});

await scenario('reverts and explains when saving fails', { allowFailure: true }, async ({ page, mock }) => {
  mock.control.failNext(/workflow/);
  await page.click('#dose .plus');
  await expectText(page, '#notice', /저장하지 못했습니다/);
  await expectText(page, '#dose .value', /^18\.0/);
});

await scenario('works with nothing registered', { seed: 'empty' }, async ({ page, mock }) => {
  await expectText(page, '#bean b', /Add a bean/);
  await expectText(page, '#grinder b', 'None');
  await expectText(page, '#grind .value', '–');
  await expectText(page, '#status b', 'Ready');
  await page.click('#go');
  await until(() => mock.state.machine.state === 'espresso', 'shot started');
  await noOverflow(page);
});


const openBeanForm = async (page) => { await page.click('#bean'); await page.click('#sheet [data-add]'); };
await scenario('registers a bean through the dialog', {}, async ({ page, mock }) => {
  await openBeanForm(page);
  await page.fill('#bean-roaster', '리브레');
  await page.fill('#bean-name', '에티오피아 구지');
  await page.selectOption('#bean-roast', 'Light');
  await page.fill('#bean-date', '2026-11-20');
  await page.fill('#bean-country', '에티오피아');
  await page.fill('#bean-processing', 'washed');
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'bean-form.png') });
  await page.click('#bean-save');
  await expectText(page, '#bean b', '에티오피아 구지');
  assert.equal(mock.state.beans.at(-1).country, '에티오피아');
  assert.equal(mock.state.batches.at(-1).roastDate, '2026-11-20T00:00:00Z');
  await hold(page, '#bean');
  await page.click('#sheet [data-act="edit"]');
  assert.equal(await page.inputValue('#bean-date'), '2026-11-20');
  assert.equal(await page.inputValue('#bean-processing'), 'washed');
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#about', /^리브레, day \d+$/);
  assert.equal(mock.state.workflow.context.coffeeName, '에티오피아 구지 (Light)');
  assert.equal(await page.locator('#sheet').isHidden(), true);
});

await scenario('keeps the bean form above the on-screen keyboard', {}, async ({ page }) => {
  await openBeanForm(page);
  const bottom = await page.locator('#bean-save').evaluate((n) => n.getBoundingClientRect().bottom / innerHeight);
  assert.ok(bottom < 0.55, `save button sits at ${Math.round(bottom * 100)}% of the screen height`);
});

await scenario('refuses a bean without a name', {}, async ({ page, mock }) => {
  await openBeanForm(page);
  await page.fill('#bean-roaster', '리브레');
  await page.click('#bean-save');
  assert.equal(await page.locator('#sheet').isVisible(), true);
  assert.equal(mock.state.beans.length, 3);
  await page.click('#sheet [data-act="cancel"]');
  assert.equal(await page.locator('#sheet').isHidden(), true);
});

const withNotes = (mock) => {
  const leva = mock.state.profiles.find((p) => p.profile.title.includes('LM Leva'));
  leva.profile.notes = 'Fill gently, soak at low pressure,\nthen ramp to 8 bar and decline.';
};

await scenario('the profile list shows the tapped profile\'s graph and notes before using it', { prepare: withNotes }, async ({ page, mock }) => {
  const before = mock.state.workflow.profile.title;
  await page.click('#profile');
  await expectText(page, '#pp-title', before); // the current profile is shown first
  await page.click('#sheet .item:has-text("LM Leva")');
  await expectText(page, '#pp-title', "Damian's LM Leva");
  await expectText(page, '#pp-notes', /soak at low pressure/);
  assert.equal(await page.locator('#pp-notes').evaluate((n) => getComputedStyle(n).whiteSpace), 'pre-line');
  await expectText(page, '#pp-facts', /88\.0°C/);
  await expectText(page, '#pp-facts', /37\.0 g/);
  await expectText(page, '#pp-facts', /단계 4개/);
  await expectText(page, '#pp-facts', /약 45초/);
  await expectText(page, '#pp-key', /압력[\s\S]*유량[\s\S]*온도 ÷10/);
  assert.equal(mock.state.workflow.profile.title, before, 'looking does not load it');
  const drawn = await page.locator('#pp-graph').evaluate((c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n; });
  assert.ok(drawn > 500, `graph drawn (${drawn} px)`);
  const list = await page.locator('#sheet .list').boundingBox();
  const pane = await page.locator('#pp').boundingBox();
  assert.ok(pane.x >= list.x + list.width - 1, 'the pane sits right of the list');
  const panel = await page.locator('#sheet .panel').evaluate((n) => { const r = n.getBoundingClientRect(); return [r.right, r.bottom, innerWidth, innerHeight]; });
  assert.ok(panel[0] <= panel[2] && panel[1] <= panel[3], `panel fits the screen ${panel}`);
  await page.screenshot({ path: path.join(out, 'profile-preview.png') });
  await page.click('#sheet .item:has-text("Filter 3")');
  await expectText(page, '#pp-notes', '설명이 없어요.');
  await page.click('#sheet .item:has-text("LM Leva")');
  await page.click('#pp-use');
  await expectText(page, '#profile b', "Damian's LM Leva");
  assert.equal(mock.state.workflow.profile.title, "Damian's LM Leva");
});

await scenario('picks another profile', {}, async ({ page, mock }) => {
  await page.click('#profile');
  await page.click('#sheet .item:has-text("LM Leva")');
  await page.click('#sheet .item:has-text("LM Leva")'); // a second tap on the shown profile uses it
  await expectText(page, '#profile b', "Damian's LM Leva");
  await expectText(page, '#temp .value', /^88\.0/);
  await expectText(page, '#yield .value', /^37\.0/);
  assert.equal(await page.getAttribute('#chart', 'data-steps'), '4');
  assert.equal(mock.state.workflow.profile.title, "Damian's LM Leva");
});

await scenario('adds a grinder with its own step', {}, async ({ page, mock }) => {
  await page.click('#grinder');
  await page.click('#sheet [data-act="add-grinder"]');
  await page.fill('#grinder-model', 'Niche Zero');
  await page.click('#grinder-step');
  await pad(page, '1');
  await page.click('#grinder-save');
  await expectText(page, '#grinder b', 'Niche Zero');
  await page.click('#grind .plus');
  await expectText(page, '#grind .value', '2.8');
  assert.equal(mock.state.grinders.at(-1).settingSmallStep, 1);
});

await scenario('edits a grinder to fix the step of +/-', {}, async ({ page, mock }) => {
  await page.click('#grinder');
  await page.click('#sheet [data-edit="grinder-1"]');
  assert.equal(await page.inputValue('#grinder-model'), 'OZIK BOLD MK2');
  await expectText(page, '#grinder-step b', '0.1');
  await page.click('#grinder-step');
  await pad(page, '0.5');
  await page.click('#grinder-save');
  await expectText(page, '#grinder b', 'OZIK BOLD MK2');
  const before = Number(await text(page, '#grind .value'));
  await page.click('#grind .plus');
  await expectText(page, '#grind .value', String(before + 0.5));
  assert.equal(mock.state.grinders[0].settingSmallStep, 0.5);
  assert.equal(mock.state.grinders.length, 1, 'edited, not added');
});

await scenario('removes a grinder after asking', {}, async ({ page, mock }) => {
  await page.click('#grinder');
  await page.click('#sheet [data-remove="grinder-1"]');
  await expectText(page, '#sheet h2', /OZIK BOLD MK2/);
  await page.click('#sheet [data-act="cancel"]');
  assert.equal(mock.state.grinders[0].archived, false, 'cancel keeps it');
  await page.click('#grinder');
  await page.click('#sheet [data-remove="grinder-1"]');
  await page.click('#grinder-remove');
  await expectText(page, '#grinder b', 'None');
  assert.equal(mock.state.grinders[0].archived, true);
  await page.click('#grinder');
  assert.equal(await page.locator('#sheet [data-remove]').count(), 0);
});

await scenario('settings offers the dashboard when the settings plugin is missing', {}, async ({ page }) => {
  const url = page.url();
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="dashboard"]', /대시보드/);
  assert.equal(await page.locator('#sheet [data-act="settings"]').count(), 0);
  await page.click('#sheet [data-act="dashboard"]');
  await expectText(page, '#notice', /Decaid 앱 안에서만/);
  assert.equal(page.url(), url);
});

await scenario('settings offers its screen when the plugin is loaded', { settingsPlugin: true }, async ({ page }) => {
  await page.click('#settings');
  assert.equal(await page.locator('#sheet [data-act="settings"]').count(), 1);
});

await scenario('Visualizer settings open from the settings menu', {}, async ({ page, mock }) => {
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="visualizer"]', 'Visualizer: 자동 업로드 켜짐');
  await page.click('#sheet [data-act="visualizer"]');
  await expectText(page, '#sheet h2', 'Visualizer');
  assert.equal(await page.inputValue('#viz-user'), 'me@example.com');
  assert.equal(await page.getAttribute('#viz-pass', 'placeholder'), '저장되어 있음 (바꿀 때만 입력)');
  await page.click('#viz-auto');
  await page.fill('#viz-user', 'you@example.com');
  await page.click('#viz-save');
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="visualizer"]', 'Visualizer: 자동 업로드 꺼짐');
  assert.deepEqual(mock.state.visualizer, { AutoUpload: false, Username: 'you@example.com', Password: 'secret' });
});

await scenario('Visualizer settings explain a refusal', { protect: true, allowFailure: true }, async ({ page, mock }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="visualizer"]');
  await page.click('#viz-auto');
  await page.click('#viz-save');
  await expectText(page, '#viz-note', /Plugins/);
  assert.equal(mock.state.visualizer.AutoUpload, true);
});

await scenario('typing a value after tapping the number', {}, async ({ page, mock }) => {
  await page.click('#dose .mid');
  await expectText(page, '#pad-value', '18.0');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'BODY', 'nothing is focused, so no system keyboard');
  await pad(page, '17.3');
  await expectText(page, '#dose .value', /^17\.3/);
  await until(() => mock.state.workflow.context.targetDoseWeight === 17.3, 'dose reached the mock');
  await page.click('#temp .mid');
  await page.click('#pad [data-key="+"]');
  await expectText(page, '#pad-value', '93.5');
  await page.screenshot({ path: path.join(out, 'pad.png') });
  await pad(page, '94');
  await expectText(page, '#temp .value', /^94\.0/);
  await page.click('#grind .mid');
  await pad(page, '2.25');
  await expectText(page, '#grind .value', '2.25');
  await page.click('#yield .mid');
  await pad(page, '<<<<');
  assert.equal(await page.locator('#pad').isVisible(), true);
  await expectText(page, '#pad-note', /숫자/);
  await noOverflow(page);
  await page.click('#pad-cancel');
  assert.equal(await page.locator('#pad').isHidden(), true);
  await expectText(page, '#yield .value', /^36\.0/);
});

const manyProfiles = (mock) => {
  const base = mock.state.profiles[0].profile;
  for (let i = 1; i <= 80; i++) mock.state.profiles.push({ id: `extra-${i}`, profile: { ...base, title: `Extra Profile ${String(i).padStart(2, '0')}` } });
};

await scenario('a long profile list scrolls inside the screen and can be searched', { prepare: manyProfiles }, async ({ page, mock }) => {
  await page.click('#profile');
  assert.equal(await page.locator('#sheet .item').count(), 83);
  const box = await page.locator('#sheet .panel').evaluate((n) => { const r = n.getBoundingClientRect(); return [r.bottom, innerHeight]; });
  assert.ok(box[0] <= box[1], `panel ends at ${box[0]} of ${box[1]}`);
  const list = await page.locator('#sheet .list').evaluate((n) => [n.scrollHeight, n.clientHeight]);
  assert.ok(list[0] > list[1], 'the list scrolls');
  await page.locator('#sheet .item:has-text("Extra Profile 80")').scrollIntoViewIfNeeded();
  assert.equal(await page.locator('#sheet .item:has-text("Extra Profile 80")').isVisible(), true);
  await page.fill('#list-search', 'profile 07');
  assert.equal(await page.locator('#sheet .item:visible').count(), 1);
  await page.click('#sheet .item:visible');
  await page.click('#pp-use');
  await expectText(page, '#profile b', 'Extra Profile 07');
});

await scenario('the menu no longer offers the simulated machine and scale', {}, async ({ page }) => {
  await page.click('#settings');
  await page.waitForSelector('#sheet [data-act="scale"]');
  assert.equal(await page.locator('#sheet [data-act="simulate"]').count(), 0);
});

await scenario('a grinder step can be a decimal, typed with a dot or a comma', {}, async ({ page, mock }) => {
  await page.click('#grinder');
  await page.click('#sheet [data-act="add-grinder"]');
  await page.fill('#grinder-model', 'EK43');
  await page.click('#grinder-step');
  await pad(page, '0');
  await expectText(page, '#pad-note', /0보다 큰/);
  await pad(page, '.25');
  await expectText(page, '#grinder-step b', '0.25');
  await page.click('#grinder-save');
  await expectText(page, '#grinder b', 'EK43');
  assert.equal(mock.state.grinders.at(-1).settingSmallStep, 0.25);
  await page.click('#grind .mid');
  await pad(page, '7.5');
  await page.click('#grind .plus');
  await expectText(page, '#grind .value', '7.75');
});

const openEditor = async (page) => {
  await page.click('#profile');
  await page.click('#pp-copy');
  await page.waitForSelector('#editor:not([hidden])');
};
const knob = (page, name) => page.locator(`#editor [data-knob="${name}"]`);
const press1 = async (page, loc) => { await loc.dispatchEvent('pointerdown', { button: 0 }); await page.dispatchEvent('body', 'pointerup'); };

await scenario('the profile editor keeps the classic layout', {}, async ({ page }) => {
  await openEditor(page);
  assert.equal(await page.locator('#ed-list .ed-step').count(), 3);
  await expectText(page, '#ed-list .ed-step.on', /1\. 프리인퓨전/);
  const titles = await page.locator('#ed-panels .ed-panel h3').allInnerTexts();
  assert.deepEqual(titles.map((t) => t.trim()), ['1: 온도', '2: 유량 목표', '3: 최대', '4: 다음 단계로 넘어가는 조건']);
  // left column: steps above the graph; right: a 2 x 2 grid of panels
  const box = async (sel) => page.locator(sel).first().boundingBox();
  const [steps, graph, p1, p2, p3] = [await box('#ed-steps'), await box('#ed-graph'), await box('#ed-panels .ed-panel:nth-child(1)'), await box('#ed-panels .ed-panel:nth-child(2)'), await box('#ed-panels .ed-panel:nth-child(3)')];
  assert.ok(steps.y < graph.y && steps.x < p1.x, 'steps top-left, graph below them');
  assert.ok(p1.x < p2.x && Math.abs(p1.y - p2.y) < 2 && p3.y > p1.y, 'panels 1 and 2 side by side, 3 below');
  assert.equal(await page.inputValue('#ed-title'), 'Turbo Shot (수정)');
  await expectText(page, knob(page, 'temperature').locator('.k-value'), '93.0°C');
  await expectText(page, knob(page, 'goal').locator('.k-value'), '4.0 mL/s');
  await expectText(page, knob(page, 'limiter').locator('.k-value'), '끔');
  await expectText(page, knob(page, 'seconds').locator('.k-value'), '5초');
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'editor.png') });
  await page.click('#ed-cancel');
  assert.equal(await page.locator('#editor').isHidden(), true);
  await expectText(page, '#profile b', 'Turbo Shot');
});

await scenario('the profile editor changes steps and saves a new profile', {}, async ({ page, mock }) => {
  await openEditor(page);
  await page.click('#ed-list .ed-step:nth-child(2)');
  await expectText(page, '#ed-panels .ed-panel:nth-child(2) h3', '2: 압력 목표');
  await press1(page, knob(page, 'goal').locator('.k-plus'));
  await expectText(page, knob(page, 'goal').locator('.k-value'), '9.1 bar');
  await knob(page, 'goal').locator('.k-value').click();
  await pad(page, '7.5');
  await expectText(page, knob(page, 'goal').locator('.k-value'), '7.5 bar');
  await knob(page, 'transition').locator('.k-value').click();
  await expectText(page, knob(page, 'transition').locator('.k-value'), '부드럽게');
  await knob(page, 'sensor').locator('.k-value').click();
  await expectText(page, knob(page, 'sensor').locator('.k-value'), '물');
  await page.click('#ed-panels [data-pump="flow"]');
  await expectText(page, '#ed-panels .ed-panel:nth-child(2) h3', '2: 유량 목표');
  await page.click('#ed-panels [data-pump="pressure"]');
  await expectText(page, knob(page, 'goal').locator('.k-value'), '6.0 bar');
  // move on if
  await page.click('#ed-exit-on');
  await expectText(page, knob(page, 'pressure_over').locator('.k-value'), '4.0 bar');
  await press1(page, knob(page, 'flow_under').locator('.k-plus'));
  await expectText(page, knob(page, 'flow_under').locator('.k-value'), '2.1 mL/s');
  await expectText(page, knob(page, 'pressure_over').locator('.k-value'), '-');
  // steps
  await page.click('#ed-add');
  assert.equal(await page.locator('#ed-list .ed-step').count(), 4);
  await expectText(page, '#ed-list .ed-step.on', /3\. 새 단계/);
  await page.fill('#ed-step-name', '감압');
  await expectText(page, '#ed-list .ed-step.on', /3\. 감압/);
  await page.click('#ed-list .ed-step:nth-child(4)');
  await page.click('#ed-del');
  assert.equal(await page.locator('#ed-list .ed-step').count(), 3);
  // limits tab
  await page.click('#ed-tab-limits');
  await expectText(page, knob(page, 'target_weight').locator('.k-value'), '36.0 g');
  await press1(page, knob(page, 'target_volume').locator('.k-plus'));
  await expectText(page, knob(page, 'target_volume').locator('.k-value'), '1 mL');
  await page.click('#ed-tab-steps');
  // a built-in profile cannot be overwritten
  await page.fill('#ed-title', 'Turbo Shot');
  await page.click('#ed-ok');
  await expectText(page, '#ed-error', /다른 이름/);
  await page.fill('#ed-title', '내 터보');
  await page.click('#ed-ok');
  await expectText(page, '#profile b', '내 터보');
  await until(() => page.locator('#editor').isHidden(), 'closed once it is stored'); // the name changes before the answer is in
  const saved = mock.state.workflow.profile;
  assert.equal(saved.steps.length, 3);
  assert.deepEqual([saved.steps[1].pressure, saved.steps[1].transition, saved.steps[1].sensor], [6, 'smooth', 'water']);
  assert.deepEqual(saved.steps[1].exit, { type: 'flow', condition: 'under', value: 2.1 });
  assert.equal(saved.steps[2].name, '감압');
  assert.equal(saved.target_volume, 1);
  assert.equal(mock.state.profiles[0].profile.steps.length, 3);
  assert.equal(mock.state.profiles[0].profile.steps[1].pressure, 9, 'the built-in profile is untouched');
  assert.equal(await page.getAttribute('#chart', 'data-steps'), '3');
});

// Decaid's "Traditional lever machine": a classic pressure profile, sent with numbers as the API does.
const BASIC = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/basic-profiles.json'), 'utf8'));
const numbers = (v) => (Array.isArray(v) ? v.map(numbers) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, numbers(x)]))
  : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v);
const useLever = async (page, mock) => {
  const profile = { version: '2', author: 'Decent', notes: '', beverage_type: 'espresso', ...numbers(BASIC.Traditional_lever_machine) };
  mock.state.profiles.push({ id: 'lever', profile, isDefault: true });
  mock.state.workflow.profile = structuredClone(profile);
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  await page.click('#profile');
  await page.click('#pp-copy');
  await page.waitForSelector('#simple:not([hidden])');
};
const slValue = (page, key) => page.locator(`#simple .sl-value[data-key="${key}"]`);
const dragTo = async (page, key, fx, fy) => { // drag a slider's thumb to a point of its track (0–1 each way)
  const thumb = await page.locator(`#simple .sl[data-key="${key}"] .sl-thumb`).boundingBox();
  const track = await page.locator(`#simple .sl[data-key="${key}"]`).boundingBox();
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * fx, track.y + track.height * fy, { steps: 6 });
  await page.mouse.up();
};

await scenario('a lever profile opens the simple editor with the classic panels', {}, async ({ page, mock }) => {
  await useLever(page, mock);
  assert.equal(await page.locator('#editor').isHidden(), true, 'not the advanced editor');
  const titles = await page.locator('#sp-panels .sp-panel h3').allInnerTexts();
  assert.deepEqual(titles.map((t) => t.trim()), ['1: 예열', '2: 올리고 유지', '3: 내리기', '4: 무게에서 정지']);
  await expectText(page, '#simple [data-kind="pressure"].on', '압력');
  const want = { 'pre.seconds': '20초', 'pre.flow': '8.0 mL/s', 'pre.pressure': '4.0 bar', 'hold.seconds': '8초', 'hold.goal': '9.0 bar', 'hold.limit': '끔', 'decline.seconds': '27초', 'decline.goal': '0.0 bar', weight: '36.0 g', temperature: '92.0°C' };
  for (const [key, value] of Object.entries(want)) await expectText(page, slValue(page, key), value);
  const box = async (sel) => page.locator(sel).first().boundingBox();
  const holdGoal = await box('#simple .sl[data-key="hold.goal"]');
  const holdTime = await box('#simple .sl[data-key="hold.seconds"]');
  assert.ok(holdGoal.height > holdGoal.width, 'the goal slider stands upright');
  assert.ok(holdTime.width > holdTime.height, 'the time slider lies flat');
  const preFlow = await box('#simple .sl[data-key="pre.flow"]');
  assert.ok(preFlow.width > preFlow.height, 'on a pressure profile the preinfusion flow lies flat');
  const [graph, p1, p2, p3, p4] = [await box('#sp-graph'), await box('#sp-panels .sp-panel:nth-child(1)'), await box('#sp-panels .sp-panel:nth-child(2)'), await box('#sp-panels .sp-panel:nth-child(3)'), await box('#sp-panels .sp-panel:nth-child(4)')];
  assert.ok(graph.y + graph.height <= p1.y, 'graph above the panels');
  assert.ok(p1.x < p2.x && p2.x < p3.x && Math.abs(p1.y - p3.y) < 2, 'panels 1–3 in a row');
  assert.ok(p4.y >= p3.y, 'panel 4 under or beside panel 3');
  assert.equal(await page.inputValue('#sp-title'), 'Traditional lever machine (수정)');
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'simple-editor.png') });
  await page.click('#sp-cancel');
  assert.equal(await page.locator('#simple').isHidden(), true);
});

await scenario('the simple editor\'s sliders, keypad and kind switch save new steps', {}, async ({ page, mock }) => {
  await useLever(page, mock);
  await dragTo(page, 'hold.goal', 0.5, -0.5);
  await expectText(page, slValue(page, 'hold.goal'), '12.0 bar');
  await dragTo(page, 'hold.seconds', 0.5, 0.5);
  await expectText(page, slValue(page, 'hold.seconds'), '30초');
  await slValue(page, 'hold.goal').click();
  await pad(page, '8.5');
  await expectText(page, slValue(page, 'hold.goal'), '8.5 bar');
  await page.click('#sp-temp-up');
  await expectText(page, slValue(page, 'temperature'), '92.5°C');
  await page.fill('#sp-title', '내 레버');
  await page.click('#sp-ok');
  await expectText(page, '#profile b', '내 레버');
  assert.equal(await page.locator('#simple').isHidden(), true);
  const saved = mock.state.workflow.profile;
  assert.equal(saved.legacy_profile_type, 'settings_2a');
  assert.deepEqual(saved.steps.map((s) => [s.pump, s.seconds, s.pump === 'flow' ? s.flow : s.pressure]), [['flow', 2, 8], ['flow', 18, 8], ['pressure', 3, 8.5], ['pressure', 27, 8.5], ['pressure', 27, 0]]);
  assert.ok(saved.steps.every((s) => s.temperature === 92.5));
  // the saved profile opens simple again; switch it to flow, then hand it to the advanced editor
  await page.click('#profile');
  await page.click('#pp-edit');
  await page.waitForSelector('#simple:not([hidden])');
  await page.click('#simple [data-kind="flow"]');
  await expectText(page, '#sp-panels .sp-panel:nth-child(2) h3', '2: 유지');
  await expectText(page, slValue(page, 'hold.goal'), '2.0 mL/s');
  await expectText(page, slValue(page, 'hold.limit'), '끔');
  const preFlow = await page.locator('#simple .sl[data-key="pre.flow"]').boundingBox();
  assert.ok(preFlow.height > preFlow.width, 'on a flow profile the preinfusion flow stands upright');
  await page.click('#sp-advanced');
  await page.waitForSelector('#editor:not([hidden])');
  assert.equal(await page.locator('#simple').isHidden(), true);
  assert.equal(await page.locator('#ed-list .ed-step').count(), 4);
  await expectText(page, '#ed-list .ed-step:nth-child(3)', /3\. hold/);
  assert.equal(await page.inputValue('#ed-title'), '내 레버');
  // reshaped in the advanced editor, it no longer claims to be a classic profile
  await page.click('#ed-add');
  await page.click('#ed-ok');
  await until(async () => mock.state.workflow.profile.steps.some((s) => s.name === '새 단계'), 'saved with the added step');
  assert.equal(mock.state.workflow.profile.legacy_profile_type, undefined);
});

const withOwn = (mock) => {
  const own = structuredClone(mock.state.profiles[0]);
  own.id = 'own'; own.isDefault = false; own.profile.title = '내 원본'; own.profile.steps[0].seconds = 11;
  mock.state.profiles.push(own);
};
const mixedProfiles = (mock) => {
  const [turbo] = mock.state.profiles;
  for (const p of mock.state.profiles) p.isDefault = true;
  const add = (id, title, change) => { const p = structuredClone(turbo.profile); p.title = title; change(p); mock.state.profiles.push({ id, isDefault: false, visibility: 'visible', profile: p }); };
  add('mine-same', 'B. Pressure / Fast one', (p) => { p.target_weight = 41; });         // brews like Turbo Shot
  add('mine-name', 'D. Filter / Filter 3', (p) => { p.steps[0].seconds = 13; });        // too short a name to count
  add('mine-lm', "C. Lever / Damian's LM Leva", (p) => { p.steps[0].seconds = 14; });   // the name of a built-in one
  add('mine-only', 'A. Advanced / Only mine', (p) => { p.steps[0].seconds = 15; });
};
await scenario('profiles can be sorted out: own, built-in, overlapping; hidden ones come back', { prepare: mixedProfiles }, async ({ page, mock }) => {
  const ids = () => page.locator('#sheet .list .item').evaluateAll((ns) => ns.map((n) => n.dataset.id));
  const vis = (id) => mock.state.profiles.find((p) => p.id === id).visibility ?? 'visible';
  const filter = (name) => page.click(`#pp-filter [data-filter="${name}"]`);
  await page.click('#profile');
  assert.equal((await ids()).length, 7);
  await filter('own');
  assert.deepEqual((await ids()).sort(), ['mine-lm', 'mine-name', 'mine-only', 'mine-same']);
  await filter('default');
  assert.equal((await ids()).length, 3);
  // overlapping ones stand together, and the pane says why
  await filter('twins');
  assert.equal((await ids()).length, 4);
  await page.click('#sheet .item[data-id="mine-same"]');
  await expectText(page, '#pp-twin', /Turbo Shot.*추출 단계가 같/);
  await page.click('#sheet .item[data-id="mine-lm"]');
  await expectText(page, '#pp-twin', /LM Leva.*이름이 같/);
  await page.screenshot({ path: path.join(out, 'profile-twins.png') });
  // hide the one shown
  await page.click('#pp-hide');
  await until(() => vis('mine-lm') === 'hidden', 'hidden in Decaid');
  await until(async () => (await ids()).length === 2, 'its twin has nothing to overlap with any more');
  assert.equal(await page.locator('#sheet').isVisible(), true, 'the list stays open');
  // the one in use cannot be hidden
  await filter('all');
  await page.click('#sheet .item.on');
  await page.click('#pp-hide');
  await expectText(page, '#notice', /지금 쓰는 프로파일/);
  assert.equal(vis(await page.locator('#sheet .item.on').getAttribute('data-id')), 'visible');
  // several at once
  await page.click('#pp-many');
  await filter('own');
  await page.click('#sheet .item[data-id="mine-only"]');
  await page.click('#sheet .item[data-id="mine-name"]');
  await expectText(page, '#pp-apply', '2개 숨기기');
  await page.screenshot({ path: path.join(out, 'profile-many.png') });
  await page.click('#pp-apply');
  await until(() => vis('mine-only') === 'hidden' && vis('mine-name') === 'hidden', 'both hidden');
  await until(async () => (await ids()).join() === 'mine-same', 'they left the list');
  // and back
  await filter('hidden');
  await until(async () => (await ids()).length === 3, 'the hidden ones are listed');
  assert.equal(await page.locator('#pp-use').isVisible(), false, 'a hidden one is not used from here');
  await page.click('#pp-all');
  await expectText(page, '#pp-apply', '3개 다시 보이기');
  await page.click('#pp-apply');
  await until(() => ['mine-only', 'mine-name', 'mine-lm'].every((id) => vis(id) === 'visible'), 'shown again');
  await until(async () => (await ids()).length === 0, 'nothing hidden is left');
  await filter('all');
  assert.equal((await ids()).length, 7);
  const panel = await page.locator('#sheet .panel').evaluate((n) => { const r = n.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; });
  assert.ok(panel, 'fits the screen');
});

await scenario('flow calibration as in GFC: line up the flow with the weight of a past shot, then save', { prepare: calShots }, async ({ page, mock }) => {
  await until(async () => (await page.locator('#power').count()) === 1, 'ready');
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-title', 'Turbo Shot');
  await expectText(page, '#fc-value', '×0.95');
  const picture = () => page.locator('#fc-graph').evaluate((c) => c.toDataURL());
  // the lines themselves are there: count the pixels in each colour, and see where the flow line lies
  const inks = () => page.locator('#fc-graph').evaluate((c) => {
    const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const near = (i, [r, g, b]) => data[i + 3] > 200 && Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) < 30;
    const found = {};
    for (const [name, rgb] of Object.entries({ pressure: [14, 122, 80], flow: [28, 105, 168], weight: [143, 92, 44] })) {
      let count = 0, sum = 0;
      for (let y = 0; y < height; y++) for (let x = Math.round(width / 2); x < width; x++) if (near((y * width + x) * 4, rgb)) { count++; sum += y / height; }
      found[name] = { count, y: sum / count };
    }
    return found;
  });
  const first = await inks();
  for (const name of ['pressure', 'flow', 'weight']) assert.ok(first[name].count > 200, `${name} is drawn (${first[name].count})`);
  const before = await picture();
  await expectText(page, '#fc-match', /유량이 1\d% 높아요/);
  for (let i = 0; i < 14; i++) await page.click('#fc-minus');
  await expectText(page, '#fc-match', /일치/);
  await expectText(page, '#fc-match', /차이 [01]%/);
  await expectText(page, '#fc-means', /유량 2\.\d\d.*저울 2\.\d\d/);
  await expectText(page, '#fc-value', '×0.81');
  assert.notEqual(await picture(), before, 'the flow line moves');
  const second = await inks();
  assert.ok(second.flow.y > first.flow.y, 'a lower value draws the flow lower');
  assert.ok(Math.abs(second.weight.y - second.flow.y) < Math.abs(first.weight.y - first.flow.y), 'and here closer to the weight');
  assert.deepEqual(mock.state.flowWrites, [], 'trying values leaves the machine alone');
  for (const [width, height] of [[1280, 800], [1024, 768], [1366, 1024]]) {
    await page.setViewportSize({ width, height });
    const fits = await page.locator('#sheet .panel').evaluate((n) => { const r = n.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && n.scrollHeight <= n.clientHeight + 1 && n.scrollWidth <= n.clientWidth + 1; });
    assert.ok(fits, `fits at ${width}`);
    const plus = await page.locator('#fc-plus').boundingBox();
    assert.ok(plus.width >= 44 && plus.height >= 44, 'large enough to touch');
    const box = await page.locator('.fc-step').boundingBox();
    assert.ok(Math.abs(box.x + box.width - plus.x - plus.width) < 4, 'the + stands at the end of its box');
    assert.ok((await page.locator('#fc-graph').boundingBox()).height > height * .35, 'the graph is the main thing');
  }
  await page.screenshot({ path: path.join(out, 'flow-cal.png') });
  await page.click('#fc-own');
  await until(() => mock.state.flowCal === 0.81, 'on the machine');
  await expectText(page, '#fc-now', /이 프로파일 ×0\.81/);
  await expectText(page, '#fc-now', /기본값 ×0\.95/);
  // an older shot, of another profile
  await page.click('#fc-older');
  await expectText(page, '#fc-title', "Damian's LM Leva");
  await expectText(page, '#fc-used', /×0\.90/);
  await page.click('#fc-value');
  await page.waitForSelector('.pad');
  await page.keyboard.press('Escape').catch(() => {});
});
await scenario('flow calibration: a shot without weight cannot be used, and the plugin is not fought with', { prepare: calShots }, async ({ page, mock }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-title', 'Turbo Shot');
  await page.click('#fc-older'); await expectText(page, '#fc-title', /LM Leva/);
  await page.click('#fc-older');
  await expectText(page, '#fc-note', /무게 기록이 없/);
  await expectText(page, '#fc-match', '무게 기록이 없어요');
  assert.equal(await page.locator('#fc-own').isDisabled(), true);
  assert.equal(await page.locator('#fc-older').isDisabled(), true);
  mock.state.plugins.push({ id: 'auto-flow-cal.reaplugin', loaded: true }); mock.state.autoFlowCal = { Enabled: true };
  await page.click('#sheet [data-act="close"]');
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-note', /플러그인/);
  assert.equal(await page.locator('#fc-all').isDisabled(), true);
  // its own page is one tap away
  const asked = page.waitForRequest(/auto-flow-cal\.reaplugin\/ui\?backName=/);
  await page.click('#fc-auto');
  await asked;
});
await scenario('flow calibration: with the automatic plugin there but off, its button says where to turn it on', { prepare: (mock) => {
  calShots(mock);
  mock.state.plugins.push({ id: 'auto-flow-cal.reaplugin', loaded: true, settings: { Enabled: { type: 'boolean', default: false } } }); mock.state.autoFlowCal = {};
} }, async ({ page }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-match', /높아요/);
  await page.click('#fc-auto');
  await expectText(page, '#fc-note', /Plugins.*Auto Flow Calibration.*Allow machine control.*Settings.*Enable flow calibration/);
  assert.equal(await page.locator('#fc-own').isDisabled(), false, 'by hand still works');
  for (const [width, height] of [[1024, 768], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.locator('#sheet .panel').evaluate((n) => n.scrollHeight <= n.clientHeight + 1 && n.scrollWidth <= n.clientWidth + 1), `fits at ${width}`);
    await expectText(page, '#fc-note', /Enable flow calibration/);
  }
});
await scenario('flow calibration opens on the latest shot that can be compared', { prepare: (mock) => {
  calShots(mock);
  const [good, older, unweighed] = mock.state.shots;
  const now = (shot, minutes) => ({ ...shot, id: `${shot.id}-${minutes}`, timestamp: new Date(Date.now() - minutes * 60e3).toISOString() });
  mock.state.shots = [now(unweighed, 1), { ...now(good, 2), measurements: good.measurements.slice(0, 48) }, good, older];
} }, async ({ page }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-match', /유량이 1\d% 높아요/);
  assert.equal(await page.locator('#fc-newer').isDisabled(), false, 'the newer ones can still be looked at');
  await page.click('#fc-newer');
  await expectText(page, '#fc-match', '비교할 구간이 짧아요');
  await page.click('#fc-newer');
  await expectText(page, '#fc-match', '무게 기록이 없어요');
});
await scenario('flow calibration with nothing but unusable shots shows the latest and the reason', { prepare: (mock) => { calShots(mock); mock.state.shots = [mock.state.shots[2]]; } }, async ({ page }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-title', 'Turbo Shot');
  await expectText(page, '#fc-match', '무게 기록이 없어요');
});
await scenario('flow calibration: shots of the old app show how far they were off, but cannot be adjusted', { prepare: (mock) => {
  calShots(mock);
  mock.state.shots = mock.state.shots.map((shot) => ({ ...shot, id: `de1app-${shot.id}`, workflow: { profile: shot.workflow.profile } }));
} }, async ({ page }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-match', /그때 유량이 17% 높았어요/);
  await expectText(page, '#fc-means', /유량 2\.40.*저울 2\.0\d/);
  await expectText(page, '#fc-note', /새로 내린 추출/);
  for (const id of ['fc-minus', 'fc-plus', 'fc-value', 'fc-own', 'fc-all']) assert.equal(await page.locator(`#${id}`).isDisabled(), true, id);
  await page.screenshot({ path: path.join(out, 'flow-cal-old.png') });
});
await scenario('flow calibration prefers a shot that can be adjusted over a newer one that can only be looked at', { prepare: (mock) => {
  calShots(mock);
  const [good, older] = mock.state.shots;
  mock.state.shots = [{ ...good, id: 'de1app-1', workflow: { profile: { title: 'Old one' } } }, older];
} }, async ({ page }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-title', "Damian's LM Leva");
  await expectText(page, '#fc-match', /^유량이/);
  assert.equal(await page.locator('#fc-own').isDisabled(), false);
});
await scenario('flow calibration reads no more shots than it needs', { prepare: (mock) => {
  calShots(mock);
  const good = mock.state.shots[0];
  const old = (n) => ({ ...good, id: `de1app-${n}`, workflow: { profile: { title: `Old ${n}` } } });
  mock.state.shots = [old(1), old(2), old(3), old(4), good, old(5)];
} }, async ({ page }) => {
  const read = [];
  page.on('request', (r) => { const m = r.url().match(/\/shots\/([^/?]+)$/); if (m) read.push(m[1]); });
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-match', /^유량이/);
  assert.deepEqual(read, ['s1'], 'the one that can be adjusted, once');
  await page.click('#fc-older');
  await expectText(page, '#fc-title', 'Old 5');
  await page.click('#fc-newer');
  await expectText(page, '#fc-match', /^유량이/);
  assert.deepEqual(read, ['s1', 'de1app-5'], 'a shot looked at before is not read again');
});
await scenario('flow calibration without any shot yet says what to do', {}, async ({ page }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="flowcal"]');
  await expectText(page, '#fc-note', /저울을 연결하고/);
  await expectText(page, '#fc-match', '비교할 추출이 없어요');
  await page.screenshot({ path: path.join(out, 'flow-cal-none.png') });
  assert.equal(await page.locator('#fc-own').isDisabled(), true);
});

await scenario('beside the use button: change your own profile, or copy it and leave the original alone', { prepare: withOwn, refusesEqual: true }, async ({ page, mock }) => {
  await page.click('#profile');
  assert.equal(await page.locator('#pp-edit').isVisible(), false, 'a built-in profile can only be copied');
  assert.equal(await page.locator('#pp-copy').isVisible(), true);
  await page.click('#sheet .item:has-text("내 원본")');
  const [edit, copy, use] = await Promise.all(['#pp-edit', '#pp-copy', '#pp-use'].map((q) => page.locator(q).boundingBox()));
  assert.ok(edit.x < copy.x && copy.x < use.x && Math.abs(edit.y - use.y) < 3, 'one row, use last');
  await page.screenshot({ path: path.join(out, 'profile-edit-buttons.png') });
  const before = JSON.stringify(mock.state.profiles.find((p) => p.id === 'own').profile);
  // copy a profile that is not the one in use
  await page.click('#pp-copy');
  await page.waitForSelector('#editor:not([hidden])');
  await expectText(page, '#editor h2', '복사해서 수정');
  assert.equal(await page.inputValue('#ed-title'), '내 원본 (수정)');
  await page.click('#ed-add');
  await page.click('#ed-ok');
  await expectText(page, '#profile b', '내 원본 (수정)');
  assert.equal(JSON.stringify(mock.state.profiles.find((p) => p.id === 'own').profile), before, 'the original is untouched');
  assert.equal(mock.state.profiles.length, 5);
  // change the original itself
  await page.click('#profile');
  await page.locator('#sheet .item', { hasText: /^내 원본$/ }).click();
  await page.click('#pp-edit');
  await page.waitForSelector('#editor:not([hidden])');
  await expectText(page, '#editor h2', '원본 수정');
  assert.equal(await page.inputValue('#ed-title'), '내 원본');
  // the very same change as in the copy: Decaid keeps no two profiles with equal content, and the editor says so
  await page.click('#ed-add');
  await page.click('#ed-ok');
  await expectText(page, '#ed-error', /값이 똑같은/);
  await page.click('#ed-add');
  await page.click('#ed-ok');
  await expectText(page, '#profile b', /^내 원본$/);
  assert.equal(mock.state.profiles.length, 5, 'no new copy');
  assert.equal(mock.state.profiles.find((p) => p.id === 'own').profile.steps.length, 5);
});

// ---- a shot ----

await scenario('a shot begun at the group head is followed without touching the screen', { ghc: true }, async ({ page, mock }) => {
  await expectText(page, '#status b', 'Ready');
  assert.equal(await page.locator('#go').isVisible(), false, 'no start button: shots begin at the machine');
  await page.click('#tool-flush');
  await expectText(page, '#tool-ghc', /그룹헤드/);
  assert.equal(await page.locator('#tool-run').count(), 0);
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#when', 'Next shot');
  assert.equal(await mode(page), 'plan');
  const grind = await box(page, '#grind .value');
  const graph = await box(page, '#chart');
  mock.control.setMachineState('espresso');
  await expectText(page, '#status b', 'Preparing');
  await expectText(page, '#status b', 'Preinfusion');
  await until(async () => { const n = await pouring(page); return n?.name === '프리인퓨전' && n.goal === '4 mL/s'; }, 'step and goal in words');
  // what cannot be changed now is locked, and stays where it was
  for (const sel of ['#profile', '#bean', '#grinder', '#dose .mid', '#dose .plus', '#settings', '#power']) assert.equal(await page.isDisabled(sel), true, sel);
  assert.deepEqual(await box(page, '#grind .value'), grind);
  assert.deepEqual(await box(page, '#chart'), graph);
  assert.equal(await page.locator('#setups').isVisible(), false, 'time and weight have the room');
  await expectText(page, '#go', 'Stop'); // whoever began the shot
  await noOverflow(page);
  await until(async () => { const n = await pouring(page); return n?.name === '추출' && n.goal === '6 bar'; }, 'the last step', 8000);
  const got = await ends(page);
  for (const k of ['pressure', 'flow', 'temp', 'weight']) assert.match(got[k].value, /^\d+\.\d$/, k);
  await page.screenshot({ path: path.join(out, 'shot.png') });
  // the machine stops by itself at the goal weight; the shot stays on the screen, next to everything for the next one
  await until(async () => (await mode(page)) === 'done', 'the shot ended', 9000);
  await expectText(page, '#when', /^Last shot, today \d\d:\d\d$/);
  await expectText(page, '#what', 'Dark Libre, Turbo Shot, grind 1.8');
  await expectText(page, '#p-weight', /^36\.\d\s*g, 1 : 2\.0$/);
  assert.ok(Number((await ends(page)).pressure.value) > 3, 'the reading at the end, not the zero after it');
  for (const sel of ['#profile', '#bean', '#grind .plus', '#settings', '#tool-steam']) assert.equal(await page.isDisabled(sel), false, sel);
  // taking the cup away changes nothing, nor does changing the dose for the next shot
  const weight = await text(page, '#p-weight');
  mock.state.scale.weight = 0;
  await expectText(page, '#scale b', '0.0 g');
  await page.click('#dose .minus');
  await expectText(page, '#dose .value', /^17\.9/);
  assert.equal(await text(page, '#p-weight'), weight);
  // once it is stored it is a setup too; the dose was changed, so a tap brings it back
  await until(async () => (await page.locator('.tile').count()) === 1, 'its setup');
  await expectText(page, '.tile', /Dark Libre\s*Grind 1\.8\s*Turbo Shot\s*18 to 36 g/);
  assert.equal(await page.getAttribute('.tile', 'aria-pressed'), 'false');
  await page.click('.tile');
  await expectText(page, '#dose .value', /^18\.0/);
  await until(async () => (await page.getAttribute('.tile', 'aria-pressed')) === 'true', 'in use');
  await expectText(page, '#when', /^Last shot/);
  await page.screenshot({ path: path.join(out, 'result.png') });
});

await scenario('a second shot leaves nothing of the first behind', { ghc: true }, async ({ page, mock }) => {
  mock.control.setMachineState('espresso');
  await until(async () => (await mode(page)) === 'running' && (await num(page, '#r-time .value')) > 1.5, 'the first runs', 8000);
  mock.control.setMachineState('idle');
  await until(async () => (await mode(page)) === 'done', 'ended');
  assert.equal(await page.getAttribute('#chart', 'data-steps') < '3', true, 'steps that never ran are not drawn');
  const axis = Number(await page.getAttribute('#chart', 'data-axis'));
  const took = await num(page, '#p-time .value');
  assert.ok(Math.abs(axis * 0.78 - took) < 0.2, `the axis is that of the shot: ${axis} for ${took} s`);
  mock.control.setMachineState('espresso');
  await expectText(page, '#status b', 'Preparing');
  await expectText(page, '#r-time .value', '0.0');
  assert.deepEqual(await ends(page), {});
  await until(async () => (await pouring(page))?.name === '프리인퓨전', 'the second runs');
  assert.ok(await num(page, '#r-time .value') < 1.5);
});

await scenario('an open list makes way when a shot begins; a form being filled in stays', { ghc: true }, async ({ page, mock }) => {
  await page.click('#dose .mid');
  mock.control.setMachineState('espresso');
  await until(() => page.locator('#pad').isHidden(), 'the keypad closes');
  mock.control.setMachineState('idle');
  await until(async () => !(await page.isDisabled('#profile')), 'unlocked');
  await page.click('#profile');
  mock.control.setMachineState('espresso');
  await until(() => page.locator('#sheet').isHidden(), 'the list closes');
  mock.control.setMachineState('idle');
  await until(async () => !(await page.isDisabled('#bean')), 'unlocked');
  await page.click('#bean');
  await page.click('#sheet [data-add]');
  await page.fill('#bean-name', '적는 중');
  mock.control.setMachineState('espresso');
  await until(() => mock.state.machine.substate === 'preinfusion', 'the shot runs');
  await page.waitForTimeout(200);
  assert.equal(await page.inputValue('#bean-name'), '적는 중');
});

await scenario('without a touch panel on the group head the screen starts and stops', {}, async ({ page, mock }) => {
  await expectText(page, '#go', 'Start');
  const start = await box(page, '#go');
  for (const id of ['flush', 'water', 'steam']) { const b = await box(page, `#tool-${id}`); assert.ok(b.width >= 44 && b.height >= 44 && b.y + b.height <= start.y + 1, id); }
  await page.screenshot({ path: path.join(out, 'start.png') });
  await page.click('#go');
  await expectText(page, '#go', 'Stop');
  const stop = await box(page, '#go');
  assert.ok(stop.x <= start.x && stop.y <= start.y && stop.x + stop.width >= start.x + start.width - 1 && stop.y + stop.height >= start.y + start.height - 1, 'stop covers the place of start');
  await until(async () => (await num(page, '#r-weight .value')) > 5, 'weight rises', 8000);
  await page.click('#go');
  await expectText(page, '#go', 'Start');
  assert.equal(mock.state.machine.state, 'idle');
});

await scenario('losing the scale during a shot leaves a dash, not a made-up result', { ghc: true }, async ({ page, mock }) => {
  mock.control.setMachineState('espresso');
  await until(async () => (await mode(page)) === 'running' && (await num(page, '#r-weight .value')) > 3, 'weight rises', 8000);
  mock.control.setScaleConnected(false);
  await expectText(page, '#r-weight .value', '–');
  assert.equal(await page.getAttribute('#r-weight', 'data-share'), '');
  await until(async () => !('weight' in await ends(page)), 'no figure for it');
  mock.control.setMachineState('idle');
  await until(async () => (await mode(page)) === 'done', 'ended');
  await expectText(page, '#p-weight', /^–\s*g$/);
  assert.ok((await ends(page)).pressure, 'the rest is there');
});

await scenario('a lost machine shows dashes instead of the last readings', {}, async ({ page, mock }) => {
  await expectText(page, '#group b', /^92\./);
  mock.control.setMachineConnected(false);
  await expectText(page, '#group b', '–');
  mock.control.setMachineConnected(true);
  await expectText(page, '#group b', /^92\./);
});

await scenario('a tap on the graph chooses its lines, and that is remembered', { prepare: (mock) => { calShots(mock); setupShots(mock); } }, async ({ page }) => {
  await until(async () => Object.keys(await ends(page)).length === 3, 'pressure, flow and weight of the last shot; its temperature was not recorded');
  await page.click('#graph');
  await page.click('#sheet [data-line="weight"]');
  await until(async () => !('weight' in await ends(page)), 'gone at once');
  await page.click('#sheet [data-act="cancel"]');
  assert.equal(await page.locator('#sheet').isHidden(), true);
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  await until(async () => Object.keys(await ends(page)).join() === 'flow,pressure', 'remembered');
  await page.click('#settings');
  await page.click('#sheet [data-act="lines"]');
  assert.equal(await page.getAttribute('#sheet [data-line="weight"]', 'aria-pressed'), 'false');
  await page.click('#sheet [data-line="weight"]');
  await until(async () => 'weight' in await ends(page), 'back');
  const { INK } = await import('../js/palette.js');
  const css = await page.evaluate(() => { const c = getComputedStyle(document.documentElement); return ['pressure', 'flow', 'temp', 'weight'].map((n) => c.getPropertyValue(`--c-${n}`).trim()); });
  assert.deepEqual(css, [INK.pressure, INK.flow, INK.temp, INK.weight], 'the page and the graph use the same colours');
});

// Nothing on the main screen may lie on anything else, or leave the screen.
const apart = async (page, label) => {
  await noOverflow(page);
  const bad = await page.evaluate(() => {
    const words = ['#profile b', '#profile svg', '#status', '#group', '#water', '#scale', '#dye', '#power', '#settings', '#bean span', '#about', '#grinder span', '#grinder small', '#graph',
      ...['grind', 'dose', 'yield', 'temp'].flatMap((id) => [`#${id} small`, `#${id} .value`, `#${id} .minus`, `#${id} .plus`]), '#tool-flush', '#tool-water', '#tool-steam', '#go',
      '#when', '#older', '#newer', '#what', '#p-time', '#p-weight', '#setups h2', '#r-time', '#r-weight .value', '#r-weight small'];
    const all = [...words.map((q) => [q, document.querySelector(q)]), ...[...document.querySelectorAll('.tile')].map((n, i) => [`tile ${i}`, n])]
      .filter(([, n]) => n && n.offsetParent !== null && n.getClientRects().length).map(([q, n]) => {
        const range = document.createRange(); range.selectNodeContents(n);
        const b = n.matches('.value, small, b, h2, p, #status') ? range.getBoundingClientRect() : n.getBoundingClientRect(); // letters, not their boxes
        const own = n.getBoundingClientRect();
        return [q, Math.max(b.left, own.left), b.top, Math.min(b.right, own.right), b.bottom, b];
      });
    const out = [];
    for (const [q, l, t, r, b] of all) if (l < -1 || t < -1 || r > innerWidth + 1 || b > innerHeight + 1) out.push(`${q} leaves the screen`);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const [p, l, t, r, b] = all[i], [q, l2, t2, r2, b2] = all[j];
      const [dx, dy] = [Math.min(r, r2) - Math.max(l, l2), Math.min(b, b2) - Math.max(t, t2)];
      // letters have empty room above and below them, and the room left of the graph is its scale's
      const graph = p === '#graph' || q === '#graph';
      if (dx > (graph ? 45 : 1.5) && dy > (graph ? 12 : 9)) out.push(`${p} and ${q} overlap by ${Math.round(dx)}x${Math.round(dy)}`);
    }
    return out;
  });
  assert.deepEqual(bad, [], label);
};
await scenario('everything fits, with room for a finger, on each size of tablet', { ghc: true, prepare: (mock) => { calShots(mock); setupShots(mock); } }, async ({ page, mock }) => {
  await until(async () => (await page.locator('.tile').count()) === 4, 'four setups');
  for (const [width, height] of [[2048, 1536], [1366, 1024], [1280, 800], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(80);
    for (const sel of ['#dye', '#power', '#settings', '#profile', '#bean', '#grinder', '#grind .minus', '#dose .mid', '#temp .plus', '#tool-flush', '#tool-steam', '#older', '#newer', '.tile']) {
      const b = await page.locator(sel).first().boundingBox();
      assert.ok(b.width >= 43.9 && b.height >= 43.9, `${sel} ${Math.round(b.width)}x${Math.round(b.height)} at ${width}`);
    }
    await apart(page, `at ${width}`);
  }
  // names and numbers as long as they get
  mock.state.workflow.profile.title = 'Visualizer/아주 긴 이름의 프로파일 Extractamundo Dos! 저압 블루밍 (수정)';
  Object.assign(mock.state.beans[0], { roaster: '아주아주긴이름의로스터리'.repeat(3), name: '끝없이이어지는원두이름'.repeat(4) });
  Object.assign(mock.state.workflow.context, { targetYield: 250.5, targetDoseWeight: 100, grinderModel: 'Mazzer Philos with very long burrs', grinderSetting: '12.25 + 3/4' });
  mock.state.scale.weight = 248.8;
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  await expectText(page, '#scale b', '248.8 g');
  await until(async () => (await page.locator('.tile').count()) === 4, 'setups again');
  await apart(page, 'with long names');
  await page.screenshot({ path: path.join(out, 'long.png') });
  mock.control.setMachineState('espresso');
  await until(async () => (await pouring(page)) !== undefined, 'a shot runs', 8000);
  mock.state.scale.weight = 148.8;
  await expectText(page, '#r-weight .value', /^1\d\d\.\d$/);
  await apart(page, 'during a shot, over 100 g');
  await page.screenshot({ path: path.join(out, 'long-shot.png') });
});

// ---- past shots and setups ----
await scenario('the last shot with the chosen bean and profile is shown; arrows lead to older ones and to the next', { ghc: true, prepare: (mock) => { calShots(mock); setupShots(mock); } }, async ({ page }) => {
  await until(async () => (await mode(page)) === 'done', 'the last shot is drawn');
  await expectText(page, '#when', /^Last shot, /);
  await expectText(page, '#what', 'Dark Libre, Turbo Shot, grind 1.9');
  await expectText(page, '#p-time .value', /^29\.\d$/);
  const first = await ends(page);
  await page.click('#older');
  await expectText(page, '#what', "에스쇼콜라, Damian's LM Leva, grind 2.4");
  await until(async () => (await mode(page)) === 'done', 'drawn');
  assert.doesNotMatch(await text(page, '#when'), /Last/);
  await page.click('#newer');
  await until(async () => JSON.stringify(await ends(page)) === JSON.stringify(first), 'the same as before');
  await page.click('#newer');
  await expectText(page, '#when', 'Next shot');
  await until(async () => (await mode(page)) === 'plan', 'its goals');
  assert.equal(await page.isDisabled('#newer'), true);
  await page.click('#older');
  await expectText(page, '#when', /^Last shot/);
});

await scenario('one tap on a recent setup changes bean, profile, grinder, grind, dose, yield and temperature', { ghc: true, prepare: (mock) => { calShots(mock); setupShots(mock); } }, async ({ page, mock }) => {
  await until(async () => (await page.locator('.tile').count()) === 4, 'four setups');
  await page.screenshot({ path: path.join(out, 'setups.png') });
  await page.locator('.tile').nth(1).click();
  await expectText(page, '#profile b', "Damian's LM Leva");
  await expectText(page, '#bean b', '에스쇼콜라');
  await expectText(page, '#grind .value', '2.4');
  await expectText(page, '#dose .value', /^18\.5/);
  await expectText(page, '#yield .value', /^40\.0/);
  await expectText(page, '#temp .value', /^90\.0/);
  await until(() => mock.state.workflow.context.beanBatchId === 'batch-2' && mock.state.workflow.profile.steps[0].temperature === 90, 'on the machine');
  await until(async () => (await page.locator('.tile').nth(1).getAttribute('aria-pressed')) === 'true', 'marked as in use');
  assert.equal(await page.locator('.tile[aria-pressed="true"]').count(), 1);
  await expectText(page, '#what', "에스쇼콜라, Damian's LM Leva, grind 2.4");
});

await scenario('a shot that cannot be read says so', { allowFailure: true, ghc: true, prepare: (mock) => { calShots(mock); setupShots(mock); mock.control.failNext(/shots\/u1/); } }, async ({ page }) => {
  await expectText(page, '#what', 'This shot could not be loaded');
  await expectText(page, '#p-time .value', '–');
  await page.click('#older');
  await expectText(page, '#what', /에스쇼콜라/);
});

await scenario('a profile with many steps is drawn whole', { ghc: true }, async ({ page, mock }) => {
  const step = mock.state.workflow.profile.steps[0];
  mock.state.workflow.profile.steps = ['Fill start', 'Fill', 'Infuse', 'Pressure Up', '9 Bar Hold', 'Pressure Decline', '5 Bar Hold', 'Flow Limit'].map((name) => ({ ...step, name }));
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  await until(async () => (await page.getAttribute('#chart', 'data-steps')) === '8', 'eight steps');
  await noOverflow(page);
});

await scenario('the axis stands still and gives way before a long shot reaches the edge', { ghc: true, speed: 20 }, async ({ page, mock }) => {
  mock.state.workflow.context.targetYield = 0; // the mock then pours for 45 seconds
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  mock.control.setMachineState('espresso');
  // the mock is faster than its clock, so the shot is measured by what the screen shows
  let still = 0, seen = 0;
  await until(async () => {
    const [axis, t, m] = await page.evaluate(() => { const c = document.querySelector('#chart'); return [Number(c.dataset.axis), parseFloat(document.querySelector('#r-time .value').textContent), c.dataset.mode]; });
    if (m === 'running' && t > 0) { seen++; assert.ok(axis >= t, `axis ${axis} holds ${t}`); if (axis === 28) still++; }
    return m === 'done';
  }, 'the shot ended', 9000);
  assert.ok(seen > 5 && still > 5, `${seen} looks, ${still} at the first axis`);
});

// ---- beans ----
const manyBeans = (mock) => {
  for (let i = 4; i <= 60; i++) {
    mock.state.beans.push({ id: `bean-${i}`, roaster: i % 2 ? '커피 리브레' : '프릳츠 커피 컴퍼니', name: `수입 원두 이름이 긴 것 ${i}`, archived: false });
    mock.state.batches.push({ id: `batch-${i}`, beanId: `bean-${i}`, roastLevel: 'medium', roastDate: null, archived: false });
  }
  mock.state.shots = [40, 40, 21, 33, 8, 50].map((n) => ({ id: `s${n}`, workflow: { context: { beanBatchId: `batch-${n}` } } }));
};
await scenario('the bean list has the ones used last on top, then all others', { prepare: manyBeans }, async ({ page, mock }) => {
  const first = () => page.locator('#sheet .item[data-id]').evaluateAll((ns) => ns.slice(0, 5).map((n) => n.dataset.id).join());
  await page.waitForTimeout(300);
  await page.click('#bean');
  await expectText(page, '#sheet h2', /원두\s*60개/);
  assert.equal(await first(), 'bean-1,bean-40,bean-21,bean-33,bean-8');
  assert.equal(await page.locator('#sheet .item[data-id]').count(), 60);
  const panel = await box(page, '#sheet .panel');
  assert.ok(panel.y + panel.height <= 1024, 'the list scrolls inside the screen');
  await page.screenshot({ path: path.join(out, 'beans.png') });
  await page.fill('#list-search', '긴 것 57');
  assert.equal(await page.locator('#sheet .item-row:visible').count(), 1);
  assert.equal(await page.locator('#sheet .part:visible').count(), 0);
  await page.click('#sheet .item[data-id="bean-57"]');
  await expectText(page, '#bean b', /57/);
  await until(() => mock.state.workflow.context.beanBatchId === 'batch-57', 'chosen');
  await page.click('#bean');
  assert.equal(await first(), 'bean-57,bean-1,bean-40,bean-21,bean-33');
  await page.click('#sheet [data-more="bean-12"]');
  await page.click('#sheet [data-act="archive"]');
  await until(() => mock.state.beans.find((b) => b.id === 'bean-12').archived === true, 'put away');
});

await scenario('the chosen bean says how many days ago it was roasted', { prepare: roastedDaysAgo(9) }, async ({ page }) => {
  await expectText(page, '#about', 'COFFEE LIBRE, day 9');
});

await scenario('edits a bean from a long press, and another bean clears the last result', { ghc: true }, async ({ page, mock }) => {
  await hold(page, '#bean');
  await page.click('#sheet [data-act="edit"]');
  assert.equal(await page.inputValue('#bean-name'), 'Dark Libre');
  await page.selectOption('#bean-roast', 'Medium Dark');
  await page.click('#bean-save');
  await expectText(page, '#about', 'COFFEE LIBRE, Medium Dark');
  mock.control.setMachineState('espresso');
  await until(async () => (await mode(page)) === 'running' && (await num(page, '#r-time .value')) > 0.5, 'a shot runs', 8000);
  mock.control.setMachineState('idle');
  await until(async () => (await mode(page)) === 'done', 'ended');
  await page.click('#bean');
  await page.click('#sheet .item[data-id="bean-2"]');
  await expectText(page, '#bean b', '에스쇼콜라');
  await until(async () => (await mode(page)) === 'plan', 'the result was the other bean\'s');
});

// ---- the figures at the ends of the lines ----
await scenario('the figures at the ends of the lines are the readings, and never lie on each other', { ghc: true, speed: 2 }, async ({ page, mock }) => {
  mock.control.setMachineState('espresso');
  let looks = 0;
  await until(async () => {
    const e = await ends(page);
    const list = Object.values(e).sort((a, b) => a.y - b.y);
    if (list.length === 4) {
      looks++;
      for (let i = 1; i < 4; i++) assert.ok(list[i].y - list[i].h / 2 >= list[i - 1].y + list[i - 1].h / 2 - 1.5, `clear of each other: ${JSON.stringify(e)}`);
      for (const f of list) assert.ok(f.y >= 60 && f.y <= 632, 'in the plot');
      assert.equal(e.temp.value, '92.8');
    }
    return (await num(page, '#r-time .value').catch(() => 0)) > 5;
  }, 'five seconds of a shot', 15000);
  assert.ok(looks > 15, `${looks} looks`);
});

await scenario('stop is only asked for until the machine has stopped', { ghc: true }, async ({ page, mock }) => {
  mock.control.setMachineState('espresso');
  await until(async () => (await mode(page)) === 'running' && (await num(page, '#r-time .value')) > 1, 'the shot runs', 8000);
  let release; let asked = 0;
  await page.route(/\/machine\/state\/idle/, async (route) => { asked++; await new Promise((r) => { release = r; }); await route.continue(); });
  await page.click('#go');
  await expectText(page, '#go', 'Stopping');
  await expectText(page, '#status b', 'Stopping');
  assert.equal(await page.isDisabled('#go'), true, 'not asked twice');
  assert.equal(await mode(page), 'running', 'and not called finished');
  const then = await num(page, '#r-time .value');
  await until(async () => (await num(page, '#r-time .value')) > then + 0.3, 'the readings go on');
  assert.equal(asked, 1);
  release();
  await until(async () => (await mode(page)) === 'done', 'the machine has stopped');
  await expectText(page, '#when', /^Last shot/);
  await expectText(page, '#status b', 'Ready');
});

await scenario('a refused stop can be asked for again', { ghc: true, allowFailure: true }, async ({ page, mock }) => {
  mock.control.setMachineState('espresso');
  await until(async () => (await mode(page)) === 'running' && (await num(page, '#r-time .value')) > 1, 'the shot runs', 8000);
  mock.control.failNext(/machine\/state/);
  await page.click('#go');
  await expectText(page, '#go', 'Stop');
  await until(async () => !(await page.isDisabled('#go')), 'ready to ask again');
  await page.click('#go');
  await until(() => mock.state.machine.state === 'idle', 'stopped');
});

await scenario('losing and finding the machine leaves one stream of readings', { ghc: true }, async ({ page, mock }) => {
  const sockets = []; page.on('websocket', (w) => sockets.push(w));
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  await page.waitForTimeout(300);
  const open = () => sockets.filter((w) => !w.isClosed()).map((w) => new URL(w.url()).pathname).sort();
  const before = open();
  assert.equal(new Set(before).size, before.length, 'one of each');
  for (let i = 0; i < 3; i++) {
    mock.control.setMachineConnected(false); await expectText(page, '#status b', 'Disconnected');
    await expectText(page, '#group b', '–');
    mock.control.setMachineConnected(true); await expectText(page, '#status b', 'Ready');
  }
  await page.waitForTimeout(300);
  assert.deepEqual(open(), before);
});

// ---- faults found in a check of the whole skin ----
await scenario('a late answer does not put its panel over what was opened meanwhile', {}, async ({ page }) => {
  await page.route('**/api/v1/workflow', async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue(); });
  await page.click('#tool-steam');
  await page.click('#tool-heater');
  await page.click('#sheet [data-act="cancel"]');
  await openBeanForm(page);
  await page.fill('#bean-name', '구지');
  await page.waitForTimeout(1300);
  assert.equal(await page.inputValue('#bean-name'), '구지');
});

await scenario('a failure is said where it can be read: over the keypad and the sleep screen', { allowFailure: true }, async ({ page, mock }) => {
  await page.click('#tool-steam');
  mock.control.failNext(/\/workflow$/);
  await page.click('#tool-targetTemperature');
  await pad(page, '155');
  await expectText(page, '#pad', /저장하지 못했습니다/);
  const over = (sel) => page.evaluate((s) => Number(getComputedStyle(document.querySelector('#notice')).zIndex) > Number(getComputedStyle(document.querySelector(s)).zIndex), sel);
  assert.ok(await over('#pad') && await over('#saver'));
});

await scenario('editing a bean keeps a roast level this skin does not list', { prepare: (mock) => { mock.state.batches[0].roastLevel = 'Omni'; } }, async ({ page, mock }) => {
  await hold(page, '#bean');
  await page.click('#sheet [data-act="edit"]');
  assert.equal(await page.inputValue('#bean-roast'), 'Omni');
  await page.fill('#bean-country', '케냐');
  await page.click('#bean-save');
  await until(() => mock.state.beans[0].country === '케냐', 'the bean is saved');
  assert.match(mock.state.batches[0].roastLevel, /omni/i);
});

await scenario('a touch on the screen reaches Decaid as a sign of use', {}, async ({ page, mock }) => {
  await page.click('#profile');
  await until(() => mock.state.heartbeats === 1, 'the sign of use');
});

await scenario('leaving for the dashboard works again after coming back over port 3000', {}, async ({ page }) => {
  // The app as it behaves then: the first request after the detour is dropped, one after a fresh load is taken.
  await page.addInitScript(() => {
    window.__DECENT_HOST__ = {};
    window.decentApp = { exitToDashboard: () => { if (performance.getEntriesByType('navigation')[0].type === 'reload') document.title = 'left'; } };
  });
  await page.goto(page.url());
  await page.waitForSelector('#app[data-ready="true"]');
  await page.click('#settings');
  await page.click('#sheet [data-act="dashboard"]');
  await expectText(page, '#notice', /나가는 중/);
  await until(async () => (await page.title().catch(() => '')) === 'left', 'the app took the second request', 8000);
});

await browser.close();
console.log(results.join('\n'));
console.log(failed ? `\n${failed} scenario(s) failed` : '\nall scenarios passed');
process.exit(failed ? 1 : 0);
