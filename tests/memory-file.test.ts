import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  lockMemoryFile,
  writeMemoryFileAtomic,
} from '@hybridclaw/shared/memory-file';
import { afterEach, expect, test, vi } from 'vitest';

const directories: string[] = [];
function temporaryFile() {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'memory-transaction-'),
  );
  directories.push(directory);
  return path.join(directory, 'note.md');
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});

test('serializes read-modify-write across independent processes', async () => {
  const file = temporaryFile();
  const moduleUrl = new URL(
    '../packages/shared/src/memory-file.ts',
    import.meta.url,
  ).href;
  await Promise.all(
    Array.from(
      { length: 8 },
      (_, index) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [
              '--input-type=module',
              '-e',
              `
      import fs from 'node:fs';
      import { waitForMemoryFileLock, writeMemoryFileAtomic } from ${JSON.stringify(moduleUrl)};
      const file = process.argv[1];
      const release = await waitForMemoryFileLock(file);
      try {
        const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        await new Promise(resolve => setTimeout(resolve, 10));
        writeMemoryFileAtomic(file, before + process.argv[2] + '\\n');
      } finally { release(); }
    `,
              file,
              String(index),
            ],
            { stdio: 'pipe' },
          );
          let error = '';
          child.stderr.on('data', (chunk) => {
            error += chunk;
          });
          child.on('error', reject);
          child.on('exit', (code) =>
            code === 0 ? resolve() : reject(new Error(error)),
          );
        }),
    ),
  );
  expect(fs.readFileSync(file, 'utf8').trim().split('\n').sort()).toEqual([
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
  ]);
});

test('does not steal a held lock and permits acquisition after release', () => {
  const file = temporaryFile();
  const release = lockMemoryFile(file);
  expect(() => lockMemoryFile(file)).toThrow('Memory file is locked');
  release();
  lockMemoryFile(file)();
});

test('failed rename preserves the original and removes the temporary file', () => {
  const file = temporaryFile();
  fs.writeFileSync(file, 'original');
  vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw new Error('rename failed');
  });
  expect(() => writeMemoryFileAtomic(file, 'replacement')).toThrow(
    'rename failed',
  );
  expect(fs.readFileSync(file, 'utf8')).toBe('original');
  expect(fs.readdirSync(path.dirname(file))).toEqual(['note.md']);
});

test('atomic write keeps the existing file mode', () => {
  const file = temporaryFile();
  fs.writeFileSync(file, 'original');
  fs.chmodSync(file, 0o644);
  writeMemoryFileAtomic(file, 'replacement');
  expect(fs.statSync(file).mode & 0o777).toBe(0o644);
  expect(fs.readFileSync(file, 'utf8')).toBe('replacement');
  const fresh = path.join(path.dirname(file), 'fresh.md');
  writeMemoryFileAtomic(fresh, 'new');
  expect(fs.statSync(fresh).mode & 0o200).toBe(0o200);
  expect(fs.statSync(fresh).mode & 0o044).toBe(
    0o044 & ~(process.umask() & 0o044),
  );
});
