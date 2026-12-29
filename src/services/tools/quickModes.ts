import { resolvePowerPlanGuid, setPowerPlan } from '../programs/power';
import { cleanCaches, buildCacheTargets } from './caches';
import { setIfeoBlock, setAppLock } from '../programs/ifeo';
import { runPowerShell, psSingleQuote, isValidServiceName } from '../core/sysExec';
import { logAction } from '../core/history';
import { setSetting, getSetting } from '../../db';
import type {
  ActionExecutionResult,
  ActionPreview,
  BlockedAppRow,
  QuickModeAction,
  QuickModeRow,
  QuickModeWithActions,
  SqliteDatabase
} from '../../types';

export function listQuickModes(db: SqliteDatabase): QuickModeWithActions[] {
  const rows = db
    .prepare('SELECT * FROM quick_modes ORDER BY is_builtin DESC, name ASC')
    .all() as unknown as QuickModeRow[];
  return rows.map((m) => {
    let actions: QuickModeAction[] = [];
    try {
      actions = JSON.parse(m.actions_json || '[]') as QuickModeAction[];
    } catch {
      actions = [];
    }
    return { ...m, actions };
  });
}

export async function previewQuickMode(mode: QuickModeWithActions): Promise<ActionPreview> {
  const commands: string[] = [];
  for (const act of mode.actions || []) {
    if (act.type === 'power_plan') {
      const guid = await resolvePowerPlanGuid(act.target);
      commands.push(
        `# ${act.label}\n${guid ? `powercfg /setactive ${guid}` : `No matching Windows power plan found for '${act.target}' (will skip)`}`
      );
    } else if (act.type === 'clean_caches') {
      const targets = buildCacheTargets().filter((t) =>
        (act.categories || []).includes(t.category.toLowerCase())
      );
      commands.push(`# ${act.label}\nTargets: ${targets.map((t) => t.label).join(', ')}`);
    } else if (act.type === 'set_watcher') {
      commands.push(
        `# ${act.label}\nSet watcher_interval_ms=${act.interval_ms}, watcher_cpu_threshold=${act.cpu_threshold}`
      );
    } else if (act.type === 'service_action') {
      commands.push(
        `# ${act.label}\n${act.action === 'stop' ? 'Stop-Service' : 'Start-Service'} -Name ${psSingleQuote(act.service)} -Force`
      );
    } else if (act.type === 'apply_saved_locks') {
      commands.push(`# ${act.label}\nEnable saved rules in blocked_apps (auto reg export before each edit)`);
    } else {
      commands.push(`# ${act.label || act.type}`);
    }
  }
  return {
    commands,
    backupNote: 'Multi-step preset. Every step executes sequentially and logs to action_history.'
  };
}

export async function runQuickMode(db: SqliteDatabase, modeId: number | string): Promise<ActionExecutionResult> {
  const started = Date.now();
  const mode = db.prepare('SELECT * FROM quick_modes WHERE id = ?').get(Number(modeId)) as
    | QuickModeRow
    | undefined;
  if (!mode) return { ok: false, error: 'Quick Mode not found.' };

  let actions: QuickModeAction[] = [];
  try {
    actions = JSON.parse(mode.actions_json || '[]') as QuickModeAction[];
  } catch {
    actions = [];
  }

  const logs: string[] = [];
  let hadError = false;

  for (const act of actions) {
    if (act.type === 'power_plan') {
      const guid = await resolvePowerPlanGuid(act.target);
      if (!guid) {
        logs.push(`Power plan '${act.target}': not found on this PC (skipped).`);
        continue;
      }
      const r = await setPowerPlan(db, guid);
      logs.push(`Power plan: ${r.ok ? `switched to ${guid}` : `ERROR ${r.error}`}`);
      if (!r.ok) hadError = true;
    } else if (act.type === 'clean_caches') {
      const cats = (act.categories || []).map((c) => String(c).toLowerCase());
      const ids = buildCacheTargets()
        .filter((t) => cats.includes(t.category.toLowerCase()))
        .map((t) => t.id);
      const skip24 = getSetting('skip_recent_24h', '1') === '1';
      const r = await cleanCaches(db, { selectedIds: ids, skipRecent24h: skip24 });
      logs.push(`Caches: ${r.ok ? `deleted ${r.filesDeleted} files, freed ${r.bytesFreed} B` : `ERROR ${r.error}`}`);
      if (!r.ok) hadError = true;
    } else if (act.type === 'set_watcher') {
      setSetting('watcher_interval_ms', String(act.interval_ms || 4000));
      setSetting('watcher_cpu_threshold', String(act.cpu_threshold || 85));
      logs.push(`Watcher updated: interval=${act.interval_ms}ms, CPU threshold=${act.cpu_threshold}%`);
    } else if (act.type === 'service_action') {
      if (!act.service || !isValidServiceName(act.service)) {
        logs.push(`Service invalid name: ${act.service}`);
        hadError = true;
        continue;
      }
      const cmd =
        act.action === 'stop'
          ? `Stop-Service -Name ${psSingleQuote(act.service)} -Force -ErrorAction SilentlyContinue`
          : `Start-Service -Name ${psSingleQuote(act.service)} -ErrorAction SilentlyContinue`;
      const r = await runPowerShell(cmd, { timeout: 10000 });
      logs.push(`Service ${act.service} (${act.action}): ${r.ok ? 'ok' : r.stderrPreview}`);
      if (!r.ok && !act.optional) hadError = true;
    } else if (act.type === 'apply_saved_locks') {
      const apps = db.prepare('SELECT * FROM blocked_apps').all() as unknown as BlockedAppRow[];
      if (!apps.length) {
        logs.push('Saved app locks/blocks: none configured yet.');
        continue;
      }
      for (const app of apps) {
        const r =
          app.mode === 'block'
            ? await setIfeoBlock(db, app.exe_name, true, app.notes || '')
            : await setAppLock(db, {
                exeName: app.exe_name,
                exeFullPath: app.exe_full_path,
                method: app.lock_method || 'uac',
                enable: true
              });
        logs.push(`${app.exe_name}: ${r.ok ? 'enabled' : `ERROR ${r.error}`}`);
        if (!r.ok) hadError = true;
      }
    }
  }

  logAction(db, {
    section: 'quick_mode',
    action: 'run',
    target: mode.name,
    commands: actions.map((a) => a.label || a.type),
    exitCode: hadError ? 1 : 0,
    stdout: logs.join('\n'),
    status: hadError ? 'partial' : 'ok',
    durationMs: Date.now() - started
  });

  return {
    ok: !hadError,
    stdout: logs.join('\n'),
    error: hadError ? 'One or more steps had warnings/errors. Check History.' : null
  };
}
