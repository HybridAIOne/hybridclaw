import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as yauzl from 'yauzl';

export const CLAW_ARCHIVE_MAX_ENTRIES = 10_000;
export const CLAW_ARCHIVE_MAX_COMPRESSED_BYTES = 100 * 1024 * 1024;
export const CLAW_ARCHIVE_MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
export const CLAW_ARCHIVE_MAX_TEXT_ENTRY_BYTES = 1024 * 1024;

export interface ScannedClawArchiveEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  isDirectory: boolean;
  mode: number | null;
}

export interface ScanClawArchiveResult {
  entries: ScannedClawArchiveEntry[];
  entryNames: string[];
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  textEntries: Record<string, string>;
}

interface ArchiveValidationState {
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
}

function openZipFile(archivePath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(
      archivePath,
      {
        lazyEntries: true,
        autoClose: false,
      },
      (error, zipFile) => {
        if (error) {
          reject(error);
          return;
        }
        if (!zipFile) {
          reject(new Error(`Failed to open ZIP archive at ${archivePath}.`));
          return;
        }
        resolve(zipFile);
      },
    );
  });
}

function openZipEntryReadStream(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error) {
        reject(error);
        return;
      }
      if (!stream) {
        reject(
          new Error(
            `Failed to read ZIP entry "${entry.fileName || '<unknown>'}".`,
          ),
        );
        return;
      }
      resolve(stream);
    });
  });
}

function getZipEntryMode(entry: yauzl.Entry): number | null {
  const mode = entry.externalFileAttributes >>> 16;
  return mode > 0 ? mode : null;
}

function isZipEntrySymlink(entry: yauzl.Entry): boolean {
  const mode = getZipEntryMode(entry);
  return mode != null && (mode & 0o170000) === 0o120000;
}

function closeZipFile(zipFile: yauzl.ZipFile): void {
  try {
    zipFile.close();
  } catch {
    // best effort
  }
}

function isEncryptedEntry(entry: yauzl.Entry): boolean {
  return (entry.generalPurposeBitFlag & 0x1) !== 0;
}

function validateArchiveZipEntry(entry: yauzl.Entry): string {
  const name = validateArchiveEntryName(entry.fileName);
  if (isEncryptedEntry(entry)) {
    throw new Error(`ZIP entry "${name}" is encrypted and unsupported.`);
  }
  if (isZipEntrySymlink(entry)) {
    throw new Error(`ZIP entry "${name}" is a symlink and is not allowed.`);
  }
  return name;
}

function accumulateArchiveEntryValidation(
  state: ArchiveValidationState,
  entry: yauzl.Entry,
): void {
  state.entryCount += 1;
  state.totalCompressedBytes += entry.compressedSize;
  state.totalUncompressedBytes += entry.uncompressedSize;

  if (state.entryCount > CLAW_ARCHIVE_MAX_ENTRIES) {
    throw new Error(
      `ZIP archive exceeds the ${CLAW_ARCHIVE_MAX_ENTRIES} entry limit.`,
    );
  }
  if (state.totalCompressedBytes > CLAW_ARCHIVE_MAX_COMPRESSED_BYTES) {
    throw new Error(
      `ZIP archive exceeds the ${CLAW_ARCHIVE_MAX_COMPRESSED_BYTES} byte compressed limit.`,
    );
  }
  if (state.totalUncompressedBytes > CLAW_ARCHIVE_MAX_UNCOMPRESSED_BYTES) {
    throw new Error(
      `ZIP archive exceeds the ${CLAW_ARCHIVE_MAX_UNCOMPRESSED_BYTES} byte uncompressed limit.`,
    );
  }
}

