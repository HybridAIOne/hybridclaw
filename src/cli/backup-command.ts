import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { pipeline } from 'node:stream/promises';
import { errorMessage } from '@hybridclaw/shared/errors';
import Database from 'better-sqlite3';
import * as yauzl from 'yauzl';
import * as yazl from 'yazl';
import {
  resolveArchiveEntryDestination,
  safeExtractZip,
} from '../agents/claw-security.js';
import { DEFAULT_RUNTIME_HOME_DIR } from '../config/runtime-paths.js';

function normalizeArgs(args: string[]): string[] {
  return args.map((arg) => arg.trim()).filter(Boolean);
}

const BACKUP_MANIFEST_FILE = 'hybridclaw-backup.json';
const BACKUP_PAYLOAD_ROOT = 'hybridclaw';
const BACKUP_FORMAT_VERSION = 1;
// The one file every home has: without a stored secret there is no
// credentials.json.
const BACKUP_MARKER_FILE = `${BACKUP_PAYLOAD_ROOT}/config.json`;

// By place, not by name: an agent's workspace may hold a folder called `evals`
// or `cache`, which is the user's work.
const EXCLUDED_DIRECTORIES = [
  /^(\.git|cache|container-image-state|migration-backups)$/,
  /^(data\/)?evals$/,
  /\/\.hybridclaw-runtime\/(cache|npm-cache|ms-playwright)$/,
  /(^|\/)node_modules$/,
];
const EXCLUDED_BASENAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'gateway.pid',
  'cron.pid',
]);
const SQLITE_SIDECAR_RE = /\.(db|sqlite3?)-(shm|wal|journal)$/i;
const MAX_LISTED_SKIPPED = 10;
const SQLITE_SUFFIXES = ['.db', '.sqlite', '.sqlite3'];

interface BackupManifest {
  formatVersion: number;
  createdAt: string;
  hostname: string;
  platform: string;
  sourceRoot: string;
  entries: number;
  sqliteSnapshots: string[];
}

interface CollectedFile {
  absolutePath: string;
  relativePath: string;
  isSqlite: boolean;
  mode: number;
  mtime: Date;
}

interface CollectedHome {
  files: CollectedFile[];
  emptyDirectories: string[];
  skipped: string[];
}

function isSqliteFile(name: string): boolean {
  const lower = name.toLowerCase();
  return SQLITE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function collectBackupFiles(rootDir: string): CollectedHome {
  const files: CollectedFile[] = [];
  const emptyDirectories: string[] = [];
  const skipped: string[] = [];
  const stack: string[] = [''];

  while (stack.length > 0) {
    const relativeDir = stack.pop();
    if (relativeDir == null) continue;
    const absoluteDir = relativeDir ? path.join(rootDir, relativeDir) : rootDir;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absoluteDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (relativeDir && entries.length === 0) emptyDirectories.push(relativeDir);
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      if (EXCLUDED_BASENAMES.has(entry.name) || entry.name.startsWith('.tmp-'))
        continue;
      const relativePath = relativeDir
        ? path.posix.join(relativeDir, entry.name)
        : entry.name;
      const absolutePath = path.join(absoluteDir, entry.name);
      const stats = fs.lstatSync(absolutePath, { throwIfNoEntry: false });
      if (!stats) continue;
      if (stats.isSymbolicLink()) {
        skipped.push(relativePath);
        continue;
      }
      if (stats.isDirectory()) {
        if (EXCLUDED_DIRECTORIES.some((place) => place.test(relativePath))) {
          skipped.push(`${relativePath}/`);
        } else {
          stack.push(relativePath);
        }
        continue;
      }
      if (!stats.isFile() || SQLITE_SIDECAR_RE.test(entry.name)) continue;
      files.push({
        absolutePath,
        relativePath,
        isSqlite: isSqliteFile(entry.name),
        mode: stats.mode,
        mtime: stats.mtime,
      });
    }
  }

  files.sort((left, right) =>
    left.relativePath.localeCompare(right.relativePath),
  );
  return { files, emptyDirectories, skipped: skipped.sort() };
}

function timestampSuffix(now: Date): string {
  const pad = (value: number): string => value.toString().padStart(2, '0');
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
}

async function snapshotSqliteDatabase(
  sourcePath: string,
  destinationPath: string,
): Promise<void> {
  const db = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destinationPath);
  } finally {
    db.close();
  }
}

