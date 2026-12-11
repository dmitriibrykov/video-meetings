import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

/** The authenticated user, taken from the access token by `JwtAuthGuard`. */
export interface AuthUser {
  id: string;
  email: string;
}

export interface AuthenticatedRequest {
  headers: { authorization?: string };
  user?: AuthUser;
}

/** Injects the user set by `JwtAuthGuard`; use only on routes protected by it. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUser => {
    const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!user) {
      throw new Error('CurrentUser used on a route without JwtAuthGuard');
    }
    return user;
  },
);
