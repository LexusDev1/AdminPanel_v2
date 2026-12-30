import path from 'path';

// Works whether running from dist/src/config.js or directly from src/config.ts
const ROOT_DIR =
  path.basename(path.resolve(__dirname, '..')) === 'dist'
    ? path.resolve(__dirname, '..', '..')
    : path.resolve(__dirname, '..');

const DATA_DIR = path.join(ROOT_DIR, 'data');
const BACKUPS_DIR = path.join(ROOT_DIR, 'backups');
const REG_BACKUPS_DIR = path.join(BACKUPS_DIR, 'reg');
const DISABLED_STARTUP_DIR = path.join(BACKUPS_DIR, 'startup_disabled');
const SCRIPTS_DIR = path.join(ROOT_DIR, 'scripts');

const PROTECTED_BINARIES = new Set<string>([
  'csrss.exe',
  'lsass.exe',
  'winlogon.exe',
  'wininit.exe',
  'services.exe',
  'smss.exe',
  'explorer.exe',
  'svchost.exe',
  'node.exe',
  'powershell.exe',
  'pwsh.exe',
  'cmd.exe',
  'reg.exe',
  'regedit.exe',
  'taskmgr.exe',
  'dwm.exe',
  'fontdrvhost.exe',
  'system',
  'idle',
  'memory compression',
  'conhost.exe',
  'sihost.exe',
  'runtimebroker.exe',
  'ctfmon.exe',
  'lsaiso.exe',
  'msmpeng.exe',
  'audiodg.exe',
  'spoolsv.exe',
  'wudfhost.exe'
]);

const DEFAULT_SETTINGS: Record<string, string> = {
  dry_run: '1',
  theme: 'dark',
  watcher_interval_ms: '4000',
  watcher_cpu_threshold: '85',
  watcher_ram_threshold: '88',
  watcher_disk_queue_threshold: '4',
  watcher_net_kbps_threshold: '15000',
  watcher_cooldown_sec: '30',
  skip_recent_24h: '1',
  boot_task_name: 'WindowsAdminPanel',
  boot_task_trigger: 'AtLogOn',
  port: '54789',
  host_alias: 'winpanel.localhost'
};

const NOISY_PROCESS_NAMES: string[] = [
  'tiworker',
  'trustedinstaller',
  'msmpeng',
  'steam',
  'steamwebhelper',
  'epicgameslauncher',
  'wuauclt',
  'usoclient',
  'searchindexer',
  'compattelrunner',
  'onedrive',
  'discord',
  'chrome',
  'msedge',
  'firefox',
  'code'
];

export function isProtectedBinary(name?: string | null): boolean {
  if (!name) return true;
  const base = path.basename(String(name)).toLowerCase().trim();
  return PROTECTED_BINARIES.has(base) || PROTECTED_BINARIES.has(`${base}.exe`);
}

const config = {
  ROOT_DIR,
  DATA_DIR,
  BACKUPS_DIR,
  REG_BACKUPS_DIR,
  DISABLED_STARTUP_DIR,
  SCRIPTS_DIR,
  DB_PATH: path.join(DATA_DIR, 'admin.db'),
  LOG_PATH: path.join(DATA_DIR, 'server.log'),
  HOST: '127.0.0.1',
  DEFAULT_PORT: Number(process.env.PORT) || 54789,
  SESSION_COOKIE_NAME: 'wap_session',
  SESSION_TTL_HOURS: 12,
  MAX_STDOUT_PREVIEW: 4096,
  MAX_LOGIN_ATTEMPTS: 5,
  PROTECTED_BINARIES,
  DEFAULT_SETTINGS,
  NOISY_PROCESS_NAMES,
  isProtectedBinary
};

export {
  ROOT_DIR,
  DATA_DIR,
  BACKUPS_DIR,
  REG_BACKUPS_DIR,
  DISABLED_STARTUP_DIR,
  SCRIPTS_DIR,
  PROTECTED_BINARIES,
  DEFAULT_SETTINGS,
  NOISY_PROCESS_NAMES
};

export default config;
