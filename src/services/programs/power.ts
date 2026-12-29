import { runFile, isValidGuid } from '../core/sysExec';
import { logAction } from '../core/history';
import type { ActionExecutionResult, ActionPreview, PowerPlanItem, SqliteDatabase } from '../../types';

export async function listPowerPlans(): Promise<{
  ok: boolean;
  error: string | null;
  items: PowerPlanItem[];
}> {
  const res = await runFile('powercfg.exe', ['/list'], { timeout: 6000 });
  if (!res.ok) {
    return { ok: false, error: res.stderrPreview || 'powercfg /list failed', items: [] };
  }
  const items: PowerPlanItem[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = line.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\(([^)]+)\)\s*(\*)?/i);
    if (!m) continue;
    items.push({
      guid: m[1].toLowerCase(),
      name: m[2].trim(),
      active: Boolean(m[3])
    });
  }
  return { ok: true, error: null, items };
}

export async function resolvePowerPlanGuid(target?: string): Promise<string | null> {
  if (isValidGuid(target)) return String(target).toLowerCase();
  const plans = await listPowerPlans();
  const key = String(target || '').toLowerCase();
  if (key === 'high_performance') {
    const match = plans.items.find((p) => /high performance|ultimate performance/i.test(p.name));
    if (match) return match.guid;
  }
  if (key === 'balanced') {
    const match = plans.items.find((p) => /balanced/i.test(p.name));
    if (match) return match.guid;
  }
  if (key === 'power_saver') {
    const match = plans.items.find((p) => /power saver|eco/i.test(p.name));
    if (match) return match.guid;
  }
  return null;
}

export function previewSetPowerPlan(guid?: string): ActionPreview {
  if (!isValidGuid(guid)) return { error: 'Invalid power plan GUID.' };
  return {
    commands: [`powercfg /setactive ${guid}`],
    backupNote: 'Reversible immediately by switching back to your previous power plan.'
  };
}

export async function setPowerPlan(db: SqliteDatabase, guid: string): Promise<ActionExecutionResult> {
  if (!isValidGuid(guid)) return { ok: false, error: 'Invalid power plan GUID.' };
  const res = await runFile('powercfg.exe', ['/setactive', guid], { timeout: 6000 });
  logAction(db, {
    section: 'power',
    action: 'set_plan',
    target: guid,
    dryRun: false,
    commands: [`powercfg /setactive ${guid}`],
    exitCode: res.exitCode,
    stdout: res.stdoutPreview,
    stderr: res.stderrPreview,
    status: res.ok ? 'ok' : 'error',
    durationMs: res.durationMs
  });
  return {
    ok: res.ok,
    stdout: res.ok ? `Active power plan switched to ${guid}` : '',
    stderr: res.stderrPreview,
    error: res.ok ? null : res.stderrPreview || 'Failed to switch power plan'
  };
}
