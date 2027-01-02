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

await scenario('shows the workflow', {}, async ({ page }) => {
  for (const id of ['beans', 'status', 'water', 'dye', 'power', 'settings', 'profile', 'grinder', 'temp', 'grind', 'dose', 'yield', 'reads', 'phase', 'phase-goal', 'legend', 'chart', 'tool-flush', 'tool-water', 'tool-steam', 'go', 'notice']) {
    assert.equal(await page.locator(`#${id}`).count(), 1, `#${id} exists`);
  }
  await expectText(page, '#temp .value', /^93\.0/);
  await expectText(page, '#grind .value', '1.8');
  await expectText(page, '#dose .value', /^18\.0/);
  await expectText(page, '#yield .value', /^36\.0/);
  await expectText(page, '#profile b', 'Turbo Shot');
  await expectText(page, '#grinder b', 'OZIK BOLD MK2');
  assert.equal(await page.locator('#beans .bean[data-id]').count(), 3);
  await expectText(page, '#beans .bean.on b', 'Dark Libre');
  await expectText(page, '#beans .bean.on span', 'COFFEE LIBRE · Dark');
  await expectText(page, '#status b', '준비됨');
  assert.equal(await page.locator('#steam').count(), 0, 'the heater switch lives in the steam window only');
  await expectText(page, '#water b', '67%');
  assert.equal(await page.locator('#water svg').count(), 1, 'a drop beside the number');
  assert.doesNotMatch(await text(page, '#status span'), /물/);
  assert.equal(await page.locator('#power svg').count(), 1, 'the power button is a symbol');
  assert.equal((await text(page, '#power')).trim(), '', 'and carries no words');
  assert.equal(await page.getAttribute('#power', 'aria-label'), '절전');
  assert.equal(await page.locator('#viz').count(), 0, 'no Visualizer button on the main screen');
  await expectText(page, '#go', '추출 시작');
  assert.match(await page.getAttribute('#chart', 'aria-label'), /프리인퓨전 4 mL\/s, 압력 상승 9 bar, 추출 6 bar/);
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

await scenario('runs a shot', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
  await page.click('#go');
  await expectText(page, '#go', '정지');
  await expectText(page, '#phase', '프리인퓨전');
  await expectText(page, '#status b', /프리인퓨전|추출 중/);
  await until(async () => parseFloat(await text(page, '#r-pressure .value')) > 5, 'pressure rises', 6000);
  await until(async () => parseFloat(await text(page, '#r-weight .value')) > 5, 'weight rises', 6000);
  await until(async () => parseFloat(await text(page, '#r-weight .value')) > 12, 'cup fills', 6000);
  await page.screenshot({ path: path.join(out, 'shot.png') });
  await page.click('#go');
  await expectText(page, '#go', '추출 시작');
  assert.equal(mock.state.machine.state, 'idle');
  await expectText(page, '#phase', '추출 결과');
  await expectText(page, '#phase-goal', /^최고 압력 [\d.]+ bar$/);
  // the whole shot's time stays on screen
  const total = parseFloat(await text(page, '#r-time .value'));
  assert.ok(total > 1 && total < 30, `total time ${total}`); // the mock runs faster than a real machine
  // the time axis ends at or after the newest sample
  await until(async () => Number(await page.getAttribute('#chart', 'data-axis')) >= total, 'the axis holds the whole trace');
});

// The skin's own keypad: no system keyboard appears. `keys` is typed one key at a time ('<' is backspace).
const pad = async (page, keys, save = true) => {
  await page.waitForSelector('#pad:not([hidden])');
  for (const k of keys) await page.click(`#pad [data-key="${k === '<' ? 'back' : k}"]`);
  if (save) await page.click('#pad-save');
};
await scenario('during a shot the background is left alone; there is no cup and no closing card', {}, async ({ page }) => {
  assert.equal(await page.locator('#cup').count(), 0);
  assert.equal(await page.locator('#done').count(), 0);
  await page.click('#go');
  await until(async () => parseFloat(await text(page, '#r-pressure .value')) > 3, 'pressure rises', 8000);
  // changing the whole background with the pressure redraws the full screen many times a second, which made the tablet slow
  assert.equal(await page.locator('.sky').evaluate((n) => getComputedStyle(n).filter), 'none');
  assert.equal(await page.locator('#app').evaluate((n) => n.style.getPropertyValue('--glow')), '');
  assert.equal(await page.getAttribute('#chart', 'data-live'), 'true');
  await page.click('#go');
  await until(async () => (await page.getAttribute('#chart', 'data-live')) === 'false', 'the line ends stop glowing');
});

await scenario('time and weight come forward during a shot, and what is not needed then steps back', {}, async ({ page }) => {
  const size = (sel) => page.locator(sel).evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
  // as seen: a faded parent fades what is in it
  const seen = (sel) => page.locator(sel).evaluate((n) => { let o = 1; for (let e = n; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; });
  await expectText(page, '#status b', '준비됨');
  assert.equal(await page.locator('#r-time').isVisible(), false, 'no time before a shot');
  assert.equal(await page.locator('#r-bar').isVisible(), false);
  assert.equal(await seen('#set'), 1);
  await page.click('#go');
  await page.waitForSelector('#r-time', { state: 'visible' });
  for (const sel of ['#r-time .value', '#r-weight .value']) assert.ok(await size(sel) > 2 * await size('#r-pressure .value'), `${sel} is the largest`);
  for (const sel of ['#set', '#profile', '#grinder', '#beans', '#tool-steam']) await until(async () => (await seen(sel)) < 0.5, `${sel} steps back`);
  assert.equal(await seen('#go'), 1, 'stop stays bright');
  const fill = () => page.locator('#r-bar i').evaluate((n) => new DOMMatrix(getComputedStyle(n).transform).a);
  await until(async () => (await fill()) > 0.3, 'the bar fills towards the goal weight', 8000);
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'shot-large.png') });
  await page.click('#go');
  await expectText(page, '#go', '추출 시작');
  await until(async () => (await seen('#set')) === 1, 'the settings come back');
  assert.ok(await size('#r-time .value') > 2 * await size('#r-pressure .value'), 'the time of the finished shot stays large');
  assert.equal(await page.locator('#r-bar').isVisible(), false);
});

