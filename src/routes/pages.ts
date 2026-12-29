import express, { type Request, type Response } from 'express';
import { getDb, getSetting } from '../db';
import { getHistory } from '../services/core/history';
import { listBackups } from '../services/core/backup';
import { getEventViewerIssues, getReliabilityRecords, getWerReports } from '../services/telemetry/events';
import { fetchBootTimes, saveBootTimes, getStoredBootTimes } from '../services/telemetry/bootTimes';
import { getBatteryHistory } from '../services/telemetry/battery';
import { getLiveStatus, getRingBuffer, getRecentSnapshots } from '../services/telemetry/watcher';
import { scanAllStartupItems } from '../services/programs/startup';
import { listInstalledPrograms, listAppxPackages, type AppxItem, type ProgramItem } from '../services/programs/programs';
import { listProcesses, type ProcessListItem } from '../services/programs/processes';
import { listPowerPlans } from '../services/programs/power';
import { listSavedAppControls, enrichLocksWithLiveState } from '../services/programs/ifeo';
import { scanCaches, getCleanupSummary } from '../services/tools/caches';
import { getBootTaskStatus } from '../services/tools/bootTask';
import { listQuickModes } from '../services/tools/quickModes';
import type {
  BlockedAppRow,
  CriticalPackageRow,
  IgnoreListRow,
  PowerPlanItem,
  SavedSnippetRow,
  SqliteDatabase,
  StartupItem
} from '../types';

const router = express.Router();

function getIgnoreSet(db: SqliteDatabase, scope: string): Set<string> {
  const rows = db.prepare('SELECT item_key FROM ignore_list WHERE scope = ?').all(scope) as Array<{
    item_key: string;
  }>;
  return new Set(rows.map((r) => r.item_key));
}

router.get('/', (_req: Request, res: Response) => {
  res.redirect('/telemetry');
});

router.get('/telemetry', async (req: Request, res: Response) => {
  const db = getDb();
  const showIgnored = req.query.ignored === '1';
  const [eventsRes, relRes, bootRes] = await Promise.all([
    getEventViewerIssues({ days: 14, maxEvents: 60 }),
    getReliabilityRecords({ days: 14, maxItems: 50 }),
    fetchBootTimes({ limit: 20 })
  ]);
  if (bootRes.ok && bootRes.items.length) {
    saveBootTimes(db, bootRes.items);
  }
  const werRes = getWerReports({ limit: 40 });
  const ignoredEvents = getIgnoreSet(db, 'event');
  const ignoredRel = getIgnoreSet(db, 'reliability');
  const ignoredWer = getIgnoreSet(db, 'wer');

  res.render('telemetry', {
    title: 'Telemetry',
    showIgnored,
    live: getLiveStatus(),
    ringBuffer: getRingBuffer(),
    snapshots: getRecentSnapshots(db, 30),
    events: eventsRes,
    reliability: relRes,
    wer: werRes,
    bootHistory: getStoredBootTimes(db, 20),
    bootError: bootRes.ok ? null : bootRes.error,
    batteryHistory: getBatteryHistory(db, 30),
    ignoredEvents,
    ignoredRel,
    ignoredWer
  });
});

