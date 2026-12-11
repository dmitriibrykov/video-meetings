import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard } from './jwt-auth.guard.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';

interface FakeRequest {
  headers: Record<string, string | undefined>;
  user?: unknown;
}

function contextFor(request: FakeRequest): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('JwtAuthGuard', () => {
  const jwtService = new JwtService({ secret: SECRET });
  const guard = new JwtAuthGuard(jwtService);

  it('allows a request with a valid Bearer token and attaches the user to it', async () => {
    const token = await jwtService.signAsync({ sub: 'user-1', email: 'alice@example.com' });
    const request: FakeRequest = { headers: { authorization: `Bearer ${token}` } };

    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
    expect(request.user).toEqual({ id: 'user-1', email: 'alice@example.com' });
  });

  it('rejects a request without an Authorization header', async () => {
    await expect(guard.canActivate(contextFor({ headers: {} }))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a non-Bearer Authorization header', async () => {
    const token = await jwtService.signAsync({ sub: 'user-1', email: 'alice@example.com' });

    await expect(
      guard.canActivate(contextFor({ headers: { authorization: `Basic ${token}` } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a token signed with another secret', async () => {
    const foreign = new JwtService({ secret: 'another-secret-that-is-32-characters-long!' });
    const token = await foreign.signAsync({ sub: 'user-1', email: 'alice@example.com' });

    await expect(
      guard.canActivate(contextFor({ headers: { authorization: `Bearer ${token}` } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects an expired token', async () => {
    const token = await jwtService.signAsync(
      { sub: 'user-1', email: 'alice@example.com' },
      { expiresIn: -10 },
    );

    await expect(
      guard.canActivate(contextFor({ headers: { authorization: `Bearer ${token}` } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a malformed token', async () => {
    await expect(
      guard.canActivate(contextFor({ headers: { authorization: 'Bearer not.a.jwt' } })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
