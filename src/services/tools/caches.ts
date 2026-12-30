import fs from 'fs';
import path from 'path';
import { runPowerShell, runPowerShellJson } from '../core/sysExec';
import { logAction } from '../core/history';
import { invalidateCache } from '../core/ttlCache';
import type { ActionExecutionResult, ActionPreview, CacheTarget, CleanupRunRow, SqliteDatabase } from '../../types';

export interface DriveFreeSpace {
  ok: boolean;
  drive: string;
  freeBytes: number | null;
  totalBytes: number | null;
  error?: string;
}

export interface CacheScanItem {
  id: string;
  itemKey: string;
  category: CacheTarget['category'];
  label: string;
  note: string;
  requiresAdmin: boolean;
  isRecycleBin: boolean;
  paths: string[];
  exists: boolean;
  totalBytes: number;
  totalFiles: number;
  recentBytes: number;
  recentFiles: number;
  cleanableBytes: number;
  lockedOrDenied: number;
  truncated: boolean;
}

export interface CacheScanResult {
  items: CacheScanItem[];
  categoryTotals: Record<string, number>;
  totalCleanableBytes: number;
  drive: DriveFreeSpace;
}

interface DirMeasureResult {
  exists: boolean;
  totalBytes: number;
  totalFiles: number;
  recentBytes: number;
  recentFiles: number;
  lockedOrDenied: number;
  truncated?: boolean;
}

interface DeleteStats {
  filesDeleted: number;
  bytesDeletedReported: number;
  filesSkippedRecent: number;
  filesSkippedLocked: number;
  filesErrored: number;
}

function getBrowserProfiles(baseDir: string, cacheSubPaths: string[]): string[] {
  const dirs: string[] = [];
  if (!baseDir || !fs.existsSync(baseDir)) return dirs;
  try {
    const entries = fs.readdirSync(baseDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === 'Default' || /^Profile \d+$/i.test(ent.name) || ent.name.includes('.default')) {
        for (const sub of cacheSubPaths) {
          const p = path.join(baseDir, ent.name, sub);
          if (fs.existsSync(p)) dirs.push(p);
        }
      }
    }
  } catch {
    // ignore inaccessible dirs
  }
  return dirs;
}

