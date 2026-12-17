import express, { type Express, type RequestHandler } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { contextMiddleware } from './middleware/context';
import { jsonBody } from './middleware/body';
import { errorHandler, notFoundHandler } from './middleware/error-handler';
import { rateLimit } from './middleware/rate-limit';
import { csrfGuard } from './middleware/csrf';
import type { AppEnv } from './config/env';
import { API_PREFIX } from './config/constants';
import { healthRouter } from './modules/health/health.routes';
import { diagnosticsRouter } from './modules/diagnostics/diagnostics.routes';
import { authRouter } from './modules/auth/auth.routes';
import { incomeRouter } from './modules/income/income.routes';
import { categoriesRouter } from './modules/categories/categories.routes';
import { expensesRouter } from './modules/expenses/expenses.routes';
import { recurringRouter } from './modules/recurring/recurring.routes';
import { dashboardRouter } from './modules/dashboard/dashboard.routes';
import { reportsRouter } from './modules/reports/reports.routes';
import { alertsRouter } from './modules/alerts/alerts.routes';
import { profileRouter } from './modules/profile/profile.routes';

/** JSON bodies are small -- a spending item, a settings object. */
const BODY_LIMIT = 64 * 1024;

/**
 * Builds a middleware whose configuration depends on the environment.
 *
 * Workers forbids touching a binding in global scope, and `createApp()` runs
 * there (the `node:http` server has to be listening before the first request).
 * So anything that needs `env` is built on the first request and cached --
 * bindings never change within an isolate.
 */
function configured(factory: (env: AppEnv) => RequestHandler): RequestHandler {
  let handler: RequestHandler | undefined;
  return (req, res, next) => {
    handler ??= factory(req.ctx.env);
    handler(req, res, next);
  };
}

const securityHeaders = configured((env) =>
  helmet({
    // The API returns JSON and CSV, never HTML, so nothing may be loaded.
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts:
      env.environment === 'production' ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  }),
);

const corsPolicy = configured((env) =>
  cors({
    origin: env.appOrigins,
    // The session cookie has to travel on cross-origin calls in development,
    // where the UI runs on another port.
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-Requested-With'],
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'Content-Disposition'],
    maxAge: 86_400,
  }),
);

export function createApp(): Express {
  const app = express();

  // Cloudflare terminates TLS and sets x-forwarded-*; trust exactly one hop so
  // req.protocol and req.ip are right without letting a client forge them.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.disable('etag');

  // First: request id, logger, validated env and the lazy database client.
  // Everything after it can read `req.ctx`.
  app.use(contextMiddleware);

  app.use(securityHeaders);
  app.use(corsPolicy);

  // Before the body parser, so a request forged by another site is refused
  // without its body ever being read, let alone parsed (PLAN 2.1). After CORS,
  // so the refusal still carries the headers a browser needs to read it.
  app.use(csrfGuard());

  app.use(jsonBody({ limit: BODY_LIMIT }));
  app.use(cookieParser());

  // `/health` sits outside the version prefix and outside the rate limit, so
  // Cloudflare's health check can never get a 429.
  app.use(healthRouter);

  const api = express.Router();
  api.use(rateLimit('RATE_LIMITER'));
  // Refuses to answer outside `wrangler dev` (PLAN 0.3 measurements).
  api.use(diagnosticsRouter);
  api.use(authRouter);
  api.use(incomeRouter);
  api.use(categoriesRouter);
  api.use(expensesRouter);
  api.use(recurringRouter);
  api.use(dashboardRouter);
  api.use(reportsRouter);
  api.use(alertsRouter);
  api.use(profileRouter);
  // Feature routers are mounted here as each module lands (PLAN section 9).
  app.use(API_PREFIX, api);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
