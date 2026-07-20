import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { chromium } from '/usr/lib/node_modules/@executeautomation/playwright-mcp-server/node_modules/playwright/index.mjs';

const baseUrl = process.env.BASE_URL ?? 'https://the-knock-room-franco.onrender.com';
const executablePath = process.env.CHROMIUM_PATH
  ?? '/home/franc/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const outputRoot = path.resolve('test-results');
await mkdir(outputRoot, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  const response = await page.goto(baseUrl, { waitUntil: 'networkidle' });
  assert.equal(response?.status(), 200);
  await page.locator('#auth-view').waitFor({ state: 'visible' });
  await page.locator('#auth-submit').waitFor({ state: 'visible' });
  const dimensions = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  assert.ok(
    dimensions.documentWidth <= dimensions.viewportWidth,
    `Horizontal overflow: document is ${dimensions.documentWidth}px in a ${dimensions.viewportWidth}px viewport`,
  );
  assert.deepEqual(errors, []);
  const screenshotPath = path.join(outputRoot, 'public-mobile.png');
  await page.screenshot({ path: screenshotPath, fullPage: true });
  console.log(`Public mobile check passed at ${baseUrl} (${dimensions.viewportWidth}px wide).`);
  console.log(`Screenshot: ${screenshotPath}`);
} finally {
  await browser.close();
}
