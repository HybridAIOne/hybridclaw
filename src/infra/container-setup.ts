import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from '@hybridclaw/shared/errors';
import { APP_VERSION, CONTAINER_IMAGE } from '../config/config.js';
import { DEFAULT_RUNTIME_HOME_DIR } from '../config/runtime-paths.js';
import { isRecord } from '../utils/type-guards.js';
import { createBuildProgress } from './build-progress.js';
import { startProgressIndicator } from './progress-indicator.js';

export type ContainerRebuildPolicy = 'if-stale' | 'always' | 'never';
export type ContainerImageAcquisitionMode =
  | 'pull-only'
  | 'pull-or-build'
  | 'build-only';

interface EnsureContainerImageOptions {
  commandName?: string;
  required?: boolean;
  cwd?: string;
}

export type DockerAccessIssueKind =
  | 'missing'
  | 'permission-denied'
  | 'daemon-unavailable';

export interface DockerAccessProbeResult {
  ready: boolean;
  kind: 'ready' | DockerAccessIssueKind;
  detail: string;
}

export class DockerAccessError extends Error {
  readonly kind: DockerAccessIssueKind;
  readonly detail: string;

  constructor(kind: DockerAccessIssueKind, detail: string, message: string) {
    super(message);
    this.name = 'DockerAccessError';
    this.kind = kind;
    this.detail = detail;
  }
}

function runCommand(
  command: string,
  args: string[],
  cwd?: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    captureStdout?: boolean;
    onStderr?: (chunk: string) => void;
  },
): Promise<{ code: number | null; out?: string; err?: string }> {
  return new Promise((resolve) => {
    const captureStdout = options?.captureStdout === true;
    const proc = spawn(command, args, {
      cwd,
      env: options?.env,
      stdio: 'pipe',
    });
    let out = captureStdout ? '' : undefined;
    let err = '';
    // Under EMFILE/ENFILE spawn returns without stdio and reports via 'error'.
    proc.on('error', (error) => {
      resolve({ code: null, out, err: (error as Error).message });
    });
    proc.stdout?.on('data', (chunk) => {
      if (!captureStdout) return;
      out += chunk.toString('utf-8');
    });
    proc.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf-8');
      err += text;
      options?.onStderr?.(text);
    });
    proc.on('close', (code) => {
      resolve({ code, out, err });
    });
  });
}

function normalizeDockerDetail(
  raw: string | undefined,
  fallback: string,
): string {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^errors pretty printing info\b/i.test(line));
  if (lines.length === 0) return fallback;

  const detail = lines
    .join(' ')
    .replace(/^ERROR:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return detail || fallback;
}

function isDockerPermissionDenied(detail: string): boolean {
  return /permission denied|access denied|docker\.sock.*permission/i.test(
    detail,
  );
}

function buildDockerAccessMessage(
  commandName: string,
  issue: DockerAccessProbeResult,
): string {
  switch (issue.kind) {
    case 'missing':
      return `${commandName}: Install docker to use sandbox. Or start with --sandbox host.`;
    case 'permission-denied':
      return [
        `${commandName}: Docker is installed but the current user cannot access the Docker daemon (${issue.detail}).`,
        'Add this user to the `docker` group, start a new login shell, run `/config set container.sandboxMode host`, or set it in /admin/config.',
      ].join(' ');
    case 'daemon-unavailable':
      return [
        `${commandName}: Docker daemon not ready (${issue.detail}).`,
        'Start Docker, run `/config set container.sandboxMode host`, or set it in /admin/config to run without Docker.',
      ].join(' ');
    case 'ready':
      return `${commandName}: Docker is ready.`;
  }
}