export function buildCacheTargets(): CacheTarget[] {
  const local = process.env.LOCALAPPDATA || '';
  const roaming = process.env.APPDATA || '';
  const userTemp = process.env.TEMP || path.join(local, 'Temp');

  const chromeDirs = getBrowserProfiles(path.join(local, 'Google', 'Chrome', 'User Data'), [
    'Cache\\Cache_Data',
    'Code Cache',
    'GPUCache'
  ]);
  const edgeDirs = getBrowserProfiles(path.join(local, 'Microsoft', 'Edge', 'User Data'), [
    'Cache\\Cache_Data',
    'Code Cache',
    'GPUCache'
  ]);
  const firefoxDirs = getBrowserProfiles(path.join(local, 'Mozilla', 'Firefox', 'Profiles'), ['cache2']);

  return [
    { id: 'user_temp', category: 'Safe', label: 'User TEMP Folder', paths: [userTemp], note: 'Safe temporary files for current user' },
    { id: 'win_temp', category: 'Safe', label: 'Windows Temp', paths: ['C:\\Windows\\Temp'], note: 'System temporary files (some locked/admin)' },
    { id: 'chrome_cache', category: 'Safe', label: 'Chrome Cache', paths: chromeDirs, note: 'Rebuilds automatically while browsing' },
    { id: 'edge_cache', category: 'Safe', label: 'Edge Cache', paths: edgeDirs, note: 'Rebuilds automatically while browsing' },
    { id: 'firefox_cache', category: 'Safe', label: 'Firefox Cache', paths: firefoxDirs, note: 'Rebuilds automatically while browsing' },
    {
      id: 'explorer_thumbs',
      category: 'Safe',
      label: 'Explorer Thumbnail Cache',
      paths: [path.join(local, 'Microsoft', 'Windows', 'Explorer')],
      filePattern: /^thumbcache_.*\.db$/i,
      note: 'Image/video preview thumbnails'
    },
    { id: 'recycle_bin', category: 'Safe', label: 'Recycle Bin (C:)', paths: ['C:\\$Recycle.Bin'], isRecycleBin: true, note: 'Deleted files waiting in Recycle Bin' },
    {
      id: 'nvidia_shader',
      category: 'Gaming & Dev',
      label: 'NVIDIA Shader Cache',
      paths: [
        path.join(local, 'NVIDIA', 'DXCache'),
        path.join(local, 'NVIDIA', 'GLCache'),
        path.join(local, 'NVIDIA', 'OptixCache')
      ],
      note: 'Games recompile shaders on next launch'
    },
    {
      id: 'amd_shader',
      category: 'Gaming & Dev',
      label: 'AMD Shader Cache',
      paths: [path.join(local, 'AMD', 'DxCache'), path.join(local, 'AMD', 'GLCache')],
      note: 'Games recompile shaders on next launch'
    },
    {
      id: 'steam_cache',
      category: 'Gaming & Dev',
      label: 'Steam Cache',
      paths: [
        path.join(local, 'Steam', 'htmlcache'),
        'C:\\Program Files (x86)\\Steam\\appcache\\httpcache',
        'C:\\Program Files (x86)\\Steam\\depotcache'
      ],
      note: 'Store/browser cache and old depot temp files'
    },
    {
      id: 'discord_cache',
      category: 'Gaming & Dev',
      label: 'Discord Cache',
      paths: [
        path.join(roaming, 'discord', 'Cache'),
        path.join(roaming, 'discord', 'Code Cache'),
        path.join(roaming, 'discord', 'GPUCache')
      ],
      note: 'Media and UI cache'
    },
    {
      id: 'npm_cache',
      category: 'Gaming & Dev',
      label: 'npm Cache',
      paths: [path.join(local, 'npm-cache'), path.join(roaming, 'npm-cache')],
      note: 'Downloaded npm tarballs'
    },
    {
      id: 'pip_cache',
      category: 'Gaming & Dev',
      label: 'pip Cache',
      paths: [path.join(local, 'pip', 'Cache')],
      note: 'Downloaded Python wheels/packages'
    },
    {
      id: 'yarn_cache',
      category: 'Gaming & Dev',
      label: 'yarn Cache',
      paths: [path.join(local, 'Yarn', 'Cache')],
      note: 'Downloaded yarn packages'
    },
    {
      id: 'win_update',
      category: 'System',
      label: 'Windows Update Download Cache',
      paths: ['C:\\Windows\\SoftwareDistribution\\Download'],
      requiresAdmin: true,
      note: 'Needs Admin; stops/restarts wuauserv & bits before cleaning'
    },
    {
      id: 'delivery_opt',
      category: 'System',
      label: 'Delivery Optimization Cache',
      paths: ['C:\\Windows\\SoftwareDistribution\\DeliveryOptimization'],
      requiresAdmin: true,
      note: 'Needs Admin; Windows peer-update cache'
    }
  ];
}

function measureDirSafe(
  dirPath: string,
  { filePattern, maxFiles = 25000, cutoffMs = 0 }: { filePattern?: RegExp; maxFiles?: number; cutoffMs?: number } = {}
): DirMeasureResult {
  let totalBytes = 0;
  let totalFiles = 0;
  let recentBytes = 0;
  let recentFiles = 0;
  let lockedOrDenied = 0;

  if (!dirPath || !fs.existsSync(dirPath)) {
    return { exists: false, totalBytes, totalFiles, recentBytes, recentFiles, lockedOrDenied };
  }

  const stack: string[] = [dirPath];
  let visited = 0;

  while (stack.length && visited < maxFiles) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      lockedOrDenied++;
      continue;
    }
    for (const ent of entries) {
      if (visited >= maxFiles) break;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        if (!filePattern) stack.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      if (filePattern && !filePattern.test(ent.name)) continue;
      visited++;
      try {
        const st = fs.statSync(full);
        totalBytes += st.size;
        totalFiles++;
        if (cutoffMs > 0 && st.mtimeMs >= cutoffMs) {
          recentBytes += st.size;
          recentFiles++;
        }
      } catch {
        lockedOrDenied++;
      }
    }
  }

  return {
    exists: true,
    totalBytes,
    totalFiles,
    recentBytes,
    recentFiles,
    lockedOrDenied,
    truncated: visited >= maxFiles
  };
}

