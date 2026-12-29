import path from 'path';
import { SCRIPTS_DIR, isProtectedBinary } from '../../config';
import { runReg, runPowerShell, isValidExeName, psSingleQuote } from '../core/sysExec';
import { backupRegistryKey } from '../core/backup';
import { logAction } from '../core/history';
import type {
  ActionExecutionResult,
  ActionPreview,
  BlockedAppRow,
  EnrichedLockRow,
  SqliteDatabase
} from '../../types';

export const IFEO_BASE = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options';
export const APPCOMPAT_HKCU = 'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers';
export const APPCOMPAT_HKLM = 'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers';
export const COMPAT_STORE_HKCU =
  'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Compatibility Assistant\\Store';

// Multi-process Chromium/Electron apps break when Method A (~ RUNASADMIN) forces elevation
// onto tab/GPU/utility child subprocesses. Use Method B (IFEO Gatekeeper) instead.
export const MULTI_PROCESS_APPS = new Set<string>([
  'chrome.exe',
  'msedge.exe',
  'brave.exe',
  'opera.exe',
  'opera_gx.exe',
  'vivaldi.exe',
  'arc.exe',
  'chromium.exe',
  'discord.exe',
  'discordptb.exe',
  'discordcanary.exe',
  'slack.exe',
  'teams.exe',
  'ms-teams.exe',
  'code.exe',
  'spotify.exe',
  'obsidian.exe',
  'notion.exe'
]);

export interface AppLockInput {
  exeName: string;
  exeFullPath?: string | null;
  method?: 'uac' | 'ifeo_gatekeeper' | string | null;
  enable?: boolean;
}

export function listSavedAppControls(db: SqliteDatabase): BlockedAppRow[] {
  return db
    .prepare('SELECT * FROM blocked_apps ORDER BY exe_name ASC')
    .all() as unknown as BlockedAppRow[];
}

async function queryRegValue(
  regKey: string,
  valueName: string
): Promise<{ exists: boolean; value: string | null }> {
  const res = await runReg(['query', regKey, '/v', valueName], { timeout: 5000 });
  if (!res.ok || !res.stdout) return { exists: false, value: null };
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = line.match(/^\s{2,}.+?\s{2,}REG_\w+\s{2,}(.*)$/);
    if (m) return { exists: true, value: m[1].trim() };
  }
  return { exists: true, value: '' };
}

export async function enrichLocksWithLiveState(locks: BlockedAppRow[]): Promise<EnrichedLockRow[]> {
  const out: EnrichedLockRow[] = [];
  for (const l of locks) {
    let liveExists = false;
    let liveValue: string | null = null;
    if (l.lock_method === 'uac' && l.exe_full_path) {
      const q = await queryRegValue(APPCOMPAT_HKCU, l.exe_full_path);
      liveExists = q.exists;
      liveValue = q.value;
    } else if (l.lock_method === 'ifeo_gatekeeper') {
      const q = await queryRegValue(`${IFEO_BASE}\\${l.exe_name}`, 'Debugger');
      liveExists = q.exists;
      liveValue = q.value;
    }
    const matchesExpected = l.enabled ? liveExists : !liveExists;
    out.push({
      ...l,
      liveExists,
      liveValue,
      matchesExpected
    });
  }
  return out;
}

async function isProcessRunning(exeName: string): Promise<boolean> {
  const base = exeName.replace(/\.exe$/i, '');
  const res = await runPowerShell(
    `@(Get-Process -Name ${psSingleQuote(base)} -ErrorAction SilentlyContinue).Count`,
    { timeout: 4000 }
  );
  if (!res.ok) return false;
  return Number(String(res.stdout).trim()) > 0;
}

