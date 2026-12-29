export interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  pragma(str: string): void;
  close(): void;
  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T;
}

export interface SessionInfo {
  id: number;
  token: string;
  tokenHash: string;
  csrfToken: string;
}

export interface CommandResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutPreview: string;
  stderrPreview: string;
  durationMs: number;
  timedOut: boolean;
}

export interface CommandJsonResult<T = unknown> extends CommandResult {
  data: T | null;
  parseError?: string;
}

export interface ActionPreview {
  commands?: string[];
  backupNote?: string;
  error?: string;
}

export interface ActionExecutionResult {
  ok: boolean;
  stdout?: string;
  stderr?: string;
  error?: string | null;
  dryRun?: boolean;
  id?: number;
  [key: string]: unknown;
}

export interface BackupRegistryResult {
  ok: boolean;
  existed?: boolean;
  filePath?: string | null;
  backupId: number | null;
  command?: string;
  stderr?: string;
  error?: string;
}

export interface RestorePointResult extends Partial<CommandResult> {
  ok: boolean;
  backupId: number | null;
  command: string;
}

export interface ActionLogEntry {
  section?: string;
  action?: string;
  target?: string | null;
  dryRun?: boolean;
  commands?: string[] | string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  status?: 'ok' | 'error' | 'dry_run' | 'partial' | 'blocked';
  backupId?: number | null;
  durationMs?: number | null;
}

export interface BackupRow {
  id: number;
  ts: string;
  backup_type: 'registry' | 'restore_point' | 'startup_file';
  target: string;
  file_path: string | null;
  notes: string | null;
  restored_at: string | null;
}

export interface HistoryRow {
  id: number;
  ts: string;
  section: string;
  action: string;
  target: string | null;
  dry_run: number;
  commands_json: string;
  exit_code: number | null;
  stdout_preview: string | null;
  stderr_preview: string | null;
  status: string;
  backup_id: number | null;
  duration_ms: number | null;
}

export interface CriticalPackageRow {
  id: number;
  match_pattern: string;
  match_type: 'prefix' | 'exact' | 'contains' | 'regex';
  display_name: string;
  category: string;
  reason: string;
  hard_block: number;
}

export interface StartupOverrideRow {
  id: number;
  source_type: string;
  item_key: string;
  display_name: string | null;
  original_value: string | null;
  disabled_backup_ref: string | null;
  state: 'enabled' | 'disabled';
  updated_at: string;
}

export interface BlockedAppRow {
  id: number;
  exe_name: string;
  exe_full_path: string | null;
  mode: 'block' | 'lock';
  lock_method: 'uac' | 'ifeo_gatekeeper' | null;
  original_ifeo_debugger: string | null;
  original_appcompat: string | null;
  enabled: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface EnrichedLockRow extends BlockedAppRow {
  liveExists: boolean;
  liveValue: string | null;
  matchesExpected: boolean;
}

export interface CleanupRunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  drive_letter: string;
  dry_run: number;
  skip_recent_24h: number;
  bytes_before: number | null;
  bytes_after: number | null;
  bytes_freed: number | null;
  bytes_deleted_reported: number;
  files_deleted: number;
  files_skipped_recent: number;
  files_skipped_locked: number;
  files_errored: number;
  categories_json: string | null;
}

export interface IgnoreListRow {
  id: number;
  scope: string;
  item_key: string;
  label: string | null;
  reason: string | null;
  created_at: string;
}

export interface QuickModeAction {
  type: string;
  target?: string;
  categories?: string[];
  interval_ms?: number;
  cpu_threshold?: number;
  service?: string;
  action?: 'stop' | 'start';
  optional?: boolean;
  label?: string;
}

export interface QuickModeRow {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  actions_json: string;
  is_builtin: number;
  created_at: string;
  updated_at: string;
}

export interface QuickModeWithActions extends QuickModeRow {
  actions: QuickModeAction[];
}

export interface SavedSnippetRow {
  id: number;
  title: string;
  description: string | null;
  shell: 'powershell' | 'cmd';
  command_text: string;
  is_destructive: number;
  created_at: string;
  last_run_at: string | null;
}

export interface WatcherProcess {
  name: string;
  pid: number;
  ramMb: number;
  cpuSec: number;
}

export interface WatcherState {
  cpuPct: number;
  ramPct: number;
  ramUsedMb: number;
  ramTotalMb: number;
  cpuClockMhz: number | null;
  cpuMaxClockMhz: number | null;
  cpuTempC: number | null;
  diskQueueLen: number | null;
  netRxKbps: number | null;
  netTxKbps: number | null;
  driveCFreeBytes: number | null;
  driveCTotalBytes: number | null;
  powerPlanName: string;
  batteryHealthPct: number | null;
  batteryChargePct: number | null;
  topProcesses: WatcherProcess[];
  noisyFlags: string[];
  updatedAt: string | null;
  workerRunning: boolean;
}

export interface WatcherSample {
  t: string | null;
  cpu: number;
  ram: number;
  clk: number | null;
  tmp: number | null;
  dq: number | null;
  rx: number | null;
  tx: number | null;
}

export interface StartupItem {
  itemKey: string;
  sourceType: 'reg_hkcu' | 'reg_hklm' | 'folder_user' | 'folder_common' | 'task' | 'service';
  sourceLabel: string;
  name: string;
  serviceName?: string;
  command: string;
  location: string;
  regType?: string;
  startMode?: string;
  enabled: boolean;
  stateText?: string;
  overrideState?: string | null;
}

export interface CacheTarget {
  id: string;
  category: 'Safe' | 'Gaming & Dev' | 'System';
  label: string;
  paths: string[];
  filePattern?: RegExp;
  isRecycleBin?: boolean;
  requiresAdmin?: boolean;
  note: string;
}

export interface PowerPlanItem {
  guid: string;
  name: string;
  active: boolean;
}
