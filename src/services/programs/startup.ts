import fs from 'fs';
import path from 'path';
import config from '../../config';
import { runPowerShell, runPowerShellJson, runReg, psSingleQuote, isValidServiceName } from '../core/sysExec';
import { backupRegistryKey } from '../core/backup';
import { logAction } from '../core/history';
import type { ActionExecutionResult, ActionPreview, SqliteDatabase, StartupItem, StartupOverrideRow } from '../../types';

export interface StartupToggleInput {
  sourceType: StartupItem['sourceType'];
  itemKey?: string;
  name: string;
  location?: string;
  serviceName?: string;
  command?: string;
  regType?: string;
  startMode?: string;
  enable?: boolean;
}

function parseRegRunOutput(
  stdout: string,
  sourceType: 'reg_hkcu' | 'reg_hklm',
  hivePath: string
): StartupItem[] {
  const items: StartupItem[] = [];
  let currentKey = hivePath;
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^HKEY_/i.test(line)) {
      currentKey = line;
      continue;
    }
    const m = rawLine.match(/^\s{2,}(.+?)\s{2,}(REG_\w+)\s{2,}(.*)$/);
    if (!m) continue;
    const name = m[1].trim();
    const type = m[2].trim();
    const value = m[3].trim();
    items.push({
      itemKey: `${sourceType}:${currentKey}\\${name}`,
      sourceType,
      sourceLabel: sourceType === 'reg_hkcu' ? 'Registry (HKCU)' : 'Registry (HKLM)',
      name,
      command: value,
      location: currentKey,
      regType: type,
      enabled: true
    });
  }
  return items;
}