export async function probeDockerAccess(): Promise<DockerAccessProbeResult> {
  const result = await runCommand('docker', ['info']);
  if (result.code === 0) {
    return {
      ready: true,
      kind: 'ready',
      detail: '',
    };
  }

  const detail = normalizeDockerDetail(
    result.err,
    'docker info returned a non-zero exit code.',
  );
  if (
    result.code === null &&
    /enoent|not found/i.test(normalizeDockerDetail(result.err, ''))
  ) {
    return {
      ready: false,
      kind: 'missing',
      detail,
    };
  }
  if (isDockerPermissionDenied(detail)) {
    return {
      ready: false,
      kind: 'permission-denied',
      detail,
    };
  }
  return {
    ready: false,
    kind: 'daemon-unavailable',
    detail,
  };
}

export async function containerImageExists(
  imageName: string,
): Promise<boolean> {
  const result = await runCommand('docker', ['image', 'inspect', imageName]);
  return result.code === 0;
}

function normalizeContainerVersion(value: string | undefined): string | null {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  const normalized = trimmed.replace(/^v(?=\d)/, '');
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    normalized,
  )
    ? normalized
    : null;
}

function extractVersionFromImageRef(imageRef: string): string | null {
  const trimmed = String(imageRef || '').trim();
  if (!trimmed) return null;
  const withoutDigest = trimmed.split('@', 1)[0] || '';
  const lastSlash = withoutDigest.lastIndexOf('/');
  const lastColon = withoutDigest.lastIndexOf(':');
  if (lastColon <= lastSlash) return null;
  return normalizeContainerVersion(withoutDigest.slice(lastColon + 1));
}

function normalizeContainerImageShortId(
  value: string | undefined,
): string | null {
  const trimmed = String(value || '')
    .trim()
    .replace(/^sha256:/, '');
  if (!trimmed) return null;
  return trimmed.slice(0, 12) || null;
}

export interface ContainerImageStatus {
  version: string | null;
  shortId: string | null;
}

function parseContainerImageStatus(
  inspectOutput: string | undefined,
  imageName: string,
): ContainerImageStatus {
  const fallback: ContainerImageStatus = {
    version: extractVersionFromImageRef(imageName),
    shortId: null,
  };
  let shortId: string | null = null;
  try {
    const parsed: unknown = JSON.parse(String(inspectOutput || '[]'));
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return fallback;
    }
    const imageRecord = parsed[0];
    if (!isRecord(imageRecord)) {
      return fallback;
    }

    shortId =
      typeof imageRecord.Id === 'string'
        ? normalizeContainerImageShortId(imageRecord.Id)
        : null;
    const config = isRecord(imageRecord.Config) ? imageRecord.Config : null;
    const labels = config && isRecord(config.Labels) ? config.Labels : null;
    const labelVersion =
      labels && typeof labels['org.opencontainers.image.version'] === 'string'
        ? normalizeContainerVersion(labels['org.opencontainers.image.version'])
        : null;
    if (labelVersion) return { version: labelVersion, shortId };

    const configuredVersion = extractVersionFromImageRef(imageName);
    if (configuredVersion) return { version: configuredVersion, shortId };

    const repoTags = Array.isArray(imageRecord.RepoTags)
      ? imageRecord.RepoTags
      : [];
    for (const repoTag of repoTags) {
      if (typeof repoTag !== 'string') continue;
      const version = extractVersionFromImageRef(repoTag);
      if (version) return { version, shortId };
    }
  } catch {
    return fallback;
  }
  return { version: null, shortId };
}

export async function resolveContainerImageStatus(
  imageName: string,
): Promise<ContainerImageStatus> {
  const fallback: ContainerImageStatus = {
    version: extractVersionFromImageRef(imageName),
    shortId: null,
  };
  const result = await runCommand(
    'docker',
    ['image', 'inspect', imageName],
    undefined,
    {
      captureStdout: true,
    },
  );
  if (result.code !== 0) return fallback;
  return parseContainerImageStatus(result.out, imageName);
}

export async function resolveContainerImageVersion(
  imageName: string,
): Promise<string | null> {
  const status = await resolveContainerImageStatus(imageName);
  return status.version;
}

