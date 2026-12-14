import { z } from 'zod';

/** Mirrors `loginSchema` of the api (`apps/api/src/auth/auth.schemas.ts`). */
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Error codes returned by the login Server Action. Each one is a key in the `login.errors`
 * namespace of `messages/*.json`; the client translates them (Server Actions cannot, see
 * `apps/web/CLAUDE.md`).
 */
export type LoginErrorCode =
  | 'emailRequired'
  | 'emailTooLong'
  | 'emailInvalid'
  | 'passwordRequired'
  | 'passwordTooLong'
  | 'invalidCredentials'
  | 'serverUnavailable'
  | 'invalidInput'
  | 'unexpected'
  | 'corruptedRequest';

/**
 * Zod messages are error codes, not user-facing text (see `LoginErrorCode`). No minimum
 * password length: like the api, sign-in must not reveal the sign-up rules.
 */
export const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, { error: 'emailRequired' satisfies LoginErrorCode, abort: true })
    .max(254, 'emailTooLong' satisfies LoginErrorCode)
    .pipe(z.email('emailInvalid' satisfies LoginErrorCode)),
  password: z
    .string()
    .min(1, { error: 'passwordRequired' satisfies LoginErrorCode, abort: true })
    .max(PASSWORD_MAX_LENGTH, 'passwordTooLong' satisfies LoginErrorCode),
});

export interface LoginState {
  /** Per-field error codes; the form translates them for HeroUI `Form` `validationErrors`. */
  fieldErrors?: Partial<Record<'email' | 'password', LoginErrorCode[]>>;
  /** A form-level error code that does not belong to a single field. */
  error?: LoginErrorCode;
}
