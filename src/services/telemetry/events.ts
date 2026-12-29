import fs from 'fs';
import path from 'path';
import { runPowerShellJson } from '../core/sysExec';

const EVENT_LABELS: Record<number, string> = {
  1000: 'App Crash',
  1002: 'App Hang / Freeze',
  41: 'Unexpected Shutdown',
  4101: 'GPU Driver Reset'
};

interface RawEventRow {
  recordId: number;
  id: number;
  logName: string;
  provider: string;
  level: string;
  time: string;
  message: string;
}

export interface EventIssueItem {
  itemKey: string;
  recordId: number;
  eventId: number;
  category: string;
  logName: string;
  provider: string;
  level: string;
  time: string;
  message: string;
}

interface RawReliabilityRow {
  recordNumber?: number;
  source?: string;
  product?: string;
  eventId?: number;
  time?: string;
  message?: string;
}

export interface ReliabilityItem {
  itemKey: string;
  source: string;
  product: string;
  eventId: number | undefined;
  time: string;
  message: string;
}

export interface WerReportItem {
  itemKey: string;
  bucket: string;
  folder: string;
  path: string;
  time: string;
  eventType: string;
  appName: string;
  appPath: string;
  friendlyEvent: string;
}

export async function getEventViewerIssues({
  days = 14,
  maxEvents = 80
}: { days?: number; maxEvents?: number } = {}): Promise<{
  ok: boolean;
  error: string | null;
  items: EventIssueItem[];
}> {
  const d = Math.min(Math.max(Number(days) || 14, 1), 90);
  const m = Math.min(Math.max(Number(maxEvents) || 80, 10), 250);

  const script = `
$start = (Get-Date).AddDays(-${d})
$items = @()
$queries = @(
  @{ LogName='Application'; Id=@(1000,1002); StartTime=$start },
  @{ LogName='System'; Id=@(41,4101); StartTime=$start }
)
foreach ($q in $queries) {
  try {
    $ev = Get-WinEvent -FilterHashtable $q -MaxEvents ${m} -ErrorAction SilentlyContinue
    if ($ev) { $items += $ev }
  } catch {}
}
$result = $items | Sort-Object TimeCreated -Descending | Select-Object -First ${m} | ForEach-Object {
  [PSCustomObject]@{
    recordId = $_.RecordId
    id = $_.Id
    logName = $_.LogName
    provider = $_.ProviderName
    level = $_.LevelDisplayName
    time = $_.TimeCreated.ToString('o')
    message = ($_.Message -replace '\\s+', ' ').Trim()
  }
}
@($result) | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawEventRow | RawEventRow[]>(script, { timeout: 20000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return {
    ok: res.ok || rows.length > 0,
    error: res.ok ? null : res.stderrPreview || res.parseError || 'Could not query Event Viewer',
    items: rows.map((r) => ({
      itemKey: `ev:${r.logName}:${r.id}:${r.recordId}`,
      recordId: r.recordId,
      eventId: r.id,
      category: EVENT_LABELS[r.id] || `Event ${r.id}`,
      logName: r.logName,
      provider: r.provider || '',
      level: r.level || '',
      time: r.time,
      message: (r.message || '').slice(0, 420)
    }))
  };
}

export async function getReliabilityRecords({
  days = 14,
  maxItems = 60
}: { days?: number; maxItems?: number } = {}): Promise<{
  ok: boolean;
  error: string | null;
  items: ReliabilityItem[];
}> {
  const d = Math.min(Math.max(Number(days) || 14, 1), 90);
  const m = Math.min(Math.max(Number(maxItems) || 60, 10), 200);
  const script = `
$cutoff = (Get-Date).AddDays(-${d})
$recs = Get-CimInstance -ClassName Win32_ReliabilityRecords -ErrorAction SilentlyContinue |
  Where-Object { $_.TimeGenerated -ge $cutoff -and ($_.EventIdentifier -in 1000,1002,1001,1008,41,4101,19,20 -or $_.SourceName -match 'Application Error|Application Hang|Windows Error|BugCheck|Kernel-Power') } |
  Sort-Object TimeGenerated -Descending |
  Select-Object -First ${m} |
  ForEach-Object {
    [PSCustomObject]@{
      recordNumber = $_.RecordNumber
      source = $_.SourceName
      product = $_.ProductName
      eventId = $_.EventIdentifier
      time = if ($_.TimeGenerated) { $_.TimeGenerated.ToString('o') } else { '' }
      message = ($_.Message -replace '\\s+', ' ').Trim()
    }
  }
@($recs) | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<RawReliabilityRow | RawReliabilityRow[]>(script, { timeout: 25000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return {
    ok: res.ok || rows.length > 0,
    error: res.ok ? null : res.stderrPreview || res.parseError || 'Could not query Win32_ReliabilityRecords',
    items: rows.map((r) => ({
      itemKey: `rel:${r.recordNumber || r.time}:${r.eventId}`,
      source: r.source || '',
      product: r.product || '',
      eventId: r.eventId,
      time: r.time || '',
      message: (r.message || '').slice(0, 380)
    }))
  };
}

function parseWerFile(filePath: string): Record<string, string> | null {
  try {
    const buf = fs.readFileSync(filePath);
    let text: string;
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
      text = buf.toString('utf16le');
    } else if (buf.includes(0x00) && buf.length > 4) {
      text = buf.toString('utf16le');
    } else {
      text = buf.toString('utf8');
    }
    const map: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k && !(k in map)) map[k] = v;
    }
    return map;
  } catch {
    return null;
  }
}

export function getWerReports({ limit = 50 }: { limit?: number } = {}): {
  ok: boolean;
  error: string | null;
  items: WerReportItem[];
} {
  const roots = [
    { dir: 'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportArchive', bucket: 'Archive' },
    { dir: 'C:\\ProgramData\\Microsoft\\Windows\\WER\\ReportQueue', bucket: 'Queue' }
  ];
  const reports: WerReportItem[] = [];
  const errors: string[] = [];

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      errors.push(`${root.dir}: ${e.code || e.message}`);
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const fullDir = path.join(root.dir, ent.name);
      const werPath = path.join(fullDir, 'Report.wer');
      let mtime: string;
      try {
        mtime = fs.statSync(fullDir).mtime.toISOString();
      } catch {
        continue;
      }
      const parsed = fs.existsSync(werPath) ? parseWerFile(werPath) : null;
      reports.push({
        itemKey: `wer:${root.bucket}:${ent.name}`,
        bucket: root.bucket,
        folder: ent.name,
        path: fullDir,
        time: mtime,
        eventType: (parsed && (parsed.EventType || parsed.NsAppName)) || ent.name.split('_')[0],
        appName: (parsed && (parsed.AppName || parsed.NsAppName || parsed['Sig[0].Value'])) || '',
        appPath: (parsed && parsed.AppPath) || '',
        friendlyEvent: (parsed && parsed.FriendlyEventName) || ''
      });
    }
  }

  reports.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
  return {
    ok: errors.length === 0 || reports.length > 0,
    error: errors.length ? errors.join('; ') : null,
    items: reports.slice(0, limit)
  };
}
