/**
 * Uploaded-media cache — the bounded local store for untrusted inbound files.
 * Runtime paths remain stable across host and container modes, and incomplete
 * streamed writes are never exposed. It does not decide transport allowlists.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  EML_FILE_EXTENSION,
  EML_MIME_TYPE,
  normalizeMimeType,
} from '@hybridclaw/shared/media-kind';
import { readString } from '@hybridclaw/shared/primitive-values';
import * as config from '../config/config.js';
import { logger } from '../logger.js';
import type { MediaContextItem } from '../types/container.js';

export const UPLOADED_MEDIA_CACHE_ROOT_DISPLAY = '/uploaded-media-cache';
export const UPLOADED_MEDIA_CACHE_LIMIT_ERROR =
  'uploaded_media_cache_limit_exceeded';

const UPLOADED_MEDIA_CACHE_DIR_MODE = 0o700;
const UPLOADED_MEDIA_CACHE_FILE_MODE = 0o644;
const UPLOADED_MEDIA_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const UPLOADED_MEDIA_CACHE_CLEANUP_MIN_INTERVAL_MS = 5 * 60 * 1_000;
// Past this the oldest files go before their day is up, so that no sender,
// however many files it may send, fills the disk.
const UPLOADED_MEDIA_CACHE_MAX_BYTES = 5 * 1024 * 1024 * 1024;
const PARTIAL_FILE_MARKER = '.part-';
const MAX_SANITIZED_FILENAME_CHARS = 80;
const INVALID_FILENAME_CHARS_RE = /[^\p{L}\p{N}._-]+/gu;

const MIME_EXTENSION_MAP: Record<string, string> = {
  'application/json': '.json',
  'application/pdf': '.pdf',
  'application/vnd.ms-outlook': '.msg',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':
    '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    '.docx',
  'application/x-zip-compressed': '.zip',
  'application/zip': '.zip',
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
  [EML_MIME_TYPE]: EML_FILE_EXTENSION,
  'text/csv': '.csv',
  'text/html': '.html',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'text/xml': '.xml',
};

let cleanupPromise: Promise<void> | null = null;
let lastCleanupStartedAt = 0;
let cachedUploadedMediaCacheDirDataDir: string | null = null;
let cachedUploadedMediaCacheDir: string | null = null;

function getUploadedMediaCacheDir(): string | null {
  const dataDir = readString(config.DATA_DIR);
  if (dataDir === cachedUploadedMediaCacheDirDataDir) {
    return cachedUploadedMediaCacheDir;
  }
  cachedUploadedMediaCacheDirDataDir = dataDir;
  cachedUploadedMediaCacheDir = dataDir
    ? path.resolve(path.join(dataDir, 'uploaded-media-cache'))
    : null;
  return cachedUploadedMediaCacheDir;
}

export function resolveUploadedMediaCacheHostDir(): string {
  const cacheDir = getUploadedMediaCacheDir();
  if (!cacheDir) {
    throw new Error('uploaded_media_cache_dir_unavailable');
  }
  return cacheDir;
}

function normalizeUploadedMediaPathForContainer(
  hostPath: string,
): string | null {
  const cacheDir = getUploadedMediaCacheDir();
  if (!cacheDir) return null;
  const relative = path.relative(cacheDir, hostPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return null;
  }
  return `${UPLOADED_MEDIA_CACHE_ROOT_DISPLAY}/${relative.replace(/\\/g, '/')}`;
}

export function normalizeUploadedMediaPathForRuntime(
  hostPath: string,
): string | null {
  if (config.CONTAINER_SANDBOX_MODE === 'host') {
    return hostPath;
  }
  return normalizeUploadedMediaPathForContainer(hostPath);
}

// Index loops, not an anchored regex: `[-_.]+$` rescans a long punctuation run
// from every start position, which is quadratic on an untrusted filename.
function trimFilenamePunctuation(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && '-_.'.includes(value[start])) start += 1;
  while (end > start && '-_.'.includes(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

export function sanitizeFilenameSegment(value: string): string {
  return trimFilenamePunctuation(
    value
      .normalize('NFKC')
      .trim()
      .replace(INVALID_FILENAME_CHARS_RE, '-')
      .replace(/-+/g, '-')
      .replace(/\.{2,}/g, '.'),
  );
}

export function sanitizeUploadedMediaFilename(
  name: string,
  mimeType?: string | null,
): string {
  const baseName = path.basename(name.normalize('NFKC').trim() || 'upload');
  const parsed = path.parse(baseName);
  const preferredExtension =
    MIME_EXTENSION_MAP[normalizeMimeType(mimeType) || ''];
  const extensionCore = sanitizeFilenameSegment(
    (parsed.ext || preferredExtension || '').replace(/^\.+/, '').toLowerCase(),
  );
  const extension = extensionCore ? `.${extensionCore}` : '';
  const maxBaseChars = Math.max(
    1,
    MAX_SANITIZED_FILENAME_CHARS - extension.length,
  );
  const fallbackBase = 'upload'.slice(0, maxBaseChars);
  const base =
    sanitizeFilenameSegment(parsed.name).slice(0, maxBaseChars) || fallbackBase;
  return `${base}${extension}`;
}

async function enforcePathMode(filePath: string, mode: number): Promise<void> {
  try {
    await fs.promises.chmod(filePath, mode);
  } catch (error) {
    logger.debug(
      {
        error,
        filePath,
        mode: mode.toString(8),
      },
      'Best-effort uploaded media permission update failed',
    );
  }
}

async function ensureCacheDirectory(dirPath: string): Promise<void> {
  await fs.promises.mkdir(dirPath, {
    mode: UPLOADED_MEDIA_CACHE_DIR_MODE,
    recursive: true,
  });
  await enforcePathMode(dirPath, UPLOADED_MEDIA_CACHE_DIR_MODE);
}

async function pruneExpiredEntries(
  rootDir: string,
  currentDir: string,
  expiresBeforeMs: number,
  stats: { prunedDirs: number; removedFiles: number },
): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }

  for (const entry of entries) {
    const entryPath = path.join(currentDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(entryPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }

    if (stat.isSymbolicLink()) {
      try {
        await fs.promises.unlink(entryPath);
        stats.removedFiles += 1;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      continue;
    }

    if (stat.isDirectory()) {
      await pruneExpiredEntries(rootDir, entryPath, expiresBeforeMs, stats);
      continue;
    }

    if (stat.mtimeMs >= expiresBeforeMs) continue;

    try {
      await fs.promises.rm(entryPath, { force: true, recursive: false });
      stats.removedFiles += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  if (currentDir === rootDir) return;

  try {
    const remainingEntries = await fs.promises.readdir(currentDir);
    if (remainingEntries.length > 0) return;
    await fs.promises.rmdir(currentDir);
    stats.prunedDirs += 1;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTEMPTY') throw error;
  }
}

export async function cleanupUploadedMediaCache(params?: {
  nowMs?: number;
  rootDir?: string;
  ttlMs?: number;
}): Promise<void> {
  const rootDir = params?.rootDir
    ? path.resolve(params.rootDir)
    : getUploadedMediaCacheDir();
  if (!rootDir) return;
  const ttlMs =
    typeof params?.ttlMs === 'number' && Number.isFinite(params.ttlMs)
      ? Math.max(1, Math.floor(params.ttlMs))
      : UPLOADED_MEDIA_CACHE_TTL_MS;

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(rootDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isDirectory()) return;

  const expiresBeforeMs = (params?.nowMs ?? Date.now()) - ttlMs;
  const stats = { prunedDirs: 0, removedFiles: 0 };
  await pruneExpiredEntries(rootDir, rootDir, expiresBeforeMs, stats);
  if (stats.removedFiles > 0 || stats.prunedDirs > 0) {
    logger.debug(
      {
        cacheDir: rootDir,
        prunedDirs: stats.prunedDirs,
        removedFiles: stats.removedFiles,
      },
      'Uploaded media cache cleanup completed',
    );
  }
}

export function startUploadedMediaCacheCleanup(params?: {
  force?: boolean;
  nowMs?: number;
  rootDir?: string;
  ttlMs?: number;
}): Promise<void> | null {
  const now = params?.nowMs ?? Date.now();
  if (cleanupPromise) {
    return cleanupPromise;
  }
  if (
    !params?.force &&
    lastCleanupStartedAt > 0 &&
    now - lastCleanupStartedAt < UPLOADED_MEDIA_CACHE_CLEANUP_MIN_INTERVAL_MS
  ) {
    return null;
  }

  lastCleanupStartedAt = now;
  cleanupPromise = cleanupUploadedMediaCache(params)
    .catch((error) => {
      logger.warn(
        {
          cacheDir: params?.rootDir ?? getUploadedMediaCacheDir(),
          error,
        },
        'Uploaded media cache cleanup failed',
      );
    })
    .finally(() => {
      cleanupPromise = null;
    });
  return cleanupPromise;
}

interface UploadedMediaCacheTarget {
  hostPath: string;
  runtimePath: string;
  filename: string;
}

interface CachedFile {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

async function listCachedFiles(dirPath: string): Promise<CachedFile[]> {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  const files: CachedFile[] = [];
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listCachedFiles(entryPath)));
      continue;
    }
    // An upload still arriving is neither counted nor taken from its writer.
    if (!entry.isFile() || entry.name.includes(PARTIAL_FILE_MARKER)) continue;
    try {
      const stat = await fs.promises.stat(entryPath);
      files.push({
        path: entryPath,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return files;
}

async function evictOldestPastSizeLimit(newestPath: string): Promise<void> {
  const files = await listCachedFiles(resolveUploadedMediaCacheHostDir());
  let totalBytes = files.reduce((total, file) => total + file.sizeBytes, 0);
  if (totalBytes <= UPLOADED_MEDIA_CACHE_MAX_BYTES) return;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const file of files) {
    if (totalBytes <= UPLOADED_MEDIA_CACHE_MAX_BYTES) break;
    if (file.path === newestPath) continue;
    await fs.promises.rm(file.path, { force: true });
    totalBytes -= file.sizeBytes;
  }
  logger.info(
    { cacheDir: resolveUploadedMediaCacheHostDir(), totalBytes },
    'Uploaded media cache evicted its oldest files past the size limit',
  );
}

async function prepareUploadedMediaCacheTarget(params: {
  attachmentName: string;
  mimeType?: string | null;
}): Promise<UploadedMediaCacheTarget> {
  const cacheDir = resolveUploadedMediaCacheHostDir();
  const datePrefix = new Date().toISOString().slice(0, 10);
  const unique = randomUUID().slice(0, 8);
  const filename = sanitizeUploadedMediaFilename(
    params.attachmentName,
    params.mimeType,
  );
  const fileName = `${Date.now()}-${unique}-${filename}`;
  const dayDir = path.join(cacheDir, datePrefix);
  const hostPath = path.join(dayDir, fileName);

  await ensureCacheDirectory(cacheDir);
  await ensureCacheDirectory(dayDir);

  const runtimePath = normalizeUploadedMediaPathForRuntime(hostPath);
  if (!runtimePath) {
    throw new Error(`uploaded_media_cache_path_error:${hostPath}`);
  }

  return {
    hostPath,
    runtimePath,
    filename,
  };
}

export async function writeUploadedMediaCacheFile(params: {
  attachmentName: string;
  buffer: Buffer;
  mimeType?: string | null;
}): Promise<UploadedMediaCacheTarget> {
  const target = await prepareUploadedMediaCacheTarget(params);
  await fs.promises.writeFile(target.hostPath, params.buffer, {
    mode: UPLOADED_MEDIA_CACHE_FILE_MODE,
  });
  await evictOldestPastSizeLimit(target.hostPath);
  startUploadedMediaCacheCleanup();
  return target;
}

export async function writeUploadedMediaCacheStream(params: {
  attachmentName: string;
  chunks: AsyncIterable<Uint8Array>;
  maxBytes: number;
  mimeType?: string | null;
}): Promise<UploadedMediaCacheTarget & { sizeBytes: number }> {
  const maxBytes = Math.floor(params.maxBytes);
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    throw new Error('uploaded_media_cache_invalid_limit');
  }

  const target = await prepareUploadedMediaCacheTarget(params);
  const partialPath = `${target.hostPath}${PARTIAL_FILE_MARKER}${randomUUID().slice(0, 8)}`;
  let handle: Awaited<ReturnType<typeof fs.promises.open>> | null = null;
  let sizeBytes = 0;
  try {
    handle = await fs.promises.open(
      partialPath,
      'wx',
      UPLOADED_MEDIA_CACHE_FILE_MODE,
    );
    for await (const chunk of params.chunks) {
      const buffer = Buffer.from(chunk);
      if (buffer.length === 0) continue;
      sizeBytes += buffer.length;
      if (sizeBytes > maxBytes) {
        throw new Error(UPLOADED_MEDIA_CACHE_LIMIT_ERROR);
      }
      await handle.writeFile(buffer);
    }
    await handle.close();
    handle = null;
    await fs.promises.rename(partialPath, target.hostPath);
  } catch (error) {
    await handle?.close().catch(() => {});
    await fs.promises.rm(partialPath, { force: true }).catch(() => {});
    throw error;
  }

  await evictOldestPastSizeLimit(target.hostPath);
  startUploadedMediaCacheCleanup();
  return { ...target, sizeBytes };
}

export async function createUploadedMediaContextItem(params: {
  attachmentName: string;
  buffer: Buffer;
  mimeType?: string | null;
  sizeBytes?: number;
  originalUrl?: string | null;
}): Promise<MediaContextItem> {
  const normalizedMimeType = normalizeMimeType(params.mimeType);
  const { runtimePath, filename } = await writeUploadedMediaCacheFile({
    attachmentName: params.attachmentName,
    buffer: params.buffer,
    mimeType: normalizedMimeType,
  });
  const originalUrl = String(params.originalUrl || '').trim() || runtimePath;

  return {
    path: runtimePath,
    url: originalUrl,
    originalUrl,
    mimeType: normalizedMimeType,
    sizeBytes:
      typeof params.sizeBytes === 'number' && Number.isFinite(params.sizeBytes)
        ? Math.max(0, Math.floor(params.sizeBytes))
        : params.buffer.length,
    filename,
  };
}

export async function createUploadedMediaContextItemFromStream(params: {
  attachmentName: string;
  chunks: AsyncIterable<Uint8Array>;
  maxBytes: number;
  mimeType?: string | null;
  originalUrl?: string | null;
}): Promise<MediaContextItem> {
  const normalizedMimeType = normalizeMimeType(params.mimeType);
  const { runtimePath, filename, sizeBytes } =
    await writeUploadedMediaCacheStream({
      attachmentName: params.attachmentName,
      chunks: params.chunks,
      maxBytes: params.maxBytes,
      mimeType: normalizedMimeType,
    });
  const originalUrl = String(params.originalUrl || '').trim() || runtimePath;

  return {
    path: runtimePath,
    url: originalUrl,
    originalUrl,
    mimeType: normalizedMimeType,
    sizeBytes,
    filename,
  };
}
