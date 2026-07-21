import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from '../server.js';

class BrowserSession {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
  }

  async request(path, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    if (options.body && typeof options.body !== 'string') {
      headers['Content-Type'] = 'application/json';
      options = { ...options, body: JSON.stringify(options.body) };
    }
    const response = await fetch(`${this.baseUrl}${path}`, { ...options, headers });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const body = await response.json();
    return { response, body };
  }
}

test('two isolated sessions can register, join, play a turn, and see only their own cards', async (t) => {
  const running = await startServer({ port: 0, host: '127.0.0.1', databasePath: ':memory:' });
  t.after(() => running.stop());
  const baseUrl = `http://127.0.0.1:${running.address.port}`;
  const alice = new BrowserSession(baseUrl);
  const bob = new BrowserSession(baseUrl);
  const outsider = new BrowserSession(baseUrl);

  const aliceRegistration = await alice.request('/api/register', {
    method: 'POST', body: { username: 'AliceTest', password: 'correct horse' },
  });
  assert.equal(aliceRegistration.response.status, 201);
  const aliceId = aliceRegistration.body.user.id;

  const bobRegistration = await bob.request('/api/register', {
    method: 'POST', body: { username: 'BobTest', password: 'battery staple' },
  });
  assert.equal(bobRegistration.response.status, 201);
  const bobId = bobRegistration.body.user.id;

  await outsider.request('/api/register', {
    method: 'POST', body: { username: 'Watcher', password: 'not invited' },
  });

  const created = await alice.request('/api/games', { method: 'POST', body: {} });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.game.status, 'waiting');
  const gameId = created.body.game.id;

  const denied = await outsider.request(`/api/games/${gameId}`);
  assert.equal(denied.response.status, 403);

  const joined = await bob.request(`/api/games/${gameId}/join`, { method: 'POST', body: {} });
  assert.equal(joined.response.status, 200);
  assert.equal(joined.body.game.status, 'playing');
  assert.equal(joined.body.game.hand.length, 10);
  assert.equal(joined.body.game.opponent.cardCount, 10);

  let aliceView = (await alice.request(`/api/games/${gameId}`)).body.game;
  let bobView = (await bob.request(`/api/games/${gameId}`)).body.game;
  assert.equal(aliceView.hand.length, 10);
  assert.equal(bobView.hand.length, 10);
  assert.deepEqual(new Set(aliceView.hand.map((card) => card.id)).intersection(new Set(bobView.hand.map((card) => card.id))).size, 0);
  assert.equal('stock' in aliceView, false);
  assert.equal('hands' in aliceView, false);
  const aliceJson = JSON.stringify(aliceView);
  for (const card of bobView.hand) assert.equal(aliceJson.includes(`\"${card.id}\"`), false, `Alice response leaked ${card.id}`);

  const first = aliceView.turnPlayerId === aliceId ? alice : bob;
  const second = first === alice ? bob : alice;
  let response = await first.request(`/api/games/${gameId}/action`, { method: 'POST', body: { type: 'pass' } });
  assert.equal(response.response.status, 200);
  response = await second.request(`/api/games/${gameId}/action`, { method: 'POST', body: { type: 'pass' } });
  assert.equal(response.response.status, 200);

  aliceView = (await alice.request(`/api/games/${gameId}`)).body.game;
  bobView = (await bob.request(`/api/games/${gameId}`)).body.game;
  const drawingSession = aliceView.turnPlayerId === aliceId ? alice : bob;
  const watchingSession = drawingSession === alice ? bob : alice;
  const drawResult = await drawingSession.request(`/api/games/${gameId}/action`, {
    method: 'POST', body: { type: 'draw', source: 'stock' },
  });
  assert.equal(drawResult.response.status, 200);
  assert.equal(drawResult.body.game.hand.length, 11);
  assert.equal(drawResult.body.game.phase, 'discard');

  const watcherDuringDraw = await watchingSession.request(`/api/games/${gameId}`);
  assert.equal(watcherDuringDraw.body.game.opponent.cardCount, 11);
  assert.equal(watcherDuringDraw.body.game.hand.length, 10);
  const drawnCardId = drawResult.body.game.drawn.cardId;
  assert.equal(JSON.stringify(watcherDuringDraw.body.game).includes(drawnCardId), false);

  const discarded = drawResult.body.game.hand.find((card) => card.id !== drawnCardId);
  const discardResult = await drawingSession.request(`/api/games/${gameId}/action`, {
    method: 'POST', body: { type: 'discard', cardId: discarded.id },
  });
  assert.equal(discardResult.response.status, 200);
  assert.equal(discardResult.body.game.hand.length, 10);
  const watcherAfterDiscard = await watchingSession.request(`/api/games/${gameId}`);
  assert.equal(watcherAfterDiscard.body.game.discardTop.id, discarded.id);
  assert.equal(watcherAfterDiscard.body.game.opponent.cardCount, 10);

  const wrongTurn = await drawingSession.request(`/api/games/${gameId}/action`, {
    method: 'POST', body: { type: 'draw', source: 'stock' },
  });
  assert.equal(wrongTurn.response.status, 409);

  assert.equal(aliceView.you.id, aliceId);
  assert.equal(bobView.you.id, bobId);
});

