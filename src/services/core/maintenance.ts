import fs from 'fs';
import path from 'path';
import config from '../../config';
import type { SqliteDatabase } from '../../types';

export interface StorageFootprint {
  dbBytes: number;
  backupsBytes: number;
  logBytes: number;
  totalBytes: number;
  regFileCount: number;
}

export interface MaintenanceResult {
  deletedSessions: number;
  deletedSnapshots: number;
  deletedHistory: number;
  deletedBattery: number;
  deletedBoot: number;
  deletedCleanups: number;
  deletedRegFiles: number;
}

function getFileSizeSafe(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

export function getStorageFootprint(): StorageFootprint {
  const dbBytes =
    getFileSizeSafe(config.DB_PATH) +
    getFileSizeSafe(`${config.DB_PATH}-wal`) +
    getFileSizeSafe(`${config.DB_PATH}-shm`);
  const logBytes = getFileSizeSafe(config.LOG_PATH) + getFileSizeSafe(`${config.LOG_PATH}.old`);

  let backupsBytes = 0;
  let regFileCount = 0;
  if (fs.existsSync(config.REG_BACKUPS_DIR)) {
    try {
      for (const ent of fs.readdirSync(config.REG_BACKUPS_DIR, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        regFileCount++;
        backupsBytes += getFileSizeSafe(path.join(config.REG_BACKUPS_DIR, ent.name));
      }
    } catch {
      // ignore
    }
  }

  return {
    dbBytes,
    backupsBytes,
    logBytes,
    totalBytes: dbBytes + backupsBytes + logBytes,
    regFileCount
  };
}

function pruneTableToLimit(db: SqliteDatabase, table: string, keepCount: number): number {
  const info = db
    .prepare(
      `DELETE FROM ${table} WHERE id NOT IN (SELECT id FROM ${table} ORDER BY id DESC LIMIT ?)`
    )
    .run(keepCount);
  return Number(info.changes);
}

function pruneOldRegBackups(db: SqliteDatabase, keepFiles = 40): number {
  if (!fs.existsSync(config.REG_BACKUPS_DIR)) return 0;
  let removed = 0;
  try {
    const files = fs
      .readdirSync(config.REG_BACKUPS_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.reg'))
      .map((e) => {
        const full = path.join(config.REG_BACKUPS_DIR, e.name);
        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const old of files.slice(keepFiles)) {
      try {
        fs.unlinkSync(old.full);
        db.prepare("DELETE FROM backups WHERE backup_type = 'registry' AND file_path = ?").run(old.full);
        removed++;
      } catch {
        // ignore locked file
      }
    }
  } catch {
    // ignore
  }
  return removed;
}

export function runLightweightMaintenance(db: SqliteDatabase): MaintenanceResult {
  const deletedSessions = Number(
    db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run().changes
  );
  const deletedSnapshots = pruneTableToLimit(db, 'telemetry_snapshots', 200);
  const deletedHistory = pruneTableToLimit(db, 'action_history', 500);
  const deletedBattery = pruneTableToLimit(db, 'battery_history', 180);
  const deletedBoot = pruneTableToLimit(db, 'boot_history', 100);
  const deletedCleanups = pruneTableToLimit(db, 'cleanup_runs', 100);
  const deletedRegFiles = pruneOldRegBackups(db, 40);

  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if busy
  }

  return {
    deletedSessions,
    deletedSnapshots,
    deletedHistory,
    deletedBattery,
    deletedBoot,
    deletedCleanups,
    deletedRegFiles
  };
}
