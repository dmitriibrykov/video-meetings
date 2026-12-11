import { z } from 'zod';

const email = z.string().trim().max(254).pipe(z.email());

export const registerSchema = z.object({
  email,
  password: z.string().min(8).max(128),
});

// No length policy on login: it must not reveal the rules or lock out older passwords.
export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});

export type RegisterDto = z.infer<typeof registerSchema>;
export type LoginDto = z.infer<typeof loginSchema>;

export interface AuthTokenResponse {
  accessToken: string;
}