function deleteDirContentsSafe(
  dirPath: string,
  { filePattern, cutoffMs = 0 }: { filePattern?: RegExp; cutoffMs?: number } = {}
): DeleteStats {
  const stats: DeleteStats = {
    filesDeleted: 0,
    bytesDeletedReported: 0,
    filesSkippedRecent: 0,
    filesSkippedLocked: 0,
    filesErrored: 0
  };
  if (!dirPath || !fs.existsSync(dirPath)) return stats;

  const emptyDirs: string[] = [];
  const stack: string[] = [dirPath];

  while (stack.length) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code || '')) stats.filesSkippedLocked++;
      else stats.filesErrored++;
      continue;
    }
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        if (!filePattern) {
          stack.push(full);
          emptyDirs.push(full);
        }
        continue;
      }
      if (!ent.isFile()) continue;
      if (filePattern && !filePattern.test(ent.name)) continue;
      let st: fs.Stats;
      try {
        st = fs.statSync(full);
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code || '')) stats.filesSkippedLocked++;
        else stats.filesErrored++;
        continue;
      }
      if (cutoffMs > 0 && st.mtimeMs >= cutoffMs) {
        stats.filesSkippedRecent++;
        continue;
      }
      try {
        fs.unlinkSync(full);
        stats.filesDeleted++;
        stats.bytesDeletedReported += st.size;
      } catch (err) {
        const e = err as NodeJS.ErrnoException;
        if (e && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code || '')) stats.filesSkippedLocked++;
        else stats.filesErrored++;
      }
    }
  }

  for (let i = emptyDirs.length - 1; i >= 0; i--) {
    try {
      fs.rmdirSync(emptyDirs[i]);
    } catch {
      // non-empty or locked
    }
  }
  return stats;
}

const ACTIVE_APP_PROCESS_MAP: Record<string, string[]> = {
  chrome_cache: ['chrome'],
  edge_cache: ['msedge'],
  firefox_cache: ['firefox'],
  discord_cache: ['discord', 'discordptb', 'discordcanary'],
  steam_cache: ['steam', 'steamwebhelper']
};

async function getRunningProcessNames(): Promise<Set<string>> {
  const res = await runPowerShellJson<string | string[]>(
    '@(Get-Process -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName -Unique) | ConvertTo-Json -Compress',
    { timeout: 6000 }
  );
  const set = new Set<string>();
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  for (const name of rows) {
    if (typeof name === 'string' && name.trim()) {
      set.add(name.trim().toLowerCase());
    }
  }
  return set;
}

export async function getDriveFreeSpace(driveLetter = 'C:'): Promise<DriveFreeSpace> {
  const letter = String(driveLetter || 'C:').replace(/[^a-zA-Z]/g, '').slice(0, 1).toUpperCase() || 'C';
  try {
    const stat = fs.statfsSync(`${letter}:\\`);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    const totalBytes = Number(stat.blocks) * Number(stat.bsize);
    if (Number.isFinite(freeBytes) && Number.isFinite(totalBytes) && totalBytes > 0) {
      return { ok: true, drive: `${letter}:`, freeBytes, totalBytes };
    }
  } catch {
    // Fall back to PowerShell CIM if statfsSync is unavailable
  }
  const script = `
$d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${letter}:'" -ErrorAction SilentlyContinue
if ($d) {
  [PSCustomObject]@{ drive = $d.DeviceID; freeBytes = [int64]$d.FreeSpace; totalBytes = [int64]$d.Size } | ConvertTo-Json -Compress
}
`;
  const res = await runPowerShellJson<{ drive: string; freeBytes: number; totalBytes: number }>(script, {
    timeout: 6000
  });
  if (res.ok && res.data) {
    return { ok: true, drive: res.data.drive, freeBytes: res.data.freeBytes, totalBytes: res.data.totalBytes };
  }
  return { ok: false, drive: `${letter}:`, freeBytes: null, totalBytes: null, error: res.stderrPreview };
}

