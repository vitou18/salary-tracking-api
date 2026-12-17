import { createServer } from 'node:http';
import { httpServerHandler } from 'cloudflare:node';
import { createApp } from './app';
import { runDailyJobs } from './jobs/daily.job';

/**
 * Workers entry point.
 *
 * `nodejs_compat` gives us a real `node:http` server, and `httpServerHandler`
 * forwards each inbound `fetch` to it, so Express runs unchanged (PLAN 3). The
 * port is internal to the isolate and is never exposed.
 */
const PORT = 8787;

const server = createServer(createApp());
server.listen(PORT);

const { fetch } = httpServerHandler({ port: PORT });

export default {
  fetch,

  /**
   * Cron Triggers, daily at 00:15 UTC (PLAN 6.1, M11): create due recurring
   * expenses, delete expired sessions and reset tokens, and touch the database
   * so the free Supabase project never idles into a pause.
   */
  scheduled(controller, _env, ctx) {
    ctx.waitUntil(runDailyJobs(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