export function previewIfeoBlock(exeName: string, enable = true): ActionPreview {
  const clean = String(exeName || '').trim().toLowerCase();
  if (!isValidExeName(clean)) {
    return { error: 'Enter a valid executable filename like steam.exe' };
  }
  if (enable && isProtectedBinary(clean)) {
    return { error: `Blocked for safety: ${clean} is a protected Windows/system binary.` };
  }
  const key = `${IFEO_BASE}\\${clean}`;
  if (enable) {
    return {
      commands: [
        `reg export "${key}" "backups\\reg\\ifeo-${clean}.reg" /y`,
        `reg add "${key}" /v Debugger /t REG_SZ /d "cmd.exe /c exit 1" /f`
      ],
      backupNote: 'Auto-backs up the IFEO key before adding Debugger.'
    };
  }
  return {
    commands: [
      `reg export "${key}" "backups\\reg\\ifeo-${clean}.reg" /y`,
      `reg delete "${key}" /v Debugger /f`
    ],
    backupNote: 'Removes only the Debugger value so the app launches normally again.'
  };
}

export async function setIfeoBlock(
  db: SqliteDatabase,
  exeName: string,
  enable = true,
  notes = ''
): Promise<ActionExecutionResult> {
  const started = Date.now();
  const clean = String(exeName || '').trim().toLowerCase();
  if (!isValidExeName(clean)) return { ok: false, error: 'Enter a valid executable filename like steam.exe' };
  if (enable && isProtectedBinary(clean)) return { ok: false, error: `Blocked for safety: ${clean} is protected.` };

  const key = `${IFEO_BASE}\\${clean}`;
  const backup = await backupRegistryKey(db, key, `Before IFEO ${enable ? 'block' : 'unblock'} ${clean}`);
  if (!backup.ok) return { ok: false, error: `Registry backup failed: ${backup.error || backup.stderr}` };

  const args = enable
    ? ['add', key, '/v', 'Debugger', '/t', 'REG_SZ', '/d', 'cmd.exe /c exit 1', '/f']
    : ['delete', key, '/v', 'Debugger', '/f'];
  const res = await runReg(args, { timeout: 8000 });

  if (res.ok) {
    db.prepare(`
      INSERT INTO blocked_apps (exe_name, mode, lock_method, enabled, notes, updated_at)
      VALUES (?, 'block', NULL, ?, ?, datetime('now'))
      ON CONFLICT(exe_name) DO UPDATE SET mode = 'block', lock_method = NULL, enabled = excluded.enabled, notes = excluded.notes, updated_at = datetime('now')
    `).run(clean, enable ? 1 : 0, notes || '');
  }

  logAction(db, {
    section: 'blocker',
    action: enable ? 'ifeo_block' : 'ifeo_unblock',
    target: clean,
    commands: [backup.command || '', `reg ${args.join(' ')}`].filter(Boolean),
    exitCode: res.exitCode,
    stdout: res.stdoutPreview || (enable ? `Blocked ${clean}` : `Unblocked ${clean}`),
    stderr: res.stderrPreview,
    status: res.ok ? 'ok' : 'error',
    backupId: backup.backupId,
    durationMs: Date.now() - started
  });

  return {
    ok: res.ok,
    stdout: res.ok ? `${clean} ${enable ? 'blocked' : 'unblocked'}.` : '',
    error: res.ok ? null : res.stderrPreview
  };
}

