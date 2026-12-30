import { z } from './zod';
import { IMAGE_EXTENSIONS, IMAGE_FILENAME_PATTERN } from '../config/constants';

/**
 * The one rule for a reference to an uploaded image.
 *
 * Two fields use it -- `categories.icon` and `users.avatar` -- and they have to
 * agree. Each is also guarded by a database check constraint built from
 * `IMAGE_FILENAME_PATTERN`, so a rule that differed here would turn a clean 422
 * into a 500 from Postgres on the insert.
 *
 * **What is stored is a bare filename, never a URL.** The file itself is not
 * uploaded through this API, and this API does not know where the upload
 * service is: a client uploads with its own token, sends back the filename, and
 * composes the display URL on its own side. A URL is refused, including one on
 * the upload service itself, so there is never a caller-chosen host or scheme in
 * a value a UI later drops into `<img src>`.
 *
 * A query string or fragment is dropped, so a cache-busted `avatar.png?v=2` is
 * accepted and stored as `avatar.png`.
 */
export function uploadedImageField(example: string) {
  return z
    .string()
    .trim()
    .min(1, 'is required')
    .max(256, 'is too long')
    .transform((value, ctx) => {
      if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'must be a filename, not a URL',
        });
        return z.NEVER;
      }

      // Stripped before the pattern check rather than after, so "x.png?v=2" is
      // accepted and stored as "x.png".
      const filename = value.split(/[?#]/)[0] ?? '';

      if (!IMAGE_FILENAME_PATTERN.test(filename) || filename.includes('..')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            'must be a filename with no slashes and one of these extensions: ' +
            IMAGE_EXTENSIONS.join(', '),
        });
        return z.NEVER;
      }

      return filename;
    })
    .openapi({ type: 'string', example });
}
