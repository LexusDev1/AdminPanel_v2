import fs from 'fs';
import path from 'path';
import config from '../config';
import { seedDatabase } from './seed';
import type { SqliteDatabase } from '../types';

let dbInstance: SqliteDatabase | null = null;
let driverName: string | null = null;

function createSqliteAdapter(): SqliteDatabase {
  fs.mkdirSync(config.DATA_DIR, { recursive: true });

  // Prefer better-sqlite3 per plan; fall back cleanly to built-in node:sqlite on Node 26 if native binary isn't present
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BetterSqlite3 = require('better-sqlite3') as typeof import('better-sqlite3');
    const db = new BetterSqlite3(config.DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    driverName = 'better-sqlite3';
    return db as unknown as SqliteDatabase;
  } catch {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const raw = new DatabaseSync(config.DB_PATH);
    raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    driverName = 'node:sqlite';
    return {
      exec: (sql: string) => raw.exec(sql),
      prepare: (sql: string) => raw.prepare(sql),
      pragma: (str: string) => raw.exec(`PRAGMA ${str};`),
      close: () => raw.close(),
      transaction: <T extends (...args: unknown[]) => unknown>(fn: T): T =>
        ((...args: unknown[]) => {
          raw.exec('BEGIN');
          try {
            const result = fn(...args);
            raw.exec('COMMIT');
            return result;
          } catch (e) {
            raw.exec('ROLLBACK');
            throw e;
          }
        }) as T
    };
  }
}

export function getDb(): SqliteDatabase {
  if (!dbInstance) {
    dbInstance = createSqliteAdapter();
    const schemaPath = path.join(config.ROOT_DIR, 'src', 'db', 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8');
    dbInstance.exec(schema);
    seedDatabase(dbInstance);
  }
  return dbInstance;
}

export function getSetting(key: string, fallback: string | null = null): string | null {
  const row = getDb().prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : fallback;
}

export function setSetting(key: string, value: string | number | boolean): void {
  getDb()
    .prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    `)
    .run(key, String(value));
}

export function getDriverName(): string {
  if (!driverName) getDb();
  return driverName || 'unknown';
}
