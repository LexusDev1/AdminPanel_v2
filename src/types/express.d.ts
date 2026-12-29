import type { SessionInfo } from './index';

declare global {
  namespace Express {
    interface Request {
      session?: SessionInfo;
      dryRun?: boolean;
    }
  }
}

export {};