async function readRegistryRunItems(): Promise<StartupItem[]> {
  const keys: Array<{ type: 'reg_hkcu' | 'reg_hklm'; path: string }> = [
    { type: 'reg_hkcu', path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' },
    { type: 'reg_hklm', path: 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' },
    { type: 'reg_hklm', path: 'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run' }
  ];
  const results: StartupItem[] = [];
  for (const k of keys) {
    const res = await runReg(['query', k.path], { timeout: 6000 });
    if (res.ok && res.stdout) {
      results.push(...parseRegRunOutput(res.stdout, k.type, k.path));
    }
  }
  return results;
}

function readStartupFolderItems(): StartupItem[] {
  const folders: Array<{ type: 'folder_user' | 'folder_common'; label: string; dir: string }> = [
    {
      type: 'folder_user',
      label: 'Startup Folder (User)',
      dir: path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
    },
    {
      type: 'folder_common',
      label: 'Startup Folder (All Users)',
      dir: path.join(
        process.env.ProgramData || 'C:\\ProgramData',
        'Microsoft',
        'Windows',
        'Start Menu',
        'Programs',
        'Startup'
      )
    }
  ];
  const items: StartupItem[] = [];
  for (const f of folders) {
    if (!f.dir || !fs.existsSync(f.dir)) continue;
    try {
      for (const ent of fs.readdirSync(f.dir, { withFileTypes: true })) {
        if (!ent.isFile() || ent.name.toLowerCase() === 'desktop.ini') continue;
        const fullPath = path.join(f.dir, ent.name);
        items.push({
          itemKey: `${f.type}:${fullPath.toLowerCase()}`,
          sourceType: f.type,
          sourceLabel: f.label,
          name: ent.name,
          command: fullPath,
          location: f.dir,
          enabled: true
        });
      }
    } catch {
      // skip inaccessible folder
    }
  }
  return items;
}

interface RawTaskRow {
  taskName: string;
  taskPath: string;
  state: string;
  execute: string;
  arguments: string;
}

async function readScheduledTaskItems(): Promise<StartupItem[]> {
  const script = `
$tasks = Get-ScheduledTask -ErrorAction SilentlyContinue |
  Where-Object { $_.TaskPath -notlike '\\Microsoft\\Windows\\*' } |
  Select-Object -First 150 |
  ForEach-Object {
    $act = ($_.Actions | Select-Object -First 1)
    [PSCustomObject]@{
      taskName = $_.TaskName
      taskPath = $_.TaskPath
      state = [string]$_.State
      execute = if ($act) { [string]$act.Execute } else { '' }
      arguments = if ($act) { [string]$act.Arguments } else { '' }
    }
  }
@($tasks) | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawTaskRow | RawTaskRow[]>(script, { timeout: 15000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return rows.map((r) => ({
    itemKey: `task:${r.taskPath}${r.taskName}`,
    sourceType: 'task',
    sourceLabel: 'Task Scheduler',
    name: r.taskName,
    command: [r.execute, r.arguments].filter(Boolean).join(' '),
    location: r.taskPath,
    enabled: String(r.state).toLowerCase() !== 'disabled',
    stateText: r.state
  }));
}

interface RawServiceRow {
  name: string;
  displayName: string;
  state: string;
  startMode: string;
  pathName: string;
}

async function readNonMicrosoftServices(): Promise<StartupItem[]> {
  const script = `
$svcs = Get-CimInstance Win32_Service -ErrorAction SilentlyContinue |
  Where-Object {
    $_.PathName -and
    $_.PathName -notmatch '\\\\Windows\\\\(system32|SysWOW64|servicing)\\\\' -and
    $_.PathName -notmatch 'svchost\\.exe'
  } |
  Select-Object -First 150 |
  ForEach-Object {
    [PSCustomObject]@{
      name = $_.Name
      displayName = $_.DisplayName
      state = $_.State
      startMode = $_.StartMode
      pathName = $_.PathName
    }
  }
@($svcs) | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawServiceRow | RawServiceRow[]>(script, { timeout: 15000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return rows.map((r) => ({
    itemKey: `service:${r.name}`,
    sourceType: 'service',
    sourceLabel: 'Service (Non-MS)',
    name: r.displayName || r.name,
    serviceName: r.name,
    command: r.pathName,
    location: `Service: ${r.name} (${r.startMode})`,
    startMode: r.startMode,
    enabled: String(r.startMode).toLowerCase() !== 'disabled',
    stateText: `${r.state} / ${r.startMode}`
  }));
}

export async function scanAllStartupItems(db: SqliteDatabase): Promise<StartupItem[]> {
  const [regItems, taskItems, serviceItems] = await Promise.all([
    readRegistryRunItems(),
    readScheduledTaskItems(),
    readNonMicrosoftServices()
  ]);
  const folderItems = readStartupFolderItems();

  const overrides = db.prepare('SELECT * FROM startup_overrides').all() as unknown as StartupOverrideRow[];
  const overrideMap = new Map(overrides.map((o) => [`${o.source_type}|${o.item_key}`, o]));

  const all: StartupItem[] = [...regItems, ...folderItems, ...taskItems, ...serviceItems].map((item) => {
    const ov = overrideMap.get(`${item.sourceType}|${item.itemKey}`);
    return {
      ...item,
      overrideState: ov ? ov.state : null
    };
  });

  for (const ov of overrides) {
    if (ov.state === 'disabled' && (ov.source_type.startsWith('reg_') || ov.source_type.startsWith('folder_'))) {
      if (!all.some((x) => x.itemKey === ov.item_key)) {
        let meta: { command?: string; location?: string; regType?: string } = {};
        try {
          meta = JSON.parse(ov.original_value || '{}') as typeof meta;
        } catch {
          meta = {};
        }
        all.push({
          itemKey: ov.item_key,
          sourceType: ov.source_type as StartupItem['sourceType'],
          sourceLabel: ov.source_type.startsWith('reg_') ? 'Registry (Disabled)' : 'Startup Folder (Disabled)',
          name: ov.display_name || ov.item_key,
          command: meta.command || ov.original_value || '',
          location: meta.location || 'Disabled by Admin Panel',
          regType: meta.regType || 'REG_SZ',
          enabled: false,
          overrideState: 'disabled'
        });
      }
    }
  }

  return all;
}

export function previewStartupToggle(item: StartupToggleInput, db?: SqliteDatabase): ActionPreview {
  const { sourceType, itemKey, name, location, serviceName, command, regType, enable } = item;
  if (sourceType === 'task') {
    const cmd = enable
      ? `Enable-ScheduledTask -TaskPath ${psSingleQuote(location)} -TaskName ${psSingleQuote(name)}`
      : `Disable-ScheduledTask -TaskPath ${psSingleQuote(location)} -TaskName ${psSingleQuote(name)}`;
    return { commands: [cmd], backupNote: 'Task state recorded in SQLite startup_overrides.' };
  }
  if (sourceType === 'service') {
    const sName = serviceName || name;
    if (!isValidServiceName(sName)) return { error: 'Invalid service name.' };
    const mode = enable ? 'Automatic' : 'Disabled';
    return {
      commands: [`Set-Service -Name ${psSingleQuote(sName)} -StartupType ${mode}`],
      backupNote: 'Original StartMode is saved in startup_overrides so you can restore it cleanly.'
    };
  }
  if (sourceType === 'reg_hkcu' || sourceType === 'reg_hklm') {
    const ov =
      db && itemKey
        ? (db
            .prepare('SELECT * FROM startup_overrides WHERE source_type = ? AND item_key = ?')
            .get(sourceType, itemKey) as StartupOverrideRow | undefined)
        : undefined;
    let orig = { command: command || '', regType: regType || 'REG_SZ', location: location || '' };
    if (ov && ov.original_value) {
      try {
        orig = { ...orig, ...(JSON.parse(ov.original_value) as Partial<typeof orig>) };
      } catch {
        // ignore parse failure
      }
    }
    const targetKey = orig.location || location || '';
    const backupLine = `reg export "${targetKey}" "backups\\reg\\startup-backup.reg" /y`;
    const cmd = enable
      ? `reg add "${targetKey}" /v "${name}" /t ${orig.regType || 'REG_SZ'} /d "${orig.command || ''}" /f`
      : `reg delete "${targetKey}" /v "${name}" /f`;
    return {
      commands: [backupLine, cmd],
      backupNote: 'Automatically runs reg export before editing Registry and stores the original value in SQLite.'
    };
  }
  const dest = path.join(config.DISABLED_STARTUP_DIR, name || 'item');
  return {
    commands: [
      enable
        ? `Move "${dest}" back to "${location || 'Startup folder'}"`
        : `Move "${command || path.join(location || '', name || '')}" to "${dest}"`
    ],
    backupNote: 'Reversible file move tracked in SQLite startup_overrides.'
  };
}

export async function toggleStartupItem(
  db: SqliteDatabase,
  item: StartupToggleInput
): Promise<ActionExecutionResult> {
  const started = Date.now();
  const { sourceType, itemKey, name, location = '', serviceName, command = '', regType, enable } = item;

  if (sourceType === 'task') {
    const script = enable
      ? `Enable-ScheduledTask -TaskPath ${psSingleQuote(location)} -TaskName ${psSingleQuote(name)} | Out-Null`
      : `Disable-ScheduledTask -TaskPath ${psSingleQuote(location)} -TaskName ${psSingleQuote(name)} | Out-Null`;
    const res = await runPowerShell(script, { timeout: 10000 });
    if (res.ok) {
      db.prepare(`
        INSERT INTO startup_overrides (source_type, item_key, display_name, original_value, state, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(source_type, item_key) DO UPDATE SET state = excluded.state, updated_at = datetime('now')
      `).run(
        sourceType,
        itemKey || `task:${location}${name}`,
        name,
        JSON.stringify({ location, command }),
        enable ? 'enabled' : 'disabled'
      );
    }
    logAction(db, {
      section: 'startup',
      action: enable ? 'enable_task' : 'disable_task',
      target: `${location}${name}`,
      commands: [script],
      exitCode: res.exitCode,
      stdout: res.ok ? `Task ${enable ? 'enabled' : 'disabled'}` : res.stdoutPreview,
      stderr: res.stderrPreview,
      status: res.ok ? 'ok' : 'error',
      durationMs: Date.now() - started
    });
    return {
      ok: res.ok,
      stdout: res.ok ? `Task ${enable ? 'enabled' : 'disabled'}.` : '',
      error: res.ok ? null : res.stderrPreview
    };
  }

  if (sourceType === 'service') {
    const sName = serviceName || name;
    if (!isValidServiceName(sName)) return { ok: false, error: 'Invalid service name.' };
    let targetMode = enable ? 'Automatic' : 'Disabled';
    if (enable && itemKey) {
      const ov = db
        .prepare('SELECT original_value FROM startup_overrides WHERE source_type = ? AND item_key = ?')
        .get(sourceType, itemKey) as { original_value: string | null } | undefined;
      if (ov && ov.original_value) {
        try {
          const parsed = JSON.parse(ov.original_value) as { startMode?: string };
          if (parsed.startMode && parsed.startMode !== 'Disabled') {
            targetMode = parsed.startMode === 'Auto' ? 'Automatic' : parsed.startMode;
          }
        } catch {
          // ignore
        }
      }
    }
    const script = `Set-Service -Name ${psSingleQuote(sName)} -StartupType ${psSingleQuote(targetMode)}`;
    const res = await runPowerShell(script, { timeout: 10000 });
    if (res.ok) {
      db.prepare(`
        INSERT INTO startup_overrides (source_type, item_key, display_name, original_value, state, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(source_type, item_key) DO UPDATE SET state = excluded.state, updated_at = datetime('now')
      `).run(
        sourceType,
        itemKey || `service:${sName}`,
        name,
        JSON.stringify({ serviceName: sName, startMode: item.startMode || 'Automatic' }),
        enable ? 'enabled' : 'disabled'
      );
    }
    logAction(db, {
      section: 'startup',
      action: enable ? 'enable_service' : 'disable_service',
      target: sName,
      commands: [script],
      exitCode: res.exitCode,
      stdout: res.ok ? `Service ${sName} set to ${targetMode}` : res.stdoutPreview,
      stderr: res.stderrPreview,
      status: res.ok ? 'ok' : 'error',
      durationMs: Date.now() - started
    });
    return {
      ok: res.ok,
      stdout: res.ok ? `Service set to ${targetMode}.` : '',
      error: res.ok ? null : res.stderrPreview
    };
  }

  if (sourceType === 'reg_hkcu' || sourceType === 'reg_hklm') {
    const ov = itemKey
      ? (db
          .prepare('SELECT * FROM startup_overrides WHERE source_type = ? AND item_key = ?')
          .get(sourceType, itemKey) as StartupOverrideRow | undefined)
      : undefined;
    let orig = { command: command || '', regType: regType || 'REG_SZ', location: location || '' };
    if (ov && ov.original_value) {
      try {
        orig = { ...orig, ...(JSON.parse(ov.original_value) as Partial<typeof orig>) };
      } catch {
        // ignore
      }
    }
    const targetKey = orig.location || location;
    const backup = await backupRegistryKey(db, targetKey, `Before toggling startup item ${name}`);
    if (!backup.ok) {
      return { ok: false, error: `Registry backup failed: ${backup.error || backup.stderr}` };
    }
    const args = enable
      ? ['add', targetKey, '/v', name, '/t', orig.regType || 'REG_SZ', '/d', orig.command || '', '/f']
      : ['delete', targetKey, '/v', name, '/f'];
    const res = await runReg(args, { timeout: 8000 });
    if (res.ok) {
      db.prepare(`
        INSERT INTO startup_overrides (source_type, item_key, display_name, original_value, disabled_backup_ref, state, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(source_type, item_key) DO UPDATE SET state = excluded.state, disabled_backup_ref = excluded.disabled_backup_ref, updated_at = datetime('now')
      `).run(
        sourceType,
        itemKey || `${sourceType}:${targetKey}\\${name}`,
        name,
        JSON.stringify(orig),
        backup.filePath || '',
        enable ? 'enabled' : 'disabled'
      );
    }
    logAction(db, {
      section: 'startup',
      action: enable ? 'enable_reg' : 'disable_reg',
      target: `${targetKey}\\${name}`,
      commands: [backup.command || '', `reg ${args.join(' ')}`].filter(Boolean),
      exitCode: res.exitCode,
      stdout: res.stdoutPreview,
      stderr: res.stderrPreview,
      status: res.ok ? 'ok' : 'error',
      backupId: backup.backupId,
      durationMs: Date.now() - started
    });
    return {
      ok: res.ok,
      stdout: res.ok ? `Startup registry entry ${enable ? 'enabled' : 'disabled'}.` : '',
      error: res.ok ? null : res.stderrPreview
    };
  }

  // Startup folders (reversible file move)
  fs.mkdirSync(config.DISABLED_STARTUP_DIR, { recursive: true });
  try {
    if (!enable) {
      const src = command || path.join(location, name);
      if (!fs.existsSync(src)) return { ok: false, error: `File not found: ${src}` };
      const dst = path.join(config.DISABLED_STARTUP_DIR, `${Date.now()}-${name}`);
      fs.renameSync(src, dst);
      const bInfo = db
        .prepare('INSERT INTO backups (backup_type, target, file_path, notes) VALUES (?, ?, ?, ?)')
        .run('startup_file', src, dst, `Disabled startup file ${name}`);
      db.prepare(`
        INSERT INTO startup_overrides (source_type, item_key, display_name, original_value, disabled_backup_ref, state, updated_at)
        VALUES (?, ?, ?, ?, ?, 'disabled', datetime('now'))
        ON CONFLICT(source_type, item_key) DO UPDATE SET state = 'disabled', disabled_backup_ref = excluded.disabled_backup_ref, original_value = excluded.original_value, updated_at = datetime('now')
      `).run(
        sourceType,
        itemKey || `${sourceType}:${src.toLowerCase()}`,
        name,
        JSON.stringify({ command: src, location }),
        dst
      );
      logAction(db, {
        section: 'startup',
        action: 'disable_folder',
        target: src,
        commands: [`Move "${src}" -> "${dst}"`],
        exitCode: 0,
        stdout: 'Moved to backups\\startup_disabled',
        status: 'ok',
        backupId: Number(bInfo.lastInsertRowid),
        durationMs: Date.now() - started
      });
      return { ok: true, stdout: `Moved ${name} to backups\\startup_disabled.` };
    }

    const ov = itemKey
      ? (db
          .prepare('SELECT * FROM startup_overrides WHERE source_type = ? AND item_key = ?')
          .get(sourceType, itemKey) as StartupOverrideRow | undefined)
      : undefined;
    if (!ov || !ov.disabled_backup_ref || !fs.existsSync(ov.disabled_backup_ref)) {
      return { ok: false, error: 'Saved disabled startup file not found.' };
    }
    const orig = JSON.parse(ov.original_value || '{}') as { command: string };
    fs.renameSync(ov.disabled_backup_ref, orig.command);
    db.prepare("UPDATE startup_overrides SET state = 'enabled', updated_at = datetime('now') WHERE id = ?").run(ov.id);
    logAction(db, {
      section: 'startup',
      action: 'enable_folder',
      target: orig.command,
      commands: [`Move "${ov.disabled_backup_ref}" -> "${orig.command}"`],
      exitCode: 0,
      stdout: 'Restored to startup folder',
      status: 'ok',
      durationMs: Date.now() - started
    });
    return { ok: true, stdout: `Restored ${name} to startup folder.` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
