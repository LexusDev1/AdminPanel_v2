# Windows Admin Panel

A local-only (`127.0.0.1`) web panel I built to manage Windows 10/11 laptops and PCs from one place without relying on third-party bloatware cleaners or scattered Windows tools.

It runs locally behind a PIN/password, defaults to a Dry-Run preview mode so you can inspect every PowerShell/CMD/`reg` command before it runs, and automatically backs up Registry keys (`.reg`) and Restore Points before making changes.

## What It Does
- **Telemetry & Crash Tracking:** Pulls app crashes, freezes, unexpected shutdowns, and GPU driver resets (`1000`, `1002`, `41`, `4101`), WER folders, and Reliability Records. Keeps a lightweight 3–5s watcher in RAM and only writes to SQLite when a CPU, RAM, disk queue, or network spike happens. Also tracks Windows boot times (Event ID `100`) and battery capacity/health over time.
- **Startup, Apps & Processes:** View and toggle startup items across all 4 Windows locations (Registry `Run`, Startup folders, Task Scheduler, non-Microsoft Services), uninstall desktop or Store/Appx apps with a `Do Not Remove` guard on core Windows packages, block executables with IFEO, switch Power Plans, and manage running processes.
- **Cache Cleanup & Storage Delta:** Scans Safe, Gaming & Dev (NVIDIA/AMD shaders, Steam, Discord, `npm`/`pip`/`yarn`), and System caches. Skips files modified in the last 24h and skips locked/running browser caches cleanly, then records exact Drive `C:` free space before and after.
- **App Locks:** Lock apps with either native UAC elevation (`~ RUNASADMIN`, blocked on multi-process browsers) or an IFEO Gatekeeper PIN prompt that skips browser tab subprocesses.
- **Boot Auto-Start & Quick Modes:** Optional Task Scheduler setup to launch silently with Administrator privileges on logon, plus one-click presets (Gaming Mode, Work Mode), an Ignore List, and a Saved Snippets drawer.

## Requirements
- Windows 10 or Windows 11
- Node.js 22.5+ or 26+ (uses built-in `node:sqlite`, or `better-sqlite3` if compiled)
- PowerShell 5.1+ (built into Windows)

## Running Locally
```powershell
npm install
npm run build
npm start
```
Open `http://127.0.0.1:3742` and set your local PIN or password on first launch.

For Event ID `100` boot logs, `HKLM` Registry edits, and system caches, run your terminal as **Administrator** (or register the scheduled task from **Boot & Modes**).
"# AdminPanel_v2" 
