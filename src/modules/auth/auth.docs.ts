import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import {
  authErrorResponses,
  commonErrorResponses,
  envelope,
  errorSchema,
  json,
  listEnvelope,
  csrfRequestHeaders,
  csrfOnlyRequest,
} from '../../docs/openapi';
import { CSRF_HEADER_NAME, CSRF_HEADER_VALUE, SESSION_TTL_DAYS } from '../../config/constants';
import {
  forgotPasswordBodySchema,
  forgotPasswordResponseSchema,
  loginBodySchema,
  registerBodySchema,
  resetPasswordBodySchema,
  sessionIdParamsSchema,
  sessionResponseSchema,
  userResponseSchema,
  PASSWORD_MIN_LENGTH,
} from './auth.schema';

/**
 * PLAN section 8: generated from the same schemas the routes validate with.
 *
 * The one thing OpenAPI cannot express here is the `Set-Cookie` response, so
 * each description says so plainly -- the UI team's first question about this
 * module will be where the session lives.
 */

const COOKIE_NOTE =
  `Sets \`st_session\` as \`HttpOnly; Secure; SameSite=Strict\`, valid ${SESSION_TTL_DAYS} days ` +
  'and extended whenever it is used. The body contains the profile and nothing else: ' +
  'no token is ever returned in a response body.';

const CSRF_NOTE =
  `Must send \`${CSRF_HEADER_NAME}: ${CSRF_HEADER_VALUE}\`. ` +
  'Requests from a browser must also come from an allowed origin. Anything else gets 403.';

export function authPaths(registry: OpenAPIRegistry): void {
  const user = registry.register('User', userResponseSchema.openapi('User'));
  const session = registry.register('Session', sessionResponseSchema.openapi('Session'));

  registry.registerPath({
    method: 'post',
    path: '/auth/register',
    tags: ['Auth'],
    summary: 'Create an account and sign in',
    description: [
      'Creates the account together with six default categories, income settings and',
      'alert settings, in one transaction: either all of it exists or none of it does.',
      '',
      `Passwords must be at least ${PASSWORD_MIN_LENGTH} characters. There are no composition`,
      'rules; length is what helps.',
      '',
      COOKIE_NOTE,
      '',
      CSRF_NOTE,
    ].join('\n'),
    security: [],
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(registerBodySchema.openapi('RegisterRequest')) },
    },
    responses: {
      201: {
        description: 'The account was created and is signed in.',
        content: json(envelope(user)),
      },
      409: {
        description: 'That email address already has an account.',
        content: json(errorSchema),
      },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      403: { description: 'The CSRF check failed.', content: json(errorSchema) },
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/login',
    tags: ['Auth'],
    summary: 'Sign in',
    description: [
      'A wrong address and a wrong password give the same 401 with code',
      '`INVALID_CREDENTIALS`, and take about the same time, so neither can be used to',
      'find out which addresses have accounts.',
      '',
      'Limited to 10 attempts a minute per IP address **and** 10 a minute per email',
      'address.',
      '',
      COOKIE_NOTE,
      '',
      CSRF_NOTE,
    ].join('\n'),
    security: [],
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(loginBodySchema.openapi('LoginRequest')) },
    },
    responses: {
      200: { description: 'Signed in.', content: json(envelope(user)) },
      401: { description: 'That email or password is not right.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      403: { description: 'The CSRF check failed.', content: json(errorSchema) },
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/logout',
    tags: ['Auth'],
    summary: 'Sign out this device',
    description: [
      'Deletes this session row and clears the cookie. Other devices stay signed in;',
      'use `DELETE /auth/sessions/{id}` for those.',
      '',
      CSRF_NOTE,
    ].join('\n'),
    request: csrfOnlyRequest,
    responses: {
      204: { description: 'Signed out.' },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/auth/sessions',
    tags: ['Auth'],
    summary: 'List signed-in devices',
    description:
      'Every session of this account that has not expired, newest activity first. ' +
      'The one making the request is marked `current: true`, so the UI can label it ' +
      '"This device" and keep it out of "sign out everywhere".',
    responses: {
      200: { description: 'The list of sessions.', content: json(listEnvelope(session)) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'delete',
    path: '/auth/sessions/{id}',
    tags: ['Auth'],
    summary: 'Sign out one device',
    description: [
      "Deletes one of this account's sessions. A session id belonging to someone else",
      'gets the same 404 as one that does not exist.',
      '',
      'Passing the current session id is allowed and is the same as logging out: the',
      'cookie is cleared too.',
      '',
      CSRF_NOTE,
    ].join('\n'),
    request: {
      headers: csrfRequestHeaders,
      params: sessionIdParamsSchema,
    },
    responses: {
      204: { description: 'That device is signed out.' },
      404: { description: 'No such session.', content: json(errorSchema) },
      ...authErrorResponses,
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/forgot-password',
    tags: ['Auth'],
    summary: 'Email a password-reset link',
    description: [
      'Always answers 200 with the same message, whether or not the address has an',
      'account. The UI should show that message as-is rather than claiming an email',
      'was sent.',
      '',
      'The link holds a one-time token valid for 30 minutes. Asking again replaces the',
      'previous link rather than leaving several valid at once.',
      '',
      CSRF_NOTE,
    ].join('\n'),
    security: [],
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(forgotPasswordBodySchema.openapi('ForgotPasswordRequest')) },
    },
    responses: {
      200: {
        description: 'The request was accepted.',
        content: json(envelope(forgotPasswordResponseSchema.openapi('ForgotPasswordResult'))),
      },
      422: { description: 'That is not an email address.', content: json(errorSchema) },
      403: { description: 'The CSRF check failed.', content: json(errorSchema) },
      ...commonErrorResponses,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/reset-password',
    tags: ['Auth'],
    summary: 'Set a new password with a reset token',
    description: [
      'Takes the `token` query parameter from the emailed link and the new password.',
      '',
      '**Every session of that account is deleted**, including the one that asked, so',
      'anyone signed in on a stolen device is thrown out. The UI should send the user',
      'to Log in afterwards.',
      '',
      'An unknown, expired or already-used token gives the same 401.',
      '',
      CSRF_NOTE,
    ].join('\n'),
    security: [],
    request: {
      headers: csrfRequestHeaders,
      body: { content: json(resetPasswordBodySchema.openapi('ResetPasswordRequest')) },
    },
    responses: {
      204: { description: 'The password was changed and every session was deleted.' },
      401: { description: 'That reset link is no longer valid.', content: json(errorSchema) },
      422: { description: 'A value is not acceptable.', content: json(errorSchema) },
      403: { description: 'The CSRF check failed.', content: json(errorSchema) },
      ...commonErrorResponses,
    },
  });
}
