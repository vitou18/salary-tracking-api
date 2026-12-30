import { z } from '../../lib/zod';
import { CURRENCIES, LANGUAGES } from '../../config/constants';
import { PASSWORD_MAX_LENGTH, fullNameRule, passwordRule, timezoneRule } from '../auth/auth.schema';
import { uploadedImageField } from '../../lib/uploaded-image';

/**
 * Profile and app settings (PLAN M10).
 *
 * The profile *shape* is `userResponseSchema` in the auth module, because that
 * is what register and login already return and there must be exactly one
 * answer to "what is a user". This module owns the ways to change it.
 *
 * **What is not here.** The email address cannot be changed. PLAN 10.1 lists
 * name, default currency, language, timezone and dark mode, and nothing else --
 * and an address is the account's identity and the route a password reset takes,
 * so changing it needs a verification flow (confirm the new address before it
 * becomes the login) that PLAN does not ask for. Accepting a new address without
 * that flow would let one typo lock someone out of their own account for good.
 */

export const patchMeBodySchema = z
  .object({
    fullName: fullNameRule.optional(),
    /** Preselected for new spending. It changes nothing already recorded. */
    defaultCurrency: z.enum(CURRENCIES).optional().openapi({ example: 'USD' }),
    language: z.enum(LANGUAGES).optional().openapi({ example: 'km' }),
    /**
     * An IANA name, and the one field here with teeth: see the guide. Every
     * "which day" and "which month" answer in the API is worked out in it.
     */
    timezone: timezoneRule.optional(),
    darkMode: z.boolean().optional().openapi({ example: true }),
    /**
     * The bare filename of an uploaded profile picture. The file is not
     * uploaded through this API -- see lib/uploaded-image.ts. `null` removes
     * the picture; left out, it is unchanged, so a rename cannot lose it.
     */
    avatar: uploadedImageField('a3f1c0-avatar.png').nullish(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'give at least one field to change');

export type PatchMeBody = z.infer<typeof patchMeBodySchema>;

/**
 * Changing a password needs the current one, even though the request already
 * carries a valid session.
 *
 * A session proves the browser was signed in at some point; it does not prove
 * the person at the keyboard is the owner. An unattended laptop, a borrowed
 * phone or a stolen cookie all pass `requireAuth`, and without this check any
 * of them could set a new password and own the account outright. Asking for the
 * current one is the difference between losing a session and losing the account.
 */
export const changePasswordBodySchema = z
  .object({
    /**
     * Not checked against the password rules: an account may predate a change
     * to them, and the reply to a wrong current password must read the same
     * whether or not the guess was even a legal password.
     */
    currentPassword: z
      .string()
      .min(1, 'is required')
      .max(PASSWORD_MAX_LENGTH)
      .openapi({ example: 'correct horse battery staple' }),
    newPassword: passwordRule.openapi({ example: 'a-much-better-passphrase' }),
  })
  .strict()
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: 'must be different from the current password',
    path: ['newPassword'],
  });

export type ChangePasswordBody = z.infer<typeof changePasswordBodySchema>;
