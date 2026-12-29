import { runPowerShellJson } from '../core/sysExec';
import type { SqliteDatabase } from '../../types';

export interface BootTimeItem {
  recordId: number;
  bootStartTime: string;
  bootTimeMs: number | null;
  mainPathMs: number | null;
  postBootMs: number | null;
  degradationMsg: string;
}

export interface BootHistoryRow {
  id: number;
  event_record_id: number;
  boot_start_time: string;
  boot_time_ms: number;
  main_path_ms: number | null;
  post_boot_ms: number | null;
  degradation_msg: string | null;
  recorded_at: string;
}

export async function fetchBootTimes({ limit = 25 }: { limit?: number } = {}): Promise<{
  ok: boolean;
  error: string | null;
  items: BootTimeItem[];
}> {
  const m = Math.min(Math.max(Number(limit) || 25, 5), 100);
  const script = `
$ev = Get-WinEvent -FilterHashtable @{
  LogName='Microsoft-Windows-Diagnostics-Performance/Operational'
  Id=100
} -MaxEvents ${m} -ErrorAction SilentlyContinue
$out = @($ev | ForEach-Object {
  $xml = [xml]$_.ToXml()
  $map = @{}
  foreach ($d in $xml.Event.EventData.Data) {
    $map[$d.Name] = $d.'#text'
  }
  [PSCustomObject]@{
    recordId = $_.RecordId
    bootStartTime = if ($map.ContainsKey('BootStartTime')) { $map['BootStartTime'] } else { $_.TimeCreated.ToString('o') }
    bootTimeMs = if ($map.ContainsKey('BootTime')) { [int64]$map['BootTime'] } else { $null }
    mainPathMs = if ($map.ContainsKey('MainPathBootTime')) { [int64]$map['MainPathBootTime'] } else { $null }
    postBootMs = if ($map.ContainsKey('BootPostBootTime')) { [int64]$map['BootPostBootTime'] } else { $null }
    degradationMsg = if ($map.ContainsKey('BootIsDegradation') -and $map['BootIsDegradation'] -eq 'true') { 'Degraded boot detected' } else { '' }
  }
})
$out | ConvertTo-Json -Depth 3 -Compress
`;
  const res = await runPowerShellJson<BootTimeItem | BootTimeItem[]>(script, { timeout: 15000 });
  const rows = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return {
    ok: res.ok || rows.length > 0,
    error: res.ok
      ? null
      : res.stderrPreview || res.parseError || 'Diagnostics-Performance log unavailable (may need Admin)',
    items: rows.filter((r) => r.recordId && r.bootTimeMs !== null)
  };
}

export function saveBootTimes(db: SqliteDatabase, items: BootTimeItem[]): number {
  if (!Array.isArray(items) || !items.length) return 0;
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO boot_history (
      event_record_id, boot_start_time, boot_time_ms, main_path_ms, post_boot_ms, degradation_msg
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  let inserted = 0;
  for (const r of items) {
    const info = stmt.run(
      Number(r.recordId),
      String(r.bootStartTime || ''),
      Number(r.bootTimeMs) || 0,
      r.mainPathMs !== null ? Number(r.mainPathMs) : null,
      r.postBootMs !== null ? Number(r.postBootMs) : null,
      r.degradationMsg || ''
    );
    inserted += Number(info.changes);
  }
  return inserted;
}

export function getStoredBootTimes(db: SqliteDatabase, limit = 30): BootHistoryRow[] {
  return db
    .prepare('SELECT * FROM boot_history ORDER BY boot_start_time DESC LIMIT ?')
    .all(limit) as unknown as BootHistoryRow[];
}
