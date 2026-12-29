PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- A. Auth & Settings
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT NOT NULL
);

-- B. Telemetry, Boot & Battery
CREATE TABLE IF NOT EXISTS telemetry_snapshots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  ts                 TEXT NOT NULL DEFAULT (datetime('now')),
  trigger_type       TEXT NOT NULL,
  trigger_detail     TEXT,
  cpu_pct            REAL,
  cpu_clock_mhz      REAL,
  cpu_max_clock_mhz  REAL,
  cpu_temp_c         REAL,
  ram_used_mb        REAL,
  ram_total_mb       REAL,
  disk_queue_len     REAL,
  net_rx_kbps        REAL,
  net_tx_kbps        REAL,
  top_processes_json TEXT,
  window_60s_json    TEXT
);
CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_snapshots(ts DESC);

CREATE TABLE IF NOT EXISTS boot_history (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  event_record_id INTEGER NOT NULL UNIQUE,
  boot_start_time TEXT NOT NULL,
  boot_time_ms    INTEGER NOT NULL,
  main_path_ms    INTEGER,
  post_boot_ms    INTEGER,
  degradation_msg TEXT,
  recorded_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_boot_start ON boot_history(boot_start_time DESC);

CREATE TABLE IF NOT EXISTS battery_history (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  recorded_at              TEXT NOT NULL DEFAULT (datetime('now')),
  design_capacity_mwh      INTEGER,
  full_charge_capacity_mwh INTEGER,
  health_pct               REAL,
  cycle_count              INTEGER,
  charge_pct               INTEGER,
  source                   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_battery_ts ON battery_history(recorded_at DESC);

-- C. Programs, Startup & App Locks
CREATE TABLE IF NOT EXISTS critical_packages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  match_pattern TEXT NOT NULL UNIQUE,
  match_type    TEXT NOT NULL CHECK (match_type IN ('prefix', 'exact', 'contains', 'regex')),
  display_name  TEXT NOT NULL,
  category      TEXT NOT NULL,
  reason        TEXT NOT NULL,
  hard_block    INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS startup_overrides (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type         TEXT NOT NULL CHECK (source_type IN ('reg_hkcu', 'reg_hklm', 'folder_user', 'folder_common', 'task', 'service')),
  item_key            TEXT NOT NULL,
  display_name        TEXT,
  original_value      TEXT,
  disabled_backup_ref TEXT,
  state               TEXT NOT NULL CHECK (state IN ('enabled', 'disabled')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source_type, item_key)
);

CREATE TABLE IF NOT EXISTS blocked_apps (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  exe_name               TEXT NOT NULL UNIQUE,
  exe_full_path          TEXT,
  mode                   TEXT NOT NULL CHECK (mode IN ('block', 'lock')),
  lock_method            TEXT CHECK (lock_method IN ('uac', 'ifeo_gatekeeper')),
  original_ifeo_debugger TEXT,
  original_appcompat     TEXT,
  enabled                INTEGER NOT NULL DEFAULT 1,
  notes                  TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

-- D. Caches & Storage
CREATE TABLE IF NOT EXISTS cleanup_runs (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at             TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at            TEXT,
  drive_letter           TEXT NOT NULL DEFAULT 'C:',
  dry_run                INTEGER NOT NULL DEFAULT 0,
  skip_recent_24h        INTEGER NOT NULL DEFAULT 1,
  bytes_before           INTEGER,
  bytes_after            INTEGER,
  bytes_freed            INTEGER,
  bytes_deleted_reported INTEGER DEFAULT 0,
  files_deleted          INTEGER DEFAULT 0,
  files_skipped_recent   INTEGER DEFAULT 0,
  files_skipped_locked   INTEGER DEFAULT 0,
  files_errored          INTEGER DEFAULT 0,
  categories_json        TEXT
);
CREATE INDEX IF NOT EXISTS idx_cleanup_ts ON cleanup_runs(started_at DESC);

-- E. Safety, Backups, History & Ignore List
CREATE TABLE IF NOT EXISTS backups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL DEFAULT (datetime('now')),
  backup_type TEXT NOT NULL CHECK (backup_type IN ('registry', 'restore_point', 'startup_file')),
  target      TEXT NOT NULL,
  file_path   TEXT,
  notes       TEXT,
  restored_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_backups_ts ON backups(ts DESC);

CREATE TABLE IF NOT EXISTS action_history (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ts             TEXT NOT NULL DEFAULT (datetime('now')),
  section        TEXT NOT NULL,
  action         TEXT NOT NULL,
  target         TEXT,
  dry_run        INTEGER NOT NULL DEFAULT 0,
  commands_json  TEXT NOT NULL,
  exit_code      INTEGER,
  stdout_preview TEXT,
  stderr_preview TEXT,
  status         TEXT NOT NULL CHECK (status IN ('ok', 'error', 'dry_run', 'partial', 'blocked')),
  backup_id      INTEGER REFERENCES backups(id) ON DELETE SET NULL,
  duration_ms    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_history_ts ON action_history(ts DESC);
CREATE INDEX IF NOT EXISTS idx_history_section ON action_history(section);

CREATE TABLE IF NOT EXISTS ignore_list (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  scope      TEXT NOT NULL CHECK (scope IN ('event', 'wer', 'reliability', 'startup', 'program', 'appx', 'cache', 'process')),
  item_key   TEXT NOT NULL,
  label      TEXT,
  reason     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(scope, item_key)
);

-- F. Automation (Quick Modes & Snippets)
CREATE TABLE IF NOT EXISTS quick_modes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  slug         TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  description  TEXT,
  actions_json TEXT NOT NULL,
  is_builtin   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS saved_snippets (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT NOT NULL,
  description    TEXT,
  shell          TEXT NOT NULL CHECK (shell IN ('powershell', 'cmd')),
  command_text   TEXT NOT NULL,
  is_destructive INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  last_run_at    TEXT
);
