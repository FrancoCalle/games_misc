import http from 'node:http';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createDatabase } from './src/db.js';
import {
  GameRuleError,
  analyzeHand,
  applyAction,
  publicCard,
  randomCode,
  sortCards,
  startMatch,
} from './src/gin.js';

const scrypt = promisify(scryptCallback);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(ROOT, 'public');
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
const GUEST_SESSION_MAX_AGE = 60 * 60 * 24;
const MAX_BODY_BYTES = 32_000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeUsername(value) {
  return String(value ?? '').trim().toLocaleLowerCase('en-US');
}

function validateUsername(value) {
  const username = String(value ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{3,20}$/.test(username)) {
    throw new ApiError(400, 'Username must be 3–20 letters, numbers, underscores, or hyphens.');
  }
  return username;
}

function validatePassword(value) {
  const password = String(value ?? '');
  if (password.length < 8 || password.length > 128) {
    throw new ApiError(400, 'Password must be between 8 and 128 characters.');
  }
  return password;
}

function validateGuestNickname(value) {
  const nickname = String(value ?? '').trim();
  if (!nickname) return 'Guest';
  if (!/^[a-zA-Z0-9_-]{2,14}$/.test(nickname)) {
    throw new ApiError(400, 'Guest nickname must be 2–14 letters, numbers, underscores, or hyphens.');
  }
  return nickname;
}

async function makePassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return { salt: salt.toString('base64url'), hash: derived.toString('base64url') };
}