export async function scanCaches({
  skipRecent24h = true
}: { skipRecent24h?: boolean } = {}): Promise<CacheScanResult> {
  const cutoffMs = skipRecent24h ? Date.now() - 24 * 3600 * 1000 : 0;
  const targets = buildCacheTargets();
  const items: CacheScanItem[] = [];
  const categoryTotals: Record<string, number> = { Safe: 0, 'Gaming & Dev': 0, System: 0 };

  for (const t of targets) {
    let totalBytes = 0;
    let totalFiles = 0;
    let recentBytes = 0;
    let recentFiles = 0;
    let lockedOrDenied = 0;
    let exists = false;
    let truncated = false;

    for (const p of t.paths) {
      const m = measureDirSafe(p, { filePattern: t.filePattern, cutoffMs });
      if (m.exists) exists = true;
      totalBytes += m.totalBytes;
      totalFiles += m.totalFiles;
      recentBytes += m.recentBytes;
      recentFiles += m.recentFiles;
      lockedOrDenied += m.lockedOrDenied;
      if (m.truncated) truncated = true;
    }

    const cleanableBytes = skipRecent24h ? Math.max(0, totalBytes - recentBytes) : totalBytes;
    categoryTotals[t.category] = (categoryTotals[t.category] || 0) + cleanableBytes;

    items.push({
      id: t.id,
      itemKey: `cache:${t.id}`,
      category: t.category,
      label: t.label,
      note: t.note,
      requiresAdmin: Boolean(t.requiresAdmin),
      isRecycleBin: Boolean(t.isRecycleBin),
      paths: t.paths,
      exists,
      totalBytes,
      totalFiles,
      recentBytes,
      recentFiles,
      cleanableBytes,
      lockedOrDenied,
      truncated
    });
  }

  const drive = await getDriveFreeSpace('C:');
  return {
    items,
    categoryTotals,
    totalCleanableBytes: Object.values(categoryTotals).reduce((a, b) => a + b, 0),
    drive
  };
}

export function getCleanupSummary(db: SqliteDatabase): {
  runs: CleanupRunRow[];
  allTimeFreed: number;
  runCount: number;
} {
  const runs = db.prepare('SELECT * FROM cleanup_runs ORDER BY id DESC LIMIT 30').all() as unknown as CleanupRunRow[];
  const totals = db
    .prepare(
      'SELECT COALESCE(SUM(bytes_freed), 0) AS allTimeFreed, COUNT(*) AS runCount FROM cleanup_runs WHERE dry_run = 0 AND bytes_freed > 0'
    )
    .get() as { allTimeFreed: number; runCount: number } | undefined;
  return {
    runs,
    allTimeFreed: totals?.allTimeFreed || 0,
    runCount: totals?.runCount || 0
  };
}

export function previewCacheCleanup(selectedIds: string[] = [], skipRecent24h = true): ActionPreview {
  const map = new Map(buildCacheTargets().map((t) => [t.id, t]));
  const commands: string[] = [];
  for (const id of selectedIds) {
    const t = map.get(id);
    if (!t) continue;
    if (t.isRecycleBin) {
      commands.push('Clear-RecycleBin -DriveLetter C -Force -ErrorAction SilentlyContinue');
      continue;
    }
    if (t.id === 'win_update') {
      commands.push('Stop-Service -Name wuauserv, bits -Force -ErrorAction SilentlyContinue');
    }
    for (const p of t.paths) {
      commands.push(
        skipRecent24h
          ? `Delete files older than 24h inside "${p}" (skip locked files)`
          : `Delete all unlocked files inside "${p}"`
      );
    }
    if (t.id === 'win_update') {
      commands.push('Start-Service -Name bits, wuauserv -ErrorAction SilentlyContinue');
    }
  }
  return {
    commands,
    backupNote:
      'Measures Drive C: free space before and after cleanup and records the exact freed delta in cleanup_runs. Caches for currently running browsers/apps (Chrome, Edge, Firefox, Discord, Steam) are skipped automatically so active tabs do not break.'
  };
}

