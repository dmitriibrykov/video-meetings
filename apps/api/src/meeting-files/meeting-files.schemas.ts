import { z } from 'zod';

export const createFileSchema = z.object({
  name: z.string().trim().min(1).max(255),
  // No upper bound here: the per-kind limit is checked by the service, which answers with a
  // translatable `fileTooLarge` instead of a generic 400.
  size: z.int().positive(),
  // `type/subtype`, as browsers report it in File.type. Parameters (`; charset=…`) are not allowed.
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .max(255)
    .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/),
});

export type CreateFileDto = z.infer<typeof createFileSchema>;
