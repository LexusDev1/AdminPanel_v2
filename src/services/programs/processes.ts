import { runFile, runPowerShell, runPowerShellJson } from '../core/sysExec';
import { logAction } from '../core/history';
import { isProtectedBinary } from '../../config';
import type { ActionExecutionResult, ActionPreview, SqliteDatabase } from '../../types';

const ALLOWED_PRIORITIES = new Set<string>(['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High']);

interface RawProcessRow {
  pid: number;
  name: string;
  ramMb: number;
  cpuSec: number;
  threads: number;
  priority: string;
  path: string;
}

export interface ProcessListItem extends RawProcessRow {
  itemKey: string;
  protected: boolean;
}

export async function listProcesses({ limit = 120 }: { limit?: number } = {}): Promise<{
  ok: boolean;
  error: string | null;
  items: ProcessListItem[];
}> {
  const m = Math.min(Math.max(Number(limit) || 120, 20), 300);
  const script = `
$procs = Get-Process -ErrorAction SilentlyContinue |
  Sort-Object WorkingSet64 -Descending |
  Select-Object -First ${m} |
  ForEach-Object {
    $prio = ''
    try { $prio = [string]$_.PriorityClass } catch {}
    $p = ''
    try { $p = [string]$_.Path } catch {}
    [PSCustomObject]@{
      pid = $_.Id
      name = $_.ProcessName
      ramMb = [math]::Round($_.WorkingSet64 / 1MB, 1)
      cpuSec = if ($_.CPU) { [math]::Round($_.CPU, 1) } else { 0 }
      threads = if ($_.Threads) { $_.Threads.Count } else { 0 }
      priority = $prio
      path = $p
    }
  }
@($procs) | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawProcessRow | RawProcessRow[]>(script, { timeout: 12000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return {
    ok: res.ok || rows.length > 0,
    error: res.ok ? null : res.stderrPreview || 'Could not list processes',
    items: rows.map((r) => ({
      itemKey: `proc:${r.name}:${r.pid}`,
      pid: r.pid,
      name: r.name,
      ramMb: r.ramMb,
      cpuSec: r.cpuSec,
      threads: r.threads,
      priority: r.priority || 'N/A',
      path: r.path || '',
      protected: isProtectedBinary(r.name)
    }))
  };
}

export function previewKillProcess(pid: number | string, name?: string): ActionPreview {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4) return { error: 'Invalid PID.' };
  if (isProtectedBinary(name)) return { error: `Blocked for safety: ${name} is a protected system process.` };
  return {
    commands: [`taskkill /F /PID ${numPid}`],
    backupNote: `Force closes ${name || `PID ${numPid}`}. Unsaved work in that app will be lost.`
  };
}

export async function killProcess(
  db: SqliteDatabase,
  pid: number | string,
  name?: string
): Promise<ActionExecutionResult> {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4) return { ok: false, error: 'Invalid PID.' };
  if (isProtectedBinary(name)) return { ok: false, error: `Blocked for safety: ${name} is protected.` };
  if (numPid === process.pid) return { ok: false, error: 'Cannot kill the Admin Panel server process itself.' };

  const res = await runFile('taskkill.exe', ['/F', '/PID', String(numPid)], { timeout: 8000 });
  logAction(db, {
    section: 'process',
    action: 'kill',
    target: `${name || 'pid'}:${numPid}`,
    dryRun: false,
    commands: [`taskkill /F /PID ${numPid}`],
    exitCode: res.exitCode,
    stdout: res.stdoutPreview,
    stderr: res.stderrPreview,
    status: res.ok ? 'ok' : 'error',
    durationMs: res.durationMs
  });
  return { ok: res.ok, stdout: res.stdoutPreview, stderr: res.stderrPreview, error: res.ok ? null : res.stderrPreview };
}

export function previewPriorityChange(pid: number | string, priority: string): ActionPreview {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4) return { error: 'Invalid PID.' };
  if (!ALLOWED_PRIORITIES.has(priority)) return { error: 'Invalid priority class.' };
  return {
    commands: [`(Get-Process -Id ${numPid}).PriorityClass = '${priority}'`],
    backupNote: 'Changes CPU scheduling priority until the process exits.'
  };
}

export async function setProcessPriority(
  db: SqliteDatabase,
  pid: number | string,
  priority: string,
  name = ''
): Promise<ActionExecutionResult> {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4) return { ok: false, error: 'Invalid PID.' };
  if (!ALLOWED_PRIORITIES.has(priority)) return { ok: false, error: 'Invalid priority class.' };
  if (name && isProtectedBinary(name)) return { ok: false, error: `Blocked for safety: ${name} is protected.` };

  const cmd = `(Get-Process -Id ${numPid}).PriorityClass = '${priority}'`;
  const res = await runPowerShell(cmd, { timeout: 6000 });
  logAction(db, {
    section: 'process',
    action: 'priority',
    target: `${name || numPid} -> ${priority}`,
    dryRun: false,
    commands: [cmd],
    exitCode: res.exitCode,
    stdout: res.ok ? `Priority set to ${priority}` : res.stdoutPreview,
    stderr: res.stderrPreview,
    status: res.ok ? 'ok' : 'error',
    durationMs: res.durationMs
  });
  return {
    ok: res.ok,
    stdout: res.ok ? `Priority set to ${priority}` : '',
    stderr: res.stderrPreview,
    error: res.ok ? null : res.stderrPreview
  };
}