export async function cleanCaches(
  db: SqliteDatabase,
  { selectedIds = [], skipRecent24h = true }: { selectedIds?: string[]; skipRecent24h?: boolean } = {}
): Promise<ActionExecutionResult> {
  const started = Date.now();
  const map = new Map(buildCacheTargets().map((t) => [t.id, t]));
  const targets = selectedIds.map((id) => map.get(id)).filter((t): t is CacheTarget => Boolean(t));
  if (!targets.length) {
    return { ok: false, error: 'No valid cache targets selected.' };
  }

  const preview = previewCacheCleanup(selectedIds, skipRecent24h);
  const before = await getDriveFreeSpace('C:');
  const runningProcs = await getRunningProcessNames();
  const cutoffMs = skipRecent24h ? Date.now() - 24 * 3600 * 1000 : 0;

  let filesDeleted = 0;
  let bytesDeletedReported = 0;
  let filesSkippedRecent = 0;
  let filesSkippedLocked = 0;
  let filesErrored = 0;
  const details: Record<string, unknown>[] = [];
  const logs: string[] = [];

  for (const t of targets) {
    const guardedProcs = ACTIVE_APP_PROCESS_MAP[t.id];
    if (guardedProcs) {
      const activeMatch = guardedProcs.find((p) => runningProcs.has(p));
      if (activeMatch) {
        logs.push(`${t.label}: skipped (${activeMatch}.exe is currently running — close it first)`);
        details.push({ id: t.id, label: t.label, skippedRunning: activeMatch });
        continue;
      }
    }

    if (t.isRecycleBin) {
      const rb = await runPowerShell(
        `try { Clear-RecycleBin -DriveLetter C -Force -ErrorAction Stop; Write-Output 'Cleared' } catch { if ($_.Exception.Message -match 'cannot find the path|empty') { Write-Output 'Already empty' } else { throw } }`,
        { timeout: 20000 }
      );
      logs.push(`Recycle Bin: ${rb.ok ? rb.stdoutPreview.trim() || 'cleared' : rb.stderrPreview}`);
      details.push({ id: t.id, label: t.label, ok: rb.ok });
      continue;
    }

    if (t.id === 'win_update') {
      await runPowerShell('Stop-Service -Name wuauserv, bits -Force -ErrorAction SilentlyContinue', { timeout: 15000 });
    }

    let tDel = 0;
    let tBytes = 0;
    let tRec = 0;
    let tLock = 0;
    let tErr = 0;
    for (const p of t.paths) {
      const st = deleteDirContentsSafe(p, { filePattern: t.filePattern, cutoffMs });
      tDel += st.filesDeleted;
      tBytes += st.bytesDeletedReported;
      tRec += st.filesSkippedRecent;
      tLock += st.filesSkippedLocked;
      tErr += st.filesErrored;
    }

    if (t.id === 'win_update') {
      await runPowerShell('Start-Service -Name bits, wuauserv -ErrorAction SilentlyContinue', { timeout: 15000 });
    }

    filesDeleted += tDel;
    bytesDeletedReported += tBytes;
    filesSkippedRecent += tRec;
    filesSkippedLocked += tLock;
    filesErrored += tErr;
    details.push({
      id: t.id,
      label: t.label,
      filesDeleted: tDel,
      bytesDeletedReported: tBytes,
      filesSkippedRecent: tRec,
      filesSkippedLocked: tLock,
      filesErrored: tErr
    });
    logs.push(
      `${t.label}: deleted ${tDel} files (${tBytes} B), skipped recent ${tRec}, locked ${tLock}, errors ${tErr}`
    );
  }

  const after = await getDriveFreeSpace('C:');
  const bytesBefore = before.freeBytes;
  const bytesAfter = after.freeBytes;
  const bytesFreed = bytesBefore !== null && bytesAfter !== null ? bytesAfter - bytesBefore : bytesDeletedReported;

  const runInfo = db
    .prepare(`
      INSERT INTO cleanup_runs (
        finished_at, drive_letter, dry_run, skip_recent_24h,
        bytes_before, bytes_after, bytes_freed, bytes_deleted_reported,
        files_deleted, files_skipped_recent, files_skipped_locked, files_errored, categories_json
      ) VALUES (datetime('now'), 'C:', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      skipRecent24h ? 1 : 0,
      bytesBefore,
      bytesAfter,
      bytesFreed,
      bytesDeletedReported,
      filesDeleted,
      filesSkippedRecent,
      filesSkippedLocked,
      filesErrored,
      JSON.stringify(details)
    );

  logAction(db, {
    section: 'cache',
    action: 'clean',
    target: selectedIds.join(', '),
    dryRun: false,
    commands: preview.commands || [],
    exitCode: filesErrored > 0 ? 1 : 0,
    stdout: logs.join('\n'),
    status: filesErrored > 0 ? 'partial' : 'ok',
    durationMs: Date.now() - started
  });

  invalidateCache('caches:');

  return {
    ok: true,
    runId: Number(runInfo.lastInsertRowid),
    bytesBefore,
    bytesAfter,
    bytesFreed,
    bytesDeletedReported,
    filesDeleted,
    filesSkippedRecent,
    filesSkippedLocked,
    filesErrored,
    stdout: logs.join('\n')
  };
}