async function pullContainerImage(imageName: string): Promise<void> {
  const result = await runCommand('docker', ['pull', imageName]);
  if (result.code !== 0) {
    throw new Error(
      result.err?.trim() ||
        `docker pull ${imageName} returned a non-zero exit code.`,
    );
  }
}

async function tagContainerImage(
  source: string,
  target: string,
): Promise<void> {
  if (source === target) return;
  const result = await runCommand('docker', ['tag', source, target]);
  if (result.code !== 0) {
    throw new Error(
      result.err?.trim() ||
        `docker tag ${source} ${target} returned a non-zero exit code.`,
    );
  }
}

async function buildContainerImage(
  cwd: string,
  imageName: string,
  onStderr: (chunk: string) => void,
): Promise<void> {
  const result = await runCommand('npm', ['run', 'build:container'], cwd, {
    onStderr,
    env: {
      ...process.env,
      BUILDKIT_PROGRESS: 'plain',
      HYBRIDCLAW_CONTAINER_IMAGE: imageName,
    },
  });
  if (result.code !== 0) {
    throw new Error(
      result.err?.trim() ||
        'npm run build:container returned a non-zero exit code.',
    );
  }
}

interface ContainerImageState {
  imageName: string;
  fingerprint: string;
  recordedAt: string;
}

const CONTAINER_FINGERPRINT_VERSION = 'v1';
const STATE_ROOT_DIR = DEFAULT_RUNTIME_HOME_DIR;
const STATE_DIRNAME = 'container-image-state';
const STATE_FILENAME = 'container-image-state.json';
const DEFAULT_CONTAINER_IMAGE = 'hybridclaw-agent';
const DEFAULT_DOCKERHUB_IMAGE = 'hybridaione/hybridclaw-agent';
const TRACKED_FILES = [
  'package.json',
  'container/Dockerfile',
  'container/Dockerfile.dockerignore',
  'container/package.json',
  'container/package-lock.json',
  'container/scripts/bundle.mjs',
];
const TRACKED_SOURCE_ROOTS = [
  'container/src',
  'packages/contracts',
  'packages/shared',
];

function isSourceCheckout(cwd: string): boolean {
  return fs.existsSync(path.join(cwd, '.git'));
}

function resolveContainerPullImages(imageName: string): string[] {
  const explicit = (process.env.HYBRIDCLAW_CONTAINER_PULL_IMAGE || '').trim();
  if (explicit) return [explicit];
  if (imageName.includes('/')) return [imageName];
  if (imageName !== DEFAULT_CONTAINER_IMAGE) return [];

  const candidates = [
    `${DEFAULT_DOCKERHUB_IMAGE}:v${APP_VERSION}`,
    `${DEFAULT_DOCKERHUB_IMAGE}:latest`,
  ];
  return Array.from(new Set(candidates));
}

export function resolveContainerImageAcquisitionMode(
  cwd: string,
  imageName: string,
): ContainerImageAcquisitionMode {
  const sourceCheckout = isSourceCheckout(cwd);
  if (!sourceCheckout) return 'pull-only';

  if ((process.env.HYBRIDCLAW_CONTAINER_PULL_IMAGE || '').trim()) {
    return 'pull-or-build';
  }
  if (imageName.includes('/')) {
    return 'pull-or-build';
  }
  if (imageName !== DEFAULT_CONTAINER_IMAGE) return 'build-only';

  // In a local checkout, published images can lag the working tree.
  return 'build-only';
}

function normalizeRebuildPolicy(
  raw: string | undefined,
): ContainerRebuildPolicy {
  const value = (raw || '').trim().toLowerCase();
  if (value === 'always') return 'always';
  if (value === 'never') return 'never';
  return 'if-stale';
}