test('authentication rejects duplicate names case-insensitively and bad credentials', async (t) => {
  const running = await startServer({ port: 0, host: '127.0.0.1', databasePath: ':memory:' });
  t.after(() => running.stop());
  const baseUrl = `http://127.0.0.1:${running.address.port}`;
  const first = new BrowserSession(baseUrl);
  const second = new BrowserSession(baseUrl);

  await first.request('/api/register', { method: 'POST', body: { username: 'CaseName', password: 'a valid pass' } });
  const duplicate = await second.request('/api/register', { method: 'POST', body: { username: 'casename', password: 'another pass' } });
  assert.equal(duplicate.response.status, 409);
  const badLogin = await second.request('/api/login', { method: 'POST', body: { username: 'CaseName', password: 'wrong pass' } });
  assert.equal(badLogin.response.status, 401);
  const login = await second.request('/api/login', { method: 'POST', body: { username: 'casename', password: 'a valid pass' } });
  assert.equal(login.response.status, 200);
});

test('guests can enter without passwords, host a table, and join directly by code', async (t) => {
  const running = await startServer({ port: 0, host: '127.0.0.1', databasePath: ':memory:' });
  t.after(() => running.stop());
  const baseUrl = `http://127.0.0.1:${running.address.port}`;
  const host = new BrowserSession(baseUrl);
  const joiner = new BrowserSession(baseUrl);

  const hostGuest = await host.request('/api/guest', {
    method: 'POST', body: { nickname: 'Dealer' },
  });
  assert.equal(hostGuest.response.status, 201);
  assert.equal(hostGuest.body.user.guest, true);
  assert.match(hostGuest.body.user.username, /^Dealer-G[A-Z0-9]{3}$/);

  const created = await host.request('/api/games', { method: 'POST', body: {} });
  assert.equal(created.response.status, 201);
  const gameId = created.body.game.id;

  const joiningGuest = await joiner.request('/api/guest', {
    method: 'POST', body: { nickname: 'Friend' },
  });
  assert.equal(joiningGuest.response.status, 201);
  assert.equal(joiningGuest.body.user.guest, true);
  assert.match(joiningGuest.body.user.username, /^Friend-G[A-Z0-9]{3}$/);

  const joined = await joiner.request(`/api/games/${gameId}/join`, { method: 'POST', body: {} });
  assert.equal(joined.response.status, 200);
  assert.equal(joined.body.game.status, 'playing');
  assert.equal(joined.body.game.hand.length, 10);
  assert.equal(joined.body.game.opponent.cardCount, 10);

  const hostView = await host.request(`/api/games/${gameId}`);
  assert.equal(hostView.body.game.status, 'playing');
  assert.equal(hostView.body.game.opponent.username, joiningGuest.body.user.username);
  assert.equal(hostView.body.game.hand.length, 10);

  const loginAttempt = new BrowserSession(baseUrl);
  const rejected = await loginAttempt.request('/api/login', {
    method: 'POST', body: { username: hostGuest.body.user.username, password: 'not a guest password' },
  });
  assert.equal(rejected.response.status, 401);
});

test('accounts, sessions, and waiting games survive a server restart', async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'knock-room-persistence-'));
  const databasePath = path.join(tempRoot, 'app.sqlite');
  let running = await startServer({ port: 0, host: '127.0.0.1', databasePath });
  const session = new BrowserSession(`http://127.0.0.1:${running.address.port}`);
  try {
    const registered = await session.request('/api/register', {
      method: 'POST', body: { username: 'Persistent', password: 'durable password' },
    });
    assert.equal(registered.response.status, 201);
    const created = await session.request('/api/games', { method: 'POST', body: {} });
    const gameId = created.body.game.id;
    await running.stop();

    running = await startServer({ port: 0, host: '127.0.0.1', databasePath });
    session.baseUrl = `http://127.0.0.1:${running.address.port}`;
    const me = await session.request('/api/me');
    assert.equal(me.body.user.username, 'Persistent');
    const restored = await session.request(`/api/games/${gameId}`);
    assert.equal(restored.response.status, 200);
    assert.equal(restored.body.game.status, 'waiting');
    assert.equal(restored.body.game.id, gameId);
  } finally {
    await running.stop().catch(() => {});
    await rm(tempRoot, { recursive: true, force: true });
  }
});
