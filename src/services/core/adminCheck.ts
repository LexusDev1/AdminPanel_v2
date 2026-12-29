import { runPowerShell } from './sysExec';

let cachedIsAdmin: boolean | null = null;

export async function checkIsAdmin(): Promise<boolean> {
  if (cachedIsAdmin !== null) return cachedIsAdmin;
  // Reliable Windows check that works even when Server (LanmanServer) service is stopped
  const script = `([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)`;
  const res = await runPowerShell(script, { timeout: 5000 });
  cachedIsAdmin = res.ok && /^true$/i.test(String(res.stdout || '').trim());
  return cachedIsAdmin;
}

export function getIsAdminSync(): boolean {
  return Boolean(cachedIsAdmin);
}
