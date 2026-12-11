import { z } from 'zod';

const participantEmail = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const createMeetingSchema = z.object({
  title: z.string().trim().min(1).max(200),
  // ISO 8601 with an explicit timezone (`Z` or `+02:00`), so the instant is unambiguous.
  date: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  participants: z
    .array(participantEmail)
    .max(100)
    .transform((emails) => [...new Set(emails)]),
});

export type CreateMeetingDto = z.infer<typeof createMeetingSchema>;
