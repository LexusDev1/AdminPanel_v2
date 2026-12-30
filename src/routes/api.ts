import express, { type Request, type Response } from 'express';
import { getDb, getSetting, setSetting } from '../db';
import { getIsAdminSync } from '../services/core/adminCheck';
import { logAction } from '../services/core/history';
import { getStorageFootprint, runLightweightMaintenance } from '../services/core/maintenance';
import { invalidateCache } from '../services/core/ttlCache';
import { runPowerShell, runCmd } from '../services/core/sysExec';
import { previewRestoreBackup, restoreRegistryBackup } from '../services/core/backup';
import { toCsv, formatBytes } from '../services/core/exportUtil';
import {
  getLiveStatus,
  getRingBuffer,
  recordManualSnapshot,
  setCachedBatteryHealth
} from '../services/telemetry/watcher';
import { readAndRecordBattery } from '../services/telemetry/battery';
import { previewStartupToggle, toggleStartupItem, type StartupToggleInput } from '../services/programs/startup';
import { previewUninstallCommand, uninstallProgram, type UninstallTarget } from '../services/programs/programs';
import {
  previewKillProcess,
  killProcess,
  previewPriorityChange,
  setProcessPriority
} from '../services/programs/processes';
import { previewSetPowerPlan, setPowerPlan } from '../services/programs/power';
import {
  previewIfeoBlock,
  setIfeoBlock,
  previewAppLock,
  setAppLock,
  type AppLockInput
} from '../services/programs/ifeo';
import { previewCacheCleanup, cleanCaches, scanCaches } from '../services/tools/caches';
import { previewBootTaskAction, runBootTaskAction } from '../services/tools/bootTask';
import { previewQuickMode, runQuickMode } from '../services/tools/quickModes';
import type { ActionExecutionResult, ActionPreview, QuickModeAction, QuickModeRow, SavedSnippetRow } from '../types';

const router = express.Router();

router.get('/status', (_req: Request, res: Response) => {
  const s = getLiveStatus();
  res.json({
    ...s,
    driveCFreeText: s.driveCFreeBytes !== null ? formatBytes(s.driveCFreeBytes) : 'N/A',
    isAdmin: getIsAdminSync(),
    dryRun: getSetting('dry_run', '1') === '1'
  });
});

router.get('/telemetry/buffer', (_req: Request, res: Response) => {
  res.json({ samples: getRingBuffer() });
});

router.post('/telemetry/snapshot', (req: Request, res: Response) => {
  const id = recordManualSnapshot(getDb(), String(req.body.note || 'Manual snapshot').slice(0, 120));
  res.json({ ok: true, id });
});

router.post('/telemetry/battery-refresh', async (_req: Request, res: Response) => {
  const b = await readAndRecordBattery(getDb(), { save: true });
  if (b && b.ok) setCachedBatteryHealth(b.healthPct, b.chargePct);
  res.json(b);
});

router.post('/settings/dry-run', (req: Request, res: Response) => {
  const nextVal = req.body.enabled ? '1' : '0';
  setSetting('dry_run', nextVal);
  logAction(getDb(), {
    section: 'settings',
    action: 'toggle_dry_run',
    target: nextVal === '1' ? 'ON' : 'OFF',
    dryRun: false,
    commands: [`app_settings.dry_run = '${nextVal}'`],
    status: 'ok'
  });
  res.json({ ok: true, dryRun: nextVal === '1' });
});

router.post('/settings/theme', (req: Request, res: Response) => {
  const theme = req.body.theme === 'light' ? 'light' : 'dark';
  setSetting('theme', theme);
  res.json({ ok: true, theme });
});

router.post('/settings/skip-recent', (req: Request, res: Response) => {
  const val = req.body.enabled ? '1' : '0';
  setSetting('skip_recent_24h', val);
  invalidateCache('caches:');
  res.json({ ok: true, skipRecent24h: val === '1' });
});