router.get('/programs', async (req: Request, res: Response) => {
  const db = getDb();
  const qTab = typeof req.query.tab === 'string' ? req.query.tab : 'startup';
  const tab = ['startup', 'uninstall', 'appx', 'blocker', 'processes'].includes(qTab) ? qTab : 'startup';
  const showIgnored = req.query.ignored === '1';

  const data: {
    title: string;
    tab: string;
    showIgnored: boolean;
    startupItems: StartupItem[];
    programs: { ok: boolean; error: string | null; items: ProgramItem[] };
    appx: { ok: boolean; error: string | null; items: AppxItem[] };
    blockedApps: BlockedAppRow[];
    processes: { ok: boolean; error: string | null; items: ProcessListItem[] };
    powerPlans: { ok: boolean; error: string | null; items: PowerPlanItem[] };
    criticalPackages: CriticalPackageRow[];
    ignoredStartup: Set<string>;
    ignoredProgram: Set<string>;
    ignoredAppx: Set<string>;
    ignoredProcess: Set<string>;
  } = {
    title: 'Programs & Control',
    tab,
    showIgnored,
    startupItems: [],
    programs: { ok: true, error: null, items: [] },
    appx: { ok: true, error: null, items: [] },
    blockedApps: listSavedAppControls(db),
    processes: { ok: true, error: null, items: [] },
    powerPlans: { ok: true, error: null, items: [] },
    criticalPackages: db
      .prepare('SELECT * FROM critical_packages ORDER BY category, display_name')
      .all() as unknown as CriticalPackageRow[],
    ignoredStartup: getIgnoreSet(db, 'startup'),
    ignoredProgram: getIgnoreSet(db, 'program'),
    ignoredAppx: getIgnoreSet(db, 'appx'),
    ignoredProcess: getIgnoreSet(db, 'process')
  };

  if (tab === 'startup') {
    data.startupItems = await scanAllStartupItems(db);
  } else if (tab === 'uninstall') {
    data.programs = await listInstalledPrograms(db);
  } else if (tab === 'appx') {
    data.appx = await listAppxPackages(db);
  } else if (tab === 'processes') {
    const [procs, plans] = await Promise.all([listProcesses({ limit: 100 }), listPowerPlans()]);
    data.processes = procs;
    data.powerPlans = plans;
  }

  res.render('programs', data);
});

router.get('/caches', async (req: Request, res: Response) => {
  const db = getDb();
  const showIgnored = req.query.ignored === '1';
  const skipRecent24h = getSetting('skip_recent_24h', '1') === '1';
  const scan = await scanCaches({ skipRecent24h });
  const summary = getCleanupSummary(db);
  const ignoredCaches = getIgnoreSet(db, 'cache');

  res.render('caches', {
    title: 'Caches & Storage',
    showIgnored,
    skipRecent24h,
    scan,
    summary,
    ignoredCaches
  });
});

router.get('/app-locks', async (_req: Request, res: Response) => {
  const db = getDb();
  const saved = db
    .prepare("SELECT * FROM blocked_apps WHERE mode = 'lock' ORDER BY exe_name ASC")
    .all() as unknown as BlockedAppRow[];
  const locks = await enrichLocksWithLiveState(saved);
  res.render('appLocks', {
    title: 'App Password Locks',
    locks
  });
});

router.get('/boot-modes', async (_req: Request, res: Response) => {
  const db = getDb();
  const [bootTask, powerPlans] = await Promise.all([getBootTaskStatus(), listPowerPlans()]);
  const modes = listQuickModes(db);
  res.render('bootModes', {
    title: 'Boot & Quick Modes',
    bootTask,
    powerPlans,
    modes,
    bootTriggerDefault: getSetting('boot_task_trigger', 'AtLogOn') || 'AtLogOn'
  });
});

router.get('/history', (req: Request, res: Response) => {
  const db = getDb();
  const section = req.query.section ? String(req.query.section) : null;
  const history = getHistory(db, { section, limit: 200 });
  const backups = listBackups(db, 100);
  const snippets = db
    .prepare('SELECT * FROM saved_snippets ORDER BY id DESC')
    .all() as unknown as SavedSnippetRow[];
  res.render('history', {
    title: 'History & Snippets',
    section,
    history,
    backups,
    snippets
  });
});

router.get('/settings', (_req: Request, res: Response) => {
  const db = getDb();
  const settingsRows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const settings = Object.fromEntries(settingsRows.map((r) => [r.key, r.value]));
  const ignoreList = db
    .prepare('SELECT * FROM ignore_list ORDER BY scope, id DESC')
    .all() as unknown as IgnoreListRow[];
  res.render('settings', {
    title: 'Settings',
    settings,
    ignoreList
  });
});

export default router;