async function writeZipArchive(
  outputPath: string,
  manifest: BackupManifest,
  { files, emptyDirectories }: CollectedHome,
  sqliteSnapshots: Map<string, string>,
): Promise<void> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  // It holds every secret and the key to them. An older file at this path
  // stays until the new one is complete, then goes with its permissions.
  const partialPath = `${outputPath}.partial-${randomUUID().slice(0, 8)}`;
  const zipFile = new yazl.ZipFile();
  const stop = new AbortController();
  const written = pipeline(
    zipFile.outputStream,
    fs.createWriteStream(partialPath, { flags: 'wx', mode: 0o600 }),
    { signal: stop.signal },
  );
  // It may fail while a file below is being opened; the loop awaits it next.
  written.catch(() => {});
  let input: fs.ReadStream | null = null;
  try {
    zipFile.addBuffer(
      Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf-8'),
      BACKUP_MANIFEST_FILE,
    );
    for (const directory of emptyDirectories) {
      zipFile.addEmptyDirectory(
        path.posix.join(BACKUP_PAYLOAD_ROOT, directory),
      );
    }
    // One at a time and without a size: a running gateway appends to its logs
    // and deletes files meanwhile.
    for (const { absolutePath, relativePath, mode, mtime } of files) {
      input = await openIfPresent(
        sqliteSnapshots.get(relativePath) ?? absolutePath,
      );
      if (!input) continue;
      zipFile.addReadStream(
        input,
        path.posix.join(BACKUP_PAYLOAD_ROOT, relativePath),
        { mode, mtime },
      );
      await Promise.race([written, once(input, 'close')]);
    }
    zipFile.end();
    await written;
    fs.renameSync(partialPath, outputPath);
  } catch (error) {
    input?.destroy();
    stop.abort();
    await written.catch(() => {});
    fs.rmSync(partialPath, { force: true });
    throw error;
  }
}

async function openIfPresent(filePath: string): Promise<fs.ReadStream | null> {
  try {
    return (await fs.promises.open(filePath)).createReadStream();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export interface CreateBackupOptions {
  sourceDir?: string;
  outputPath?: string;
  now?: Date;
}

export interface CreateBackupResult {
  archivePath: string;
  manifest: BackupManifest;
  entryCount: number;
  sqliteSnapshots: string[];
  /** Links and folders left out, relative to the runtime home. */
  skipped: string[];
}

export async function createBackupArchive(
  options: CreateBackupOptions = {},
): Promise<CreateBackupResult> {
  const sourceDir = path.resolve(options.sourceDir ?? DEFAULT_RUNTIME_HOME_DIR);
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`HybridClaw runtime home not found: ${sourceDir}`);
  }
  const sourceStats = fs.statSync(sourceDir);
  if (!sourceStats.isDirectory()) {
    throw new Error(`HybridClaw runtime home is not a directory: ${sourceDir}`);
  }

  const now = options.now ?? new Date();
  const defaultName = `hybridclaw-backup-${timestampSuffix(now)}.zip`;
  const archivePath = path.resolve(
    options.outputPath ?? path.join(process.cwd(), defaultName),
  );

  const home = collectBackupFiles(sourceDir);
  const { files, skipped } = home;
  if (files.length === 0) {
    throw new Error(
      `HybridClaw runtime home at ${sourceDir} contained no files to back up.`,
    );
  }

  const snapshotDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'hybridclaw-backup-'),
  );
  const sqliteSnapshots = new Map<string, string>();
  try {
    for (const file of files) {
      if (!file.isSqlite) continue;
      const snapshotName = `${file.relativePath.replace(/[\\/]/g, '_')}-${randomUUID().slice(0, 8)}.db`;
      const snapshotPath = path.join(snapshotDir, snapshotName);
      try {
        await snapshotSqliteDatabase(file.absolutePath, snapshotPath);
      } catch (error) {
        // Another program's `.db` file is copied as it is; one deleted since
        // the listing is left out.
        if ((error as { code?: unknown }).code === 'SQLITE_NOTADB') continue;
        if (!fs.existsSync(file.absolutePath)) continue;
        throw error;
      }
      sqliteSnapshots.set(file.relativePath, snapshotPath);
    }

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: now.toISOString(),
      hostname: os.hostname(),
      platform: process.platform,
      sourceRoot: sourceDir,
      entries: files.length,
      sqliteSnapshots: [...sqliteSnapshots.keys()].sort((left, right) =>
        left.localeCompare(right),
      ),
    };

    await writeZipArchive(archivePath, manifest, home, sqliteSnapshots);

    return {
      archivePath,
      manifest,
      entryCount: files.length,
      sqliteSnapshots: manifest.sqliteSnapshots,
      skipped,
    };
  } finally {
    fs.rmSync(snapshotDir, { recursive: true, force: true });
  }
}

