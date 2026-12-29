"use strict";
(function () {
    const csrf =
        document
            .querySelector('meta[name="csrf-token"]')
            ?.getAttribute("content") || "";
    function showToast(msg, tone) {
        const el = document.getElementById("toast");
        if (!el) return;
        el.textContent = msg;
        const toneClass =
            tone === "red"
                ? "text-red"
                : tone === "green"
                  ? "text-green"
                  : tone === "amber"
                    ? "text-amber"
                    : "";
        el.className = `toast open ${toneClass}`;
        if (window.__toastTimer !== undefined)
            clearTimeout(window.__toastTimer);
        window.__toastTimer = setTimeout(
            () => el.classList.remove("open"),
            3600,
        );
    }
    window.showToast = showToast;
    async function apiPost(url, body) {
        const res = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-CSRF-Token": csrf,
            },
            body: JSON.stringify(body || {}),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok)
            throw new Error(data.error || `Request failed (${res.status})`);
        return data;
    }
    window.apiPost = apiPost;
    async function pollStatus() {
        try {
            const res = await fetch("/api/status");
            if (!res.ok) return;
            const s = await res.json();
            const set = (id, text) => {
                const el = document.getElementById(id);
                if (el) el.textContent = text;
            };
            set("sb-cpu", `CPU ${s.cpuPct ?? 0}%`);
            set("sb-ram", `RAM ${s.ramPct ?? 0}%`);
            set("sb-disk", `C: ${s.driveCFreeText || "N/A"}`);
            const bat =
                s.batteryHealthPct !== null && s.batteryHealthPct !== undefined
                    ? `${s.batteryHealthPct}%`
                    : s.batteryChargePct !== null &&
                        s.batteryChargePct !== undefined
                      ? `${s.batteryChargePct}% chg`
                      : "N/A";
            set("sb-bat", `BAT ${bat}`);
            set("sb-plan", `Plan: ${s.powerPlanName || "Unknown"}`);
        } catch {
            // ignore transient error
        }
    }
    if (document.getElementById("sb-cpu")) {
        setInterval(pollStatus, 4000);
    }
    const dryBtn = document.getElementById("dry-run-toggle");
    if (dryBtn) {
        dryBtn.addEventListener("click", async () => {
            const next = dryBtn.dataset.enabled !== "1";
            try {
                const res = await apiPost("/api/settings/dry-run", {
                    enabled: next,
                });
                dryBtn.dataset.enabled = res.dryRun ? "1" : "0";
                dryBtn.textContent = `Dry-Run: ${res.dryRun ? "ON" : "OFF"}`;
                dryBtn.className = `btn btn-xs ${res.dryRun ? "btn-amber" : "btn-red"}`;
                showToast(
                    `Dry-Run mode turned ${res.dryRun ? "ON (practice only)" : "OFF (real commands enabled)"}.`,
                    res.dryRun ? "amber" : "red",
                );
            } catch (err) {
                showToast(
                    err instanceof Error ? err.message : String(err),
                    "red",
                );
            }
        });
    }
    function applyFilter(input) {
        const targetId = input.dataset.table;
        const table = targetId
            ? document.getElementById(targetId)
            : input.closest(".panel")?.querySelector("table");
        if (!table) return;
        const q = input.value.trim().toLowerCase();
        table.querySelectorAll("tbody tr").forEach((tr) => {
            const row = tr;
            if (row.dataset.emptyRow) return;
            row.style.display =
                !q || (row.textContent || "").toLowerCase().includes(q)
                    ? ""
                    : "none";
        });
    }
    document.querySelectorAll(".filter-input").forEach((input) => {
        input.addEventListener("input", () => applyFilter(input));
    });
    document.addEventListener("keydown", (e) => {
        const activeTag = document.activeElement?.tagName || "";
        if (
            e.key === "/" &&
            !["INPUT", "TEXTAREA", "SELECT"].includes(activeTag)
        ) {
            const firstFilter = document.querySelector(".filter-input");
            if (firstFilter) {
                e.preventDefault();
                firstFilter.focus();
            }
        } else if (e.key === "Escape") {
            closeModal();
            const active = document.activeElement;
            if (active && active.classList.contains("filter-input")) {
                active.value = "";
                applyFilter(active);
                active.blur();
            }
        }
    });
    document.querySelectorAll("table th[data-sort]").forEach((th) => {
        th.addEventListener("click", () => {
            const table = th.closest("table");
            const tbody = table?.querySelector("tbody");
            const headerRow = th.parentElement;
            if (!table || !tbody || !headerRow) return;
            const idx = Array.from(headerRow.children).indexOf(th);
            const asc = th.dataset.dir !== "asc";
            th.dataset.dir = asc ? "asc" : "desc";
            const rows = Array.from(tbody.querySelectorAll("tr")).filter(
                (r) => !r.dataset.emptyRow,
            );
            rows.sort((a, b) => {
                const aCell = a.children[idx];
                const bCell = b.children[idx];
                const av = (
                    aCell?.dataset.val ??
                    aCell?.textContent ??
                    ""
                ).trim();
                const bv = (
                    bCell?.dataset.val ??
                    bCell?.textContent ??
                    ""
                ).trim();
                const an = parseFloat(av);
                const bn = parseFloat(bv);
                if (
                    !Number.isNaN(an) &&
                    !Number.isNaN(bn) &&
                    /^-?[\d.]+/.test(av) &&
                    /^-?[\d.]+/.test(bv)
                ) {
                    return asc ? an - bn : bn - an;
                }
                return asc ? av.localeCompare(bv) : bv.localeCompare(av);
            });
            rows.forEach((r) => tbody.appendChild(r));
        });
    });
    const modal = document.getElementById("cmd-modal");
    const modalTitle = document.getElementById("cmd-modal-title");
    const modalCmds = document.getElementById("cmd-modal-cmds");
    const modalNote = document.getElementById("cmd-modal-note");
    const modalBanner = document.getElementById("cmd-modal-banner");
    const modalOutput = document.getElementById("cmd-modal-output");
    const modalLogBtn = document.getElementById("cmd-modal-log");
    const modalConfirmBtn = document.getElementById("cmd-modal-confirm");
    let activePreview = null;
    function closeModal() {
        if (modal) modal.classList.remove("open");
        document.body.classList.remove("modal-open");
        activePreview = null;
    }
    window.closeModal = closeModal;
    document
        .querySelectorAll("[data-close-modal]")
        .forEach((el) => el.addEventListener("click", closeModal));
    if (modal) {
        modal.addEventListener("click", (e) => {
            if (e.target === modal) closeModal();
        });
    }
    async function openActionPreview({
        title,
        section,
        action,
        target,
        payload,
    }) {
        try {
            const data = await apiPost("/api/action/preview", {
                section,
                action,
                payload,
            });
            activePreview = {
                section,
                action,
                target,
                payload,
                commands: data.commands || [],
            };
            if (modalTitle) modalTitle.textContent = title || "Command Preview";
            if (modalCmds)
                modalCmds.textContent = (data.commands || []).join("\n\n");
            if (modalNote) modalNote.textContent = data.backupNote || "";
            if (modalOutput) {
                modalOutput.style.display = "none";
                modalOutput.textContent = "";
            }
            if (modalBanner && modalConfirmBtn) {
                if (data.dryRun) {
                    modalBanner.className = "notice notice-amber";
                    modalBanner.textContent =
                        "DRY-RUN MODE IS ON — nothing will change on Windows. Turn Dry-Run OFF in the top bar to run real commands.";
                    modalConfirmBtn.disabled = true;
                } else {
                    modalBanner.className = "notice notice-red";
                    modalBanner.textContent =
                        'Review the exact command(s) below. Clicking "Confirm & Run" executes immediately and logs to History.';
                    modalConfirmBtn.disabled = false;
                }
                modalConfirmBtn.textContent = "Confirm & Run";
            }
            if (modal) modal.classList.add("open");
            document.body.classList.add("modal-open");
        } catch (err) {
            showToast(err instanceof Error ? err.message : String(err), "red");
        }
    }
    window.openActionPreview = openActionPreview;
    if (modalLogBtn) {
        modalLogBtn.addEventListener("click", async () => {
            if (!activePreview) return;
            try {
                await apiPost("/api/action/dry-run-log", activePreview);
                showToast(
                    "Logged dry-run command to History (no changes made).",
                    "amber",
                );
                closeModal();
            } catch (err) {
                showToast(
                    err instanceof Error ? err.message : String(err),
                    "red",
                );
            }
        });
    }
    if (modalConfirmBtn) {
        modalConfirmBtn.addEventListener("click", async () => {
            if (!activePreview) return;
            modalConfirmBtn.disabled = true;
            modalConfirmBtn.textContent = "Running...";
            if (modalOutput) {
                modalOutput.style.display = "block";
                modalOutput.textContent = "Executing...";
            }
            try {
                const res = await apiPost("/api/action/execute", activePreview);
                if (modalOutput)
                    modalOutput.textContent = res.stdout || "Done.";
                if (modalBanner) {
                    modalBanner.className = res.dryRun
                        ? "notice notice-amber"
                        : "notice notice-green";
                    modalBanner.textContent = res.dryRun
                        ? "Dry-run logged (no changes)."
                        : "Completed successfully.";
                }
                showToast(
                    res.dryRun ? "Dry-run logged." : "Action completed.",
                    res.dryRun ? "amber" : "green",
                );
                modalConfirmBtn.textContent = "Done";
                if (!res.dryRun) {
                    setTimeout(() => location.reload(), 900);
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                if (modalOutput) modalOutput.textContent = msg;
                if (modalBanner) {
                    modalBanner.className = "notice notice-red";
                    modalBanner.textContent =
                        "Action failed — check details above and in History.";
                }
                modalConfirmBtn.disabled = false;
                modalConfirmBtn.textContent = "Retry";
                showToast(msg, "red");
            }
        });
    }
    document.addEventListener("click", async (e) => {
        const target = e.target;
        if (!target) return;
        const btn = target.closest("[data-preview]");
        if (btn) {
            e.preventDefault();
            let payload = {};
            try {
                payload = JSON.parse(btn.dataset.payload || "{}");
            } catch {
                payload = {};
            }
            void openActionPreview({
                title: btn.dataset.title || "Command Preview",
                section: btn.dataset.section || "general",
                action: btn.dataset.action || "preview",
                target: btn.dataset.target || "",
                payload,
            });
            return;
        }
        const ignBtn = target.closest("[data-ignore]");
        if (ignBtn) {
            e.preventDefault();
            try {
                await apiPost("/api/ignore", {
                    scope: ignBtn.dataset.scope,
                    itemKey: ignBtn.dataset.key,
                    label: ignBtn.dataset.label || ignBtn.dataset.key,
                });
                const row = ignBtn.closest("tr");
                if (row) row.remove();
                showToast("Added to Ignore List.", "green");
            } catch (err) {
                showToast(
                    err instanceof Error ? err.message : String(err),
                    "red",
                );
            }
            return;
        }
        const unignBtn = target.closest("[data-unignore]");
        if (unignBtn) {
            e.preventDefault();
            try {
                await apiPost("/api/ignore/remove", {
                    id: unignBtn.dataset.id
                        ? Number(unignBtn.dataset.id)
                        : undefined,
                    scope: unignBtn.dataset.scope,
                    itemKey: unignBtn.dataset.key,
                });
                location.reload();
            } catch (err) {
                showToast(
                    err instanceof Error ? err.message : String(err),
                    "red",
                );
            }
            return;
        }
        const expBtn = target.closest("[data-export]");
        if (expBtn) {
            e.preventDefault();
            const format = expBtn.dataset.export || "json";
            const tableId = expBtn.dataset.table || "";
            const table = document.getElementById(tableId);
            if (!table) return;
            const thList = Array.from(table.querySelectorAll("thead th"));
            const headers = thList
                .map((th) => (th.textContent || "").trim())
                .filter(
                    (h) =>
                        h &&
                        h.toLowerCase() !== "actions" &&
                        h.toLowerCase() !== "select",
                );
            const rows = [];
            table.querySelectorAll("tbody tr").forEach((tr) => {
                const row = tr;
                if (row.style.display === "none" || row.dataset.emptyRow)
                    return;
                const cells = Array.from(row.children);
                const obj = {};
                let ci = 0;
                thList.forEach((th, idx) => {
                    const h = (th.textContent || "").trim();
                    if (
                        !h ||
                        h.toLowerCase() === "actions" ||
                        h.toLowerCase() === "select"
                    )
                        return;
                    obj[headers[ci]] = (cells[idx]?.textContent || "")
                        .trim()
                        .replace(/\s+/g, " ");
                    ci++;
                });
                rows.push(obj);
            });
            const res = await fetch("/api/export", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-CSRF-Token": csrf,
                },
                body: JSON.stringify({
                    format,
                    filename: expBtn.dataset.filename || tableId,
                    rows,
                    columns: headers,
                }),
            });
            if (!res.ok) {
                showToast("Export failed", "red");
                return;
            }
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${expBtn.dataset.filename || tableId}.${format}`;
            a.click();
            URL.revokeObjectURL(url);
        }
    });
})();
