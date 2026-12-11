import { PasswordHasher } from './password-hasher.service.js';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  it('produces a salted scrypt hash that does not contain the password', async () => {
    const hash = await hasher.hash('password1');

    expect(hash).toMatch(/^scrypt\$\d+\$\d+\$\d+\$[^$]+\$[^$]+$/);
    expect(hash).not.toContain('password1');
    expect(await hasher.hash('password1')).not.toBe(hash);
  });

  it('verifies the correct password', async () => {
    const hash = await hasher.hash('password1');

    expect(await hasher.verify('password1', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hasher.hash('password1');

    expect(await hasher.verify('password2', hash)).toBe(false);
  });

  it('rejects a malformed stored hash', async () => {
    expect(await hasher.verify('password1', 'not-a-hash')).toBe(false);
  });
});