router.post('/settings/watcher', (req: Request, res: Response) => {
  const interval = Math.max(2000, Math.min(10000, Number(req.body.intervalMs) || 4000));
  const cpuTh = Math.max(50, Math.min(100, Number(req.body.cpuThreshold) || 85));
  const ramTh = Math.max(50, Math.min(100, Number(req.body.ramThreshold) || 88));
  const diskTh = Math.max(1, Math.min(50, Number(req.body.diskQueueThreshold) || 4));
  const netTh = Math.max(500, Math.min(500000, Number(req.body.netKbpsThreshold) || 15000));
  setSetting('watcher_interval_ms', String(interval));
  setSetting('watcher_cpu_threshold', String(cpuTh));
  setSetting('watcher_ram_threshold', String(ramTh));
  setSetting('watcher_disk_queue_threshold', String(diskTh));
  setSetting('watcher_net_kbps_threshold', String(netTh));
  res.json({ ok: true, message: 'Thresholds saved. Interval applies on next restart.' });
});

router.post('/settings/trim', (_req: Request, res: Response) => {
  const result = runLightweightMaintenance(getDb());
  const footprint = getStorageFootprint();
  res.json({ ok: true, result, footprint });
});

router.post('/settings/address', (req: Request, res: Response) => {
  const port = Number(req.body.port);
  const alias = String(req.body.hostAlias || 'winpanel.localhost')
    .trim()
    .toLowerCase();
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    res.status(400).json({ error: 'Port must be between 1024 and 65535.' });
    return;
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost$/.test(alias) && alias !== 'localhost' && alias !== '127.0.0.1') {
    res.status(400).json({ error: 'Host alias must end in .localhost (e.g. winpanel.localhost).' });
    return;
  }
  setSetting('port', String(port));
  setSetting('host_alias', alias);
  res.json({
    ok: true,
    message: `Saved http://${alias}:${port}. Restart the server to apply.`
  });
});

router.post('/ignore', (req: Request, res: Response) => {
  const allowed = new Set(['event', 'wer', 'reliability', 'startup', 'program', 'appx', 'cache', 'process']);
  const scope = String(req.body.scope || '');
  const itemKey = String(req.body.itemKey || '').trim();
  if (!allowed.has(scope) || !itemKey) {
    res.status(400).json({ error: 'Invalid scope or item key' });
    return;
  }
  getDb()
    .prepare('INSERT OR IGNORE INTO ignore_list (scope, item_key, label, reason) VALUES (?, ?, ?, ?)')
    .run(scope, itemKey, String(req.body.label || itemKey).slice(0, 200), String(req.body.reason || '').slice(0, 200));
  res.json({ ok: true });
});

router.post('/ignore/remove', (req: Request, res: Response) => {
  const id = Number(req.body.id);
  if (id) {
    getDb().prepare('DELETE FROM ignore_list WHERE id = ?').run(id);
  } else {
    getDb()
      .prepare('DELETE FROM ignore_list WHERE scope = ? AND item_key = ?')
      .run(String(req.body.scope || ''), String(req.body.itemKey || ''));
  }
  res.json({ ok: true });
});

router.post('/snippets', (req: Request, res: Response) => {
  const title = String(req.body.title || '').trim();
  const shell = req.body.shell === 'cmd' ? 'cmd' : 'powershell';
  const commandText = String(req.body.commandText || '').trim();
  const description = String(req.body.description || '').trim();
  const isDestructive = req.body.isDestructive ? 1 : 0;
  if (!title || !commandText) {
    res.status(400).json({ error: 'Title and command are required' });
    return;
  }
  const info = getDb()
    .prepare('INSERT INTO saved_snippets (title, description, shell, command_text, is_destructive) VALUES (?, ?, ?, ?, ?)')
    .run(title.slice(0, 120), description.slice(0, 300), shell, commandText, isDestructive);
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});

router.post('/snippets/delete', (req: Request, res: Response) => {
  getDb().prepare('DELETE FROM saved_snippets WHERE id = ?').run(Number(req.body.id));
  res.json({ ok: true });
});

