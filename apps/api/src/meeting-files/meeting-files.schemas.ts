import { z } from 'zod';

/** Upper bound for any file (the recording limit). Per-kind limits come in a later phase. */
export const MAX_FILE_SIZE = 2 * 1024 ** 3;

export const createFileSchema = z.object({
  name: z.string().trim().min(1).max(255),
  size: z.int().positive().max(MAX_FILE_SIZE),
  // `type/subtype`, as browsers report it in File.type. Parameters (`; charset=…`) are not allowed.
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/),
});

export type CreateFileDto = z.infer<typeof createFileSchema>;
