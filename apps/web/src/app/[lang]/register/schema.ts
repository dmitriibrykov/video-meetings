import { z } from 'zod';

/** Mirrors `registerSchema` of the api (`apps/api/src/auth/auth.schemas.ts`). */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Error codes returned by the register Server Action. Each one is a key in the
 * `register.errors` namespace of `messages/*.json`; the client translates them.
 * The action cannot translate them itself: next-intl's request config reads the
 * locale from `next/root-params`, which is not available in Server Actions.
 */
export type RegisterErrorCode =
  | 'emailRequired'
  | 'emailTooLong'
  | 'emailInvalid'
  | 'emailTaken'
  | 'passwordRequired'
  | 'passwordTooShort'
  | 'passwordTooLong'
  | 'serverUnavailable'
  | 'invalidInput'
  | 'unexpected'
  | 'corruptedRequest';

/**
 * Zod messages are error codes, not user-facing text (see `RegisterErrorCode`).
 * Used both by the Server Action and by the form's client-side `validate`.
 * The `*Required` checks abort, so an empty field reports one error, not several.
 */
export const registerSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, { error: 'emailRequired' satisfies RegisterErrorCode, abort: true })
    .max(254, 'emailTooLong' satisfies RegisterErrorCode)
    .pipe(z.email('emailInvalid' satisfies RegisterErrorCode)),
  password: z
    .string()
    .min(1, { error: 'passwordRequired' satisfies RegisterErrorCode, abort: true })
    .min(PASSWORD_MIN_LENGTH, 'passwordTooShort' satisfies RegisterErrorCode)
    .max(PASSWORD_MAX_LENGTH, 'passwordTooLong' satisfies RegisterErrorCode),
});

export interface RegisterState {
  /** Per-field error codes; the form translates them for HeroUI `Form` `validationErrors`. */
  fieldErrors?: Partial<Record<'email' | 'password', RegisterErrorCode[]>>;
  /** A form-level error code that does not belong to a single field. */
  error?: RegisterErrorCode;
}
