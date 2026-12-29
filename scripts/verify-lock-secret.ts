import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

// Compiled to dist/scripts/verify-lock-secret.js; project root is two levels up
const rootDir =
  path.basename(path.resolve(__dirname, '..')) === 'dist'
    ? path.resolve(__dirname, '..', '..')
    : path.resolve(__dirname, '..');

const dbPath = path.join(rootDir, 'data', 'admin.db');

function verifyFromDb(secret: string): boolean {
  if (!fs.existsSync(dbPath)) return false;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const saltRow = db.prepare("SELECT value FROM app_settings WHERE key = 'auth_salt'").get() as
    | { value: string }
    | undefined;
  const hashRow = db.prepare("SELECT value FROM app_settings WHERE key = 'auth_hash'").get() as
    | { value: string }
    | undefined;
  db.close();
  if (!saltRow || !hashRow) return false;
  const computed = crypto.scryptSync(String(secret), saltRow.value, 64);
  const expected = Buffer.from(hashRow.value, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  input += chunk;
});
process.stdin.on('end', () => {
  const secret = input.replace(/\r?\n$/, '');
  try {
    process.exit(verifyFromDb(secret) ? 0 : 1);
  } catch {
    process.exit(1);
  }
});
