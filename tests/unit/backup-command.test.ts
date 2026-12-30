import fs from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import * as yauzl from 'yauzl';
import { useCleanMocks, useTempDir } from '../test-utils.ts';

const makeTempDir = useTempDir('hybridclaw-backup-test-');

useCleanMocks({ resetModules: true, unstubAllEnvs: true });

function writeBaseRuntimeHome(homeDir: string): void {
  fs.mkdirSync(homeDir, { recursive: true });
  fs.writeFileSync(
    path.join(homeDir, 'config.json'),
    JSON.stringify({ version: 1, agent: 'main' }, null, 2),
    'utf-8',
  );
  fs.writeFileSync(path.join(homeDir, 'credentials.json'), '{}', 'utf-8');
  fs.mkdirSync(path.join(homeDir, 'data'), { recursive: true });
}

function writeSampleSqlite(dbPath: string): void {
  const db = new Database(dbPath);
  try {
    db.pragma('journal_mode = WAL');
    db.prepare(
      'CREATE TABLE IF NOT EXISTS backup_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)',
    ).run();
    db.prepare('INSERT INTO backup_probe (value) VALUES (?), (?)').run(
      'alpha',
      'beta',
    );
  } finally {
    db.close();
  }
}

function listZipEntries(archivePath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (error, zipFile) => {
      if (error || !zipFile) return reject(error ?? new Error('open failed'));
      const names: string[] = [];
      zipFile.on('error', reject);
      zipFile.on('end', () => resolve(names));
      zipFile.on('entry', (entry: yauzl.Entry) => {
        names.push(entry.fileName);
        zipFile.readEntry();
      });
      zipFile.readEntry();
    });
  });
}

async function loadBackupModule(homeDir: string) {
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', homeDir);
  vi.resetModules();
  return import('../../src/cli/backup-command.ts');
}

