import { DEFAULT_SETTINGS } from '../config';
import type { QuickModeAction, SqliteDatabase } from '../types';

type CriticalPackageTuple = [string, 'prefix' | 'exact' | 'contains' | 'regex', string, string, string, number];

const CRITICAL_PACKAGES: CriticalPackageTuple[] = [
  ['Microsoft.VCLibs', 'prefix', 'Visual C++ Runtime (VCLibs)', 'runtime', 'Required by many Windows and Store apps', 1],
  ['Microsoft.NET.Native', 'prefix', '.NET Native Runtime', 'runtime', 'Required by UWP and Windows Store apps', 1],
  ['Microsoft.UI.Xaml', 'prefix', 'WinUI XAML Framework', 'runtime', 'Core UI library for Windows 11 apps and Settings', 1],
  ['Microsoft.WindowsAppRuntime', 'prefix', 'Windows App SDK Runtime', 'runtime', 'Required by modern Windows apps', 1],
  ['Microsoft.Windows.ShellExperienceHost', 'exact', 'Shell Experience Host', 'shell', 'Taskbar, Action Center, and Start flyouts', 1],
  ['Microsoft.Windows.StartMenuExperienceHost', 'exact', 'Start Menu Experience Host', 'shell', 'Start menu UI', 1],
  ['Microsoft.Windows.Search', 'exact', 'Windows Search', 'shell', 'Start and taskbar search', 1],
  ['Microsoft.Windows.SecHealthUI', 'exact', 'Windows Security UI', 'security', 'Windows Defender interface', 1],
  ['Microsoft.Windows.CloudExperienceHost', 'exact', 'Cloud Experience Host', 'shell', 'Windows sign-in and account setup dialogs', 1],
  ['Microsoft.Windows.ContentDeliveryManager', 'exact', 'Content Delivery Manager', 'shell', 'Windows system experience host', 1],
  ['Microsoft.AccountsControl', 'exact', 'Accounts Control', 'shell', 'Microsoft account dialogs', 1],
  ['Microsoft.AAD.BrokerPlugin', 'exact', 'Work/School Account Broker', 'security', 'Authentication broker for Windows apps', 1],
  ['Microsoft.BioEnrollment', 'exact', 'Windows Hello Setup', 'security', 'Fingerprint and face unlock setup', 1],
  ['Microsoft.CredDialogHost', 'exact', 'Credential Dialog Host', 'security', 'UAC and sign-in credential prompts', 1],
  ['Microsoft.LockApp', 'exact', 'Windows Lock Screen', 'shell', 'Lock screen interface', 1],
  ['Microsoft.WindowsStore', 'exact', 'Microsoft Store', 'store', 'Needed to update and reinstall Store apps', 1],
  ['Microsoft.DesktopAppInstaller', 'exact', 'App Installer (winget)', 'store', 'Provides winget CLI and MSIX installer', 1],
  ['Microsoft.StorePurchaseApp', 'exact', 'Store Purchase App', 'store', 'Handles Store licensing and installs', 1],
  ['Microsoft.WindowsTerminal', 'exact', 'Windows Terminal', 'shell', 'Default console host in Windows 11', 0],
  ['windows.immersivecontrolpanel', 'exact', 'Windows Settings', 'shell', 'Core Windows Settings app', 1],
  ['Microsoft.Win32WebViewHost', 'exact', 'Win32 WebView Host', 'runtime', 'Used by system dialogs', 1],
  ['Microsoft.Windows.NarratorQuickStart', 'exact', 'Narrator Quick Start', 'shell', 'Windows accessibility component', 0],
  ['NVIDIACorp.NVIDIAControlPanel', 'exact', 'NVIDIA Control Panel', 'driver', 'GPU driver settings', 1],
  ['AdvancedMicroDevicesInc-2.AMDRadeonSoftware', 'prefix', 'AMD Radeon Software', 'driver', 'GPU driver settings', 1],
  ['AppUp.IntelGraphicsExperience', 'prefix', 'Intel Graphics Command Center', 'driver', 'GPU driver settings', 1],
  ['RealtekSemiconductorCorp', 'prefix', 'Realtek Audio Control', 'driver', 'Audio driver control panel', 1],
  ['Synaptics', 'contains', 'Synaptics Touchpad Driver', 'driver', 'Laptop touchpad support', 1],
  ['ELAN', 'contains', 'ELAN Touchpad/Fingerprint Driver', 'driver', 'Laptop hardware support', 1]
];

