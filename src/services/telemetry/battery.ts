import fs from 'fs';
import os from 'os';
import path from 'path';
import { runFile, runPowerShellJson } from '../core/sysExec';
import type { SqliteDatabase } from '../../types';

export interface BatteryInfo {
  ok: boolean;
  noBattery?: boolean;
  error?: string;
  designCapacityMwh?: number | null;
  fullChargeCapacityMwh?: number | null;
  healthPct?: number | null;
  cycleCount?: number | null;
  chargePct?: number | null;
  source?: 'batteryreport_xml' | 'wmi';
}

export interface BatteryHistoryRow {
  id: number;
  recorded_at: string;
  design_capacity_mwh: number | null;
  full_charge_capacity_mwh: number | null;
  health_pct: number | null;
  cycle_count: number | null;
  charge_pct: number | null;
  source: string;
}

function extractXmlTag(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1].trim() : null;
}

async function fetchBatteryViaReport(): Promise<BatteryInfo> {
  const tmpFile = path.join(os.tmpdir(), `wap-battery-${Date.now()}.xml`);
  try {
    const res = await runFile('powercfg.exe', ['/batteryreport', '/xml', '/output', tmpFile], { timeout: 15000 });
    if (!res.ok || !fs.existsSync(tmpFile)) {
      return { ok: false, error: res.stderrPreview || 'powercfg /batteryreport failed' };
    }
    const xml = fs.readFileSync(tmpFile, 'utf8');
    const designCap = Number(extractXmlTag(xml, 'DesignCapacity')) || null;
    const fullCap = Number(extractXmlTag(xml, 'FullChargeCapacity')) || null;
    const cycleCount = Number(extractXmlTag(xml, 'CycleCount')) || null;
    if (!designCap && !fullCap) {
      return { ok: false, noBattery: true, error: 'No battery reported (desktop or unsupported hardware).' };
    }
    const healthPct = designCap && fullCap ? Math.round((fullCap / designCap) * 1000) / 10 : null;
    return {
      ok: true,
      designCapacityMwh: designCap,
      fullChargeCapacityMwh: fullCap,
      healthPct,
      cycleCount,
      source: 'batteryreport_xml'
    };
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}

interface RawWmiBattery {
  noBattery: boolean;
  chargePct?: number | null;
  designCapacityMwh?: number | null;
  fullChargeCapacityMwh?: number | null;
  cycleCount?: number | null;
}

export async function fetchBatteryViaWmi(): Promise<BatteryInfo> {
  const script = `
$bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
$static = Get-CimInstance -Namespace root\\wmi -ClassName BatteryStaticData -ErrorAction SilentlyContinue | Select-Object -First 1
$full = Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue | Select-Object -First 1
$cycle = Get-CimInstance -Namespace root\\wmi -ClassName BatteryCycleCount -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $bat -and -not $static -and -not $full) {
  [PSCustomObject]@{ noBattery = $true } | ConvertTo-Json -Compress
} else {
  [PSCustomObject]@{
    noBattery = $false
    chargePct = if ($bat) { $bat.EstimatedChargeRemaining } else { $null }
    designCapacityMwh = if ($static) { $static.DesignedCapacity } else { $null }
    fullChargeCapacityMwh = if ($full) { $full.FullChargedCapacity } else { $null }
    cycleCount = if ($cycle) { $cycle.CycleCount } else { $null }
  } | ConvertTo-Json -Compress
}
`;
  const res = await runPowerShellJson<RawWmiBattery>(script, { timeout: 10000 });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.stderrPreview || 'WMI battery query failed' };
  }
  if (res.data.noBattery) {
    return { ok: false, noBattery: true, error: 'No battery detected.' };
  }
  const designCap = Number(res.data.designCapacityMwh) || null;
  const fullCap = Number(res.data.fullChargeCapacityMwh) || null;
  const healthPct = designCap && fullCap ? Math.round((fullCap / designCap) * 1000) / 10 : null;
  return {
    ok: true,
    designCapacityMwh: designCap,
    fullChargeCapacityMwh: fullCap,
    healthPct,
    cycleCount: Number(res.data.cycleCount) || null,
    chargePct: res.data.chargePct !== null && res.data.chargePct !== undefined ? Number(res.data.chargePct) : null,
    source: 'wmi'
  };
}

export async function readAndRecordBattery(
  db: SqliteDatabase,
  { save = true }: { save?: boolean } = {}
): Promise<BatteryInfo> {
  let info = await fetchBatteryViaReport();
  const wmi = await fetchBatteryViaWmi();

  if (!info.ok && wmi.ok) {
    info = wmi;
  } else if (info.ok && wmi.ok && wmi.chargePct !== null && wmi.chargePct !== undefined) {
    info.chargePct = wmi.chargePct;
    if (!info.cycleCount && wmi.cycleCount) info.cycleCount = wmi.cycleCount;
  }

  if (info.ok && save && (info.designCapacityMwh || info.fullChargeCapacityMwh)) {
    db.prepare(`
      INSERT INTO battery_history (
        design_capacity_mwh, full_charge_capacity_mwh, health_pct, cycle_count, charge_pct, source
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      info.designCapacityMwh || null,
      info.fullChargeCapacityMwh || null,
      info.healthPct !== undefined ? info.healthPct : null,
      info.cycleCount || null,
      info.chargePct !== undefined ? info.chargePct : null,
      info.source || 'wmi'
    );
  }

  return info;
}

export function getBatteryHistory(db: SqliteDatabase, limit = 60): BatteryHistoryRow[] {
  return db
    .prepare('SELECT * FROM battery_history ORDER BY id DESC LIMIT ?')
    .all(limit) as unknown as BatteryHistoryRow[];
}
