import { createHmac, randomUUID } from 'node:crypto';

export const HOSTED_TEST_AUDIENCE = 'https://console.example.com';
export const HOSTED_TEST_ISSUER = 'https://127.0.0.1:9';

export function createHostedLaunchForm(
  secret: string,
  actions: string,
  next?: string,
): URLSearchParams {
  const segment = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = segment({
    typ: 'launch',
    aud: HOSTED_TEST_AUDIENCE,
    sub: 'operator@example.com',
    jti: randomUUID(),
    exp: now + 60,
    session_exp: now + 600,
    actions,
  });
  const unsigned = `${segment({ alg: 'HS256', typ: 'JWT' })}.${payload}`;
  const signature = createHmac('sha256', secret)
    .update(unsigned)
    .digest('base64url');
  const form = new URLSearchParams({ token: `${unsigned}.${signature}` });
  if (next) form.set('next', next);
  return form;
}
