/**
 * Base URL of the NestJS api. Server-only: the web app talks to the api from Server Actions
 * and Server Components, so the browser never calls the api directly (no CORS, the token
 * stays in an httpOnly cookie).
 */
export const API_URL = process.env.API_URL ?? 'http://localhost:4000';