router.post('/action/preview', async (req: Request, res: Response) => {
  const db = getDb();
  const { section, action, payload } = (req.body || {}) as {
    section?: string;
    action?: string;
    payload?: Record<string, unknown>;
  };
  const p = payload || {};
  let preview: ActionPreview | null = null;

  if (section === 'startup' && action === 'toggle') {
    preview = previewStartupToggle(p as unknown as StartupToggleInput, db);
  } else if (section === 'uninstall' && action === 'uninstall') {
    preview = previewUninstallCommand(p as unknown as UninstallTarget);
  } else if (section === 'process' && action === 'kill') {
    preview = previewKillProcess(p.pid as number | string, p.name as string | undefined);
  } else if (section === 'process' && action === 'priority') {
    preview = previewPriorityChange(p.pid as number | string, String(p.priority || ''));
  } else if (section === 'power' && action === 'set_plan') {
    preview = previewSetPowerPlan(p.guid as string | undefined);
  } else if (section === 'blocker' && action === 'ifeo_toggle') {
    preview = previewIfeoBlock(String(p.exeName || ''), p.enable !== false);
  } else if (section === 'lock' && action === 'app_lock') {
    preview = previewAppLock(p as unknown as AppLockInput);
  } else if (section === 'cache' && action === 'clean') {
    preview = previewCacheCleanup(Array.isArray(p.ids) ? (p.ids as string[]) : [], p.skipRecent24h !== false);
  } else if (section === 'boot_task') {
    preview = previewBootTaskAction(action || 'install', String(p.trigger || 'AtLogOn'));
  } else if (section === 'backup' && action === 'restore') {
    preview = previewRestoreBackup(db, p.id as number | string);
  } else if (section === 'quick_mode') {
    const mode = db.prepare('SELECT * FROM quick_modes WHERE id = ?').get(Number(p.id)) as
      | QuickModeRow
      | undefined;
    if (mode) {
      let actions: QuickModeAction[] = [];
      try {
        actions = JSON.parse(mode.actions_json || '[]') as QuickModeAction[];
      } catch {
        actions = [];
      }
      preview = await previewQuickMode({ ...mode, actions });
    }
  } else if (section === 'snippet' && action === 'run') {
    const snip = db.prepare('SELECT * FROM saved_snippets WHERE id = ?').get(Number(p.id)) as
      | SavedSnippetRow
      | undefined;
    if (snip) {
      preview = {
        commands: [`${snip.shell}: ${snip.command_text}`],
        backupNote: snip.is_destructive ? 'Marked destructive — inspect carefully before confirming.' : 'Saved snippet.'
      };
    }
  }

  if (!preview || preview.error) {
    res.status(400).json({ error: preview?.error || 'Unsupported preview action' });
    return;
  }

  res.json({
    ok: true,
    dryRun: getSetting('dry_run', '1') === '1',
    ...preview
  });
});

