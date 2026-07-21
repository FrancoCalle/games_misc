import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDatabase } from '../src/db.js';

test('an existing account database migrates safely to support guest identities', async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'knock-room-migration-'));
  const databasePath = path.join(tempRoot, 'legacy.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      username_key TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    INSERT INTO users (username, username_key, password_hash, password_salt, created_at)
    VALUES ('ExistingPlayer', 'existingplayer', 'hash', 'salt', 1);
  `);
  legacy.close();

  const migrated = createDatabase(databasePath);
  try {
    const columns = migrated.raw.prepare('PRAGMA table_info(users)').all();
    assert.ok(columns.some((column) => column.name === 'is_guest'));
    assert.equal(migrated.findUserForLogin('existingplayer').is_guest, 0);
    const guest = migrated.createGuest('Visitor-GABC', 'visitor-gabc');
    assert.equal(guest.is_guest, 1);
  } finally {
    migrated.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});