describe('createBackupArchive', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  test('creates a zip archive with manifest and runtime contents', async () => {
    const baseDir = makeTempDir();
    const homeDir = path.join(baseDir, '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    writeSampleSqlite(path.join(homeDir, 'data', 'hybridclaw.db'));

    const outputDir = makeTempDir();
    const outputPath = path.join(outputDir, 'backup.zip');

    const { createBackupArchive } = await loadBackupModule(homeDir);
    const result = await createBackupArchive({
      sourceDir: homeDir,
      outputPath,
      now: new Date('2026-04-22T10:00:00.000Z'),
    });

    expect(result.archivePath).toBe(outputPath);
    expect(fs.existsSync(outputPath)).toBe(true);
    expect(result.manifest.formatVersion).toBe(1);
    expect(result.manifest.sqliteSnapshots).toContain('data/hybridclaw.db');

    const entries = await listZipEntries(outputPath);
    expect(entries).toContain('hybridclaw-backup.json');
    expect(entries).toContain('hybridclaw/config.json');
    expect(entries).toContain('hybridclaw/credentials.json');
    expect(entries).toContain('hybridclaw/data/hybridclaw.db');
  });

  test('excludes WAL sidecars, PID files, and cache directories', async () => {
    const baseDir = makeTempDir();
    const homeDir = path.join(baseDir, '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    fs.writeFileSync(path.join(homeDir, 'data', 'hybridclaw.db-wal'), 'wal');
    fs.writeFileSync(path.join(homeDir, 'data', 'hybridclaw.db-shm'), 'shm');
    fs.writeFileSync(path.join(homeDir, 'gateway.pid'), '12345');
    fs.mkdirSync(path.join(homeDir, 'cache'), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, 'cache', 'stale.bin'),
      'should-not-be-packed',
    );
    fs.mkdirSync(path.join(homeDir, 'evals'), { recursive: true });
    fs.writeFileSync(path.join(homeDir, 'evals', 'run.log'), 'trace');

    const outputPath = path.join(makeTempDir(), 'backup.zip');
    const { createBackupArchive } = await loadBackupModule(homeDir);
    await createBackupArchive({ sourceDir: homeDir, outputPath });

    const entries = await listZipEntries(outputPath);
    expect(entries).not.toContain('hybridclaw/data/hybridclaw.db-wal');
    expect(entries).not.toContain('hybridclaw/data/hybridclaw.db-shm');
    expect(entries).not.toContain('hybridclaw/gateway.pid');
    expect(entries.some((name) => name.startsWith('hybridclaw/cache/'))).toBe(
      false,
    );
    expect(entries.some((name) => name.startsWith('hybridclaw/evals/'))).toBe(
      false,
    );
  });

  test('produces a WAL-consistent SQLite snapshot usable by better-sqlite3', async () => {
    const baseDir = makeTempDir();
    const homeDir = path.join(baseDir, '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    const dbPath = path.join(homeDir, 'data', 'hybridclaw.db');
    writeSampleSqlite(dbPath);

    const outputPath = path.join(makeTempDir(), 'backup.zip');
    const { createBackupArchive, restoreBackupArchive } =
      await loadBackupModule(homeDir);

    await createBackupArchive({ sourceDir: homeDir, outputPath });

    const restoreTarget = path.join(makeTempDir(), '.hybridclaw-restored');
    await restoreBackupArchive({
      archivePath: outputPath,
      targetDir: restoreTarget,
      force: true,
    });

    const restoredDbPath = path.join(restoreTarget, 'data', 'hybridclaw.db');
    expect(fs.existsSync(restoredDbPath)).toBe(true);

    const db = new Database(restoredDbPath, { readonly: true });
    try {
      const rows = db
        .prepare('SELECT value FROM backup_probe ORDER BY id')
        .all() as Array<{ value: string }>;
      expect(rows.map((row) => row.value)).toEqual(['alpha', 'beta']);
    } finally {
      db.close();
    }
  });
});

describe('a backup round trip', () => {
  async function roundTrip(prepare: (homeDir: string) => void) {
    const homeDir = path.join(makeTempDir(), '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    prepare(homeDir);
    const archivePath = path.join(makeTempDir(), 'backup.zip');
    fs.writeFileSync(archivePath, 'an older file', { mode: 0o644 });
    const { createBackupArchive, restoreBackupArchive } =
      await loadBackupModule(homeDir);
    const backup = await createBackupArchive({
      sourceDir: homeDir,
      outputPath: archivePath,
    });
    const targetDir = path.join(makeTempDir(), '.hybridclaw');
    await restoreBackupArchive({ archivePath, targetDir });
    return { archivePath, backup, targetDir };
  }

  const modeOf = (filePath: string) => fs.statSync(filePath).mode & 0o777;

  test('keeps the archive and the restored secrets private', async () => {
    const { archivePath, targetDir } = await roundTrip((homeDir) => {
      fs.writeFileSync(path.join(homeDir, 'master.key'), 'test-key', {
        mode: 0o600,
      });
      writeSampleSqlite(path.join(homeDir, 'data', 'hybridclaw.db'));
      fs.chmodSync(path.join(homeDir, 'data', 'hybridclaw.db'), 0o600);
      fs.writeFileSync(path.join(homeDir, 'run.sh'), 'exit 0', { mode: 0o755 });
      // What Windows reports for every file.
      fs.writeFileSync(path.join(homeDir, 'notes.md'), 'note');
      fs.chmodSync(path.join(homeDir, 'notes.md'), 0o666);
    });

    expect(modeOf(archivePath)).toBe(0o600);
    expect(modeOf(targetDir)).toBe(0o700);
    expect(modeOf(path.join(targetDir, 'master.key'))).toBe(0o600);
    expect(modeOf(path.join(targetDir, 'data', 'hybridclaw.db'))).toBe(0o600);
    expect(modeOf(path.join(targetDir, 'run.sh'))).toBe(0o755);
    expect(modeOf(path.join(targetDir, 'notes.md'))).toBe(0o644);
  });

  test('restores a home larger than a package may be', async () => {
    const size = 513 * 1024 * 1024;
    const { targetDir } = await roundTrip((homeDir) => {
      const file = path.join(homeDir, 'data', 'video.bin');
      fs.writeFileSync(file, '');
      fs.truncateSync(file, size);
    });
    expect(fs.statSync(path.join(targetDir, 'data', 'video.bin')).size).toBe(
      size,
    );
  }, 60_000);

  test('keeps workspace folders that share a name with ephemeral state', async () => {
    const { backup, targetDir } = await roundTrip((homeDir) => {
      for (const file of [
        'evals/run.log',
        'data/evals/run.log',
        'workspace/.hybridclaw-runtime/cache/page',
        'workspace/.hybridclaw-runtime/sessions/state.json',
        'workspace/evals/notes.md',
        'workspace/cache/prices.csv',
        'workspace/.git/HEAD',
        'workspace/node_modules/pkg/index.js',
      ]) {
        fs.mkdirSync(path.dirname(path.join(homeDir, file)), {
          recursive: true,
        });
        fs.writeFileSync(path.join(homeDir, file), 'content');
      }
      fs.symlinkSync('evals', path.join(homeDir, 'workspace', 'latest'));
    });

    expect(fs.readdirSync(path.join(targetDir, 'workspace')).sort()).toEqual([
      '.git',
      '.hybridclaw-runtime',
      'cache',
      'evals',
    ]);
    expect(backup.skipped).toEqual([
      'data/evals/',
      'evals/',
      'workspace/.hybridclaw-runtime/cache/',
      'workspace/latest',
      'workspace/node_modules/',
    ]);
  });

  test('restores what it can of an unusual home', async () => {
    const { backup, targetDir } = await roundTrip((homeDir) => {
      fs.rmSync(path.join(homeDir, 'credentials.json'));
      fs.renameSync(
        path.join(homeDir, 'config.json'),
        path.join(homeDir, '../dotfiles.json'),
      );
      fs.symlinkSync('../dotfiles.json', path.join(homeDir, 'config.json'));
      const workspace = path.join(homeDir, 'workspace');
      fs.mkdirSync(path.join(workspace, 'refs/tags'), { recursive: true });
      fs.symlinkSync('tags', path.join(workspace, 'refs/latest'));
      fs.writeFileSync(path.join(workspace, 'travel-journal'), 'day 1');
      fs.writeFileSync(path.join(workspace, 'old.db'), 'no database');
      writeSampleSqlite(path.join(workspace, 'damaged.db'));
      fs.truncateSync(path.join(workspace, 'damaged.db'), 4096);
    });

    expect(backup.skipped).toEqual(['config.json', 'workspace/refs/latest']);
    expect(fs.readdirSync(targetDir).sort()).toEqual(['data', 'workspace']);
    const workspace = path.join(targetDir, 'workspace');
    expect(fs.readdirSync(path.join(workspace, 'refs'))).toEqual(['tags']);
    expect(
      fs.readFileSync(path.join(workspace, 'travel-journal'), 'utf-8'),
    ).toBe('day 1');
    expect(fs.readFileSync(path.join(workspace, 'old.db'), 'utf-8')).toBe(
      'no database',
    );
    expect(fs.statSync(path.join(workspace, 'damaged.db')).size).toBe(4096);
    expect(backup.sqliteSnapshots).toEqual([]);
  });

  // macOS and Windows have no such names.
  test.runIf(process.platform === 'linux')(
    'names a file whose name is not UTF-8 as left out',
    async () => {
      const { backup } = await roundTrip((homeDir) => {
        const file = Buffer.from(`${homeDir}/R\xfcck.txt`, 'latin1');
        fs.writeFileSync(file, 'text');
      });
      expect(backup.skipped).toEqual(['R\uFFFDck.txt']);
    },
  );

  test('stops at a database that another program keeps locked', async () => {
    let lock: Database.Database | undefined;
    onTestFinished(() => {
      lock?.close();
    });
    await expect(
      roundTrip((homeDir) => {
        lock = new Database(path.join(homeDir, 'data', 'app.db'));
        lock.exec('CREATE TABLE notes (text); BEGIN EXCLUSIVE');
      }),
    ).rejects.toThrow('app.db is locked by another program');
  }, 20_000);

  test('goes on while the gateway appends to and deletes files', async () => {
    const { targetDir } = await roundTrip((homeDir) => {
      const log = path.join(homeDir, 'data', 'gateway.log');
      const old = path.join(homeDir, 'data', 'old.log');
      fs.writeFileSync(log, 'one\n');
      fs.writeFileSync(old, 'old');
      // The archive is opened after the files were listed.
      const createWriteStream = fs.createWriteStream;
      vi.spyOn(fs, 'createWriteStream').mockImplementationOnce((...args) => {
        fs.appendFileSync(log, 'two\n');
        fs.rmSync(old);
        return createWriteStream(...args);
      });
      const listed = path.join(homeDir, 'data', 'listed.log');
      const database = path.join(homeDir, 'data', 'temporary.db');
      fs.writeFileSync(listed, 'listed');
      writeSampleSqlite(database);
      const lstatSync = fs.lstatSync;
      vi.spyOn(fs, 'lstatSync').mockImplementation(((file, options) => {
        if (file === listed) fs.unlinkSync(file);
        const stats = lstatSync(file, options);
        if (file === database) fs.unlinkSync(file);
        return stats;
      }) as typeof fs.lstatSync);
    });
    expect(
      fs.readFileSync(path.join(targetDir, 'data', 'gateway.log'), 'utf-8'),
    ).toBe('one\ntwo\n');
    expect(fs.readdirSync(path.join(targetDir, 'data'))).toEqual([
      'gateway.log',
    ]);
  });

  test('a backup that fails keeps the older archive and nothing else', async () => {
    const homeDir = path.join(makeTempDir(), '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    fs.writeFileSync(path.join(homeDir, 'data', 'notes.md'), 'note');
    const outputDir = makeTempDir();
    const outputPath = path.join(outputDir, 'backup.zip');
    fs.writeFileSync(outputPath, 'an older archive');
    const { createBackupArchive } = await loadBackupModule(homeDir);
    vi.spyOn(fs.promises, 'open').mockRejectedValueOnce(
      new Error('disk failed'),
    );

    await expect(
      createBackupArchive({ sourceDir: homeDir, outputPath }),
    ).rejects.toThrow('disk failed');
    expect(fs.readdirSync(outputDir)).toEqual(['backup.zip']);
    expect(fs.readFileSync(outputPath, 'utf-8')).toBe('an older archive');
  });

  test('reports an archive that cannot be written while a file is opened', async () => {
    const homeDir = path.join(makeTempDir(), '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    const outputDir = makeTempDir();
    const { createBackupArchive } = await loadBackupModule(homeDir);
    const { createWriteStream } = fs;
    vi.spyOn(fs, 'createWriteStream').mockImplementationOnce(() =>
      createWriteStream(path.join(outputDir, 'missing', 'backup.zip')),
    );
    const { open } = fs.promises;
    vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
      await setTimeout(50);
      return open(...args);
    });

    // An unhandled rejection in between would end the process.
    await expect(
      createBackupArchive({
        sourceDir: homeDir,
        outputPath: path.join(outputDir, 'backup.zip'),
      }),
    ).rejects.toThrow('ENOENT');
    expect(fs.readdirSync(outputDir)).toEqual([]);
  });
});

describe('restoreBackupArchive', () => {
  test('refuses to overwrite an existing runtime home without --force or confirmation', async () => {
    const baseDir = makeTempDir();
    const homeDir = path.join(baseDir, '.hybridclaw');
    writeBaseRuntimeHome(homeDir);

    const outputPath = path.join(makeTempDir(), 'backup.zip');
    const { createBackupArchive, restoreBackupArchive } =
      await loadBackupModule(homeDir);
    await createBackupArchive({ sourceDir: homeDir, outputPath });

    const restoreTarget = path.join(makeTempDir(), '.hybridclaw-target');
    writeBaseRuntimeHome(restoreTarget);
    fs.writeFileSync(
      path.join(restoreTarget, 'config.json'),
      '{"preserved":true}',
      'utf-8',
    );

    await expect(
      restoreBackupArchive({
        archivePath: outputPath,
        targetDir: restoreTarget,
        confirm: () => false,
      }),
    ).rejects.toThrow(/already contains/);

    const preserved = JSON.parse(
      fs.readFileSync(path.join(restoreTarget, 'config.json'), 'utf-8'),
    );
    expect(preserved.preserved).toBe(true);
  });

  test('restores when the user confirms the overwrite', async () => {
    const baseDir = makeTempDir();
    const homeDir = path.join(baseDir, '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    fs.writeFileSync(
      path.join(homeDir, 'config.json'),
      '{"fromBackup":true}',
      'utf-8',
    );

    const outputPath = path.join(makeTempDir(), 'backup.zip');
    const { createBackupArchive, restoreBackupArchive } =
      await loadBackupModule(homeDir);
    await createBackupArchive({ sourceDir: homeDir, outputPath });

    const restoreTarget = path.join(makeTempDir(), '.hybridclaw-target');
    writeBaseRuntimeHome(restoreTarget);
    fs.writeFileSync(
      path.join(restoreTarget, 'config.json'),
      '{"old":true}',
      'utf-8',
    );

    const confirm = vi.fn().mockReturnValue(true);
    const result = await restoreBackupArchive({
      archivePath: outputPath,
      targetDir: restoreTarget,
      confirm,
    });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(result.replaced).toBe(true);
    const restoredConfig = JSON.parse(
      fs.readFileSync(path.join(restoreTarget, 'config.json'), 'utf-8'),
    );
    expect(restoredConfig.fromBackup).toBe(true);
  });

  test('rejects archives without the backup manifest', async () => {
    const yazl = await import('yazl');
    const archivePath = path.join(makeTempDir(), 'not-a-backup.zip');
    await new Promise<void>((resolve, reject) => {
      const zipFile = new yazl.ZipFile();
      const output = fs.createWriteStream(archivePath);
      output.on('close', () => resolve());
      output.on('error', reject);
      zipFile.outputStream.on('error', reject).pipe(output);
      zipFile.addBuffer(Buffer.from('hi', 'utf-8'), 'readme.txt');
      zipFile.end();
    });

    const homeDir = path.join(makeTempDir(), '.hybridclaw');
    writeBaseRuntimeHome(homeDir);
    const { restoreBackupArchive } = await loadBackupModule(homeDir);

    await expect(
      restoreBackupArchive({
        archivePath,
        targetDir: path.join(makeTempDir(), '.hybridclaw-target'),
        force: true,
      }),
    ).rejects.toThrow(/missing hybridclaw-backup\.json/);
  });
});
