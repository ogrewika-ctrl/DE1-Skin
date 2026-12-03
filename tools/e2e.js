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

async function scenario(name, opts, fn) {
  const { allowFailure, ...mockOpts } = opts;
  const mock = await startMock({ port: 0, skinPort: 0, skinDir: root, speed: 5, ...mockOpts });
  const page = await browser.newPage({ viewport: { width: 1366, height: 1024 } });
  const errors = [];
  // A missing key in the key-value store answers 404 by design; everything else must load.
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('response', (r) => {
    const expected = (r.status() === 404 && /\/store\//.test(r.url())) || (r.status() === 500 && opts.allowFailure);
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

const text = (page, sel) => page.locator(sel).first().innerText();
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
  for (const id of ['beans', 'status', 'steam', 'viz', 'settings', 'profile', 'grinder', 'temp', 'grind', 'dose', 'yield', 'reads', 'phases', 'chart', 'flush', 'go', 'notice']) {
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
  await expectText(page, '#steam b', '켜짐');
  await expectText(page, '#viz b', '자동 업로드');
  await expectText(page, '#go', '추출 시작');
  assert.equal(await page.locator('#phases .ph').count(), 3);
  await noOverflow(page);
  await page.screenshot({ path: path.join(out, 'idle.png') });
});

await scenario('adjusts values and toggles steam', {}, async ({ page, mock }) => {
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
  await page.click('#steam');
  await expectText(page, '#steam b', '꺼짐');
  assert.equal(mock.state.workflow.steamSettings.targetTemperature, 0);
});

await scenario('runs a shot', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
  await page.click('#go');
  await expectText(page, '#go', '정지');
  await page.waitForSelector('#phases .ph.now');
  await expectText(page, '#status b', /프리인퓨전|추출 중/);
  await until(async () => parseFloat(await text(page, '#r-pressure .value')) > 5, 'pressure rises', 6000);
  await until(async () => parseFloat(await text(page, '#r-weight .value')) > 5, 'weight rises', 6000);
  await page.screenshot({ path: path.join(out, 'shot.png') });
  await page.click('#go');
  await expectText(page, '#go', '추출 시작');
  assert.equal(mock.state.machine.state, 'idle');
  assert.equal(await page.locator('#phases .ph.now').count(), 0);
});

await scenario('flushes', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
  await page.click('#flush');
  await expectText(page, '#flush', '플러시 정지');
  assert.equal(mock.state.machine.state, 'flush');
  await page.click('#flush');
  await expectText(page, '#flush', '플러시');
});

await scenario('handles a lost machine and sleep', {}, async ({ page, mock }) => {
  await expectText(page, '#status b', '준비됨');
  mock.control.setMachineConnected(false);
  await expectText(page, '#status b', '연결 끊김');
  assert.equal(await page.locator('#go').isDisabled(), true);
  mock.control.setMachineConnected(true);
  await expectText(page, '#status b', '준비됨');
  mock.control.setMachineState('sleeping');
  await expectText(page, '#status b', '절전 중 · 눌러서 깨우기');
  await page.click('#status');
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

await browser.close();
console.log(results.join('\n'));
console.log(failed ? `\n${failed} scenario(s) failed` : '\nall scenarios passed');
process.exit(failed ? 1 : 0);
