import { DatabaseSync } from 'node:sqlite';

export function createDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      is_guest INTEGER NOT NULL DEFAULT 0 CHECK(is_guest IN (0, 1)),
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      player_one_id INTEGER NOT NULL REFERENCES users(id),
      player_two_id INTEGER REFERENCES users(id),
      status TEXT NOT NULL CHECK(status IN ('waiting', 'active', 'finished')),
      state_json TEXT,
      version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_games_status ON games(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_games_player_one ON games(player_one_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_games_player_two ON games(player_two_id, updated_at DESC);
  `);

  // Existing deployments created before guest play need a safe in-place migration.
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'is_guest')) {
    db.exec('ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0 CHECK(is_guest IN (0, 1))');
  }

  const statements = {
    createUser: db.prepare(`
      INSERT INTO users (username, username_key, password_hash, password_salt, is_guest, created_at)
      VALUES (?, ?, ?, ?, 0, ?)
    `),
    createGuest: db.prepare(`
      INSERT INTO users (username, username_key, password_hash, password_salt, is_guest, created_at)
      VALUES (?, ?, '!', '!', 1, ?)
    `),
    userByKey: db.prepare('SELECT * FROM users WHERE username_key = ?'),
    userById: db.prepare('SELECT id, username, is_guest, created_at FROM users WHERE id = ?'),
    createSession: db.prepare(`
      INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)
    `),
    userBySession: db.prepare(`
      SELECT users.id, users.username, users.is_guest, users.created_at
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token = ? AND sessions.expires_at > ?
    `),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    createGame: db.prepare(`
      INSERT INTO games (id, player_one_id, status, created_at, updated_at)
      VALUES (?, ?, 'waiting', ?, ?)
    `),
    gameById: db.prepare(`
      SELECT games.*, p1.username AS player_one_name, p2.username AS player_two_name
      FROM games
      JOIN users p1 ON p1.id = games.player_one_id
      LEFT JOIN users p2 ON p2.id = games.player_two_id
      WHERE games.id = ?
    `),
    joinGame: db.prepare(`
      UPDATE games
      SET player_two_id = ?, status = 'active', state_json = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND status = 'waiting' AND player_two_id IS NULL AND player_one_id != ?
    `),
    updateGame: db.prepare(`
      UPDATE games
      SET state_json = ?, status = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND version = ?
    `),
    waitingGames: db.prepare(`
      SELECT games.id, games.created_at, games.updated_at, p1.username AS host_name
      FROM games JOIN users p1 ON p1.id = games.player_one_id
      WHERE games.status = 'waiting' AND games.player_one_id != ?
      ORDER BY games.created_at DESC LIMIT 20
    `),
    myGames: db.prepare(`
      SELECT games.id, games.status, games.created_at, games.updated_at,
             p1.id AS player_one_id, p1.username AS player_one_name,
             p2.id AS player_two_id, p2.username AS player_two_name
      FROM games
      JOIN users p1 ON p1.id = games.player_one_id
      LEFT JOIN users p2 ON p2.id = games.player_two_id
      WHERE games.player_one_id = ? OR games.player_two_id = ?
      ORDER BY games.updated_at DESC LIMIT 20
    `),
    cancelWaitingGame: db.prepare(`
      DELETE FROM games WHERE id = ? AND player_one_id = ? AND status = 'waiting'
    `),
  };

  return {
    raw: db,

    createUser(username, usernameKey, passwordHash, passwordSalt) {
      const result = statements.createUser.run(username, usernameKey, passwordHash, passwordSalt, Date.now());
      return statements.userById.get(Number(result.lastInsertRowid));
    },

    createGuest(username, usernameKey) {
      const result = statements.createGuest.run(username, usernameKey, Date.now());
      return statements.userById.get(Number(result.lastInsertRowid));
    },

    findUserForLogin(usernameKey) {
      return statements.userByKey.get(usernameKey);
    },

    findUserById(id) {
      return statements.userById.get(id);
    },

    createSession(token, userId, expiresAt) {
      statements.createSession.run(token, userId, expiresAt, Date.now());
    },

    findUserBySession(token) {
      if (!token) return null;
      return statements.userBySession.get(token, Date.now()) ?? null;
    },

    deleteSession(token) {
      if (token) statements.deleteSession.run(token);
    },

    cleanupSessions() {
      statements.deleteExpiredSessions.run(Date.now());
    },

    createGame(id, playerOneId) {
      const now = Date.now();
      statements.createGame.run(id, playerOneId, now, now);
      return statements.gameById.get(id);
    },

    getGame(id) {
      return statements.gameById.get(id) ?? null;
    },

    joinGame(id, playerTwoId, initialState) {
      const result = statements.joinGame.run(playerTwoId, JSON.stringify(initialState), Date.now(), id, playerTwoId);
      return result.changes === 1 ? statements.gameById.get(id) : null;
    },

    saveGame(id, expectedVersion, state) {
      const gameStatus = state.status === 'match_over' ? 'finished' : 'active';
      const result = statements.updateGame.run(JSON.stringify(state), gameStatus, Date.now(), id, expectedVersion);
      return result.changes === 1 ? statements.gameById.get(id) : null;
    },

    listGames(userId) {
      return {
        waiting: statements.waitingGames.all(userId),
        mine: statements.myGames.all(userId, userId),
      };
    },

    cancelWaitingGame(id, userId) {
      return statements.cancelWaitingGame.run(id, userId).changes === 1;
    },

    close() {
      db.close();
    },
  };
}
