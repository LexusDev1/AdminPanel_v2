param(
  [string]$TaskName = "WindowsAdminPanel",
  [ValidateSet("AtLogOn", "AtStartup")]
  [string]$Trigger = "AtLogOn"
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbsPath = Join-Path $scriptDir "start-hidden.vbs"

if (-not (Test-Path $vbsPath)) {
  throw "Missing launcher script: $vbsPath"
}

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "//B `"$vbsPath`""
if ($Trigger -eq "AtStartup") {
  $trig = New-ScheduledTaskTrigger -AtStartup
} else {
  $trig = New-ScheduledTaskTrigger -AtLogOn
}
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Seconds 0)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trig -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "Registered scheduled task '$TaskName' ($Trigger, Highest privileges)."
