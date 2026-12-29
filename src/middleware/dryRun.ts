import type { Request, Response, NextFunction } from 'express';
import { getSetting } from '../db';

export function attachDryRun(req: Request, res: Response, next: NextFunction): void {
  const dryRun = getSetting('dry_run', '1') === '1';
  req.dryRun = dryRun;
  res.locals.dryRun = dryRun;
  res.locals.theme = getSetting('theme', 'dark') || 'dark';
  next();
}
