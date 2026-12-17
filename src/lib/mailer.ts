import nodemailer from 'nodemailer';
import type { AppEnv } from '../config/env';
import { describeError } from './errors';
import type { Logger } from './logger';

/**
 * SMTP over TLS on port 465 to your own mail server, through the sockets
 * `nodejs_compat` provides (PLAN section 3).
 *
 * When no SMTP values are configured (`env.smtp === null`) mail is disabled and
 * the message is logged instead. That keeps local development working without a
 * mail server, and is why `/auth/forgot-password` can answer identically
 * whether or not the address exists.
 */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface MailResult {
  sent: boolean;
  /** Why it was not sent, when `sent` is false. */
  reason?: string;
  messageId?: string;
  durationMs: number;
}

export async function sendMail(env: AppEnv, log: Logger, mail: Mail): Promise<MailResult> {
  const startedAt = Date.now();

  if (!env.smtp) {
    log.warn('mail not sent: SMTP is not configured', { subject: mail.subject });
    return { sent: false, reason: 'smtp-not-configured', durationMs: Date.now() - startedAt };
  }

  const transport = nodemailer.createTransport({
    host: env.smtp.host,
    port: env.smtp.port,
    // Port 465 is implicit TLS; anything else starts plain and upgrades.
    secure: env.smtp.port === 465,
    auth: { user: env.smtp.user, pass: env.smtp.password },
    // A Worker request has a CPU and wall-clock budget; fail fast rather than
    // hold the request open.
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
    tls: { minVersion: 'TLSv1.2' },
  });

  try {
    const info = await transport.sendMail({
      from: env.smtp.from,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      ...(mail.html ? { html: mail.html } : {}),
    });

    // The recipient is deliberately not logged (PLAN: never log an address).
    log.info('mail sent', { subject: mail.subject, messageId: info.messageId });
    return { sent: true, messageId: info.messageId, durationMs: Date.now() - startedAt };
  } catch (error) {
    log.error('mail failed', { subject: mail.subject, error: describeError(error) });
    return { sent: false, reason: describeError(error), durationMs: Date.now() - startedAt };
  } finally {
    transport.close();
  }
}
