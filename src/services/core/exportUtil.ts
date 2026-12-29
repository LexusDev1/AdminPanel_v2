export function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  let str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  // Prevent CSV formula injection when opened in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  if (!Array.isArray(rows) || rows.length === 0) {
    return `${(columns || []).map(escapeCsvCell).join(',')}\r\n`;
  }
  const cols = columns && columns.length ? columns : Object.keys(rows[0]);
  const header = cols.map(escapeCsvCell).join(',');
  const lines = rows.map((row) => cols.map((c) => escapeCsvCell(row[c])).join(','));
  return `${[header, ...lines].join('\r\n')}\r\n`;
}

export function formatBytes(bytes: number | string | null | undefined): string {
  const n = Number(bytes) || 0;
  if (n === 0) return '0 B';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(abs) / Math.log(1024)), units.length - 1);
  return `${sign}${(abs / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDurationMs(ms: number | string | null | undefined): string {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return 'N/A';
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}
