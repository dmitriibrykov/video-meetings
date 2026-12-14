import { z } from 'zod';

/** Mirrors `createMeetingSchema` of the api (`apps/api/src/meetings/meetings.schemas.ts`). */
export const TITLE_MAX_LENGTH = 200;
export const PARTICIPANTS_MAX = 100;

/**
 * Error codes returned by the create-meeting Server Action. Each one is a key in the
 * `home.createMeeting.errors` namespace of `messages/*.json`; the client translates them.
 */
export type CreateMeetingErrorCode =
  | 'titleRequired'
  | 'titleTooLong'
  | 'dateRequired'
  | 'dateInvalid'
  | 'participantsInvalid'
  | 'participantsTooMany'
  | 'serverUnavailable'
  | 'invalidInput'
  | 'unexpected'
  | 'corruptedRequest';

/** Participants are typed as one string: emails separated by commas, spaces or new lines. */
export const splitParticipants = (value: string): string[] =>
  value.split(/[\s,;]+/).filter(Boolean);

/**
 * Field schemas over the raw form values; Zod messages are `CreateMeetingErrorCode`s.
 * `date` is the ISO 8601 instant the client derives from the local `datetime-local` value,
 * so the meeting time is in the user's time zone, not the server's.
 */
export const createMeetingSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, { error: 'titleRequired' satisfies CreateMeetingErrorCode, abort: true })
    .max(TITLE_MAX_LENGTH, 'titleTooLong' satisfies CreateMeetingErrorCode),
  date: z
    .string()
    .min(1, { error: 'dateRequired' satisfies CreateMeetingErrorCode, abort: true })
    .pipe(z.iso.datetime({ offset: true, error: 'dateInvalid' satisfies CreateMeetingErrorCode })),
  participants: z
    .string()
    .transform(splitParticipants)
    .pipe(
      z
        .array(z.email('participantsInvalid' satisfies CreateMeetingErrorCode))
        .max(PARTICIPANTS_MAX, 'participantsTooMany' satisfies CreateMeetingErrorCode),
    ),
});

export type CreateMeetingField = keyof typeof createMeetingSchema.shape;

export interface CreateMeetingState {
  /** Per-field error codes; the form translates them for HeroUI `Form` `validationErrors`. */
  fieldErrors?: Partial<Record<CreateMeetingField, CreateMeetingErrorCode[]>>;
  /** A form-level error code that does not belong to a single field. */
  error?: CreateMeetingErrorCode;
  /** Set when the meeting was created; changes on every success so the form can react. */
  createdId?: string;
}