router.post('/action/execute', async (req: Request, res: Response) => {
  const db = getDb();
  const { section, action, target, payload, commands } = (req.body || {}) as {
    section?: string;
    action?: string;
    target?: string;
    payload?: Record<string, unknown>;
    commands?: string[] | string;
  };
  const p = payload || {};
  const isDryRun = getSetting('dry_run', '1') === '1';

  if (isDryRun) {
    const id = logAction(db, {
      section: section || 'general',
      action: action || 'action',
      target: target || '',
      dryRun: true,
      commands: Array.isArray(commands) ? commands : [String(commands || '')],
      status: 'dry_run',
      stdout: 'Dry-run mode is ON. No changes made to Windows.'
    });
    res.json({
      ok: true,
      dryRun: true,
      id,
      stdout: 'Dry-run logged. Turn Dry-Run OFF in the top bar to execute real changes.'
    });
    return;
  }

  try {
    let result: ActionExecutionResult = { ok: false, error: 'Unsupported action' };

    if (section === 'startup' && action === 'toggle') {
      result = await toggleStartupItem(db, p as unknown as StartupToggleInput);
      invalidateCache('startup:');
    } else if (section === 'uninstall' && action === 'uninstall') {
      result = await uninstallProgram(db, p as unknown as UninstallTarget);
      invalidateCache('programs:');
      invalidateCache('appx:');
    } else if (section === 'process' && action === 'kill') {
      result = await killProcess(db, p.pid as number | string, p.name as string | undefined);
      invalidateCache('processes:');
    } else if (section === 'process' && action === 'priority') {
      result = await setProcessPriority(
        db,
        p.pid as number | string,
        String(p.priority || ''),
        String(p.name || '')
      );
      invalidateCache('processes:');
    } else if (section === 'power' && action === 'set_plan') {
      result = await setPowerPlan(db, String(p.guid || ''));
      invalidateCache('power:');
    } else if (section === 'blocker' && action === 'ifeo_toggle') {
      result = await setIfeoBlock(db, String(p.exeName || ''), p.enable !== false, String(p.notes || ''));
    } else if (section === 'lock' && action === 'app_lock') {
      result = await setAppLock(db, p as unknown as AppLockInput);
    } else if (section === 'cache' && action === 'clean') {
      result = await cleanCaches(db, {
        selectedIds: Array.isArray(p.ids) ? (p.ids as string[]) : [],
        skipRecent24h: p.skipRecent24h !== false
      });
    } else if (section === 'boot_task') {
      result = await runBootTaskAction(db, action || 'install', String(p.trigger || 'AtLogOn'));
      invalidateCache('boot_task:');
    } else if (section === 'backup' && action === 'restore') {
      result = await restoreRegistryBackup(db, p.id as number | string);
      logAction(db, {
        section: 'backup',
        action: 'restore',
        target: `backup:${String(p.id)}`,
        commands: Array.isArray(commands) ? commands : ['reg import'],
        exitCode: result.ok ? 0 : 1,
        stdout: result.stdout || '',
        stderr: result.error || '',
        status: result.ok ? 'ok' : 'error'
      });
    } else if (section === 'quick_mode') {
      result = await runQuickMode(db, p.id as number | string);
      invalidateCache('power:');
      invalidateCache('caches:');
    } else if (section === 'snippet' && action === 'run') {
      const snip = db.prepare('SELECT * FROM saved_snippets WHERE id = ?').get(Number(p.id)) as
        | SavedSnippetRow
        | undefined;
      if (!snip) {
        result = { ok: false, error: 'Snippet not found' };
      } else {
        const execRes =
          snip.shell === 'cmd'
            ? await runCmd([snip.command_text], { timeout: 30000 })
            : await runPowerShell(snip.command_text, { timeout: 30000 });
        db.prepare("UPDATE saved_snippets SET last_run_at = datetime('now') WHERE id = ?").run(snip.id);
        logAction(db, {
          section: 'snippet',
          action: 'run',
          target: snip.title,
          commands: [`${snip.shell}: ${snip.command_text}`],
          exitCode: execRes.exitCode,
          stdout: execRes.stdoutPreview,
          stderr: execRes.stderrPreview,
          status: execRes.ok ? 'ok' : 'error',
          durationMs: execRes.durationMs
        });
        result = {
          ok: execRes.ok,
          stdout: execRes.stdoutPreview,
          error: execRes.ok ? null : execRes.stderrPreview
        };
      }
    }

    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json({ ...result, dryRun: false });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Execution failed' });
  }
});

router.post('/action/dry-run-log', (req: Request, res: Response) => {
  const { section, action, target, commands } = (req.body || {}) as {
    section?: string;
    action?: string;
    target?: string;
    commands?: string[] | string;
  };
  const id = logAction(getDb(), {
    section: section || 'general',
    action: action || 'preview',
    target: target || '',
    dryRun: true,
    commands: Array.isArray(commands) ? commands : [String(commands || '')],
    status: 'dry_run',
    stdout: 'Dry-run logged. No changes made to Windows.'
  });
  res.json({ ok: true, id });
});

router.get('/caches/scan', async (req: Request, res: Response) => {
  const skipRecent24h =
    req.query.skip24h !== undefined
      ? req.query.skip24h === '1'
      : getSetting('skip_recent_24h', '1') === '1';
  const result = await scanCaches({ skipRecent24h });
  res.json(result);
});

router.post('/export', (req: Request, res: Response) => {
  const format = req.body.format === 'csv' ? 'csv' : 'json';
  const filename = String(req.body.filename || 'export').replace(/[^a-zA-Z0-9._-]/g, '_');
  const rows = Array.isArray(req.body.rows) ? (req.body.rows as Record<string, unknown>[]) : [];
  const columns = Array.isArray(req.body.columns) ? (req.body.columns as string[]) : undefined;

  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
    res.send(toCsv(rows, columns));
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.json"`);
  res.send(JSON.stringify(rows, null, 2));
});

export default router;