function validateArchiveEntryName(entryName: string): string {
  const normalized = String(entryName || '').replace(/\\/g, '/');
  if (!normalized) {
    throw new Error('ZIP archive contains an empty entry path.');
  }
  if (normalized.includes('\0')) {
    throw new Error(`ZIP entry "${normalized}" contains a null byte.`);
  }
  if (normalized.startsWith('/')) {
    throw new Error(`ZIP entry "${normalized}" uses an absolute path.`);
  }
  if (/^[A-Za-z]:\//.test(normalized)) {
    throw new Error(`ZIP entry "${normalized}" uses an absolute drive path.`);
  }

  const trimmed = normalized.endsWith('/')
    ? normalized.slice(0, -1)
    : normalized;
  if (!trimmed) {
    throw new Error('ZIP archive contains an invalid root directory entry.');
  }

  for (const segment of trimmed.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(
        `ZIP entry "${normalized}" escapes the output directory.`,
      );
    }
  }
  return normalized;
}

export function resolveArchiveEntryDestination(
  outputDir: string,
  entryName: string,
): string {
  const normalized = validateArchiveEntryName(entryName);
  const trimmed = normalized.endsWith('/')
    ? normalized.slice(0, -1)
    : normalized;
  const destination = path.resolve(
    outputDir,
    ...trimmed.split('/').filter(Boolean),
  );
  const resolvedRoot = path.resolve(outputDir);
  if (
    destination !== resolvedRoot &&
    !destination.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new Error(`ZIP entry "${normalized}" resolves outside ${outputDir}.`);
  }
  return destination;
}

async function readZipEntryText(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  maxBytes: number,
): Promise<string> {
  const stream = await openZipEntryReadStream(zipFile, entry);
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  return await new Promise<string>((resolve, reject) => {
    stream.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      if (totalBytes > maxBytes) {
        stream.destroy(
          new Error(
            `ZIP entry "${entry.fileName}" exceeded the ${maxBytes} byte text read limit.`,
          ),
        );
        return;
      }
      chunks.push(buffer);
    });
    stream.on('error', reject);
    stream.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf-8'));
    });
  });
}

export async function scanClawArchive(
  archivePath: string,
  options: {
    textEntries?: string[];
    maxTextEntryBytes?: number;
  } = {},
): Promise<ScanClawArchiveResult> {
  const zipFile = await openZipFile(archivePath);
  const wantedTextEntries = new Set(
    (options.textEntries ?? []).map((entry) => validateArchiveEntryName(entry)),
  );

  return await new Promise<ScanClawArchiveResult>((resolve, reject) => {
    const entries: ScannedClawArchiveEntry[] = [];
    const textEntries: Record<string, string> = {};
    const validationState: ArchiveValidationState = {
      entryCount: 0,
      totalCompressedBytes: 0,
      totalUncompressedBytes: 0,
    };
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      closeZipFile(zipFile);
      resolve({
        entries,
        entryNames: entries.map((entry) => entry.name),
        totalCompressedBytes: validationState.totalCompressedBytes,
        totalUncompressedBytes: validationState.totalUncompressedBytes,
        textEntries,
      });
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      closeZipFile(zipFile);
      reject(error);
    };

    zipFile.on('error', fail);
    zipFile.on('end', finish);
    zipFile.on('entry', (entry) => {
      try {
        const name = validateArchiveZipEntry(entry);
        accumulateArchiveEntryValidation(validationState, entry);

        entries.push({
          name,
          compressedSize: entry.compressedSize,
          uncompressedSize: entry.uncompressedSize,
          isDirectory: name.endsWith('/'),
          mode: getZipEntryMode(entry),
        });

        if (!wantedTextEntries.has(name)) {
          zipFile.readEntry();
          return;
        }

        void readZipEntryText(
          zipFile,
          entry,
          options.maxTextEntryBytes ?? CLAW_ARCHIVE_MAX_TEXT_ENTRY_BYTES,
        )
          .then((text) => {
            textEntries[name] = text;
            zipFile.readEntry();
          })
          .catch(fail);
      } catch (error) {
        fail(error);
      }
    });

    zipFile.readEntry();
  });
}

