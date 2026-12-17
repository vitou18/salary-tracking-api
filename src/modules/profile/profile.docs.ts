import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  authErrorResponses,
  commonErrorResponses,
  csrfRequestHeaders,
  envelope,
  errorSchema,
  json,
} from '../../docs/openapi';
import { userResponseSchema } from '../auth/auth.schema';
import { changePasswordBodySchema, patchMeBodySchema } from './profile.schema';

/** PLAN 10.2: the profile guide. The parts with teeth are written out here. */

const TIMEZONE_WARNING = [
  '## Changing `timezone` moves the history',
  '',
  'This is the one field here that changes what the user sees everywhere else, and',
  'it is worth saying plainly before a UI puts it in a dropdown next to dark mode.',
  '',
  'An expense is stored as an **instant**. Which calendar day and which month it',
  'belongs to is worked out in the timezone on this profile, every time it is',
  'asked. So changing the timezone does not edit a single row, and it re-buckets',
  'the whole history: an expense logged at 00:30 in Phnom Penh moves to the',
  'previous day for a user who switches to Bangkok (UTC+6), and one logged near a',
  'month boundary can move to the previous **month** — changing last month’s',
  'totals, the budget that month is judged against, and whether an alert fired.',
  '',
  'That is the correct behaviour, not a bug to work around: the instant is the',
  'fact, and "which day was that" is a question that only has an answer from',
  'somewhere. But it means a timezone change is not a cosmetic preference. Confirm',
  'it, do not put it behind a silent auto-detect, and do not change it on the',
  'user’s behalf because their device moved — somebody on holiday has not stopped',
  'living where they live.',
].join('\n');

export function profilePaths(registry: OpenAPIRegistry): void {
  // Registered by the auth module already, so this references the same schema
  // rather than declaring a second "user" that could drift from it.
  const user = userResponseSchema.openapi('User');

  registry.registerPath({
    method: 'get',
    path: '/me',
    tags: ['Profile'],
    summary: 'The signed-in user’s profile',
    description: [
      'The same object register and login return. Use it to restore a session on',
      'page load: if the cookie is still good this answers 200 with the profile, and',
      'if it is not it answers 401 and the UI sends the user to Log in.',
      '',
      'Costs no database round trip — resolving the session read this row already.',
    ].join('\n'),
    responses: {
      200: { description: 'The profile.', content: json(envelope(user)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/me',
    tags: ['Profile'],
    summary: 'Change the profile and app settings',
    description: [
      'Send only the fields that change; anything left out is left alone. At least',
      'one is required, and an unknown field is a 422 rather than a setting that',
      'silently does nothing.',
      '',
      '| Field | Effect |',
      '| --- | --- |',
      '| `fullName` | Shown in the app and used in the reset email. |',
      '| `defaultCurrency` | Preselected for new spending. Changes nothing already recorded. |',
      '| `language` | `en` or `km`. The API does not translate anything — it is here so the UI knows which language to render, including the alert sentences it writes itself. |',
      '| `timezone` | An IANA name, checked against what the runtime knows. **See below.** |',
      '| `darkMode` | A preference, stored so it follows the user between devices. |',
      '',
      '## The email address cannot be changed here',
      '',
      'It is the account’s identity and the route a password reset takes, so moving',
      'it needs a confirm-the-new-address flow that v1 does not have (PLAN 10.1 lists',
      'the five fields above and no more). Accepting a new address without that flow',
      'would let one typo lock somebody out of their own account permanently.',
      '',
      TIMEZONE_WARNING,
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(patchMeBodySchema.openapi('PatchMeRequest')) },
    },
    responses: {
      200: { description: 'The profile as it now stands.', content: json(envelope(user)) },
      422: {
        description: 'An unknown field, an empty body, or a timezone this runtime does not know.',
        content: json(errorSchema),
      },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/me/password',
    tags: ['Profile'],
    summary: 'Change the password',
    description: [
      'Answers **204** with no body. The profile has not changed and the session that',
      'made the request still works, so there is nothing to report.',
      '',
      '## The current password is required',
      '',
      'Even though the request already carries a valid session. A session proves the',
      'browser was signed in at some point; it does not prove the person at the',
      'keyboard is the owner. An unattended laptop, a borrowed phone and a stolen',
      'cookie all pass the session check, and without this any of them could set a',
      'new password and own the account outright. Asking for the current one is the',
      'difference between losing a session and losing the account.',
      '',
      'A wrong current password is **401 `INVALID_CREDENTIALS`** — the same code and',
      'the same message as a failed login, so neither tells an attacker anything the',
      'other does not. It is not a 422: the value is well-formed, the credential is',
      'wrong.',
      '',
      'This route is rate limited per account even behind a session, because it is',
      'the one endpoint that would let somebody holding a session trade it for a',
      'permanent credential. Too many attempts gets 429.',
      '',
      '## Every other session is signed out',
      '',
      'Someone changing a password is often doing it because they think somebody',
      'else has the old one. Leaving those sessions alive would mean the new password',
      'changed nothing for the only case that matters — a stolen cookie keeps working',
      'for its full thirty days.',
      '',
      '**The session that made the request stays.** Signing the user out of the app',
      'they are holding, as a reward for good security hygiene, teaches people not to',
      'change passwords. `GET /auth/sessions` shows what is left.',
      '',
      '## The new password',
      '',
      'Same rules as registration: at least 12 characters, not only spaces, and it',
      'must not contain the local part of the email address. It must also differ from',
      'the current one — a 422 on `newPassword`, because re-sending the same password',
      'is a mistake rather than a change.',
      '',
      'The current password is deliberately **not** checked against those rules: an',
      'account may predate a change to them, and the reply to a wrong guess must read',
      'the same whether or not the guess was even a legal password.',
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(changePasswordBodySchema.openapi('ChangePasswordRequest')) },
    },
    responses: {
      204: { description: 'Changed. Other sessions have been signed out.' },
      401: {
        description: 'The current password is wrong, or there is no session.',
        content: json(errorSchema),
      },
      422: {
        description: 'The new password breaks a rule, or repeats the current one.',
        content: json(errorSchema),
      },
      ...commonErrorResponses,
      403: { description: 'The CSRF check failed.', content: json(errorSchema) },
    },
  });
}