async function checkPassword(password, saltString, expectedString) {
  const salt = Buffer.from(saltString, 'base64url');
  const expected = Buffer.from(expectedString, 'base64url');
  const actual = await scrypt(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const index = part.indexOf('=');
    if (index < 0) return ['', ''];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function sessionCookie(token, secure = false, maxAge = SESSION_MAX_AGE) {
  const flags = [
    `session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) flags.push('Secure');
  return flags.join('; ');
}

function clearSessionCookie() {
  return 'session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

function setSecurityHeaders(response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
}

function sendJson(response, status, body, extraHeaders = {}) {
  response.writeHead(status, { 'Content-Type': MIME_TYPES['.json'], ...extraHeaders });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const contentType = request.headers['content-type'] ?? '';
  if (!contentType.startsWith('application/json')) throw new ApiError(415, 'Send requests as JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new ApiError(400, 'Request contains invalid JSON.');
  }
}

function isSecureRequest(request) {
  return request.socket.encrypted || request.headers['x-forwarded-proto'] === 'https';
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  const expected = `${isSecureRequest(request) ? 'https' : 'http'}://${request.headers.host}`;
  if (origin !== expected) throw new ApiError(403, 'Cross-origin requests are not allowed.');
}

function userSummary(user) {
  return { id: user.id, username: user.username, guest: Boolean(user.is_guest) };
}

function playerDetails(game) {
  return {
    [game.player_one_id]: { id: game.player_one_id, username: game.player_one_name },
    ...(game.player_two_id ? { [game.player_two_id]: { id: game.player_two_id, username: game.player_two_name } } : {}),
  };
}

function waitingGameView(game, viewerId) {
  if (game.player_one_id !== viewerId) throw new ApiError(403, 'You are not a player in this game.');
  return {
    id: game.id,
    status: 'waiting',
    createdAt: game.created_at,
    player: { id: game.player_one_id, username: game.player_one_name },
  };
}

function availableActions(state, userId) {
  const actions = {
    pass: false,
    drawStock: false,
    drawDiscard: false,
    discard: false,
    nextRound: false,
    knockCards: [],
  };
  if (state.status === 'round_over') {
    actions.nextRound = true;
    return actions;
  }
  if (state.status !== 'playing' || state.turn !== userId) return actions;
  if (state.phase === 'opening') {
    actions.pass = true;
    actions.drawDiscard = true;
  } else if (state.phase === 'draw') {
    actions.drawStock = state.stock.length > 2;
    actions.drawDiscard = state.discard.length > 0;
  } else if (state.phase === 'discard') {
    actions.discard = true;
    for (const card of state.hands[userId]) {
      if (state.drawn?.source === 'discard' && state.drawn.cardId === card.id) continue;
      const remaining = state.hands[userId].filter((candidate) => candidate.id !== card.id);
      if (remaining.length === 10 && analyzeHand(remaining).deadwoodPoints <= 10) actions.knockCards.push(card.id);
    }
  }
  return actions;
}

function activeGameView(game, viewerId) {
  const state = JSON.parse(game.state_json);
  if (!state.players.includes(viewerId)) throw new ApiError(403, 'You are not a player in this game.');
  const details = playerDetails(game);
  const opponentId = state.players.find((id) => id !== viewerId);
  const myLayout = analyzeHand(state.hands[viewerId]);
  const matchWinnerId = state.status === 'match_over'
    ? state.players.find((id) => state.scores[id] >= state.targetScore)
    : null;

  return {
    id: game.id,
    status: state.status,
    phase: state.phase,
    roundNumber: state.roundNumber,
    targetScore: state.targetScore,
    turnPlayerId: state.turn,
    dealerId: state.dealer,
    matchWinnerId,
    you: details[viewerId],
    opponent: {
      ...details[opponentId],
      cardCount: state.hands[opponentId].length,
    },
    scores: state.scores,
    hand: sortCards(state.hands[viewerId]).map(publicCard),
    handAnalysis: {
      deadwoodPoints: myLayout.deadwoodPoints,
      meldCardIds: myLayout.melds.flat().map((card) => card.id),
      deadwoodCardIds: myLayout.deadwood.map((card) => card.id),
    },
    stockCount: state.stock.length,
    discardTop: publicCard(state.discard.at(-1)),
    drawn: state.drawn?.playerId === viewerId ? { source: state.drawn.source, cardId: state.drawn.cardId } : null,
    actions: availableActions(state, viewerId),
    history: state.history.map((event) => ({
      ...event,
      actor: event.actor ? details[event.actor] : null,
    })),
    roundResult: state.roundResult,
    updatedAt: game.updated_at,
  };
}

function publicGameView(game, viewerId) {
  return game.status === 'waiting' ? waitingGameView(game, viewerId) : activeGameView(game, viewerId);
}

function lobbyView(rows, userId) {
  return {
    waiting: rows.waiting.map((game) => ({
      id: game.id,
      host: game.host_name,
      createdAt: game.created_at,
    })),
    mine: rows.mine.map((game) => {
      const opponentName = game.player_one_id === userId ? game.player_two_name : game.player_one_name;
      return {
        id: game.id,
        status: game.status,
        opponent: opponentName ?? null,
        createdAt: game.created_at,
        updatedAt: game.updated_at,
      };
    }),
  };
}

async function serveStatic(request, response, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname;
  const normalized = path.normalize(requested).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_ROOT, normalized);
  if (!filePath.startsWith(PUBLIC_ROOT)) throw new ApiError(404, 'Not found.');

  try {
    const fileStats = await stat(filePath);
    if (fileStats.isDirectory()) filePath = path.join(filePath, 'index.html');
  } catch {
    // Client routes use the single-page application shell.
    if (!path.extname(pathname)) filePath = path.join(PUBLIC_ROOT, 'index.html');
    else throw new ApiError(404, 'Not found.');
  }

  const extension = path.extname(filePath).toLowerCase();
  const content = await readFile(filePath);
  const requiresRevalidation = ['.html', '.css', '.js'].includes(extension);
  response.writeHead(200, {
    'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream',
    'Cache-Control': requiresRevalidation ? 'no-cache' : 'public, max-age=3600',
  });
  response.end(content);
}

export async function createApplication(options = {}) {
  const databasePath = options.databasePath ?? process.env.DATABASE_PATH ?? path.join(ROOT, 'data', 'gin-rummy.sqlite');
  if (databasePath !== ':memory:') await mkdir(path.dirname(databasePath), { recursive: true });
  const database = createDatabase(databasePath);
  database.cleanupSessions();
  const streams = new Map();

  function notifyGame(gameId) {
    for (const response of streams.get(gameId) ?? []) {
      response.write(`event: update\ndata: ${JSON.stringify({ gameId, at: Date.now() })}\n\n`);
    }
  }

  async function currentUser(request) {
    const token = parseCookies(request.headers.cookie).session;
    return { user: database.findUserBySession(token), token };
  }

  async function routeApi(request, response, url) {
    const { user, token } = await currentUser(request);
    const method = request.method ?? 'GET';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) requireSameOrigin(request);

    if (method === 'GET' && url.pathname === '/api/health') {
      return sendJson(response, 200, { ok: true });
    }

    if (method === 'GET' && url.pathname === '/api/me') {
      return sendJson(response, 200, { user: user ? userSummary(user) : null });
    }

    if (method === 'POST' && url.pathname === '/api/register') {
      if (user) throw new ApiError(409, 'You are already signed in.');
      const body = await readJson(request);
      const username = validateUsername(body.username);
      const password = validatePassword(body.password);
      const credentials = await makePassword(password);
      let created;
      try {
        created = database.createUser(username, normalizeUsername(username), credentials.hash, credentials.salt);
      } catch (error) {
        if (String(error.message).includes('UNIQUE')) throw new ApiError(409, 'That username is already taken.');
        throw error;
      }
      const sessionToken = randomBytes(32).toString('base64url');
      database.createSession(sessionToken, created.id, Date.now() + SESSION_MAX_AGE * 1000);
      return sendJson(response, 201, { user: userSummary(created) }, {
        'Set-Cookie': sessionCookie(sessionToken, isSecureRequest(request)),
      });
    }

    if (method === 'POST' && url.pathname === '/api/guest') {
      if (user) throw new ApiError(409, 'You are already signed in.');
      const body = await readJson(request);
      const nickname = validateGuestNickname(body.nickname);
      let created;
      for (let attempt = 0; attempt < 12 && !created; attempt += 1) {
        const username = `${nickname}-G${randomCode(3)}`;
        try {
          created = database.createGuest(username, normalizeUsername(username));
        } catch (error) {
          if (!String(error.message).includes('UNIQUE')) throw error;
        }
      }
      if (!created) throw new ApiError(500, 'Could not create a unique guest name. Try again.');
      const sessionToken = randomBytes(32).toString('base64url');
      database.createSession(sessionToken, created.id, Date.now() + GUEST_SESSION_MAX_AGE * 1000);
      return sendJson(response, 201, { user: userSummary(created) }, {
        'Set-Cookie': sessionCookie(sessionToken, isSecureRequest(request), GUEST_SESSION_MAX_AGE),
      });
    }

    if (method === 'POST' && url.pathname === '/api/login') {
      if (user) throw new ApiError(409, 'You are already signed in.');
      const body = await readJson(request);
      const usernameKey = normalizeUsername(body.username);
      const password = String(body.password ?? '');
      const account = database.findUserForLogin(usernameKey);
      if (!account || account.is_guest || !(await checkPassword(password, account.password_salt, account.password_hash))) {
        throw new ApiError(401, 'Username or password is incorrect.');
      }
      const sessionToken = randomBytes(32).toString('base64url');
      database.createSession(sessionToken, account.id, Date.now() + SESSION_MAX_AGE * 1000);
      return sendJson(response, 200, { user: userSummary(account) }, {
        'Set-Cookie': sessionCookie(sessionToken, isSecureRequest(request)),
      });
    }

    if (method === 'POST' && url.pathname === '/api/logout') {
      database.deleteSession(token);
      return sendJson(response, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    }

    if (!user) throw new ApiError(401, 'Sign in to continue.');

    if (method === 'GET' && url.pathname === '/api/games') {
      return sendJson(response, 200, lobbyView(database.listGames(user.id), user.id));
    }

    if (method === 'POST' && url.pathname === '/api/games') {
      let game;
      for (let attempt = 0; attempt < 8 && !game; attempt += 1) {
        try {
          game = database.createGame(randomCode(), user.id);
        } catch (error) {
          if (!String(error.message).includes('UNIQUE')) throw error;
        }
      }
      if (!game) throw new ApiError(500, 'Could not create a unique game code. Try again.');
      return sendJson(response, 201, { game: publicGameView(game, user.id) });
    }

    const gameMatch = url.pathname.match(/^\/api\/games\/([A-Z0-9]{6})$/);
    const joinMatch = url.pathname.match(/^\/api\/games\/([A-Z0-9]{6})\/join$/);
    const actionMatch = url.pathname.match(/^\/api\/games\/([A-Z0-9]{6})\/action$/);
    const eventMatch = url.pathname.match(/^\/api\/games\/([A-Z0-9]{6})\/events$/);

    if (method === 'POST' && joinMatch) {
      const gameId = joinMatch[1];
      const existing = database.getGame(gameId);
      if (!existing) throw new ApiError(404, 'Game not found. Check the code and try again.');
      if (existing.player_one_id === user.id) throw new ApiError(409, 'You created this game. Share its code with another player.');
      if (existing.status !== 'waiting') {
        if (existing.player_two_id === user.id) return sendJson(response, 200, { game: publicGameView(existing, user.id) });
        throw new ApiError(409, 'That game has already started.');
      }
      const state = startMatch([existing.player_one_id, user.id]);
      const joined = database.joinGame(gameId, user.id, state);
      if (!joined) throw new ApiError(409, 'Another player joined this game first.');
      notifyGame(gameId);
      return sendJson(response, 200, { game: publicGameView(joined, user.id) });
    }

    if (method === 'GET' && eventMatch) {
      const gameId = eventMatch[1];
      const game = database.getGame(gameId);
      if (!game || (game.player_one_id !== user.id && game.player_two_id !== user.id)) {
        throw new ApiError(404, 'Game not found.');
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      response.write(`event: ready\ndata: ${JSON.stringify({ gameId })}\n\n`);
      if (!streams.has(gameId)) streams.set(gameId, new Set());
      streams.get(gameId).add(response);
      const keepAlive = setInterval(() => response.write(': keep-alive\n\n'), 25_000);
      keepAlive.unref();
      request.on('close', () => {
        clearInterval(keepAlive);
        streams.get(gameId)?.delete(response);
        if (streams.get(gameId)?.size === 0) streams.delete(gameId);
      });
      return;
    }

    if (method === 'GET' && gameMatch) {
      const game = database.getGame(gameMatch[1]);
      if (!game) throw new ApiError(404, 'Game not found.');
      return sendJson(response, 200, { game: publicGameView(game, user.id) });
    }

    if (method === 'DELETE' && gameMatch) {
      const deleted = database.cancelWaitingGame(gameMatch[1], user.id);
      if (!deleted) throw new ApiError(409, 'Only the host can cancel a waiting game.');
      notifyGame(gameMatch[1]);
      return sendJson(response, 200, { ok: true });
    }

    if (method === 'POST' && actionMatch) {
      const gameId = actionMatch[1];
      const game = database.getGame(gameId);
      if (!game || (game.player_one_id !== user.id && game.player_two_id !== user.id)) {
        throw new ApiError(404, 'Game not found.');
      }
      if (game.status === 'waiting' || !game.state_json) throw new ApiError(409, 'The game is still waiting for an opponent.');
      const body = await readJson(request);
      const nextState = applyAction(JSON.parse(game.state_json), user.id, body);
      const saved = database.saveGame(gameId, game.version, nextState);
      if (!saved) throw new ApiError(409, 'The game changed before your move was saved. Please try again.');
      notifyGame(gameId);
      return sendJson(response, 200, { game: publicGameView(saved, user.id) });
    }

    throw new ApiError(404, 'API route not found.');
  }

  const handler = async (request, response) => {
    setSecurityHeaders(response);
    try {
      const host = request.headers.host ?? 'localhost';
      const url = new URL(request.url ?? '/', `http://${host}`);
      if (url.pathname.startsWith('/api/')) await routeApi(request, response, url);
      else if (request.method === 'GET' || request.method === 'HEAD') await serveStatic(request, response, url.pathname);
      else throw new ApiError(405, 'Method not allowed.');
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      const status = error.status ?? (error instanceof GameRuleError ? error.status : 500);
      if (status >= 500) console.error(error);
      sendJson(response, status, { error: status >= 500 ? 'Something went wrong on the server.' : error.message });
    }
  };

  return {
    handler,
    database,
    close() {
      for (const responses of streams.values()) for (const response of responses) response.end();
      streams.clear();
      database.close();
    },
  };
}

export async function startServer(options = {}) {
  const application = await createApplication(options);
  const server = http.createServer(application.handler);
  const port = options.port ?? Number(process.env.PORT ?? 4175);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  return {
    ...application,
    server,
    address: server.address(),
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      application.close();
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const running = await startServer();
  const address = running.address;
  console.log(`The Knock Room is listening on http://${address.address}:${address.port}`);

  const shutdown = async () => {
    await running.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
