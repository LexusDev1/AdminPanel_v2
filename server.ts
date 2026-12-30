import fs from "fs";
import path from "path";
import express, {
    type NextFunction,
    type Request,
    type Response,
} from "express";

import config from "./src/config";
import { getDb, getDriverName, getSetting } from "./src/db";
import { requireAuth, isAuthConfigured } from "./src/middleware/auth";
import { csrfGuard } from "./src/middleware/csrf";
import { attachDryRun } from "./src/middleware/dryRun";
import { checkIsAdmin, getIsAdminSync } from "./src/services/core/adminCheck";
import { formatBytes, formatDurationMs } from "./src/services/core/exportUtil";
import { runLightweightMaintenance } from "./src/services/core/maintenance";
import {
    startWatcher,
    stopWatcher,
    getLiveStatus,
    setCachedBatteryHealth,
} from "./src/services/telemetry/watcher";
import { readAndRecordBattery } from "./src/services/telemetry/battery";

import authRoutes from "./src/routes/auth";
import apiRoutes from "./src/routes/api";
import pageRoutes from "./src/routes/pages";

fs.mkdirSync(config.DATA_DIR, { recursive: true });
fs.mkdirSync(config.REG_BACKUPS_DIR, { recursive: true });

const db = getDb();

const app = express();
app.disable("x-powered-by");
app.set("view engine", "ejs");
app.set("views", path.join(config.ROOT_DIR, "views"));

app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(config.ROOT_DIR, 'public')));
app.get('/favicon.ico', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'image/x-icon');
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(config.ROOT_DIR, 'icons', 'favicon.ico'));
});

app.use((req: Request, res: Response, next: NextFunction) => {
    res.locals.formatBytes = formatBytes;
    res.locals.formatDurationMs = formatDurationMs;
    res.locals.currentPath = req.path;
    res.locals.isAdmin = getIsAdminSync();
    res.locals.live = getLiveStatus();
    res.locals.dbDriver = getDriverName();
    res.locals.csrfToken = "";
    next();
});

app.use(attachDryRun);
app.use(authRoutes);

app.use(requireAuth);
app.use(csrfGuard);
app.use("/api", apiRoutes);
app.use("/", pageRoutes);

app.use((req: Request, res: Response) => {
    if (req.path.startsWith("/api/")) {
        res.status(404).json({ error: "Not found" });
        return;
    }
    res.status(404).render("error", {
        title: "Not Found",
        message: "That page does not exist.",
    });
});

app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    console.error("[Error]", err.message);
    if (req.path.startsWith("/api/")) {
        res.status(500).json({ error: err.message || "Internal server error" });
        return;
    }
    res.status(500).render("error", {
        title: "Error",
        message: err.message || "Unexpected error.",
    });
});

const port =
    Number(getSetting("port", String(config.DEFAULT_PORT))) ||
    config.DEFAULT_PORT;

const server = app.listen(port, config.HOST, async () => {
    const admin = await checkIsAdmin();
    const alias = getSetting("host_alias", "winpanel.localhost") || "winpanel.localhost";
    console.log(`Windows Admin Panel running at http://${alias}:${port} (http://${config.HOST}:${port})`);
    console.log(
        `SQLite driver: ${getDriverName()} | Elevated Admin: ${admin ? "YES" : "NO"} | Auth configured: ${isAuthConfigured() ? "YES" : "NO (first-run setup)"}`,
    );
    console.log(
        `Dry-Run Mode: ${getSetting("dry_run", "1") === "1" ? "ON" : "OFF"}`,
    );

    startWatcher();
    runLightweightMaintenance(db);
    setInterval(() => runLightweightMaintenance(db), 6 * 3600 * 1000).unref();
    readAndRecordBattery(db, { save: true })
        .then((b) => {
            if (b && b.ok) setCachedBatteryHealth(b.healthPct, b.chargePct);
        })
        .catch(() => {});
});

function shutdown(): void {
    stopWatcher();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