export function previewAppLock({ exeName, exeFullPath, method, enable = true }: AppLockInput): ActionPreview {
  const clean = String(exeName || '').trim().toLowerCase();
  if (!isValidExeName(clean)) {
    return { error: 'Enter a valid executable filename like discord.exe' };
  }
  if (enable && isProtectedBinary(clean)) {
    return { error: `Blocked for safety: ${clean} is a protected Windows/system binary.` };
  }
  if (method === 'uac') {
    if (enable && MULTI_PROCESS_APPS.has(clean)) {
      return {
        error: `Blocked for safety: ${clean} is a multi-process browser/app. Method A (UAC ~ RUNASADMIN) breaks tab/renderer subprocesses and causes crashes. Switch to Method B (IFEO Gatekeeper), which skips --type= child processes automatically.`
      };
    }
    if (!exeFullPath || !/^[a-zA-Z]:\\.*\.exe$/i.test(exeFullPath.trim())) {
      return { error: 'Method A (UAC) requires a full .exe path like C:\\Path\\To\\App.exe' };
    }
    const cleanPath = exeFullPath.trim();
    const commands = enable
      ? [
          `reg export "${APPCOMPAT_HKCU}" "backups\\reg\\appcompat.reg" /y`,
          `reg add "${APPCOMPAT_HKCU}" /v "${cleanPath}" /t REG_SZ /d "~ RUNASADMIN" /f`,
          `reg delete "${COMPAT_STORE_HKCU}" /v "${cleanPath}" /f`
        ]
      : [
          `reg export "${APPCOMPAT_HKCU}" "backups\\reg\\appcompat.reg" /y`,
          `reg delete "${APPCOMPAT_HKCU}" /v "${cleanPath}" /f`,
          `reg delete "${COMPAT_STORE_HKCU}" /v "${cleanPath}" /f`
        ];
    const versionedNote = /\\versions\\version-/i.test(cleanPath)
      ? ' Warning: this path contains a version folder (apps like Roblox update into a new folder). Method B (IFEO Gatekeeper) covers all versions by filename.'
      : '';
    return {
      commands,
      backupNote:
        'Clears the stale Windows Compatibility Assistant cache entry for this path so re-enabling takes effect right away. Close any running background instance of the app first.' +
        versionedNote
    };
  }

  const key = `${IFEO_BASE}\\${clean}`;
  const gatekeeperPath = path.join(SCRIPTS_DIR, 'gatekeeper.ps1');
  const debuggerCmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${gatekeeperPath}"`;
  const commands = enable
    ? [
        `reg export "${key}" "backups\\reg\\ifeo-${clean}.reg" /y`,
        `reg add "${key}" /v Debugger /t REG_SZ /d "${debuggerCmd}" /f`
      ]
    : [
        `reg export "${key}" "backups\\reg\\ifeo-${clean}.reg" /y`,
        `reg delete "${key}" /v Debugger /f`
      ];
  return {
    commands,
    backupNote:
      'Matches by filename globally (works across version updates) and conflicts with Hard App Blocker on the same .exe. Uses scripts\\gatekeeper.ps1.'
  };
}

