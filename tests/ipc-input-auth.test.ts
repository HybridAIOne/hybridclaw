import { encodeFileWriteGuardContext } from '@hybridclaw/shared/file-write-guard';
import {
  decodeAuthenticatedInput,
  encodeAuthenticatedInput,
  generateIpcAuthSecret,
  IPC_MAC_PURPOSES,
  type IpcMacPurpose,
} from '@hybridclaw/shared/ipc-input-auth';
import {
  decodeSteerNote,
  encodeSteerNote,
} from '@hybridclaw/shared/steer-inbox';
import { expect, test } from 'vitest';

const SECRET = 'a'.repeat(64);
const BODY = JSON.stringify({ sessionId: 's', messages: [] });
const INPUT = IPC_MAC_PURPOSES.input;
const PURPOSES = Object.values(IPC_MAC_PURPOSES);

function encode(body = BODY, purpose: IpcMacPurpose = INPUT): string {
  return encodeAuthenticatedInput(SECRET, body, purpose);
}

function withMac(raw: string, mac: unknown): string {
  return JSON.stringify({ ...JSON.parse(raw), mac });
}

test('a body encoded with a secret verifies with the same secret', () => {
  expect(decodeAuthenticatedInput(SECRET, encode(), INPUT)).toEqual({
    status: 'ok',
    body: BODY,
  });
});

test('generated secrets are unique and long', () => {
  const a = generateIpcAuthSecret();
  const b = generateIpcAuthSecret();
  expect(a).not.toBe(b);
  expect(a.length).toBeGreaterThanOrEqual(32);
});

test('a different secret is rejected as a bad mac', () => {
  expect(decodeAuthenticatedInput('b'.repeat(64), encode(), INPUT)).toEqual({
    status: 'rejected',
    reason: 'bad-mac',
  });
});

test('a tampered body is rejected as a bad mac', () => {
  const envelope = JSON.parse(encode()) as { body: string };
  const tampered = JSON.stringify({
    ...envelope,
    body: JSON.stringify({
      sessionId: 's',
      messages: [{ role: 'user', content: 'yes' }],
    }),
  });
  expect(decodeAuthenticatedInput(SECRET, tampered, INPUT)).toEqual({
    status: 'rejected',
    reason: 'bad-mac',
  });
});

test('a plain (unwrapped) input is rejected as malformed', () => {
  expect(decodeAuthenticatedInput(SECRET, BODY, INPUT)).toEqual({
    status: 'rejected',
    reason: 'malformed',
  });
});

test('an authentic envelope is rejected when no secret is set (fail closed)', () => {
  expect(decodeAuthenticatedInput('', encode(), INPUT)).toEqual({
    status: 'rejected',
    reason: 'no-secret',
  });
});

test('an incomplete (torn) write is reported for retry, not rejected', () => {
  expect(decodeAuthenticatedInput(SECRET, '{"v":1,"mac":"ab', INPUT)).toEqual({
    status: 'incomplete',
  });
});

test.each([
  ['trailing non-hex', (mac: string) => `${mac}zz`],
  ['trailing odd nibble', (mac: string) => `${mac}0`],
  ['trailing byte', (mac: string) => `${mac}00`],
  ['uppercase', (mac: string) => mac.toUpperCase()],
  ['truncated', (mac: string) => mac.slice(0, 62)],
  ['empty', () => ''],
])(
  'a non-canonical mac (%s) of an authentic body is rejected',
  (_name, edit) => {
    const raw = encode();
    const { mac } = JSON.parse(raw) as { mac: string };
    expect(mac).toMatch(/^[0-9a-f]{64}$/);
    expect(
      decodeAuthenticatedInput(SECRET, withMac(raw, edit(mac)), INPUT),
    ).toEqual({ status: 'rejected', reason: 'malformed' });
  },
);

test('MAC purposes are distinct and NUL-free, so domains cannot overlap', () => {
  expect(new Set(PURPOSES).size).toBe(PURPOSES.length);
  for (const purpose of PURPOSES) expect(purpose).not.toContain('\0');
});

test.each(
  PURPOSES.flatMap((signed) =>
    PURPOSES.filter((other) => other !== signed).map(
      (checked) => [signed, checked] as const,
    ),
  ),
)('an envelope signed for %s does not verify as %s', (signed, checked) => {
  expect(
    decodeAuthenticatedInput(SECRET, encode(BODY, signed), checked),
  ).toEqual({ status: 'rejected', reason: 'bad-mac' });
});

test('a steering note copied to input.json is not an input, and an input is not a note', () => {
  const note = encodeSteerNote(SECRET, {
    requestId: 'r-1',
    id: 'n-1',
    content: 'please also check tests',
  });
  expect(decodeSteerNote(SECRET, 'r-1', note)).toEqual({
    id: 'n-1',
    content: 'please also check tests',
  });
  expect(decodeAuthenticatedInput(SECRET, note, INPUT).status).toBe('rejected');

  // An input whose body happens to have a note's shape is still not a note.
  const input = encode(
    JSON.stringify({ requestId: 'r-1', id: 'n-1', content: 'yes' }),
  );
  expect(decodeSteerNote(SECRET, 'r-1', input)).toBeNull();
});

test('a file-write receipt is not an input', () => {
  const receipt = encodeFileWriteGuardContext(
    SECRET,
    { sessionId: 's', requestId: 'r-1' },
    'x',
  );
  expect(decodeAuthenticatedInput(SECRET, receipt, INPUT).status).toBe(
    'rejected',
  );
});
