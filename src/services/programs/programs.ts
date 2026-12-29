import { runFile, runCmd, runPowerShell, runPowerShellJson, psSingleQuote } from '../core/sysExec';
import { createRestorePoint } from '../core/backup';
import { logAction } from '../core/history';
import type { ActionExecutionResult, ActionPreview, CriticalPackageRow, SqliteDatabase } from '../../types';

interface RawProgramRow {
  name: string;
  version: string;
  publisher: string;
  uninstallString: string;
  quietUninstall: string;
  installDate: string;
  regKey: string;
  sizeKb: number | null;
}

export interface ProgramItem {
  itemKey: string;
  name: string;
  version: string;
  publisher: string;
  uninstallString: string;
  sizeKb: number | null;
  installDate: string;
  critical: { displayName: string; reason: string; hardBlock: boolean; category: string } | null;
}

interface RawAppxRow {
  name: string;
  packageFullName: string;
  version: string;
  publisher: string;
  nonRemovable: boolean;
  isFramework: boolean;
}

export interface AppxItem {
  itemKey: string;
  name: string;
  packageFullName: string;
  version: string;
  publisher: string;
  nonRemovable: boolean;
  isFramework: boolean;
  doNotRemove: boolean;
  criticalReason: string;
}

export interface UninstallTarget {
  kind?: 'appx' | 'desktop';
  name: string;
  packageFullName?: string;
  removeProvisioned?: boolean;
  wingetId?: string;
  uninstallString?: string;
}

export function matchCriticalPackage(pkgName: string, rules: CriticalPackageRow[]): CriticalPackageRow | null {
  const name = String(pkgName || '');
  const lower = name.toLowerCase();
  for (const r of rules) {
    const pat = String(r.match_pattern || '');
    const patLower = pat.toLowerCase();
    if (r.match_type === 'exact' && lower === patLower) return r;
    if (r.match_type === 'prefix' && lower.startsWith(patLower)) return r;
    if (r.match_type === 'contains' && lower.includes(patLower)) return r;
    if (r.match_type === 'regex') {
      try {
        if (new RegExp(pat, 'i').test(name)) return r;
      } catch {
        // ignore invalid regex
      }
    }
  }
  return null;
}