function openBackupZip(archivePath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(
      archivePath,
      { lazyEntries: true, autoClose: false },
      (error, zipFile) => {
        if (error) return reject(error);
        if (!zipFile) {
          return reject(
            new Error(`Failed to open backup archive at ${archivePath}.`),
          );
        }
        resolve(zipFile);
      },
    );
  });
}

function readBackupManifestText(zipFile: yauzl.ZipFile): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let found = false;

    const closeQuietly = (): void => {
      try {
        zipFile.close();
      } catch {
        // Best-effort: the zip file may already be closed.
      }
    };

    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      closeQuietly();
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      closeQuietly();
      reject(error);
    };

    zipFile.on('error', fail);
    zipFile.on('end', () => {
      if (!found) {
        fail(
          new Error(
            `Archive is missing ${BACKUP_MANIFEST_FILE}; not a HybridClaw backup.`,
          ),
        );
      }
    });
    zipFile.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName !== BACKUP_MANIFEST_FILE) {
        zipFile.readEntry();
        return;
      }
      found = true;
      zipFile.openReadStream(entry, (error, stream) => {
        if (error || !stream) {
          fail(error ?? new Error('Failed to read backup manifest.'));
          return;
        }
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        stream.on('error', fail);
        stream.on('end', () => {
          finish(Buffer.concat(chunks).toString('utf-8'));
        });
      });
    });

    zipFile.readEntry();
  });
}

function parseBackupManifest(raw: string): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Backup manifest is not valid JSON: ${errorMessage(error)}`,
    );
  }
  if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Backup manifest is not a JSON object.');
  }
  const manifest = parsed as Partial<BackupManifest>;
  if (manifest.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new Error(
      `Unsupported backup format version: ${manifest.formatVersion}. Expected ${BACKUP_FORMAT_VERSION}.`,
    );
  }
  return manifest as BackupManifest;
}

export interface RestoreBackupOptions {
  archivePath: string;
  targetDir?: string;
  force?: boolean;
  confirm?: (details: {
    targetDir: string;
    existingEntries: number;
    manifest: BackupManifest;
  }) => Promise<boolean> | boolean;
}

export interface RestoreBackupResult {
  archivePath: string;
  targetDir: string;
  manifest: BackupManifest;
  replaced: boolean;
}

export async function restoreBackupArchive(
  options: RestoreBackupOptions,
): Promise<RestoreBackupResult> {
  const archivePath = path.resolve(options.archivePath);
  if (!fs.existsSync(archivePath)) {
    throw new Error(`Backup archive not found: ${archivePath}`);
  }
  const targetDir = path.resolve(options.targetDir ?? DEFAULT_RUNTIME_HOME_DIR);

  const manifestZip = await openBackupZip(archivePath);
  const manifestText = await readBackupManifestText(manifestZip);
  const manifest = parseBackupManifest(manifestText);

  const targetExists = fs.existsSync(targetDir);
  let existingEntries = 0;
  if (targetExists) {
    const targetStats = fs.lstatSync(targetDir);
    if (targetStats.isSymbolicLink()) {
      let resolvedTargetStats: fs.Stats;
      try {
        resolvedTargetStats = fs.statSync(targetDir);
      } catch {
        throw new Error(
          `Restore target exists but is a broken symlink, not a directory: ${targetDir}`,
        );
      }
      if (!resolvedTargetStats.isDirectory()) {
        throw new Error(
          `Restore target exists but is not a directory: ${targetDir}`,
        );
      }
    } else if (!targetStats.isDirectory()) {
      throw new Error(
        `Restore target exists but is not a directory: ${targetDir}`,
      );
    }
    existingEntries = fs
      .readdirSync(targetDir)
      .filter((name) => !name.startsWith('.tmp-')).length;
  }

  const willOverwrite = targetExists && existingEntries > 0;
  if (willOverwrite && !options.force) {
    const confirmed = options.confirm
      ? await options.confirm({
          targetDir,
          existingEntries,
          manifest,
        })
      : false;
    if (!confirmed) {
      throw new Error(
        `HybridClaw runtime home at ${targetDir} already contains ${existingEntries} entr${existingEntries === 1 ? 'y' : 'ies'}. Re-run with --force or confirm the prompt to replace it.`,
      );
    }
  }

  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = fs.mkdtempSync(
    path.join(parentDir, `${path.basename(targetDir)}.restore-`),
  );

  try {
    const extractionDir = path.join(stagingDir, 'extract');
    await safeExtractZip(archivePath, extractionDir, { ownBackup: true });

    const extractedPayloadDir = path.join(extractionDir, BACKUP_PAYLOAD_ROOT);
    if (!fs.existsSync(extractedPayloadDir)) {
      throw new Error(
        `Backup archive is missing the ${BACKUP_PAYLOAD_ROOT}/ payload directory.`,
      );
    }
    if (
      !fs.existsSync(
        resolveArchiveEntryDestination(extractionDir, BACKUP_MARKER_FILE),
      )
    ) {
      throw new Error(
        `Backup archive is missing required marker file ${BACKUP_MARKER_FILE}.`,
      );
    }

    fs.chmodSync(extractedPayloadDir, 0o700);

    let backupOfExisting = '';
    if (targetExists) {
      backupOfExisting = `${targetDir}.pre-restore-${randomUUID().slice(0, 8)}`;
      fs.renameSync(targetDir, backupOfExisting);
    }
    try {
      fs.renameSync(extractedPayloadDir, targetDir);
    } catch (error) {
      if (backupOfExisting && fs.existsSync(backupOfExisting)) {
        fs.renameSync(backupOfExisting, targetDir);
      }
      throw error;
    }
    if (backupOfExisting) {
      fs.rmSync(backupOfExisting, { recursive: true, force: true });
    }

    return {
      archivePath,
      targetDir,
      manifest,
      replaced: willOverwrite,
    };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function parseRestoreArgs(args: string[]): {
  archivePath: string;
  force: boolean;
} {
  let archivePath = '';
  let force = false;
  for (const arg of args) {
    if (arg === '--force' || arg === '-f') {
      force = true;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown backup restore flag: ${arg}`);
    }
    if (archivePath) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    archivePath = arg;
  }
  if (!archivePath) {
    throw new Error(
      'Usage: `hybridclaw backup restore <archive.zip> [--force]`',
    );
  }
  return { archivePath, force };
}

