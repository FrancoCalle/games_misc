import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '/usr/lib/node_modules/@executeautomation/playwright-mcp-server/node_modules/playwright/index.mjs';
import { startServer } from '../server.js';

const tempRoot = await mkdtemp(path.join(tmpdir(), 'knock-room-e2e-'));
const outputRoot = path.resolve('test-results');
await mkdir(outputRoot, { recursive: true });

const running = await startServer({
  port: 0,
  host: '127.0.0.1',
  databasePath: path.join(tempRoot, 'browser.sqlite'),
});
const baseUrl = `http://127.0.0.1:${running.address.port}`;
const executablePath = process.env.CHROMIUM_PATH
  ?? '/home/franc/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome';
const browser = await chromium.launch({ headless: true, executablePath });
const consoleErrors = [];

async function openVisitor(label, viewport) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${label}: ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`${label}: ${error.message}`));
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  return { context, page };
}

async function makePlayer(username, password, viewport) {
  const visitor = await openVisitor(username, viewport);
  const { page } = visitor;
  await page.locator('#register-tab').click();
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('#auth-submit').click();
  await page.locator('#lobby-view').waitFor({ state: 'visible' });
  console.log(`${username} registered in an isolated browser context.`);
  return visitor;
}

try {
  const alice = await makePlayer('AliceBrowser', 'correct horse battery', { width: 1365, height: 900 });

  // Exercise an actual sign-out/sign-in cycle, rather than relying only on registration.
  await alice.page.locator('#logout-button').click();
  await alice.page.locator('#auth-view').waitFor({ state: 'visible' });
  await alice.page.locator('#username').fill('AliceBrowser');
  await alice.page.locator('#password').fill('correct horse battery');
  await alice.page.locator('#auth-submit').click();
  await alice.page.locator('#lobby-view').waitFor({ state: 'visible' });
  console.log('Alice completed a sign-out/sign-in cycle.');

  const bob = await openVisitor('BobGuest', { width: 1180, height: 820 });

  await alice.page.locator('#create-game-button').click();
  await alice.page.locator('#waiting-room').waitFor({ state: 'visible' });
  const gameCode = (await alice.page.locator('#waiting-code').textContent()).trim();
  assert.match(gameCode, /^[A-Z0-9]{6}$/);
  console.log(`Alice created table ${gameCode}.`);

  await bob.page.locator('#guest-nickname').fill('BobGuest');
  await bob.page.locator('#guest-game-code').fill(gameCode);
  await bob.page.locator('#guest-submit').click();
  await bob.page.locator('#game-table-wrap').waitFor({ state: 'visible' });
  await alice.page.locator('#game-table-wrap').waitFor({ state: 'visible' });
  assert.match(await bob.page.locator('#your-name').textContent(), /^BobGuest-G[A-Z0-9]{3}$/);
  console.log('Bob entered as a guest with the code and both browser contexts reached the table.');

  assert.equal(await alice.page.locator('#your-hand .hand-card-button').count(), 10);
  assert.equal(await bob.page.locator('#your-hand .hand-card-button').count(), 10);
  assert.equal(await alice.page.locator('#opponent-hand .mini-card-back').count(), 10);
  assert.equal(await bob.page.locator('#opponent-hand .mini-card-back').count(), 10);
  assert.equal(await alice.page.locator('#opponent-hand .playing-card').count(), 0);
  assert.equal(await bob.page.locator('#opponent-hand .playing-card').count(), 0);

  const first = await alice.page.locator('#pass-button').isVisible() ? alice.page : bob.page;
  const second = first === alice.page ? bob.page : alice.page;
  await first.locator('#pass-button').click();
  await second.locator('#pass-button').waitFor({ state: 'visible' });
  await second.locator('#pass-button').click();
  console.log('Both opening passes synchronized.');

  // The non-dealer made the first opening choice and draws after both players pass.
  const drawingPage = first;
  const observingPage = second;
  await drawingPage.locator('#stock-pile').click();
  await drawingPage.locator('#your-hand .hand-card-button').nth(10).waitFor({ state: 'visible' });
  assert.equal(await drawingPage.locator('#your-hand .hand-card-button').count(), 11);
  await observingPage.locator('#opponent-hand .mini-card-back').nth(10).waitFor({ state: 'visible' });
  console.log('A private stock draw synchronized as only an opponent card count.');

  await drawingPage.locator('#your-hand .hand-card-button:not([disabled])').first().click();
  await drawingPage.locator('#discard-button').click();
  await observingPage.locator('#opponent-hand .mini-card-back').nth(10).waitFor({ state: 'hidden' });
  assert.equal(await drawingPage.locator('#your-hand .hand-card-button').count(), 10);
  assert.equal(await observingPage.locator('#opponent-hand .mini-card-back').count(), 10);
  console.log('The discard synchronized and turn ownership changed.');

  await alice.page.screenshot({ path: path.join(outputRoot, 'desktop-game.png'), fullPage: true });
  await bob.page.setViewportSize({ width: 390, height: 844 });
  await bob.page.screenshot({ path: path.join(outputRoot, 'mobile-game.png'), fullPage: true });
  assert.equal(await bob.page.locator('#game-table-wrap').isVisible(), true);
  assert.equal(await bob.page.locator('#your-hand').isVisible(), true);
  assert.equal(await bob.page.locator('#discard-card').isVisible(), true);

  assert.deepEqual(consoleErrors, []);
  console.log(`Browser check passed for table ${gameCode}: two isolated contexts joined, passed, drew, and discarded.`);
  console.log(`Screenshots: ${path.join(outputRoot, 'desktop-game.png')}, ${path.join(outputRoot, 'mobile-game.png')}`);

  await alice.context.close();
  await bob.context.close();
} finally {
  await browser.close();
  await running.stop();
  await rm(tempRoot, { recursive: true, force: true });
}