await scenario('profile, grinder and the four settings share one row, with room for a finger on a small tablet too', {}, async ({ page }) => {
  for (const [width, height] of [[1366, 1024], [1280, 800], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    const box = (sel) => page.locator(sel).boundingBox();
    const parts = [];
    for (const sel of ['#profile', '#grinder', '#grind', '#dose', '#yield', '#temp']) parts.push(await box(sel));
    for (let i = 1; i < parts.length; i++) {
      assert.ok(parts[i].x >= parts[i - 1].x + parts[i - 1].width - 1, `part ${i} sits to the right of the one before at ${width}`);
      assert.ok(parts[i].y < parts[0].y + parts[0].height, `part ${i} is on the same row at ${width}`);
    }
    for (const sel of ['#grind .minus', '#temp .plus']) { const b = await box(sel); assert.ok(b.width >= 44 && b.height >= 44, `${sel} ${b.width}x${b.height} at ${width}`); }
    // nothing in the row is cut off
    for (const id of ['grind', 'dose', 'yield', 'temp']) assert.ok(await page.locator(`#${id} .mid`).evaluate((n) => n.scrollWidth <= n.clientWidth + 1), `#${id} fits at ${width}`);
    const chart = await box('.chart');
    assert.ok(chart.width > width * 0.95, `the graph uses the full width at ${width}`);
    await noOverflow(page);
  }
});

const roastedDaysAgo = (days) => (mock) => {
  const d = new Date(Date.now() - days * 86400000);
  mock.state.batches[0].roastDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00Z`;
};
await scenario('the chosen bean says how many days ago it was roasted', { prepare: roastedDaysAgo(9) }, async ({ page }) => {
  await expectText(page, '#beans .bean.on', /9일째/);
  assert.equal(await page.locator('#beans .bean:not(.on)').filter({ hasText: '일째' }).count(), 0);
});

await scenario('the shot effects can be switched off and that is remembered', {}, async ({ page }) => {
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="fx"]', /추출 연출: 켜짐/);
  await page.click('#sheet [data-act="fx"]');
  await expectText(page, '#sheet [data-act="fx"]', /추출 연출: 꺼짐/);
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  assert.equal(await page.getAttribute('#app', 'data-fx'), 'off');
  await page.click('#go');
  await expectText(page, '#phase', '프리인퓨전');
  assert.equal(await page.getAttribute('#chart', 'data-live'), 'false');
});

await scenario('the water tank reading is calibrated from the settings menu', {}, async ({ page, mock }) => {
  await expectText(page, '#water b', '67%');
  await page.click('#settings');
  await page.click('#sheet [data-act="tank"]');
  await pad(page, '90');
  await expectText(page, '#water b', '90%');
  await expectText(page, '#sheet [data-act="tank"]', /물탱크 보정: 지금 90%/);
  await until(() => mock.state.store['de1-glass/tank']?.fullMm === 50.2, 'the calibration is stored');
});

await scenario('a tank calibration that cannot be right is refused, with the setting that was probably meant', { prepare: (mock) => { mock.state.water.currentLevel = 32; } }, async ({ page, mock }) => {
  await page.click('#settings');
  await page.click('#sheet [data-act="tank"]');
  await pad(page, '15');
  await expectText(page, '#pad', /32 mm.*48%.*물 부족 기준/s);
  await expectText(page, '#water b', '48%');
  assert.equal(mock.state.store['de1-glass/tank'], undefined, 'nothing stored');
});

await scenario('the level of the low-water warning is changed from the settings menu', {}, async ({ page, mock }) => {
  await expectText(page, '#water b', '67%');
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="refill"]', '물 부족 기준: 10 mm, 약 15% (지금 수위 45 mm, 67%)');
  await page.click('#sheet [data-act="refill"]');
  await pad(page, '50');
  await expectText(page, '#pad', /3–40 사이/);
  assert.equal(mock.state.water.refillLevel, 10, 'nothing sent');
  await pad(page, '<<6');
  await expectText(page, '#sheet [data-act="refill"]', /기준: 6 mm, 약 9%/);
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
  await expectText(page, '#status b', '준비됨');
  await expectText(page, '#tool-flush small', '10초 · 6.0 mL/s');
  await expectText(page, '#tool-water small', '75°C · 50 mL');
  await expectText(page, '#tool-steam small', '150°C · 50초');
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
  await expectText(page, '#tool-flush small', '5초 · 4.5 mL/s');
  assert.deepEqual(mock.state.workflow.rinseData, { targetTemperature: 90, duration: 5, flow: 4.5 });
  // hot water
  await page.click('#tool-water');
  await expectText(page, '#sheet h2', '물공급 설정');
  await page.click('#tool-volume');
  await pad(page, '120');
  await expectText(page, '#tool-volume b', '120 mL');
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#tool-water small', '75°C · 120 mL');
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
  await expectText(page, '#tool-steam small', '160°C · 50초');
});

await scenario('without group-head buttons the window can start and the button stops', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
  await page.click('#tool-flush');
  await page.click('#tool-run');
  await expectText(page, '#tool-flush b', '정지');
  assert.equal(mock.state.machine.state, 'flush');
  assert.equal(await page.locator('#sheet').isHidden(), true);
  await page.click('#tool-flush');
  await expectText(page, '#tool-flush b', '물흘리기');
  assert.equal(mock.state.machine.state, 'idle');
});

await scenario('the chart shows the profile until a shot is pulled, and the goal weight is easy to read', {}, async ({ page }) => {
  await expectText(page, '#status b', '준비됨');
  assert.equal(await page.getAttribute('#chart', 'data-mode'), 'preview');
  await expectText(page, '#r-weight .goal', '/ 36 g');
  // what the profile asks for stands over the graph as soon as it is loaded
  await expectText(page, '#phase', '프로파일 목표');
  await expectText(page, '#phase-goal', '4 mL/s → 9 bar → 6 bar');
  await expectText(page, '#legend', /눈금 bar · mL\/s\s*목표/);
  const sizes = await page.evaluate(() => [getComputedStyle(document.querySelector('#r-weight .goal')).fontSize, getComputedStyle(document.querySelector('#r-weight .value')).fontSize].map(parseFloat));
  assert.ok(sizes[0] >= sizes[1] * 0.7, `goal ${sizes[0]}px should be close to the weight ${sizes[1]}px`);
  await page.screenshot({ path: path.join(out, 'idle.png') });
  await page.click('#go');
  await expectText(page, '#go', '정지');
  await until(async () => (await page.getAttribute('#chart', 'data-mode')) === 'shot', 'chart switched to the shot');
  // the running step and its goal: the first steers the flow, the later ones the pressure
  await expectText(page, '#phase', '프리인퓨전');
  await expectText(page, '#phase-goal', '유량 목표 4 mL/s');
  await expectText(page, '#legend', /목표\s*실측/);
  // the goals of the whole profile (28 s) lie ready ahead of the trace; a finished shot fills the width
  assert.equal(await page.getAttribute('#chart', 'data-axis'), '28.0');
  await expectText(page, '#phase-goal', /^압력 목표 [69] bar$/, 8000);
  await page.click('#go');
  await until(async () => Number(await page.getAttribute('#chart', 'data-axis')) < 28, 'the finished shot fills the width');
  await expectText(page, '#phase', '추출 결과');
  // another profile: its goals at once
  await page.click('#profile');
  await page.click('#sheet .item:has-text("LM Leva")');
  await page.click('#pp-use');
  await expectText(page, '#phase', '프로파일 목표');
  assert.equal(await page.getAttribute('#chart', 'data-mode'), 'preview');
});

await scenario('the glass look can be changed and is remembered', {}, async ({ page }) => {
  assert.equal(await page.getAttribute('#app', 'data-glass'), 'liquid');
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="glass"]', /리퀴드 글라스/);
  await page.click('#sheet [data-act="glass"]');
  assert.equal(await page.getAttribute('#app', 'data-glass'), 'soft');
  await expectText(page, '#sheet [data-act="glass"]', /기본/);
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  assert.equal(await page.getAttribute('#app', 'data-glass'), 'soft');
});

await scenario('liquid glass lights every panel from the top left, and leaves the chart nearly plain', {}, async ({ page }) => {
  const rim = (sel) => page.locator(sel).first().evaluate((n) => getComputedStyle(n, '::before').backgroundImage);
  // one directional rim shared by cards, buttons and the chart: brightest towards the top left
  for (const sel of ['.set', '.pick', '.bean', '.tool', '#go']) assert.match(await rim(sel), /^linear-gradient\(1[2-5]\ddeg/, sel);
  // nothing lies over the chart: it is redrawn many times a second, and a cut-out rim on top of it would be redone each time.
  // Its edge is a plain border instead, a little brighter towards the light.
  assert.equal(await page.locator('.chart').evaluate((n) => getComputedStyle(n, '::before').content), 'none');
  const edge = await page.locator('.chart').evaluate((n) => { const c = getComputedStyle(n); const a = (v) => parseFloat(v.split(',')[3] ?? '1'); return [a(c.borderTopColor), a(c.borderBottomColor)]; });
  assert.ok(edge[0] > edge[1], `top edge ${edge[0]} brighter than bottom ${edge[1]}`);
  const alpha = (sel, name) => page.locator(sel).first().evaluate((n, v) => parseFloat(getComputedStyle(n).getPropertyValue(v)), name);
  // buttons catch a little more light than read-only cards, the chart far less
  assert.ok(await alpha('.tool', '--lg-rim-hi') > await alpha('.set', '--lg-rim-hi'));
  assert.ok(await alpha('.chart', '--lg-sheen') < await alpha('.set', '--lg-sheen') * 0.5);
  // nothing glows or bends on the numbers
  assert.equal(await page.locator('.read b').first().evaluate((n) => getComputedStyle(n).textShadow), 'none');
  // the older looks keep their plain edge
  await page.click('#settings');
  await page.click('#sheet [data-act="glass"]');
  assert.equal(await page.locator('.set').first().evaluate((n) => getComputedStyle(n, '::before').content), 'none');
});

await scenario('the moving lights cost nothing extra: no panel is blurred over them and nothing is restyled while idle', {}, async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('de1-glass-motion', 'on'));
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  // blurring what is behind a panel is redone every frame the background moves; the lights are soft already, so it is left out
  for (const sel of ['.read', '.set', '.pick', '.bean', '.tool', '.pill', '.chart']) {
    assert.equal(await page.locator(sel).first().evaluate((n) => getComputedStyle(n).backdropFilter ?? getComputedStyle(n).webkitBackdropFilter), 'none', sel);
  }
  // an idle screen leaves the page's styles alone
  const writes = await page.locator('#app').evaluate((n) => new Promise((done) => {
    let count = 0;
    const seen = new MutationObserver((list) => { count += list.length; });
    seen.observe(n, { attributes: true });
    setTimeout(() => { seen.disconnect(); done(count); }, 1500);
  }));
  assert.equal(writes, 0);
  // each light is painted as a small picture and stretched by the graphics chip: a full-size one is several screens
  // large, too big to keep ready, so it would be painted again as it moves
  const light = await page.locator('.sky i').first().evaluate((n) => {
    const own = n.offsetWidth * n.offsetHeight, c = getComputedStyle(n, '::before');
    return { share: own / (innerWidth * innerHeight), stretch: new DOMMatrix(c.transform).a, covers: n.offsetWidth * new DOMMatrix(c.transform).a / innerWidth };
  });
  assert.ok(light.share < 0.05, `a light paints ${light.share} of a screen`);
  assert.ok(light.stretch >= 6, `stretched ${light.stretch} times`);
  assert.ok(light.covers > 1, 'and still spreads wider than the screen');
  // the drift is written in plain numbers: with variables inside the keyframes a tablet may animate it step by step
  // on the same thread that answers touches, instead of handing it to the graphics chip
  const frames = await page.evaluate(() => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((r) => r instanceof CSSKeyframesRule).map((r) => r.cssText));
  assert.ok(frames.length >= 6, 'a set of keyframes for each level');
  for (const text of frames) assert.ok(!text.includes('var('), text.slice(0, 60));
  // a dialog is blurred glass over everything, so the lights hold still while one is open
  const state = () => page.locator('.sky i').first().evaluate((n) => getComputedStyle(n).animationPlayState);
  assert.equal(await state(), 'running');
  await page.click('#settings');
  assert.equal(await state(), 'paused');
  // a dialog with a long list scrolls; blurred glass behind a scrolling list flickers on a tablet, so it is plain
  assert.equal(await page.locator('#sheet .panel').evaluate((n) => getComputedStyle(n).backdropFilter ?? getComputedStyle(n).webkitBackdropFilter), 'none');
});

await scenario('pressing a button shows at once', {}, async ({ page }) => {
  for (const sel of ['#settings', '.pick', '.tool', '.step .plus', '#go']) {
    const box = await page.locator(sel).first().boundingBox();
    const look = () => page.locator(sel).first().evaluate((n) => { const c = getComputedStyle(n); return `${c.backgroundColor}|${c.transform}|${c.filter}`; });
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
  await until(async () => (await page.getAttribute('#chart', 'data-mode')) === 'shot', 'chart switched to the shot');
  assert.equal(await page.getAttribute('#chart', 'data-top'), '10');
  await until(async () => parseFloat(await text(page, '#r-pressure .value')) > 10.5, 'pressure passes 10 bar', 8000);
  await until(async () => (await page.getAttribute('#chart', 'data-top')) === '12', 'the scale has grown');
});

await scenario('with group-head buttons the screen points to them', { ghc: true }, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
  await expectText(page, '#go', '그룹헤드 버튼으로 시작');
  assert.equal(await page.isDisabled('#go'), true);
  await page.click('#tool-flush');
  await expectText(page, '#sheet h2', '물흘리기 설정');
  await expectText(page, '#tool-ghc', /그룹헤드/);
  assert.equal(await page.locator('#tool-run').count(), 0, 'no start button: it starts from the group head');
  assert.equal(mock.state.machine.state, 'idle');
  await page.click('#sheet [data-act="cancel"]');
  mock.control.setMachineState('espresso');
  await expectText(page, '#go', '정지');
  await page.waitForTimeout(900);
  await page.click('#go');
  await expectText(page, '#go', '그룹헤드 버튼으로 시작');
  assert.equal(mock.state.machine.state, 'idle');
});

await scenario('the power button puts the machine to sleep and shows a clock; a tap wakes it', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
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
  await expectText(page, '#status b', '준비됨');
  assert.equal(mock.state.machine.state, 'idle');
});

await scenario('a missing scale can be looked for from the weight tile', {}, async ({ page, mock }) => {
  await expectText(page, '#r-weight .value', /36 g/);
  mock.control.setScaleConnected(false);
  await expectText(page, '#r-weight .value', '저울 연결');
  await page.click('#r-weight');
  await expectText(page, '#r-weight .value', /36 g/);
  await expectText(page, '#notice', '저울이 연결되었습니다.');
  assert.equal(mock.state.scans, 1);
});

await scenario('the settings menu can look for the scale and says when none is found', { scaleInReach: false }, async ({ page, mock }) => {
  mock.control.setScaleConnected(false);
  await expectText(page, '#r-weight .value', '저울 연결');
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
  await expectText(page, '#status b', '준비됨');
  mock.control.setMachineConnected(false);
  await expectText(page, '#status b', '연결 끊김');
  assert.equal(await page.locator('#go').isDisabled(), true);
  mock.control.setMachineConnected(true);
  await expectText(page, '#status b', '준비됨');
  mock.control.setMachineState('sleeping');
  await page.waitForSelector('#saver', { state: 'visible' }); // also when the machine was put to sleep elsewhere
  await page.click('#saver');
  await expectText(page, '#status b', '준비됨');
});

await scenario('reverts and explains when saving fails', { allowFailure: true }, async ({ page, mock }) => {
  mock.control.failNext(/workflow/);
  await page.click('#dose .plus');
  await expectText(page, '#notice', /저장하지 못했습니다/);
  await expectText(page, '#dose .value', /^18\.0/);
});

await scenario('works with nothing registered', { seed: 'empty' }, async ({ page, mock }) => {
  await expectText(page, '#beans', /원두 추가/);
  await expectText(page, '#grinder b', '선택 안 함');
  await expectText(page, '#grind .value', '–');
  await expectText(page, '#status b', '준비됨');
  await page.click('#go');
  await until(() => mock.state.machine.state === 'espresso', 'shot started');
  await noOverflow(page);
});


await scenario('registers a bean through the dialog', {}, async ({ page, mock }) => {
  await page.click('#beans [data-add]');
  await page.fill('#bean-roaster', '리브레');
  await page.fill('#bean-name', '에티오피아 구지');
  await page.selectOption('#bean-roast', 'Light');
  await page.fill('#bean-date', '2026-11-20');
  await page.fill('#bean-country', '에티오피아');
  await page.fill('#bean-processing', 'washed');
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'bean-form.png') });
  await page.click('#bean-save');
  await expectText(page, '#beans .bean.on b', '에티오피아 구지');
  assert.equal(mock.state.beans.at(-1).country, '에티오피아');
  assert.equal(mock.state.batches.at(-1).roastDate, '2026-11-20T00:00:00Z');
  await hold(page, '#beans .bean.on');
  await page.click('#sheet [data-act="edit"]');
  assert.equal(await page.inputValue('#bean-date'), '2026-11-20');
  assert.equal(await page.inputValue('#bean-processing'), 'washed');
  await page.click('#sheet [data-act="cancel"]');
  await expectText(page, '#beans .bean.on span', '리브레 · Light');
  assert.equal(mock.state.workflow.context.coffeeName, '에티오피아 구지 (Light)');
  assert.equal(await page.locator('#sheet').isHidden(), true);
});

await scenario('keeps the bean form above the on-screen keyboard', {}, async ({ page }) => {
  await page.click('#beans [data-add]');
  const bottom = await page.locator('#bean-save').evaluate((n) => n.getBoundingClientRect().bottom / innerHeight);
  assert.ok(bottom < 0.55, `save button sits at ${Math.round(bottom * 100)}% of the screen height`);
});

const manyBeans = (mock) => {
  for (let i = 4; i <= 60; i++) {
    mock.state.beans.push({ id: `bean-${i}`, roaster: i % 2 ? '커피 리브레' : '프릳츠 커피 컴퍼니', name: `수입 원두 이름이 긴 것 ${i}`, archived: false });
    mock.state.batches.push({ id: `batch-${i}`, beanId: `bean-${i}`, roastLevel: 'medium', roastDate: null, archived: false });
  }
  mock.state.shots = [40, 40, 21, 33, 8, 50].map((n) => ({ id: `s${n}`, workflow: { context: { beanBatchId: `batch-${n}` } } }));
};
await scenario('with many beans the row holds the five used last, and the rest open from a list', { prepare: manyBeans }, async ({ page, mock }) => {
  const row = () => page.locator('#beans .bean[data-id]').evaluateAll((ns) => ns.map((n) => n.dataset.id));
  await until(async () => (await row()).join() === 'bean-1,bean-8,bean-21,bean-33,bean-40', 'the bean in use and those of the latest shots');
  // all of it is in sight: nothing to swipe
  for (const [width, height] of [[1366, 1024], [1280, 800], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await page.locator('#beans').evaluate((n) => n.scrollWidth <= n.clientWidth + 1), `the row fits at ${width}`);
    const all = await page.locator('#beans [data-all]').boundingBox();
    assert.ok(all.width >= 40 && all.height >= 40, `the list button is large enough at ${width}: ${all.width}x${all.height}`);
    await noOverflow(page);
  }
  await page.setViewportSize({ width: 1366, height: 1024 });
  await page.screenshot({ path: path.join(out, 'beans-row.png') });
  // choosing one in the row moves nothing
  await page.click('#beans .bean[data-id="bean-33"]');
  await until(() => mock.state.workflow.context.beanBatchId === 'batch-33', 'chosen');
  assert.equal((await row()).join(), 'bean-1,bean-8,bean-21,bean-33,bean-40');
  // the list: every bean, found by name or roaster
  await page.click('#beans [data-all]');
  assert.equal(await page.locator('#sheet .item[data-id]').count(), 60);
  assert.equal(await page.locator('#sheet .item.on').getAttribute('data-id'), 'bean-33');
  const box = await page.locator('#sheet .panel').boundingBox();
  assert.ok(box.y + box.height <= 1024, 'the list scrolls inside the screen');
  await page.screenshot({ path: path.join(out, 'beans-list.png') });
  await page.fill('#list-search', '리브레');
  assert.equal(await page.locator('#sheet .item[data-id]:visible').count(), 28);
  await page.fill('#list-search', '긴 것 57');
  assert.equal(await page.locator('#sheet .item[data-id]:visible').count(), 1);
  assert.equal(await page.locator('#sheet .item-row:visible').count(), 1, 'its edit button goes with it');
  await page.click('#sheet .item[data-id="bean-57"]');
  assert.equal(await page.locator('#sheet').isVisible(), false);
  // the new one takes the place of the one used longest ago
  await until(async () => (await row()).join() === 'bean-1,bean-21,bean-33,bean-40,bean-57', 'the oldest leaves the row');
  await expectText(page, '#beans .bean.on b', /57/);
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  assert.equal((await row()).join(), 'bean-1,bean-21,bean-33,bean-40,bean-57', 'remembered');
  // a bean outside the row can be edited or put away from the list too
  await page.click('#beans [data-all]');
  await page.click('#sheet [data-more="bean-12"]');
  await page.click('#sheet [data-act="archive"]');
  await until(() => mock.state.beans.find((b) => b.id === 'bean-12').archived === true, 'put away');
});

await scenario('with five beans or fewer there is no list button', {}, async ({ page }) => {
  assert.equal(await page.locator('#beans .bean[data-id]').count(), 3);
  assert.equal(await page.locator('#beans [data-all]').count(), 0);
});

await scenario('refuses a bean without a name', {}, async ({ page, mock }) => {
  await page.click('#beans [data-add]');
  await page.fill('#bean-roaster', '리브레');
  await page.click('#bean-save');
  assert.equal(await page.locator('#sheet').isVisible(), true);
  assert.equal(mock.state.beans.length, 3);
  await page.click('#sheet [data-act="cancel"]');
  assert.equal(await page.locator('#sheet').isHidden(), true);
});

await scenario('a profile with many steps still fits the screen', {}, async ({ page, mock }) => {
  const step = mock.state.workflow.profile.steps[0];
  mock.state.workflow.profile.steps = ['Fill start', 'Fill', 'Infuse', 'Pressure Up', '9 Bar Hold', 'Pressure Decline', '5 Bar Hold', 'Flow Limit'].map((name) => ({ ...step, name }));
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  assert.match(await page.getAttribute('#chart', 'aria-label'), /Fill start .*Flow Limit/);
  const width = page.viewportSize().width;
  for (const sel of ['#go', '#r-weight', '.chart', '#legend', '#settings']) {
    const box = await page.locator(sel).boundingBox();
    assert.ok(box.x + box.width <= width, `${sel} ends at ${Math.round(box.x + box.width)} on a ${width} wide screen`);
  }
  // the numbers stay inside their own places, also on a small tablet
  await page.click('#go');
  await until(async () => (await text(page, '#phase-goal')).startsWith('유량 목표'), 'the shot runs', 8000);
  for (const [w, h] of [[1024, 768], [1280, 800], [1366, 1024]]) {
    await page.setViewportSize({ width: w, height: h });
    const over = await page.evaluate(() => {
      const right = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().right; };
      return [['.read', '.value'], ['.over', '#legend']].flatMap(([place, part]) => [...document.querySelectorAll(place)]
        .filter((n) => !n.hidden && right(n.querySelector(part)) > n.getBoundingClientRect().right + 1).map((n) => `${place} ${n.textContent}`));
    });
    assert.deepEqual(over, [], `at ${w}x${h}`);
  }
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
  assert.equal((await text(page, '#phase-goal')).split('→').length, 4);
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
  await expectText(page, '#grinder b', '선택 안 함');
  assert.equal(mock.state.grinders[0].archived, true);
  await page.click('#grinder');
  assert.equal(await page.locator('#sheet [data-remove]').count(), 0);
});

await scenario('edits and archives a bean from a long press', {}, async ({ page, mock }) => {
  await hold(page, '#beans .bean[data-id="bean-1"]');
  await page.click('#sheet [data-act="edit"]');
  assert.equal(await page.inputValue('#bean-name'), 'Dark Libre');
  await page.selectOption('#bean-roast', 'Medium Dark');
  await page.click('#bean-save');
  await expectText(page, '#beans .bean.on span', 'COFFEE LIBRE · Medium Dark');
  assert.equal(mock.state.workflow.context.coffeeName, 'Dark Libre (Medium Dark)');
  await hold(page, '#beans .bean[data-id="bean-2"]');
  await page.click('#sheet [data-act="archive"]');
  await until(async () => (await page.locator('#beans .bean[data-id]').count()) === 2, 'bean left the row');
  assert.equal(mock.state.beans.find((b) => b.id === 'bean-2').archived, true);
  await expectText(page, '#beans .bean.on b', 'Dark Libre');
});

await scenario('keeps long names inside the screen', {}, async ({ page }) => {
  await page.click('#beans [data-add]');
  await page.fill('#bean-roaster', '아주아주긴이름의로스터리'.repeat(3));
  await page.fill('#bean-name', '끝없이이어지는원두이름'.repeat(6));
  await page.click('#bean-save');
  await expectText(page, '#beans .bean.on b', /끝없이/);
  await noOverflow(page);
  const w = await page.locator('#beans .bean.on').evaluate((n) => n.getBoundingClientRect().width);
  assert.ok(w < 320, `bean chip too wide: ${w}`);
});

await scenario('offers Streamline from a long press on settings', {}, async ({ page }) => {
  await hold(page, '#settings');
  await expectText(page, '#sheet [data-act="streamline"]', /Streamline/);
  await page.click('#sheet [data-act="streamline"]');
  await expectText(page, '#notice', /Decaid 앱 안에서만/);
});

await scenario('a late answer does not put its panel over what was opened meanwhile', {}, async ({ page }) => {
  await page.route('**/api/v1/workflow', async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue(); });
  await page.click('#tool-steam');
  await page.click('#tool-heater');
  await page.click('#sheet [data-act="cancel"]');
  await page.click('#beans [data-add]');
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
  await hold(page, '#beans .bean.on');
  await page.click('#sheet [data-act="edit"]');
  assert.equal(await page.inputValue('#bean-roast'), 'Omni');
  await page.fill('#bean-country', '케냐');
  await page.click('#bean-save');
  await until(() => mock.state.beans[0].country === '케냐', 'the bean is saved');
  assert.match(mock.state.batches[0].roastLevel, /omni/i);
});

await scenario('a touch on the screen reaches Decaid as a sign of use', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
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
  await page.waitForSelector('#sheet [data-act="background"]');
  assert.equal(await page.locator('#sheet [data-act="simulate"]').count(), 0);
});

await scenario('the lights behind the glass stand still unless asked; switched on they drift, and that is remembered', {}, async ({ page }) => {
  const moving = () => page.locator('.sky i').first().evaluate((n) => getComputedStyle(n).animationName !== 'none' && getComputedStyle(n).animationPlayState === 'running');
  assert.equal(await page.locator('.sky i').count(), 3);
  // off to begin with: inside the Decaid app a screen that keeps moving makes touches slow to answer
  assert.equal(await moving(), false);
  await page.click('#settings');
  await expectText(page, '#sheet [data-act="motion"]', /배경 움직임: 꺼짐/);
  await page.click('#sheet [data-act="motion"]');
  await expectText(page, '#sheet [data-act="motion"]', /배경 움직임: 은은하게/);
  // animated, though it holds still while the menu is open
  assert.notEqual(await page.locator('.sky i').first().evaluate((n) => getComputedStyle(n).animationName), 'none');
  await page.click('#sheet [data-act="motion"]');
  await expectText(page, '#sheet [data-act="motion"]', /배경 움직임: 뚜렷하게/);
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  assert.equal(await moving(), true);
  const a = await page.locator('.sky i').first().boundingBox();
  await page.waitForTimeout(1500);
  const b = await page.locator('.sky i').first().boundingBox();
  assert.ok(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) > 1, 'the light has visibly moved');
  assert.ok(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 80, 'but it does not race');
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
  assert.equal(await page.locator('#editor').isHidden(), true);
  const saved = mock.state.workflow.profile;
  assert.equal(saved.steps.length, 3);
  assert.deepEqual([saved.steps[1].pressure, saved.steps[1].transition, saved.steps[1].sensor], [6, 'smooth', 'water']);
  assert.deepEqual(saved.steps[1].exit, { type: 'flow', condition: 'under', value: 2.1 });
  assert.equal(saved.steps[2].name, '감압');
  assert.equal(saved.target_volume, 1);
  assert.equal(mock.state.profiles[0].profile.steps.length, 3);
  assert.equal(mock.state.profiles[0].profile.steps[1].pressure, 9, 'the built-in profile is untouched');
  assert.match(await page.getAttribute('#chart', 'aria-label'), /감압/);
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
    for (const [name, rgb] of Object.entries({ pressure: [134, 242, 174], flow: [134, 200, 255], weight: [201, 154, 107] })) {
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

await scenario('the background can be changed and is remembered', {}, async ({ page, mock }) => {
  const first = await page.getAttribute('#app', 'data-bg');
  assert.equal(first, 'dawn');
  await page.click('#settings');
  await page.click('#sheet [data-act="background"]');
  const second = await page.getAttribute('#app', 'data-bg');
  assert.notEqual(second, first);
  const image = await page.locator('.sky i').first().evaluate((n) => getComputedStyle(n, '::before').backgroundImage);
  assert.ok(image.includes('gradient'), 'the new background is drawn');
  await page.reload();
  await page.waitForSelector('#app[data-ready="true"]');
  assert.equal(await page.getAttribute('#app', 'data-bg'), second);
});

await browser.close();
console.log(results.join('\n'));
console.log(failed ? `\n${failed} scenario(s) failed` : '\nall scenarios passed');
process.exit(failed ? 1 : 0);
