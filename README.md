# Windows Admin Panel

A local-only (`127.0.0.1`) Windows 10/11 administration dashboard built with Node.js, Express, TypeScript, EJS, and SQLite. Designed to consolidate crash telemetry, startup and program control, cache cleanup, app locking, and boot automation into a single lightweight interface.

---

## Key Features

- **Telemetry & Problem Tracker**
  - Pulls application crashes (`1000`), hangs (`1002`), unexpected shutdowns (`41`), and GPU driver resets (`4101`) from Windows Event Viewer, `Win32_ReliabilityRecords`, and Windows Error Reporting (`WER`).
  - Runs a lightweight background watcher (3–5s interval) keeping the last 60 seconds in memory and writing snapshots to SQLite only when CPU, RAM, disk queue, or network spikes occur.
  - Tracks Windows boot duration history (`Diagnostics-Performance/Operational` Event ID `100`) and laptop battery design vs. full-charge capacity over time.

- **Total Program Control**
  - **Unified Startup Manager:** Reads and toggles startup entries across Registry `Run` keys (`HKCU`/`HKLM`), Startup folders, Task Scheduler, and non-Microsoft Services.
  - **Desktop & Store Uninstaller:** Uninstalls desktop apps (`winget` / `UninstallString`) and Appx packages while protecting critical Windows components (`VCLibs`, `.NET`, `ShellExperienceHost`, drivers) with `DO NOT REMOVE` locks and automatic Restore Points.
  - **Hard App Blocker & Process Control:** Blocks executables via Image File Execution Options (`IFEO`), manages running processes (`taskkill`, CPU priority), and switches Windows Power Plans (`powercfg`).

- **Cache Search & Storage Delta**
  - Scans and categorizes **Safe**, **Gaming & Dev** (NVIDIA/AMD shaders, Steam, Discord, `npm`, `pip`, `yarn`), and **System** (`SoftwareDistribution\Download`, Delivery Optimization) caches with a local `Chart.js` breakdown.
  - Supports a 24-hour file age guard, skips locked files and active browser/app caches while running, and logs exact Drive `C:` free space before and after each cleanup.

- **App Password Locks**
  - **Method A (UAC Elevation):** Forces `~ RUNASADMIN` per executable path (blocked on multi-process browsers/apps to prevent tab crashes).
  - **Method B (IFEO Gatekeeper):** Prompts for your panel PIN/password against SQLite (`scrypt`) before launching, automatically bypassing `--type=` child subprocesses for multi-process browsers.

- **Boot Auto-Start, Quick Modes & Safety**
  - **Dry-Run & Command Preview:** Preview exact PowerShell, CMD, and `reg` commands before execution, with a global Dry-Run toggle and automatic `.reg` backups before Registry edits.
  - **Boot Task & Quick Modes:** Task Scheduler scripts (`AtLogOn` / `AtStartup`) for silent elevated startup, one-click **Gaming Mode** and **Work Mode** presets, a global Ignore List, CSV/JSON table exports, and a Saved Snippets drawer.

---

## Screenshots

### 1. Telemetry & Problem Tracker
![Telemetry](screenshots/Telemetry.png)

---

### 2. Total Program Control
![Programs](screenshots/Programs.png)

---

### 3. Cache Search, Chart & Storage Before / After
![Caches](screenshots/Caches.png)

---

### 4. App Password Locks
![App Locks](screenshots/AppLocks.png)

---

### 5. Boot Auto-Start & Quick Modes
![Boot & Modes](screenshots/Boot%26Modes.png)

---

### 6. Action History, Backups & Saved Snippets
![History](screenshots/History.png)

---

### 7. Settings & Global Ignore List
![Settings](screenshots/Settings.png)

---

## Requirements

- **Operating System:** Windows 10 or Windows 11
- **Runtime:** Node.js v22.5+ or v26+ (uses built-in `node:sqlite`, or `better-sqlite3` if native build tools are installed)
- **Built-in Tools:** PowerShell 5.1+, `reg.exe`, `powercfg.exe`, `schtasks` (`winget` optional)

---

## Installation & Usage

```powershell
npm install
npm run build
npm start
```

1. Open `http://winpanel.localhost:54789` (or `http://127.0.0.1:54789`) in your browser.
2. Create your local PIN or password on first launch.
3. For full access to Event ID `100` boot logs, `HKLM` Registry edits, and system caches, run your terminal as **Administrator** (or register the scheduled task from **Boot & Modes**).

---

## Security & Design Notes

- **Localhost Only:** The Express server binds strictly to `127.0.0.1` and validates `Origin` / `Referer` headers alongside per-session CSRF tokens.
- **No Sensitive Data Committed:** `data/`, `backups/`, `dist/`, and `node_modules/` are excluded via `.gitignore`.
