import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from '/usr/lib/node_modules/@executeautomation/playwright-mcp-server/node_modules/playwright/index.mjs';

const baseUrl = process.argv[2] ?? process.env.BASE_URL ?? 'https://the-knock-room-franco.onrender.com';
const executablePath = process.env.CHROMIUM_PATH
  ?? '/home/franc/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const outputRoot = path.resolve('test-results');
await mkdir(outputRoot, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath });
const errors = [];

async function openPage(label, viewport = { width: 390, height: 844 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`${label}: ${error.message}`));
  const response = await page.goto(baseUrl, { waitUntil: 'networkidle' });
  assert.equal(response?.status(), 200);
  return { context, page };
}

try {
  const host = await openPage('public-host');
  await host.page.locator('#auth-view').waitFor({ state: 'visible' });
  await host.page.locator('#guest-submit').waitFor({ state: 'visible' });
  const dimensions = await host.page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert.ok(
    dimensions.documentWidth <= dimensions.viewportWidth,
    `Horizontal overflow: document is ${dimensions.documentWidth}px in a ${dimensions.viewportWidth}px viewport`,
  );
  const landingScreenshotPath = path.join(outputRoot, 'public-landing-mobile.png');
  await host.page.screenshot({ path: landingScreenshotPath, fullPage: true });

  const suffix = Date.now().toString(36).slice(-5);
  await host.page.locator('#guest-nickname').fill(`Host${suffix}`);
  await host.page.locator('#guest-submit').click();
  await host.page.locator('#lobby-view').waitFor({ state: 'visible' });
  await host.page.locator('#create-game-button').click();
  await host.page.locator('#waiting-room').waitFor({ state: 'visible' });
  const gameCode = (await host.page.locator('#waiting-code').textContent()).trim();
  assert.match(gameCode, /^[A-Z0-9]{6}$/);

  const joiner = await openPage('public-joiner');
  await joiner.page.locator('#guest-nickname').fill(`Join${suffix}`);
  await joiner.page.locator('#guest-game-code').fill(gameCode);
  await joiner.page.locator('#guest-submit').click();
  await joiner.page.locator('#game-table-wrap').waitFor({ state: 'visible' });
  await host.page.locator('#game-table-wrap').waitFor({ state: 'visible' });
  assert.equal(await host.page.locator('#your-hand .hand-card-button').count(), 10);
  assert.equal(await joiner.page.locator('#your-hand .hand-card-button').count(), 10);
  assert.equal(await host.page.locator('#opponent-hand .mini-card-back').count(), 10);
  assert.equal(await joiner.page.locator('#opponent-hand .mini-card-back').count(), 10);
  assert.deepEqual(errors, []);

  const screenshotPath = path.join(outputRoot, 'public-mobile.png');
  await joiner.page.screenshot({ path: screenshotPath, fullPage: true });
  console.log(`Public guest game passed at ${baseUrl}: table ${gameCode} started in two isolated sessions.`);
  console.log(`Mobile viewport: ${dimensions.viewportWidth}px. Screenshots: ${landingScreenshotPath}, ${screenshotPath}`);
  await host.context.close();
  await joiner.context.close();
} finally {
  await browser.close();
}
