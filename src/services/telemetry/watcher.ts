import os from 'os';
import { spawn, type ChildProcess } from 'child_process';
import { getDb, getSetting } from '../../db';
import { NOISY_PROCESS_NAMES } from '../../config';
import type { SqliteDatabase, WatcherProcess, WatcherSample, WatcherState } from '../../types';

const MAX_BUFFER_SAMPLES = 20;

interface CpuTimes {
  idle: number;
  total: number;
}

interface WorkerPayload {
  cpuClockMhz?: number | null;
  cpuMaxClockMhz?: number | null;
  cpuTempC?: number | null;
  diskQueueLen?: number | null;
  netRxKbps?: number | null;
  netTxKbps?: number | null;
  driveCFreeBytes?: number | null;
  driveCTotalBytes?: number | null;
  powerPlanName?: string | null;
  batteryChargePct?: number | null;
  topProcesses?: WatcherProcess[];
}

export interface SnapshotRow {
  id: number;
  ts: string;
  trigger_type: string;
  trigger_detail: string | null;
  cpu_pct: number | null;
  cpu_clock_mhz: number | null;
  cpu_max_clock_mhz: number | null;
  cpu_temp_c: number | null;
  ram_used_mb: number | null;
  ram_total_mb: number | null;
  disk_queue_len: number | null;
  net_rx_kbps: number | null;
  net_tx_kbps: number | null;
  top_processes_json: string | null;
  window_60s_json: string | null;
}

let watcherProc: ChildProcess | null = null;
let nodeFallbackTimer: ReturnType<typeof setInterval> | null = null;
let prevCpuTimes: CpuTimes = sampleCpuTimes();
const buffer: WatcherSample[] = [];
let lastSnapshotAt = 0;

let currentState: WatcherState = {
  cpuPct: 0,
  ramPct: 0,
  ramUsedMb: 0,
  ramTotalMb: Math.round(os.totalmem() / 1048576),
  cpuClockMhz: null,
  cpuMaxClockMhz: null,
  cpuTempC: null,
  diskQueueLen: null,
  netRxKbps: null,
  netTxKbps: null,
  driveCFreeBytes: null,
  driveCTotalBytes: null,
  powerPlanName: 'Unknown',
  batteryHealthPct: null,
  batteryChargePct: null,
  topProcesses: [],
  noisyFlags: [],
  updatedAt: null,
  workerRunning: false
};

function sampleCpuTimes(): CpuTimes {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    for (const t of Object.values(c.times)) total += t;
    idle += c.times.idle;
  }
  return { idle, total };
}

function computeCpuPct(): number {
  const now = sampleCpuTimes();
  const idleDelta = now.idle - prevCpuTimes.idle;
  const totalDelta = now.total - prevCpuTimes.total;
  prevCpuTimes = now;
  if (totalDelta <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 1000) / 10));
}

function buildWorkerScript(intervalSec: number): string {
  return `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$prevNet = $null
$prevTime = Get-Date
$tick = 0
while ($true) {
  $now = Get-Date
  $dt = [math]::Max(0.5, ($now - $prevTime).TotalSeconds)
  $prevTime = $now
  $tick++

  $clock = $null; $maxClock = $null; $tempC = $null; $diskQ = $null
  $rxKbps = $null; $txKbps = $null; $cFree = $null; $cTotal = $null
  $plan = $null; $batPct = $null; $topProcs = @()

  try {
    $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cpu) {
      $clock = [double]$cpu.CurrentClockSpeed
      $maxClock = [double]$cpu.MaxClockSpeed
    }
  } catch {}

  try {
    $tz = Get-CimInstance -Namespace root\\wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($tz -and $tz.CurrentTemperature -gt 0) {
      $tempC = [math]::Round(($tz.CurrentTemperature / 10.0) - 273.15, 1)
    }
  } catch {}

  try {
    $dk = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'" -ErrorAction SilentlyContinue
    if ($dk) { $diskQ = [double]$dk.CurrentDiskQueueLength }
  } catch {}

  try {
    $stats = Get-NetAdapterStatistics -ErrorAction SilentlyContinue | Measure-Object -Property ReceivedBytes,SentBytes -Sum
    $rx = ($stats | Where-Object { $_.Property -eq 'ReceivedBytes' }).Sum
    $tx = ($stats | Where-Object { $_.Property -eq 'SentBytes' }).Sum
    if ($null -ne $prevNet) {
      $rxKbps = [math]::Round((($rx - $prevNet.rx) / $dt) / 1024, 1)
      $txKbps = [math]::Round((($tx - $prevNet.tx) / $dt) / 1024, 1)
      if ($rxKbps -lt 0) { $rxKbps = 0 }
      if ($txKbps -lt 0) { $txKbps = 0 }
    }
    $prevNet = @{ rx = $rx; tx = $tx }
  } catch {}

  try {
    $topProcs = @(Get-Process -ErrorAction SilentlyContinue |
      Sort-Object WorkingSet64 -Descending |
      Select-Object -First 6 |
      ForEach-Object {
        [PSCustomObject]@{
          name = $_.ProcessName
          pid = $_.Id
          ramMb = [math]::Round($_.WorkingSet64 / 1MB, 1)
          cpuSec = if ($_.CPU) { [math]::Round($_.CPU, 1) } else { 0 }
        }
      })
  } catch {}

  if ($tick -eq 1 -or ($tick % 5) -eq 0) {
    try {
      $drv = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction SilentlyContinue
      if ($drv) { $cFree = [int64]$drv.FreeSpace; $cTotal = [int64]$drv.Size }
    } catch {}
    try {
      $p = powercfg /getactivescheme 2>$null
      if ($p -match '\\(([^)]+)\\)') { $plan = $matches[1] }
    } catch {}
    try {
      $b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($b) { $batPct = [int]$b.EstimatedChargeRemaining }
    } catch {}
  }

  $obj = [PSCustomObject]@{
    cpuClockMhz = $clock
    cpuMaxClockMhz = $maxClock
    cpuTempC = $tempC
    diskQueueLen = $diskQ
    netRxKbps = $rxKbps
    netTxKbps = $txKbps
    driveCFreeBytes = $cFree
    driveCTotalBytes = $cTotal
    powerPlanName = $plan
    batteryChargePct = $batPct
    topProcesses = $topProcs
  }
  $obj | ConvertTo-Json -Depth 3 -Compress
  Start-Sleep -Seconds ${intervalSec}
}
`;
}