function parseCreateArgs(args: string[]): { outputPath: string | null } {
  let outputPath: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] || '';
    if (arg === '--output' || arg === '-o') {
      const next = args[i + 1];
      if (!next) {
        throw new Error(
          'Missing value for `--output`. Use `hybridclaw backup --output <path>`.',
        );
      }
      outputPath = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--output=')) {
      outputPath = arg.slice('--output='.length);
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown backup flag: ${arg}`);
    }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  return { outputPath };
}

async function confirmRestoreInteractive(details: {
  targetDir: string;
  existingEntries: number;
  manifest: BackupManifest;
}): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return false;
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    console.log(`Target: ${details.targetDir}`);
    console.log(
      `Existing entries: ${details.existingEntries} (will be replaced).`,
    );
    console.log(
      `Archive created: ${details.manifest.createdAt} on ${details.manifest.hostname}`,
    );
    const answer = (
      await rl.question('Overwrite existing HybridClaw installation? [y/N] ')
    )
      .trim()
      .toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export async function handleBackupCommand(args: string[]): Promise<void> {
  const normalized = normalizeArgs(args);
  const help = await import('./help.js');
  if (help.isHelpRequest(normalized)) {
    help.printBackupUsage();
    return;
  }

  const sub = (normalized[0] || '').toLowerCase();
  if (sub === 'restore') {
    const { archivePath, force } = parseRestoreArgs(normalized.slice(1));
    const result = await restoreBackupArchive({
      archivePath,
      force,
      confirm: force ? undefined : confirmRestoreInteractive,
    });
    console.log(`Restored HybridClaw runtime home from ${result.archivePath}.`);
    console.log(`Target: ${result.targetDir}`);
    console.log(
      `Archive created: ${result.manifest.createdAt} on ${result.manifest.hostname} (${result.manifest.platform}).`,
    );
    if (result.replaced) {
      console.log('Previous runtime home was replaced.');
    }
    return;
  }

  const { outputPath } = parseCreateArgs(normalized);
  const result = await createBackupArchive({
    outputPath: outputPath ?? undefined,
  });
  console.log(`Created backup archive at ${result.archivePath}.`);
  console.log(
    `Entries: ${result.entryCount} (${result.sqliteSnapshots.length} SQLite snapshot${result.sqliteSnapshots.length === 1 ? '' : 's'}).`,
  );
  console.log(`Source: ${result.manifest.sourceRoot}`);
  if (result.skipped.length > 0) {
    const shown = result.skipped.slice(0, MAX_LISTED_SKIPPED).join(', ');
    const more = result.skipped.length - MAX_LISTED_SKIPPED;
    console.log(`Left out: ${shown}${more > 0 ? ` and ${more} more` : ''}.`);
  }
  console.log('The archive holds your secrets. Keep it private.');
}
