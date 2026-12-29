import { truncate } from './sysExec';
import type { ActionLogEntry, HistoryRow, SqliteDatabase } from '../../types';

export function logAction(db: SqliteDatabase, entry: ActionLogEntry): number {
  const commands = Array.isArray(entry.commands) ? entry.commands : [String(entry.commands || '')];
  const stmt = db.prepare(`
    INSERT INTO action_history (
      section, action, target, dry_run, commands_json,
      exit_code, stdout_preview, stderr_preview, status, backup_id, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const info = stmt.run(
    String(entry.section || 'general'),
    String(entry.action || 'unknown'),
    entry.target ? String(entry.target).slice(0, 500) : null,
    entry.dryRun ? 1 : 0,
    JSON.stringify(commands),
    entry.exitCode !== undefined && entry.exitCode !== null ? Number(entry.exitCode) : null,
    truncate(entry.stdout || ''),
    truncate(entry.stderr || ''),
    entry.status || (entry.dryRun ? 'dry_run' : 'ok'),
    entry.backupId || null,
    entry.durationMs !== undefined && entry.durationMs !== null ? Math.round(entry.durationMs) : null
  );
  return Number(info.lastInsertRowid);
}

export function getHistory(
  db: SqliteDatabase,
  { section, limit = 200 }: { section?: string | null; limit?: number } = {}
): HistoryRow[] {
  if (section) {
    return db
      .prepare('SELECT * FROM action_history WHERE section = ? ORDER BY id DESC LIMIT ?')
      .all(section, limit) as unknown as HistoryRow[];
  }
  return db
    .prepare('SELECT * FROM action_history ORDER BY id DESC LIMIT ?')
    .all(limit) as unknown as HistoryRow[];
}
