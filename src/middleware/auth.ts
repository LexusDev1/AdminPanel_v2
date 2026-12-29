import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb, getSetting, setSetting } from '../db';
import config from '../config';
import type { SessionInfo } from '../types';

interface AttemptRecord {
  count: number;
  lockUntil: number;
}

interface SessionRow {
  id: number;
  token_hash: string;
  expires_at: string;
}

const failedAttempts = new Map<string, AttemptRecord>();
const csrfByTokenHash = new Map<string, string>();

export function hashSecret(secret: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  return { salt, hash };
}

export function verifySecret(
  secret: string,
  salt: string | null | undefined,
  expectedHash: string | null | undefined
): boolean {
  if (!salt || !expectedHash) return false;
  const computed = crypto.scryptSync(String(secret), salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    result[k] = decodeURIComponent(v);
  }
  return result;
}

export function isAuthConfigured(): boolean {
  return Boolean(getSetting('auth_hash') && getSetting('auth_salt'));
}

export function setLoginSecret(secret: string, label: 'password' | 'pin' = 'password'): void {
  const { salt, hash } = hashSecret(secret);
  setSetting('auth_salt', salt);
  setSetting('auth_hash', hash);
  setSetting('auth_kind', label);
}

export function verifyLoginSecret(secret: string): boolean {
  return verifySecret(secret, getSetting('auth_salt'), getSetting('auth_hash'));
}

export function createSession(): { token: string; csrfToken: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  const th = hashToken(token);
  getDb()
    .prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)')
    .run(th, expiresAt);
  csrfByTokenHash.set(th, csrfToken);
  return { token, csrfToken, expiresAt };
}

export function getSessionFromReq(req: Request): SessionInfo | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[config.SESSION_COOKIE_NAME];
  if (!token) return null;
  const th = hashToken(token);
  const row = getDb().prepare('SELECT * FROM sessions WHERE token_hash = ?').get(th) as
    | SessionRow
    | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
    csrfByTokenHash.delete(th);
    return null;
  }
  getDb().prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?").run(row.id);
  let csrf = csrfByTokenHash.get(th);
  if (!csrf) {
    csrf = crypto.randomBytes(24).toString('hex');
    csrfByTokenHash.set(th, csrf);
  }
  return { id: row.id, token, tokenHash: th, csrfToken: csrf };
}

export function destroySession(req: Request): void {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[config.SESSION_COOKIE_NAME];
  if (token) {
    const th = hashToken(token);
    getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
    csrfByTokenHash.delete(th);
  }
}

export function setSessionCookie(res: Response, token: string): void {
  res.setHeader(
    'Set-Cookie',
    `${config.SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${config.SESSION_TTL_HOURS * 3600}`
  );
}

export function clearSessionCookie(res: Response): void {
  res.setHeader(
    'Set-Cookie',
    `${config.SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
  );
}

export function checkRateLimit(key: string): { allowed: boolean; waitSec: number } {
  const rec = failedAttempts.get(key);
  if (!rec) return { allowed: true, waitSec: 0 };
  if (rec.lockUntil && Date.now() < rec.lockUntil) {
    return { allowed: false, waitSec: Math.ceil((rec.lockUntil - Date.now()) / 1000) };
  }
  return { allowed: true, waitSec: 0 };
}

export function recordFailedLogin(key: string): void {
  const rec = failedAttempts.get(key) || { count: 0, lockUntil: 0 };
  rec.count += 1;
  if (rec.count >= config.MAX_LOGIN_ATTEMPTS) {
    const backoffSec = Math.min(300, Math.pow(2, rec.count - config.MAX_LOGIN_ATTEMPTS + 2));
    rec.lockUntil = Date.now() + backoffSec * 1000;
  }
  failedAttempts.set(key, rec);
}

export function resetFailedLogin(key: string): void {
  failedAttempts.delete(key);
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthConfigured()) {
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'Setup required' });
      return;
    }
    res.redirect('/setup');
    return;
  }
  const session = getSessionFromReq(req);
  if (!session) {
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'Login required' });
      return;
    }
    res.redirect('/login');
    return;
  }
  req.session = session;
  res.locals.csrfToken = session.csrfToken;
  next();
}
