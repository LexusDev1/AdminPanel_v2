import path from 'path';
import { SCRIPTS_DIR } from '../../config';
import { getIsAdminSync } from '../core/adminCheck';
import { runFile, runPowerShell, runPowerShellJson, psSingleQuote } from '../core/sysExec';
import { logAction } from '../core/history';
import { getSetting, setSetting } from '../../db';
import type { ActionExecutionResult, ActionPreview, SqliteDatabase } from '../../types';

export interface BootTaskStatus {
  ok: boolean;
  registered: boolean;
  name: string;
  state?: string;
  runLevel?: string;
  trigger?: string;
  lastRunTime?: string;
  lastResult?: number | null;
  error?: string;
}

export async function getBootTaskStatus(): Promise<BootTaskStatus> {
  const taskName = getSetting('boot_task_name', 'WindowsAdminPanel') || 'WindowsAdminPanel';
  const script = `
$t = Get-ScheduledTask -TaskName ${psSingleQuote(taskName)} -ErrorAction SilentlyContinue
if (-not $t) {
  [PSCustomObject]@{ registered = $false; name = ${psSingleQuote(taskName)} } | ConvertTo-Json -Compress
} else {
  $info = Get-ScheduledTaskInfo -TaskName ${psSingleQuote(taskName)} -ErrorAction SilentlyContinue
  $trig = ($t.Triggers | Select-Object -First 1)
  [PSCustomObject]@{
    registered = $true
    name = $t.TaskName
    state = [string]$t.State
    runLevel = [string]$t.Principal.RunLevel
    trigger = if ($trig) { $trig.CimClass.CimClassName } else { 'Unknown' }
    lastRunTime = if ($info -and $info.LastRunTime) { $info.LastRunTime.ToString('o') } else { '' }
    lastResult = if ($info) { $info.LastTaskResult } else { $null }
  } | ConvertTo-Json -Compress
}
`;
  const res = await runPowerShellJson<Omit<BootTaskStatus, 'ok'>>(script, { timeout: 8000 });
  if (res.ok && res.data) return { ok: true, ...res.data };
  return {
    ok: false,
    registered: false,
    name: taskName,
    error: res.stderrPreview || 'Could not query Task Scheduler'
  };
}

export function previewBootTaskAction(action: string, trigger = 'AtLogOn'): ActionPreview {
  const taskName = getSetting('boot_task_name', 'WindowsAdminPanel') || 'WindowsAdminPanel';
  const validTrig = trigger === 'AtStartup' ? 'AtStartup' : 'AtLogOn';
  const elevated = getIsAdminSync();
  const script = path.join(
    SCRIPTS_DIR,
    action === 'uninstall' ? 'uninstall-boot-task.ps1' : 'install-boot-task.ps1'
  );
  const directCmd =
    action === 'uninstall'
      ? `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${script}" -TaskName "${taskName}"`
      : `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${script}" -TaskName "${taskName}" -Trigger ${validTrig}`;

  if (elevated) {
    return {
      commands: [directCmd],
      backupNote:
        action === 'uninstall'
          ? 'Removes the Task Scheduler entry only; does not delete project files or SQLite data.'
          : 'Registers a Highest-privilege scheduled task that launches node.exe quietly via scripts\\start-hidden.vbs.'
    };
  }

  return {
    commands: [
      '# Server is not elevated — Windows will show a UAC prompt first',
      `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '${directCmd.replace(/^powershell\.exe\s+/, '')}'`
    ],
    backupNote: 'Approve the Windows UAC prompt to register/remove the Highest-privilege task.'
  };
}

export async function runBootTaskAction(
  db: SqliteDatabase,
  action: string,
  trigger = 'AtLogOn'
): Promise<ActionExecutionResult> {
  const started = Date.now();
  const taskName = getSetting('boot_task_name', 'WindowsAdminPanel') || 'WindowsAdminPanel';
  const validTrig = trigger === 'AtStartup' ? 'AtStartup' : 'AtLogOn';
  const scriptPath = path.join(
    SCRIPTS_DIR,
    action === 'uninstall' ? 'uninstall-boot-task.ps1' : 'install-boot-task.ps1'
  );
  const scriptArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-TaskName', taskName];
  if (action !== 'uninstall') scriptArgs.push('-Trigger', validTrig);

  let res;
  let loggedCmd: string;

  if (getIsAdminSync()) {
    loggedCmd = `powershell.exe ${scriptArgs.join(' ')}`;
    res = await runFile('powershell.exe', scriptArgs, { timeout: 15000 });
  } else {
    const psArgList = scriptArgs.map((a) => psSingleQuote(/\s/.test(a) ? `"${a}"` : a)).join(', ');
    const elevateScript = `
$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @(${psArgList})
if ($p.ExitCode -ne 0) {
  Write-Error "Elevated command exited with code $($p.ExitCode)"
  exit $p.ExitCode
}
Write-Output "Task command completed via elevated UAC prompt."
`;
    loggedCmd = `Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList @(${psArgList})`;
    res = await runPowerShell(elevateScript, { timeout: 60000 });
  }

  if (res.ok && action !== 'uninstall') setSetting('boot_task_trigger', validTrig);

  logAction(db, {
    section: 'boot_task',
    action: action === 'uninstall' ? 'uninstall' : 'install',
    target: `${taskName} (${validTrig})`,
    commands: [loggedCmd],
    exitCode: res.exitCode,
    stdout: res.stdoutPreview,
    stderr: res.stderrPreview,
    status: res.ok ? 'ok' : 'error',
    durationMs: Date.now() - started
  });

  if (!res.ok) {
    const cancelled = /canceled by the user|cancelled by the user/i.test(res.stderrPreview || '');
    return {
      ok: false,
      error: cancelled
        ? 'UAC prompt was cancelled. Approve the Windows UAC prompt (or run npm start as Administrator) to register the boot task.'
        : res.stderrPreview || 'Failed to update boot task.'
    };
  }

  return {
    ok: true,
    stdout: res.stdoutPreview || (action === 'uninstall' ? 'Boot task removed.' : 'Boot task registered.')
  };
}
