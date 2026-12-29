import fs from 'fs';
import path from 'path';
import config from '../../config';
import { runReg, runPowerShell, isValidRegKey, psSingleQuote } from './sysExec';
import type {
  ActionExecutionResult,
  ActionPreview,
  BackupRegistryResult,
  BackupRow,
  RestorePointResult,
  SqliteDatabase
} from '../../types';

export function ensureBackupDir(): void {
  fs.mkdirSync(config.REG_BACKUPS_DIR, { recursive: true });
}

function safeFileStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function sanitizeName(str: string): string {
  return String(str || 'backup').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

export function buildRegBackupPath(regKey: string): string {
  return path.join(config.REG_BACKUPS_DIR, `${safeFileStamp()}-${sanitizeName(regKey)}.reg`);
}

export async function backupRegistryKey(
  db: SqliteDatabase,
  regKey: string,
  notes = ''
): Promise<BackupRegistryResult> {
  if (!isValidRegKey(regKey)) {
    return { ok: false, error: 'Invalid registry key format', backupId: null };
  }
  ensureBackupDir();
  const filePath = buildRegBackupPath(regKey);
  const res = await runReg(['export', regKey, filePath, '/y'], { timeout: 10000 });
  if (!res.ok) {
    const notFound = /unable to find|cannot find|ERROR:/i.test(res.stderr + res.stdout);
    return {
      ok: notFound,
      existed: false,
      filePath: null,
      backupId: null,
      command: `reg export "${regKey}" "${filePath}" /y`,
      stderr: res.stderrPreview
    };
  }
  const info = db
    .prepare('INSERT INTO backups (backup_type, target, file_path, notes) VALUES (?, ?, ?, ?)')
    .run('registry', regKey, filePath, notes || 'Auto backup before registry change');
  return {
    ok: true,
    existed: true,
    filePath,
    backupId: Number(info.lastInsertRowid),
    command: `reg export "${regKey}" "${filePath}" /y`
  };
}

export function previewRestoreBackup(db: SqliteDatabase, backupId: number | string): ActionPreview {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(backupId)) as
    | BackupRow
    | undefined;
  if (!row || row.backup_type !== 'registry' || !row.file_path) {
    return { error: 'Registry backup file not found.' };
  }
  return {
    commands: [`reg import "${row.file_path}"`],
    backupNote: `Restores ${row.target} from the saved .reg export.`
  };
}

export async function restoreRegistryBackup(
  db: SqliteDatabase,
  backupId: number | string
): Promise<ActionExecutionResult> {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(backupId)) as
    | BackupRow
    | undefined;
  if (!row || row.backup_type !== 'registry' || !row.file_path || !fs.existsSync(row.file_path)) {
    return { ok: false, error: 'Registry backup file not found on disk.' };
  }
  const res = await runReg(['import', row.file_path], { timeout: 10000 });
  if (res.ok) {
    db.prepare("UPDATE backups SET restored_at = datetime('now') WHERE id = ?").run(row.id);
  }
  return {
    ok: res.ok,
    stdout: res.ok ? `Restored ${row.target} from backup.` : '',
    error: res.ok ? null : res.stderrPreview
  };
}

export async function createRestorePoint(
  db: SqliteDatabase,
  description?: string
): Promise<RestorePointResult> {
  const safeDesc = String(description || 'AdminPanel Pre-Uninstall').slice(0, 120);
  const script = `Checkpoint-Computer -Description ${psSingleQuote(safeDesc)} -RestorePointType 'MODIFY_SETTINGS'`;
  const res = await runPowerShell(script, { timeout: 60000 });
  if (res.ok) {
    const info = db
      .prepare('INSERT INTO backups (backup_type, target, file_path, notes) VALUES (?, ?, NULL, ?)')
      .run('restore_point', safeDesc, 'Created via Checkpoint-Computer');
    return {
      ...res,
      ok: true,
      backupId: Number(info.lastInsertRowid),
      command: `powershell -Command "${script}"`
    };
  }
  return {
    ...res,
    ok: false,
    backupId: null,
    command: `powershell -Command "${script}"`
  };
}

export function listBackups(db: SqliteDatabase, limit = 100): BackupRow[] {
  return db
    .prepare('SELECT * FROM backups ORDER BY id DESC LIMIT ?')
    .all(limit) as unknown as BackupRow[];
}
