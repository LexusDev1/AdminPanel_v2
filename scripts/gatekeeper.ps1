param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$TargetArgs
)

$ErrorActionPreference = "Stop"
if (-not $TargetArgs -or $TargetArgs.Count -eq 0) {
  exit 1
}

$targetExe = $TargetArgs[0]
$forwardArgs = if ($TargetArgs.Count -gt 1) { $TargetArgs[1..($TargetArgs.Count - 1)] } else { @() }
$exeName = [System.IO.Path]::GetFileName($targetExe).ToLower()
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$verifier = Join-Path (Split-Path -Parent $scriptDir) "dist\scripts\verify-lock-secret.js"

# Detect Chromium/Electron child subprocess launches (tabs, GPU, utility, crashpad workers)
# so locking a browser while it is open never prompts for a password on every tab.
$isChildSubprocess = $false
foreach ($arg in $forwardArgs) {
  if ($arg -match '^--type=') {
    $isChildSubprocess = $true
    break
  }
}

# Win32 launcher using DEBUG_ONLY_THIS_PROCESS + immediate detach so Windows skips
# the IFEO Debugger hook for this single launch WITHOUT editing/racing the Registry.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class IfeoLauncher {
  private const uint DEBUG_ONLY_THIS_PROCESS = 0x00000002;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct STARTUPINFO {
    public int cb;
    public string lpReserved;
    public string lpDesktop;
    public string lpTitle;
    public int dwX;
    public int dwY;
    public int dwXSize;
    public int dwYSize;
    public int dwXCountChars;
    public int dwYCountChars;
    public int dwFillAttribute;
    public int dwFlags;
    public short wShowWindow;
    public short cbReserved2;
    public IntPtr lpReserved2;
    public IntPtr hStdInput;
    public IntPtr hStdOutput;
    public IntPtr hStdError;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROCESS_INFORMATION {
    public IntPtr hProcess;
    public IntPtr hThread;
    public uint dwProcessId;
    public uint dwThreadId;
  }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern bool CreateProcessW(
    string lpApplicationName,
    string lpCommandLine,
    IntPtr lpProcessAttributes,
    IntPtr lpThreadAttributes,
    bool bInheritHandles,
    uint dwCreationFlags,
    IntPtr lpEnvironment,
    string lpCurrentDirectory,
    ref STARTUPINFO lpStartupInfo,
    out PROCESS_INFORMATION lpProcessInformation
  );

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DebugSetProcessKillOnExit(bool killOnExit);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool DebugActiveProcessStop(uint dwProcessId);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr hObject);

  public static int LaunchBypassIfeo(string exePath, string commandLine, bool inheritHandles) {
    STARTUPINFO si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
    PROCESS_INFORMATION pi;

    bool ok = CreateProcessW(
      exePath,
      commandLine,
      IntPtr.Zero,
      IntPtr.Zero,
      inheritHandles,
      DEBUG_ONLY_THIS_PROCESS,
      IntPtr.Zero,
      null,
      ref si,
      out pi
    );

    if (!ok) {
      return Marshal.GetLastWin32Error();
    }

    // Never kill the launched app when gatekeeper exits
    DebugSetProcessKillOnExit(false);
    DebugActiveProcessStop(pi.dwProcessId);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return 0;
  }
}
"@

function Format-WinArg([string]$arg) {
  if ($null -eq $arg) { return '""' }
  if ($arg -eq '') { return '""' }
  if ($arg -notmatch '[\s"]') { return $arg }
  $escaped = $arg -replace '(\\*)"', '$1$1\"'
  $escaped = $escaped -replace '(\\+)$', '$1$1'
  return "`"$escaped`""
}

function Build-CommandLine([string]$exe, [string[]]$argsList) {
  $parts = @((Format-WinArg $exe))
  foreach ($a in $argsList) {
    $parts += (Format-WinArg $a)
  }
  return ($parts -join ' ')
}

$cmdLine = Build-CommandLine $targetExe $forwardArgs

if ($isChildSubprocess) {
  # Preserve handle inheritance for Chromium Mojo IPC channels in child subprocesses
  $errCode = [IfeoLauncher]::LaunchBypassIfeo($targetExe, $cmdLine, $true)
  exit $errCode
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$form = New-Object System.Windows.Forms.Form
$form.Text = "App Locked - $exeName"
$form.Size = New-Object System.Drawing.Size(360, 155)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true

$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = "Enter your Admin Panel PIN or password to launch ${exeName}:"
$lbl.Location = New-Object System.Drawing.Point(12, 12)
$lbl.Size = New-Object System.Drawing.Size(320, 28)
$form.Controls.Add($lbl)

$tb = New-Object System.Windows.Forms.TextBox
$tb.PasswordChar = '*'
$tb.Location = New-Object System.Drawing.Point(12, 46)
$tb.Size = New-Object System.Drawing.Size(320, 22)
$form.Controls.Add($tb)

$okBtn = New-Object System.Windows.Forms.Button
$okBtn.Text = "Unlock"
$okBtn.DialogResult = [System.Windows.Forms.DialogResult]::OK
$okBtn.Location = New-Object System.Drawing.Point(174, 80)
$form.Controls.Add($okBtn)

$cancelBtn = New-Object System.Windows.Forms.Button
$cancelBtn.Text = "Cancel"
$cancelBtn.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$cancelBtn.Location = New-Object System.Drawing.Point(257, 80)
$form.Controls.Add($cancelBtn)

$form.AcceptButton = $okBtn
$form.CancelButton = $cancelBtn

if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
  exit 1
}

$secret = $tb.Text
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = "node.exe"
$psi.Arguments = "`"$verifier`""
$psi.RedirectStandardInput = $true
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$proc = [System.Diagnostics.Process]::Start($psi)
$proc.StandardInput.WriteLine($secret)
$proc.StandardInput.Close()
$proc.WaitForExit()

if ($proc.ExitCode -ne 0) {
  [System.Windows.Forms.MessageBox]::Show("Wrong PIN or password.", "Access Denied", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
  exit 1
}

$launchErr = [IfeoLauncher]::LaunchBypassIfeo($targetExe, $cmdLine, $false)
if ($launchErr -ne 0) {
  [System.Windows.Forms.MessageBox]::Show("Failed to launch $exeName (Win32 error $launchErr).", "Launch Error", [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
  exit $launchErr
}
exit 0