function resolveRebuildPolicy(): ContainerRebuildPolicy {
  return normalizeRebuildPolicy(
    process.env.HYBRIDCLAW_CONTAINER_REBUILD ||
      process.env.HYBRIDCLAW_CONTAINER_REBUILD_POLICY,
  );
}

async function ensureDockerAvailable(
  commandName: string,
  required: boolean,
): Promise<boolean> {
  const result = await probeDockerAccess();
  if (result.ready) return true;

  const message = buildDockerAccessMessage(commandName, result);
  if (required) {
    throw new DockerAccessError(
      result.kind as DockerAccessIssueKind,
      result.detail,
      message,
    );
  }
  console.warn(message);
  return false;
}

function stateScopeKey(cwd: string): string {
  return createHash('sha256')
    .update(path.resolve(cwd))
    .digest('hex')
    .slice(0, 16);
}

function stateFilePath(cwd: string): string {
  return path.join(
    STATE_ROOT_DIR,
    STATE_DIRNAME,
    stateScopeKey(cwd),
    STATE_FILENAME,
  );
}

function tryParseStateFile(
  file: string,
  imageName: string,
): ContainerImageState | null {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(file, 'utf-8'),
    ) as Partial<ContainerImageState>;
    if (
      parsed &&
      parsed.imageName === imageName &&
      typeof parsed.fingerprint === 'string' &&
      parsed.fingerprint.trim() !== ''
    ) {
      return {
        imageName: parsed.imageName,
        fingerprint: parsed.fingerprint,
        recordedAt:
          typeof parsed.recordedAt === 'string' ? parsed.recordedAt : '',
      };
    }
  } catch {
    // ignore missing/invalid state
  }
  return null;
}

function readContainerImageState(
  cwd: string,
  imageName: string,
): ContainerImageState | null {
  return tryParseStateFile(stateFilePath(cwd), imageName);
}

function writeContainerImageState(
  cwd: string,
  state: ContainerImageState,
): void {
  const file = stateFilePath(cwd);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
}

function collectFilesRecursive(root: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(fullPath, out);
      continue;
    }
    if (entry.isFile()) out.push(fullPath);
  }
}

function computeContainerFingerprint(
  cwd: string,
  imageName: string,
): string | null {
  try {
    // lgtm[js/insufficient-password-hash] This digest detects changes in
    // container build inputs; it is not used to store or verify credentials.
    const hash = createHash('sha256');
    hash.update(`fingerprint-version:${CONTAINER_FINGERPRINT_VERSION}\n`);
    hash.update(`image:${imageName}\n`);
    if (fs.existsSync(path.join(cwd, '.git'))) {
      hash.update('local-checkout:true\n');
    }

    for (const rel of TRACKED_FILES) {
      const abs = path.join(cwd, rel);
      hash.update(`file:${rel}\n`);
      try {
        hash.update(fs.readFileSync(abs));
        hash.update('\n');
      } catch {
        hash.update('missing\n');
      }
    }

    const sourceFiles: string[] = [];
    for (const sourceRoot of TRACKED_SOURCE_ROOTS) {
      collectFilesRecursive(path.join(cwd, sourceRoot), sourceFiles);
    }
    sourceFiles.sort((a, b) => a.localeCompare(b));

    for (const fullPath of sourceFiles) {
      const rel = path.relative(cwd, fullPath).replace(/\\/g, '/');
      hash.update(`source:${rel}\n`);
      hash.update(fs.readFileSync(fullPath));
      hash.update('\n');
    }

    return hash.digest('hex');
  } catch {
    return null;
  }
}

function recordImageState(
  cwd: string,
  imageName: string,
  fingerprint: string | null,
): void {
  if (fingerprint) {
    writeContainerImageState(cwd, {
      imageName,
      fingerprint,
      recordedAt: new Date().toISOString(),
    });
  }
}

