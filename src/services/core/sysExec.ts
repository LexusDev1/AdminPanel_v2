import { execFile } from 'child_process';
import config from '../../config';
import type { CommandJsonResult, CommandResult } from '../../types';

export interface RunOptions {
  timeout?: number;
  maxBuffer?: number;
  cwd?: string;
}

export function truncate(str: unknown, maxLen: number = config.MAX_STDOUT_PREVIEW): string {
  if (!str) return '';
  const s = String(str);
  return s.length > maxLen ? `${s.slice(0, maxLen)}\n... [truncated]` : s;
}

export function runFile(exe: string, args: string[] = [], options: RunOptions = {}): Promise<CommandResult> {
  const start = Date.now();
  const timeout = options.timeout || 25000;
  const maxBuffer = options.maxBuffer || 12 * 1024 * 1024;

  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        windowsHide: true,
        timeout,
        maxBuffer,
        encoding: 'utf8',
        cwd: options.cwd
      },
      (err, stdout, stderr) => {
        const durationMs = Date.now() - start;
        const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        const outStr = stdout || '';
        const errStr = stderr || (err ? err.message : '');
        resolve({
          ok: !err,
          exitCode,
          stdout: outStr,
          stderr: errStr,
          stdoutPreview: truncate(outStr),
          stderrPreview: truncate(errStr),
          durationMs,
          timedOut: Boolean(err && err.killed)
        });
      }
    );
  });
}

export function runPowerShell(script: string, options: RunOptions = {}): Promise<CommandResult> {
  const wrapped = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop';\n${script}`;
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    wrapped
  ];
  return runFile('powershell.exe', args, options);
}

export async function runPowerShellJson<T = unknown>(
  script: string,
  options: RunOptions = {}
): Promise<CommandJsonResult<T>> {
  const res = await runPowerShell(script, options);
  if (!res.stdout.trim()) {
    return { ...res, data: null };
  }
  try {
    const data = JSON.parse(res.stdout.trim()) as T;
    return { ...res, data };
  } catch (parseErr) {
    return {
      ...res,
      ok: false,
      parseError: parseErr instanceof Error ? parseErr.message : String(parseErr),
      data: null
    };
  }
}

export function runCmd(args: string[] = [], options: RunOptions = {}): Promise<CommandResult> {
  return runFile('cmd.exe', ['/d', '/s', '/c', ...args], options);
}

export function runReg(args: string[] = [], options: RunOptions = {}): Promise<CommandResult> {
  return runFile('reg.exe', args, options);
}

export function psSingleQuote(value: unknown): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function formatCommandDisplay(exe: string, args: string[] = []): string {
  return [exe, ...args.map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a))].join(' ');
}

export function isValidGuid(str: unknown): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || '').trim());
}

export function isValidExeName(str: unknown): boolean {
  return /^[a-zA-Z0-9._ -]+\.exe$/i.test(String(str || '').trim());
}

export function isValidServiceName(str: unknown): boolean {
  return /^[a-zA-Z0-9_.-]+$/.test(String(str || '').trim());
}

export function isValidRegKey(str: unknown): boolean {
  return /^(HKLM|HKCU|HKEY_LOCAL_MACHINE|HKEY_CURRENT_USER)\\[a-zA-Z0-9\\_. -]+$/i.test(String(str || '').trim());
}
