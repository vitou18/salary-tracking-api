import type { Request, Response } from 'express';
import { passwordPolicy } from '../../config/env';
import { sendData } from '../../lib/response';
import { sendMail } from '../../lib/mailer';
import { measurePbkdf2 } from './diagnostics.service';
import { pbkdf2QuerySchema, testEmailBodySchema } from './diagnostics.schema';

export async function getPbkdf2Cost(req: Request, res: Response): Promise<void> {
  const { iterations, samples } = pbkdf2QuerySchema.parse(req.query);

  // The configured pepper is included, so the figure reflects what a real
  // sign-in costs rather than PBKDF2 in isolation.
  const report = await measurePbkdf2({ ...passwordPolicy(req.ctx.env), iterations }, samples);

  req.ctx.log.info('pbkdf2 measured', {
    iterations,
    verifyMsMedian: report.verifyMsMedian,
    fitsFreePlan: report.fitsFreePlan,
  });

  sendData(res, report);
}

export async function postTestEmail(req: Request, res: Response): Promise<void> {
  const { to } = testEmailBodySchema.parse(req.body);

  const result = await sendMail(req.ctx.env, req.ctx.log, {
    to,
    subject: 'Salary Tracking: SMTP test',
    text:
      'This is the one test message from PLAN phase 0.3.\n\n' +
      'If it arrived, Nodemailer can open an SMTP connection from the Worker ' +
      'and the mail_outbox fallback in PLAN section 12 is not needed.\n',
  });

  sendData(res, result, result.sent ? 200 : 502);
}
