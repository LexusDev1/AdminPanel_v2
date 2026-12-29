import type { Request, Response, NextFunction } from 'express';

function isAllowedOrigin(originOrReferer: string | undefined, host: string | undefined): boolean {
  if (!originOrReferer) return true;
  try {
    const url = new URL(originOrReferer);
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return false;
    const allowedHosts = new Set([
      host || '',
      `127.0.0.1:${url.port || '80'}`,
      `localhost:${url.port || '80'}`
    ]);
    return allowedHosts.has(url.host) || url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  } catch {
    return false;
  }
}

export function csrfGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin || req.headers.referer;
  if (origin && !isAllowedOrigin(origin, req.headers.host)) {
    res.status(403).json({ error: 'Blocked cross-origin request' });
    return;
  }

  if (req.path === '/setup' || req.path === '/login') {
    next();
    return;
  }

  const expected = req.session?.csrfToken;
  const headerToken = req.headers['x-csrf-token'];
  const provided =
    (typeof headerToken === 'string' ? headerToken : undefined) ||
    (req.body && typeof req.body._csrf === 'string' ? req.body._csrf : undefined);

  if (!expected || !provided || provided !== expected) {
    res.status(403).json({ error: 'Invalid CSRF token. Refresh the page and try again.' });
    return;
  }

  next();
}