export async function listInstalledPrograms(db: SqliteDatabase): Promise<{
  ok: boolean;
  error: string | null;
  items: ProgramItem[];
}> {
  const script = `
$paths = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$apps = @()
foreach ($p in $paths) {
  $items = Get-ItemProperty $p -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 } |
    ForEach-Object {
      [PSCustomObject]@{
        name = [string]$_.DisplayName
        version = [string]$_.DisplayVersion
        publisher = [string]$_.Publisher
        uninstallString = [string]$_.UninstallString
        quietUninstall = [string]$_.QuietUninstallString
        installDate = [string]$_.InstallDate
        regKey = [string]$_.PSPath
        sizeKb = if ($_.EstimatedSize) { [int64]$_.EstimatedSize } else { $null }
      }
    }
  if ($items) { $apps += $items }
}
$apps | Sort-Object name -Unique | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawProgramRow | RawProgramRow[]>(script, { timeout: 20000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  const rules = db.prepare('SELECT * FROM critical_packages').all() as unknown as CriticalPackageRow[];

  return {
    ok: res.ok || rows.length > 0,
    error: res.ok ? null : res.stderrPreview || 'Could not enumerate installed programs',
    items: rows.map((r) => {
      const critical = matchCriticalPackage(r.name, rules);
      return {
        itemKey: `prog:${r.name}`,
        name: r.name,
        version: r.version || '',
        publisher: r.publisher || '',
        uninstallString: r.quietUninstall || r.uninstallString || '',
        sizeKb: r.sizeKb,
        installDate: r.installDate || '',
        critical: critical
          ? {
              displayName: critical.display_name,
              reason: critical.reason,
              hardBlock: Boolean(critical.hard_block),
              category: critical.category
            }
          : null
      };
    })
  };
}

export async function listAppxPackages(db: SqliteDatabase): Promise<{
  ok: boolean;
  error: string | null;
  items: AppxItem[];
}> {
  const script = `
$pkgs = Get-AppxPackage -ErrorAction SilentlyContinue |
  Sort-Object Name |
  Select-Object -First 250 |
  ForEach-Object {
    [PSCustomObject]@{
      name = [string]$_.Name
      packageFullName = [string]$_.PackageFullName
      version = [string]$_.Version
      publisher = [string]$_.Publisher
      nonRemovable = [bool]$_.NonRemovable
      isFramework = [bool]$_.IsFramework
    }
  }
@($pkgs) | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawAppxRow | RawAppxRow[]>(script, { timeout: 20000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  const rules = db.prepare('SELECT * FROM critical_packages').all() as unknown as CriticalPackageRow[];

  return {
    ok: res.ok || rows.length > 0,
    error: res.ok ? null : res.stderrPreview || 'Could not enumerate Appx packages',
    items: rows.map((r) => {
      const critical = matchCriticalPackage(r.name, rules);
      const isProtected = Boolean(critical) || r.nonRemovable || r.isFramework;
      return {
        itemKey: `appx:${r.name}`,
        name: r.name,
        packageFullName: r.packageFullName,
        version: r.version || '',
        publisher: r.publisher || '',
        nonRemovable: Boolean(r.nonRemovable),
        isFramework: Boolean(r.isFramework),
        doNotRemove: isProtected,
        criticalReason: critical
          ? critical.reason
          : r.nonRemovable
            ? 'Windows marks this package NonRemovable'
            : r.isFramework
              ? 'Shared OS framework package'
              : ''
      };
    })
  };
}

export function previewUninstallCommand(target: UninstallTarget): ActionPreview {
  if (target.kind === 'appx') {
    const cmds = [
      `Checkpoint-Computer -Description "AdminPanel Pre-Uninstall ${target.name}" -RestorePointType 'MODIFY_SETTINGS'`,
      `Remove-AppxPackage -Package ${psSingleQuote(target.packageFullName || target.name)}`
    ];
    if (target.removeProvisioned) {
      cmds.push(
        `Get-AppxProvisionedPackage -Online | Where-Object { $_.DisplayName -eq ${psSingleQuote(target.name)} } | Remove-AppxProvisionedPackage -Online`
      );
    }
    return {
      commands: cmds,
      backupNote: 'Attempts to create a Windows Restore Point before removing Appx/system packages.'
    };
  }
  if (target.wingetId) {
    return {
      commands: [`winget uninstall --id "${target.wingetId}" --accept-source-agreements`],
      backupNote: 'Runs the app uninstaller via winget.'
    };
  }
  return {
    commands: [target.uninstallString || `winget uninstall --name "${target.name}" --accept-source-agreements`],
    backupNote: 'Runs the registered UninstallString (or winget fallback).'
  };
}

export async function uninstallProgram(
  db: SqliteDatabase,
  target: UninstallTarget
): Promise<ActionExecutionResult> {
  const started = Date.now();
  const rules = db.prepare('SELECT * FROM critical_packages').all() as unknown as CriticalPackageRow[];
  const critical = matchCriticalPackage(target.name, rules);
  if (critical && critical.hard_block) {
    return { ok: false, error: `Blocked for safety: ${target.name} is marked Do Not Remove (${critical.reason}).` };
  }

  if (target.kind === 'appx') {
    const rp = await createRestorePoint(db, `AdminPanel Pre-Uninstall ${target.name}`);
    const removeCmd = `Remove-AppxPackage -Package ${psSingleQuote(target.packageFullName || target.name)}`;
    const res = await runPowerShell(removeCmd, { timeout: 30000 });
    let provNote = '';
    if (target.removeProvisioned && res.ok) {
      const provCmd = `Get-AppxProvisionedPackage -Online | Where-Object { $_.DisplayName -eq ${psSingleQuote(target.name)} } | Remove-AppxProvisionedPackage -Online`;
      const provRes = await runPowerShell(provCmd, { timeout: 30000 });
      provNote = provRes.ok
        ? '\nProvisioned package removed.'
        : `\nProvisioned removal skipped: ${provRes.stderrPreview}`;
    }
    const rpNote = rp.ok
      ? 'Restore point created.'
      : `Restore point warning: ${rp.stderrPreview || 'skipped by Windows cooldown or disabled'}`;
    logAction(db, {
      section: 'uninstall',
      action: 'remove_appx',
      target: target.name,
      commands: previewUninstallCommand(target).commands || [],
      exitCode: res.exitCode,
      stdout: `${rpNote}\n${res.stdoutPreview}${provNote}`,
      stderr: res.stderrPreview,
      status: res.ok ? 'ok' : 'error',
      backupId: rp.backupId,
      durationMs: Date.now() - started
    });
    return {
      ok: res.ok,
      stdout: `${rpNote}\nRemoved ${target.name}.${provNote}`,
      error: res.ok ? null : res.stderrPreview
    };
  }

  if (target.wingetId) {
    const res = await runFile(
      'winget.exe',
      ['uninstall', '--id', target.wingetId, '--accept-source-agreements'],
      { timeout: 120000 }
    );
    logAction(db, {
      section: 'uninstall',
      action: 'winget_uninstall',
      target: target.wingetId,
      commands: [`winget uninstall --id "${target.wingetId}" --accept-source-agreements`],
      exitCode: res.exitCode,
      stdout: res.stdoutPreview,
      stderr: res.stderrPreview,
      status: res.ok ? 'ok' : 'error',
      durationMs: Date.now() - started
    });
    return { ok: res.ok, stdout: res.stdoutPreview, error: res.ok ? null : res.stderrPreview };
  }

  const cmdStr = target.uninstallString || '';
  if (!cmdStr) {
    const res = await runFile(
      'winget.exe',
      ['uninstall', '--name', target.name, '--accept-source-agreements'],
      { timeout: 120000 }
    );
    logAction(db, {
      section: 'uninstall',
      action: 'winget_uninstall_name',
      target: target.name,
      commands: [`winget uninstall --name "${target.name}" --accept-source-agreements`],
      exitCode: res.exitCode,
      stdout: res.stdoutPreview,
      stderr: res.stderrPreview,
      status: res.ok ? 'ok' : 'error',
      durationMs: Date.now() - started
    });
    return { ok: res.ok, stdout: res.stdoutPreview, error: res.ok ? null : res.stderrPreview };
  }

  const res = await runCmd([cmdStr], { timeout: 120000 });
  logAction(db, {
    section: 'uninstall',
    action: 'uninstall_string',
    target: target.name,
    commands: [cmdStr],
    exitCode: res.exitCode,
    stdout: res.stdoutPreview,
    stderr: res.stderrPreview,
    status: res.ok ? 'ok' : 'error',
    durationMs: Date.now() - started
  });
  return {
    ok: res.ok,
    stdout: res.stdoutPreview || `Launched uninstaller for ${target.name}.`,
    error: res.ok ? null : res.stderrPreview
  };
}
