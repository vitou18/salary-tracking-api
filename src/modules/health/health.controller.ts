import type { Request, Response } from 'express';
import { sendData } from '../../lib/response';
import { checkHealth } from './health.service';

export async function getHealth(req: Request, res: Response): Promise<void> {
  const health = await req.ctx.withDb((sql) =>
    checkHealth(sql, req.ctx.env.environment, req.ctx.log),
  );

  // 503 when the database is down, so Cloudflare's health check and any uptime
  // monitor see the failure instead of a cheerful 200.
  sendData(res, health, health.status === 'ok' ? 200 : 503);
}