interface BuiltinQuickMode {
  slug: string;
  name: string;
  description: string;
  actions: QuickModeAction[];
}

const BUILTIN_QUICK_MODES: BuiltinQuickMode[] = [
  {
    slug: 'gaming',
    name: 'Gaming Mode',
    description: 'High Performance power plan, preview safe temp cleanup, pause noisy services, and tighten watcher to 2s.',
    actions: [
      { type: 'power_plan', target: 'high_performance', label: 'Switch power plan to High Performance' },
      { type: 'clean_caches', categories: ['safe'], label: 'Clean Safe temporary caches' },
      { type: 'set_watcher', interval_ms: 2000, cpu_threshold: 80, label: 'Tighten FPS-drop watcher to 2s' },
      { type: 'service_action', service: 'WSearch', action: 'stop', optional: true, label: 'Pause Windows Search indexing (optional)' }
    ]
  },
  {
    slug: 'work',
    name: 'Work Mode',
    description: 'Balanced power plan, normal 4s watcher, and optional lock/block on configured distraction apps.',
    actions: [
      { type: 'power_plan', target: 'balanced', label: 'Switch power plan to Balanced' },
      { type: 'set_watcher', interval_ms: 4000, cpu_threshold: 85, label: 'Restore watcher interval to 4s' },
      { type: 'apply_saved_locks', label: 'Enable saved distraction app locks/blocks' }
    ]
  }
];

interface DefaultSnippet {
  title: string;
  description: string;
  shell: 'powershell' | 'cmd';
  command_text: string;
  is_destructive: number;
}

const DEFAULT_SNIPPETS: DefaultSnippet[] = [
  {
    title: 'Top 10 RAM Processes',
    description: 'List the 10 processes using the most working-set memory.',
    shell: 'powershell',
    command_text:
      'Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name, Id, @{N="RAM_MB";E={[math]::Round($_.WorkingSet64/1MB,1)}} | Format-Table -AutoSize',
    is_destructive: 0
  },
  {
    title: 'Active Network Connections (PID)',
    description: 'Show established TCP connections with process ID and port.',
    shell: 'powershell',
    command_text:
      'Get-NetTCPConnection -State Established | Select-Object LocalAddress, LocalPort, RemoteAddress, RemotePort, OwningProcess | Format-Table -AutoSize',
    is_destructive: 0
  },
  {
    title: 'Flush DNS Cache',
    description: 'Clears the local Windows DNS resolver cache.',
    shell: 'cmd',
    command_text: 'ipconfig /flushdns',
    is_destructive: 0
  }
];

export function seedDatabase(db: SqliteDatabase): void {
  const insertSetting = db.prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(k, String(v));
  }

  const insertCritical = db.prepare(`
    INSERT OR IGNORE INTO critical_packages (match_pattern, match_type, display_name, category, reason, hard_block)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const row of CRITICAL_PACKAGES) {
    insertCritical.run(...row);
  }

  const insertMode = db.prepare(`
    INSERT OR IGNORE INTO quick_modes (slug, name, description, actions_json, is_builtin)
    VALUES (?, ?, ?, ?, 1)
  `);
  for (const mode of BUILTIN_QUICK_MODES) {
    insertMode.run(mode.slug, mode.name, mode.description, JSON.stringify(mode.actions));
  }

  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM saved_snippets').get() as { cnt: number } | undefined;
  const snippetCount = countRow ? Number(countRow.cnt) : 0;
  if (snippetCount === 0) {
    const insertSnippet = db.prepare(`
      INSERT INTO saved_snippets (title, description, shell, command_text, is_destructive)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const s of DEFAULT_SNIPPETS) {
      insertSnippet.run(s.title, s.description, s.shell, s.command_text, s.is_destructive);
    }
  }
}