export async function setAppLock(
  db: SqliteDatabase,
  { exeName, exeFullPath, method, enable = true }: AppLockInput
): Promise<ActionExecutionResult> {
  const started = Date.now();
  const clean = String(exeName || '').trim().toLowerCase();
  if (!isValidExeName(clean)) return { ok: false, error: 'Enter a valid executable filename like discord.exe' };
  if (enable && isProtectedBinary(clean)) return { ok: false, error: `Blocked for safety: ${clean} is protected.` };

  if (method === 'uac') {
    if (enable && MULTI_PROCESS_APPS.has(clean)) {
      return {
        ok: false,
        error: `Blocked for safety: ${clean} is a multi-process browser/app. Method A (UAC ~ RUNASADMIN) breaks tab/renderer subprocesses and causes crashes. Use Method B (IFEO Gatekeeper) instead.`
      };
    }
    if (!exeFullPath || !/^[a-zA-Z]:\\.*\.exe$/i.test(exeFullPath.trim())) {
      return { ok: false, error: 'Method A (UAC) requires a full .exe path.' };
    }
    const cleanPath = exeFullPath.trim();
    const backup = await backupRegistryKey(db, APPCOMPAT_HKCU, `Before UAC lock ${enable ? 'ON' : 'OFF'} ${clean}`);
    if (!backup.ok) return { ok: false, error: `Registry backup failed: ${backup.error || backup.stderr}` };

    const args = enable
      ? ['add', APPCOMPAT_HKCU, '/v', cleanPath, '/t', 'REG_SZ', '/d', '~ RUNASADMIN', '/f']
      : ['delete', APPCOMPAT_HKCU, '/v', cleanPath, '/f'];
    const res = await runReg(args, { timeout: 8000 });

    const cacheArgs = ['delete', COMPAT_STORE_HKCU, '/v', cleanPath, '/f'];
    const cacheRes = await runReg(cacheArgs, { timeout: 5000 });

    const verify = await queryRegValue(APPCOMPAT_HKCU, cleanPath);
    const verifiedOk = enable ? verify.exists : !verify.exists;

    if (res.ok && verifiedOk) {
      db.prepare(`
        INSERT INTO blocked_apps (exe_name, exe_full_path, mode, lock_method, enabled, updated_at)
        VALUES (?, ?, 'lock', 'uac', ?, datetime('now'))
        ON CONFLICT(exe_name) DO UPDATE SET exe_full_path = excluded.exe_full_path, mode = 'lock', lock_method = 'uac', enabled = excluded.enabled, updated_at = datetime('now')
      `).run(clean, cleanPath, enable ? 1 : 0);
    }

    const running = await isProcessRunning(clean);
    const notes = [
      res.stdoutPreview.trim() || (enable ? 'UAC ~ RUNASADMIN written.' : 'UAC ~ RUNASADMIN removed.'),
      cacheRes.ok
        ? 'Cleared cached Compatibility Assistant entry.'
        : 'No stale Compatibility Assistant entry found (ok).',
      `Verified live Registry: ${verify.exists ? `SET (${verify.value})` : 'REMOVED'}.`
    ];
    if (running) {
      notes.push(
        `Note: ${clean} is currently running. Close all instances/background windows first so Windows applies the change on next launch.`
      );
    }

    logAction(db, {
      section: 'lock',
      action: enable ? 'uac_lock_enable' : 'uac_lock_disable',
      target: cleanPath,
      commands: [backup.command || '', `reg ${args.join(' ')}`, `reg ${cacheArgs.join(' ')}`].filter(Boolean),
      exitCode: res.exitCode,
      stdout: notes.join('\n'),
      stderr: res.stderrPreview,
      status: res.ok && verifiedOk ? 'ok' : 'error',
      backupId: backup.backupId,
      durationMs: Date.now() - started
    });

    if (!res.ok || !verifiedOk) {
      return { ok: false, error: res.stderrPreview || 'Registry verification did not match expected state.' };
    }
    return { ok: true, stdout: notes.join('\n') };
  }

  // Method B: IFEO Gatekeeper
  const key = `${IFEO_BASE}\\${clean}`;
  const gatekeeperPath = path.join(SCRIPTS_DIR, 'gatekeeper.ps1');
  const debuggerCmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${gatekeeperPath}"`;
  const backup = await backupRegistryKey(db, key, `Before IFEO gatekeeper ${enable ? 'ON' : 'OFF'} ${clean}`);
  if (!backup.ok) return { ok: false, error: `Registry backup failed: ${backup.error || backup.stderr}` };
  const args = enable
    ? ['add', key, '/v', 'Debugger', '/t', 'REG_SZ', '/d', debuggerCmd, '/f']
    : ['delete', key, '/v', 'Debugger', '/f'];
  const res = await runReg(args, { timeout: 8000 });
  const verify = await queryRegValue(key, 'Debugger');
  const verifiedOk = enable ? verify.exists : !verify.exists;

  if (res.ok && verifiedOk) {
    db.prepare(`
      INSERT INTO blocked_apps (exe_name, exe_full_path, mode, lock_method, enabled, updated_at)
      VALUES (?, NULL, 'lock', 'ifeo_gatekeeper', ?, datetime('now'))
      ON CONFLICT(exe_name) DO UPDATE SET mode = 'lock', lock_method = 'ifeo_gatekeeper', enabled = excluded.enabled, updated_at = datetime('now')
    `).run(clean, enable ? 1 : 0);
  }
  logAction(db, {
    section: 'lock',
    action: enable ? 'ifeo_lock_enable' : 'ifeo_lock_disable',
    target: clean,
    commands: [backup.command || '', `reg ${args.join(' ')}`].filter(Boolean),
    exitCode: res.exitCode,
    stdout: `Verified live Registry: ${verify.exists ? `SET (${verify.value})` : 'REMOVED'}.`,
    stderr: res.stderrPreview,
    status: res.ok && verifiedOk ? 'ok' : 'error',
    backupId: backup.backupId,
    durationMs: Date.now() - started
  });
  return {
    ok: res.ok && verifiedOk,
    stdout: res.ok && verifiedOk ? `Gatekeeper lock ${enable ? 'enabled' : 'removed'} for ${clean} (verified in Registry).` : '',
    error: res.ok && verifiedOk ? null : res.stderrPreview || 'Registry verification failed.'
  };
}