async function extractZipEntry(
  zipFile: yauzl.ZipFile,
  entry: yauzl.Entry,
  outputDir: string,
  mode: number,
): Promise<void> {
  const destination = resolveArchiveEntryDestination(outputDir, entry.fileName);
  if (entry.fileName.endsWith('/')) {
    fs.mkdirSync(destination, { recursive: true });
    return;
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const tempPath = `${destination}.tmp-${randomUUID()}`;
  const readStream = await openZipEntryReadStream(zipFile, entry);
  let bytesRead = 0;

  readStream.on('data', (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytesRead += buffer.length;
    // Equality is allowed here. The final exact-size check below separately
    // rejects truncated streams; this guard is only for streamed overflows.
    if (bytesRead > entry.uncompressedSize) {
      readStream.destroy(
        new Error(
          `ZIP entry "${entry.fileName}" expanded beyond its declared size.`,
        ),
      );
    }
  });

  try {
    await pipeline(readStream, fs.createWriteStream(tempPath, { mode }));
    // Catch short reads after the stream ends; the overflow guard above already
    // rejected any entry that produced more data than declared.
    if (bytesRead !== entry.uncompressedSize) {
      throw new Error(
        `ZIP entry "${entry.fileName}" size mismatch (${bytesRead} != ${entry.uncompressedSize}).`,
      );
    }
    fs.chmodSync(tempPath, mode);
    fs.renameSync(tempPath, destination);
  } catch (error) {
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
}

/**
 * Extracts a ZIP below `outputDir` and nowhere else. An archive from someone
 * else must fit the size limits, and its files get plain permissions.
 * `ownBackup` is for an archive HybridClaw made of its own runtime home: any
 * size, and each file keeps the permissions it was stored with, except that
 * only its owner may write it (Windows reports every file as writable by all).
 */
export async function safeExtractZip(
  archivePath: string,
  outputDir: string,
  { ownBackup = false } = {},
): Promise<void> {
  const resolvedOutputDir = path.resolve(outputDir);
  const outputParentDir = path.dirname(resolvedOutputDir);
  const outputDirExists = fs.existsSync(resolvedOutputDir);

  if (outputDirExists && fs.readdirSync(resolvedOutputDir).length > 0) {
    throw new Error(
      `ZIP extraction target "${resolvedOutputDir}" must be empty or missing.`,
    );
  }

  fs.mkdirSync(outputParentDir, { recursive: true });
  const tempOutputDir = fs.mkdtempSync(
    path.join(
      outputParentDir,
      `${path.basename(resolvedOutputDir) || 'claw-extract'}.tmp-`,
    ),
  );

  const zipFile = await openZipFile(archivePath);
  try {
    await new Promise<void>((resolve, reject) => {
      const validationState: ArchiveValidationState = {
        entryCount: 0,
        totalCompressedBytes: 0,
        totalUncompressedBytes: 0,
      };
      let settled = false;

      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };

      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      zipFile.on('error', fail);
      zipFile.on('end', finish);
      zipFile.on('entry', (entry) => {
        try {
          validateArchiveZipEntry(entry);
          if (!ownBackup) {
            accumulateArchiveEntryValidation(validationState, entry);
          }
          const mode = ownBackup
            ? (getZipEntryMode(entry) ?? 0) & 0o755 || 0o600
            : 0o644;
          void extractZipEntry(zipFile, entry, tempOutputDir, mode)
            .then(() => {
              zipFile.readEntry();
            })
            .catch(fail);
        } catch (error) {
          fail(error);
        }
      });

      zipFile.readEntry();
    });
  } catch (error) {
    fs.rmSync(tempOutputDir, { recursive: true, force: true });
    closeZipFile(zipFile);
    throw error;
  }

  closeZipFile(zipFile);
  if (outputDirExists) {
    fs.rmdirSync(resolvedOutputDir);
  }
  fs.renameSync(tempOutputDir, resolvedOutputDir);
}