function ensureInteractiveAutoBuild(
  commandName: string,
  required: boolean,
  reason: string,
  hint: string,
): boolean {
  if (process.stdin.isTTY && process.stdout.isTTY) return true;
  if (required) {
    throw new Error(`${hint} ${reason}`);
  }
  console.warn(
    `${commandName}: Skipping automatic container build in non-interactive mode. ${hint}`,
  );
  return false;
}

function buildErrorWithEarlierPullFailure(
  buildError: unknown,
  lastPullError: string | null,
): unknown {
  if (!lastPullError) return buildError;
  const detail = errorMessage(buildError);
  return new Error(
    `${detail} (after a published image pull also failed: ${lastPullError})`,
  );
}

async function buildAndValidateImage(params: {
  commandName: string;
  required: boolean;
  cwd: string;
  imageName: string;
  acquisitionMode: ContainerImageAcquisitionMode;
  reason: string;
  hint: string;
  progressLabel: string;
  fingerprint: string | null;
  fallbackToExistingImage?: boolean;
}): Promise<void> {
  const {
    commandName,
    required,
    cwd,
    imageName,
    acquisitionMode,
    reason,
    hint,
    progressLabel,
    fingerprint,
    fallbackToExistingImage = false,
  } = params;

  const handleFailure = (err: unknown): void => {
    const message = errorMessage(err);
    if (fallbackToExistingImage) {
      console.warn(
        `${commandName}: Unable to refresh image automatically. Continuing with existing container image '${imageName}'.`,
      );
      console.warn(`Details: ${message}`);
      return;
    }
    if (!required) {
      const failurePrefix =
        acquisitionMode === 'pull-only'
          ? 'Unable to prepare image automatically.'
          : 'Unable to build image automatically.';
      console.warn(`${commandName}: ${failurePrefix} ${hint}`);
      console.warn(`Details: ${message}`);
      return;
    }
    throw new Error(`${hint} Details: ${message}`);
  };

  let lastPullError: string | null = null;
  if (acquisitionMode === 'pull-or-build' || acquisitionMode === 'pull-only') {
    const pullImages = resolveContainerPullImages(imageName);
    if (pullImages.length === 0) {
      return handleFailure(
        new Error(
          [
            `No pullable container image source is configured for '${imageName}'.`,
            'Packaged installs only support pulling published runtime images.',
            'Run `/config set container.image <registry/image:tag>` or set `container.image` in /admin/config.',
          ].join(' '),
        ),
      );
    }
    const indicator = startProgressIndicator(
      `${progressLabel} — downloading image…`,
    );
    try {
      for (const pullImage of pullImages) {
        try {
          await pullContainerImage(pullImage);
          await tagContainerImage(pullImage, imageName);
          recordImageState(cwd, imageName, fingerprint);
          indicator.succeed('Agent runtime ready.');
          return;
        } catch (err) {
          lastPullError = errorMessage(err);
        }
      }
    } finally {
      indicator.clear();
    }
    if (acquisitionMode === 'pull-only') {
      return handleFailure(
        new Error(
          lastPullError || 'Published container image pull attempts failed.',
        ),
      );
    }
  }

  if (
    !ensureInteractiveAutoBuild(
      commandName,
      required && !fallbackToExistingImage,
      lastPullError
        ? `${reason} Published image pull failed: ${lastPullError}`
        : reason,
      hint,
    )
  ) {
    if (fallbackToExistingImage) {
      console.warn(
        `${commandName}: Continuing with existing container image '${imageName}'.`,
      );
    }
    return;
  }

  const build = createBuildProgress();
  const indicator = startProgressIndicator(
    () => `${progressLabel} — ${build.label() || 'building image…'}`,
  );
  try {
    await buildContainerImage(cwd, imageName, build.write);
    recordImageState(cwd, imageName, fingerprint);
    indicator.succeed('Agent runtime ready.');
  } catch (buildError) {
    handleFailure(buildErrorWithEarlierPullFailure(buildError, lastPullError));
  } finally {
    indicator.clear();
  }
}

