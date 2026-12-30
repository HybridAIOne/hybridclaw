import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const makeTempDir = useTempDir('hybridclaw-mount-security-');
useCleanMocks({
  resetModules: true,
  unmock: ['../src/config/config.js'],
});

let root: string;
let validateMount: typeof import('../src/security/mount-security.ts').validateMount;

function isCaseInsensitive(dir: string): boolean {
  const probe = path.join(dir, 'case-probe');
  fs.mkdirSync(probe);
  try {
    return fs.existsSync(path.join(dir, 'CASE-PROBE'));
  } finally {
    fs.rmdirSync(probe);
  }
}

beforeEach(async () => {
  const base = fs.realpathSync.native(makeTempDir());
  root = path.join(base, 'allowed');
  fs.mkdirSync(root);
  const allowlistPath = path.join(base, 'mount-allowlist.json');
  fs.writeFileSync(
    allowlistPath,
    JSON.stringify({
      allowedRoots: [{ path: root, allowReadWrite: true }],
      blockedPatterns: [],
    }),
  );
  vi.resetModules();
  vi.doMock('../src/config/config.js', () => ({
    MOUNT_ALLOWLIST_PATH: allowlistPath,
  }));
  ({ validateMount } = await import('../src/security/mount-security.ts'));
});

function mount(hostPath: string) {
  return validateMount({ hostPath, containerPath: 'm', readonly: false });
}

test('an ordinary directory under an allowed root mounts read-write', () => {
  fs.mkdirSync(path.join(root, 'project'));
  expect(mount(path.join(root, 'project'))).toMatchObject({
    allowed: true,
    realHostPath: path.join(root, 'project'),
    effectiveReadonly: false,
  });
});

test.each([
  ['exact', '.ssh'],
  ['upper case', '.SSH'],
  ['mixed case', '.Ssh'],
  ['long s (U+017F) folds to s', '.ſſh'],
  ['Kelvin sign (U+212A) folds to k', '.Kube'],
  ['blocked file name in another case', 'ID_ED25519'],
])(
  'a directory whose name is a blocked pattern (%s) is refused',
  (_name, dirName) => {
    // Each spelling gets its own parent, so a case-insensitive filesystem does
    // not merge them; the matcher alone must refuse each one.
    const parent = fs.mkdtempSync(path.join(root, 'p-'));
    fs.mkdirSync(path.join(parent, dirName));
    const result = mount(path.join(parent, dirName));
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('blocked pattern');
  },
);

test('a case variant of a blocked directory is refused by its on-disk name', () => {
  fs.mkdirSync(path.join(root, '.ssh'));
  fs.writeFileSync(path.join(root, '.ssh', 'key'), 'PRIVATE');
  for (const spelling of ['.SSH', '.Ssh', '.ſſh']) {
    expect(mount(path.join(root, spelling)).allowed).toBe(false);
  }
});

test('the mounted path is the on-disk spelling, not the typed one', () => {
  fs.mkdirSync(path.join(root, 'project'));
  const typed = path.join(root, 'PROJECT');
  if (!isCaseInsensitive(root)) {
    expect(mount(typed).allowed).toBe(false);
    return;
  }
  expect(mount(typed)).toMatchObject({
    allowed: true,
    realHostPath: path.join(root, 'project'),
  });
});

test('pattern metacharacters match literally', () => {
  // `.env` must not act as the regex "any char + env".
  fs.mkdirSync(path.join(root, 'xenv'));
  expect(mount(path.join(root, 'xenv')).allowed).toBe(true);
  fs.mkdirSync(path.join(root, 'app.ENV'));
  expect(mount(path.join(root, 'app.ENV')).allowed).toBe(false);
});