function maybeRecordSnapshot(sample: WatcherState): void {
  const cpuTh = Number(getSetting('watcher_cpu_threshold', '85'));
  const ramTh = Number(getSetting('watcher_ram_threshold', '88'));
  const diskTh = Number(getSetting('watcher_disk_queue_threshold', '4'));
  const netTh = Number(getSetting('watcher_net_kbps_threshold', '15000'));
  const cooldownMs = Number(getSetting('watcher_cooldown_sec', '30')) * 1000;

  let triggerType: string | null = null;
  let triggerDetail: string | null = null;

  if (sample.cpuPct >= cpuTh) {
    triggerType = 'cpu_spike';
    triggerDetail = `CPU ${sample.cpuPct}% >= ${cpuTh}%`;
  } else if (sample.ramPct >= ramTh) {
    triggerType = 'ram_high';
    triggerDetail = `RAM ${sample.ramPct}% >= ${ramTh}%`;
  } else if (sample.diskQueueLen !== null && sample.diskQueueLen >= diskTh) {
    triggerType = 'disk_queue';
    triggerDetail = `Disk queue ${sample.diskQueueLen} >= ${diskTh}`;
  } else if (sample.netRxKbps !== null && sample.netRxKbps >= netTh) {
    triggerType = 'net_spike';
    triggerDetail = `Network RX ${sample.netRxKbps} KB/s >= ${netTh} KB/s`;
  } else if (sample.cpuTempC !== null && sample.cpuTempC >= 90) {
    triggerType = 'thermal';
    triggerDetail = `CPU temp ${sample.cpuTempC}°C >= 90°C`;
  }

  if (!triggerType) return;
  if (Date.now() - lastSnapshotAt < cooldownMs) return;

  lastSnapshotAt = Date.now();
  try {
    const db = getDb();
    db.prepare(`
      INSERT INTO telemetry_snapshots (
        trigger_type, trigger_detail, cpu_pct, cpu_clock_mhz, cpu_max_clock_mhz,
        cpu_temp_c, ram_used_mb, ram_total_mb, disk_queue_len, net_rx_kbps,
        net_tx_kbps, top_processes_json, window_60s_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      triggerType,
      triggerDetail,
      sample.cpuPct,
      sample.cpuClockMhz,
      sample.cpuMaxClockMhz,
      sample.cpuTempC,
      sample.ramUsedMb,
      sample.ramTotalMb,
      sample.diskQueueLen,
      sample.netRxKbps,
      sample.netTxKbps,
      JSON.stringify(sample.topProcesses || []),
      JSON.stringify(buffer.slice(-MAX_BUFFER_SAMPLES))
    );
  } catch {
    // Do not crash watcher if DB temporarily busy
  }
}

function updateFromWorker(data: WorkerPayload): void {
  const cpuPct = computeCpuPct();
  const totalMb = Math.round(os.totalmem() / 1048576);
  const usedMb = Math.round((os.totalmem() - os.freemem()) / 1048576);
  const ramPct = Math.round((usedMb / totalMb) * 1000) / 10;

  const topProcesses = Array.isArray(data.topProcesses) ? data.topProcesses : [];
  const noisyFlags = topProcesses
    .filter((p) => NOISY_PROCESS_NAMES.includes(String(p.name || '').toLowerCase()))
    .map((p) => `${p.name} (${p.ramMb} MB)`);

  currentState = {
    ...currentState,
    cpuPct,
    ramPct,
    ramUsedMb: usedMb,
    ramTotalMb: totalMb,
    cpuClockMhz: data.cpuClockMhz ?? currentState.cpuClockMhz,
    cpuMaxClockMhz: data.cpuMaxClockMhz ?? currentState.cpuMaxClockMhz,
    cpuTempC: data.cpuTempC ?? null,
    diskQueueLen: data.diskQueueLen ?? null,
    netRxKbps: data.netRxKbps ?? null,
    netTxKbps: data.netTxKbps ?? null,
    driveCFreeBytes: data.driveCFreeBytes ?? currentState.driveCFreeBytes,
    driveCTotalBytes: data.driveCTotalBytes ?? currentState.driveCTotalBytes,
    powerPlanName: data.powerPlanName || currentState.powerPlanName,
    batteryChargePct: data.batteryChargePct ?? currentState.batteryChargePct,
    topProcesses,
    noisyFlags,
    updatedAt: new Date().toISOString(),
    workerRunning: true
  };

  const compact: WatcherSample = {
    t: currentState.updatedAt,
    cpu: cpuPct,
    ram: ramPct,
    clk: currentState.cpuClockMhz,
    tmp: currentState.cpuTempC,
    dq: currentState.diskQueueLen,
    rx: currentState.netRxKbps,
    tx: currentState.netTxKbps
  };
  buffer.push(compact);
  if (buffer.length > 32) buffer.shift();
  maybeRecordSnapshot(currentState);
}

export function startWatcher(): void {
  stopWatcher();

  const totalMb = Math.round(os.totalmem() / 1048576);
  const usedMb = Math.round((os.totalmem() - os.freemem()) / 1048576);
  currentState.ramUsedMb = usedMb;
  currentState.ramTotalMb = totalMb;
  currentState.ramPct = Math.round((usedMb / totalMb) * 1000) / 10;
  currentState.updatedAt = new Date().toISOString();

  nodeFallbackTimer = setInterval(() => {
    const tMb = Math.round(os.totalmem() / 1048576);
    const uMb = Math.round((os.totalmem() - os.freemem()) / 1048576);
    if (!currentState.workerRunning) {
      currentState.cpuPct = computeCpuPct();
      currentState.ramUsedMb = uMb;
      currentState.ramTotalMb = tMb;
      currentState.ramPct = Math.round((uMb / tMb) * 1000) / 10;
      currentState.updatedAt = new Date().toISOString();
    }
  }, 4000);

  const intervalMs = Math.max(2000, Math.min(10000, Number(getSetting('watcher_interval_ms', '4000')) || 4000));
  const intervalSec = Math.round(intervalMs / 1000);
  const script = buildWorkerScript(intervalSec);

  try {
    watcherProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    let partial = '';
    watcherProc.stdout?.on('data', (chunk: Buffer) => {
      partial += chunk.toString('utf8');
      let nl: number;
      while ((nl = partial.indexOf('\n')) !== -1) {
        const line = partial.slice(0, nl).trim();
        partial = partial.slice(nl + 1);
        if (!line || !line.startsWith('{')) continue;
        try {
          updateFromWorker(JSON.parse(line) as WorkerPayload);
        } catch {
          // ignore malformed line
        }
      }
    });
    watcherProc.on('exit', () => {
      currentState.workerRunning = false;
      watcherProc = null;
    });
    watcherProc.on('error', () => {
      currentState.workerRunning = false;
      watcherProc = null;
    });
  } catch {
    currentState.workerRunning = false;
  }
}

export function stopWatcher(): void {
  if (nodeFallbackTimer) {
    clearInterval(nodeFallbackTimer);
    nodeFallbackTimer = null;
  }
  if (watcherProc) {
    try {
      watcherProc.kill();
    } catch {
      // ignore
    }
    watcherProc = null;
  }
  currentState.workerRunning = false;
}

export function getLiveStatus(): WatcherState {
  return { ...currentState };
}

export function getRingBuffer(): WatcherSample[] {
  return buffer.slice();
}

export function setCachedBatteryHealth(healthPct?: number | null, chargePct?: number | null): void {
  if (healthPct !== undefined && healthPct !== null) {
    currentState.batteryHealthPct = healthPct;
  }
  if (chargePct !== undefined && chargePct !== null) {
    currentState.batteryChargePct = chargePct;
  }
}

export function getRecentSnapshots(db: SqliteDatabase, limit = 50): SnapshotRow[] {
  return db
    .prepare('SELECT * FROM telemetry_snapshots ORDER BY id DESC LIMIT ?')
    .all(limit) as unknown as SnapshotRow[];
}

export function recordManualSnapshot(db: SqliteDatabase, note = 'Manual snapshot'): number {
  const s = getLiveStatus();
  const info = db
    .prepare(`
      INSERT INTO telemetry_snapshots (
        trigger_type, trigger_detail, cpu_pct, cpu_clock_mhz, cpu_max_clock_mhz,
        cpu_temp_c, ram_used_mb, ram_total_mb, disk_queue_len, net_rx_kbps,
        net_tx_kbps, top_processes_json, window_60s_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      'manual',
      note,
      s.cpuPct,
      s.cpuClockMhz,
      s.cpuMaxClockMhz,
      s.cpuTempC,
      s.ramUsedMb,
      s.ramTotalMb,
      s.diskQueueLen,
      s.netRxKbps,
      s.netTxKbps,
      JSON.stringify(s.topProcesses || []),
      JSON.stringify(getRingBuffer())
    );
  return Number(info.lastInsertRowid);
}