export async function ensureContainerImageReady(
  options: EnsureContainerImageOptions = {},
): Promise<void> {
  const commandName = options.commandName || 'hybridclaw';
  const required = options.required !== false;
  const cwd = options.cwd || process.cwd();
  const imageName = CONTAINER_IMAGE;
  const acquisitionMode = resolveContainerImageAcquisitionMode(cwd, imageName);
  const rebuildPolicy = resolveRebuildPolicy();
  const fingerprint = computeContainerFingerprint(cwd, imageName);
  const sourceCheckout = isSourceCheckout(cwd);
  const pullImages = resolveContainerPullImages(imageName);
  const packagedImageHint =
    pullImages.length > 0
      ? [
          'HybridClaw could not pull a published runtime image automatically.',
          'Check Docker connectivity and the published image tag, or set `container.sandboxMode` to `host` to run without Docker.',
        ].join(' ')
      : [
          'Packaged installs only support pulling published runtime images automatically.',
          'Run `/config set container.image <registry/image:tag>` or set `container.image` in /admin/config.',
        ].join(' ');

  if (!(await ensureDockerAvailable(commandName, required))) {
    return;
  }

  const exists = await containerImageExists(imageName);
  const missingImageHint = !sourceCheckout
    ? [
        `${commandName}: Required container image '${imageName}' not found.`,
        packagedImageHint,
      ].join(' ')
    : [
        `${commandName}: Required container image '${imageName}' not found.`,
        'Run `npm run build:container` in the project root to build it.',
        'HybridClaw also attempts to pull published images automatically before local build.',
      ].join(' ');
  const rebuildImageHint = !sourceCheckout
    ? [
        `${commandName}: Unable to refresh container image '${imageName}' automatically.`,
        packagedImageHint,
      ].join(' ')
    : [
        `${commandName}: Unable to rebuild container image '${imageName}' automatically.`,
        'Run `npm run build:container` in the project root to rebuild it manually.',
      ].join(' ');
  const refreshImageHint = !sourceCheckout
    ? [
        `${commandName}: Unable to refresh container image '${imageName}' automatically.`,
        packagedImageHint,
        'The existing image will be reused for now.',
      ].join(' ')
    : [
        `Run \`npm run build:container\` in the project root to refresh container image '${imageName}' manually.`,
        'The existing image will be reused for now.',
      ].join(' ');

  if (!exists) {
    await buildAndValidateImage({
      commandName,
      required,
      cwd,
      imageName,
      acquisitionMode,
      reason: 'Container image not found.',
      hint: missingImageHint,
      progressLabel: 'Setting up the agent runtime',
      fingerprint,
    });
    return;
  }

  if (rebuildPolicy === 'never') {
    if (fingerprint && !readContainerImageState(cwd, imageName)) {
      recordImageState(cwd, imageName, fingerprint);
    }
    return;
  }

  if (rebuildPolicy === 'always') {
    await buildAndValidateImage({
      commandName,
      required,
      cwd,
      imageName,
      acquisitionMode,
      reason: "Container refresh policy is 'always'.",
      hint: rebuildImageHint,
      progressLabel: 'Refreshing the agent runtime',
      fingerprint,
    });
    return;
  }

  if (!fingerprint) return;

  const state = readContainerImageState(cwd, imageName);
  if (!state) {
    recordImageState(cwd, imageName, fingerprint);
    return;
  }
  if (state.fingerprint === fingerprint) return;
  const staleImageReason = sourceCheckout
    ? 'Container sources changed since the last recorded build.'
    : 'A newer published container image may be available for this install.';

  await buildAndValidateImage({
    commandName,
    required,
    cwd,
    imageName,
    acquisitionMode,
    reason: staleImageReason,
    hint: refreshImageHint,
    progressLabel: 'Updating the agent runtime',
    fingerprint,
    fallbackToExistingImage: true,
  });
}
