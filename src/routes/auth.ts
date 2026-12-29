import express, { type Request, type Response } from 'express';
import {
  isAuthConfigured,
  setLoginSecret,
  verifyLoginSecret,
  createSession,
  getSessionFromReq,
  destroySession,
  setSessionCookie,
  clearSessionCookie,
  checkRateLimit,
  recordFailedLogin,
  resetFailedLogin
} from '../middleware/auth';
import { csrfGuard } from '../middleware/csrf';

const router = express.Router();

router.get('/setup', (_req: Request, res: Response) => {
  if (isAuthConfigured()) {
    res.redirect('/login');
    return;
  }
  res.render('auth/setup', { title: 'First-Run Setup', error: null });
});

router.post('/setup', csrfGuard, (req: Request, res: Response) => {
  if (isAuthConfigured()) {
    res.redirect('/login');
    return;
  }
  const secret = String(req.body.secret || '').trim();
  const confirm = String(req.body.confirm || '').trim();
  const kind: 'pin' | 'password' = req.body.kind === 'pin' ? 'pin' : 'password';

  if (kind === 'pin' && !/^\d{4,12}$/.test(secret)) {
    res.status(400).render('auth/setup', {
      title: 'First-Run Setup',
      error: 'PIN must be 4 to 12 digits.'
    });
    return;
  }
  if (kind === 'password' && secret.length < 6) {
    res.status(400).render('auth/setup', {
      title: 'First-Run Setup',
      error: 'Password must be at least 6 characters.'
    });
    return;
  }
  if (secret !== confirm) {
    res.status(400).render('auth/setup', {
      title: 'First-Run Setup',
      error: 'Entries do not match.'
    });
    return;
  }

  setLoginSecret(secret, kind);
  const sess = createSession();
  setSessionCookie(res, sess.token);
  res.redirect('/telemetry');
});

router.get('/login', (req: Request, res: Response) => {
  if (!isAuthConfigured()) {
    res.redirect('/setup');
    return;
  }
  if (getSessionFromReq(req)) {
    res.redirect('/telemetry');
    return;
  }
  res.render('auth/login', { title: 'Unlock Panel', error: null });
});

router.post('/login', csrfGuard, (req: Request, res: Response) => {
  if (!isAuthConfigured()) {
    res.redirect('/setup');
    return;
  }
  const key = req.ip || 'local';
  const limit = checkRateLimit(key);
  if (!limit.allowed) {
    res.status(429).render('auth/login', {
      title: 'Unlock Panel',
      error: `Too many wrong attempts. Wait ${limit.waitSec}s and try again.`
    });
    return;
  }
  const secret = String(req.body.secret || '');
  if (!verifyLoginSecret(secret)) {
    recordFailedLogin(key);
    res.status(401).render('auth/login', {
      title: 'Unlock Panel',
      error: 'Wrong PIN or password.'
    });
    return;
  }
  resetFailedLogin(key);
  const sess = createSession();
  setSessionCookie(res, sess.token);
  res.redirect('/telemetry');
});

router.get('/logout', (req: Request, res: Response) => {
  destroySession(req);
  clearSessionCookie(res);
  res.redirect('/login');
});

export default router;
