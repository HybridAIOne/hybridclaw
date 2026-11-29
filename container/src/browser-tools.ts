/**
 * Browser handles die with a worker; durable runtime files belong to agent state.
 * User-visible artifacts stay in the execution workspace. Screenshot analysis
 * requires gateway-owned visual-data permission, independent of model capability.
 * Unlike browser providers this owns tool lifecycle and artifact placement.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { OrderReviewSchema } from '@hybridclaw/contracts/agent-io';
import { parseOptionalBoolean } from '@hybridclaw/shared/boolean-utils';
import { assertBrowserNavigationUrl } from '@hybridclaw/shared/browser-navigation';
import { BROWSER_PROFILE_CHROMIUM_ARGS } from '@hybridclaw/shared/browser-profile';
import { asRecord } from '@hybridclaw/shared/primitive-values';
import {
  detectTwoFactorChallenge,
  EXTRACT_TEXT_PREVIEW_SCRIPT,
  normalizeTwoFactorModality,
  TWO_FACTOR_SELECTOR_HINTS_SCRIPT,
  type TwoFactorDetectionResult,
} from '@hybridclaw/shared/two-factor-detection';
import {
  classifyBrowserCheckout,
  currentBrowserPage,
  hideTypedSecrets,
  pauseBrowserFramesUntilNavigation,
  recordBrowserPage,
  recordBrowserSnapshotRefs,
  resetBrowserPage,
} from './browser-checkout.js';
import { BROWSER_EVALUATE_TOOL_DEFINITION } from './browser-evaluate.js';
import {
  runBrowserTakeOver,
  TAKE_OVER_TOOL_NAME,
} from './browser-take-over.js';
import { captureAuxiliaryRuntimeContext } from './model-context.js';
import { callAuxiliaryModel } from './providers/auxiliary.js';
import { IncompleteVisionAnalysisError } from './providers/incomplete-vision-error.js';
import {
  DISCORD_MEDIA_CACHE_ROOT_DISPLAY,
  resolveMediaPath,
  resolveWorkspacePath,
  toWorkspaceRelativePath,
  WORKSPACE_ROOT,
  WORKSPACE_ROOT_DISPLAY,
  WORKSPACE_STATE_ROOT,
} from './runtime-paths.js';
import type { ToolDefinition } from './types.js';
import { type WooCheckout, wooCheckoutScript } from './woo-checkout.js';

const execFileAsync = promisify(execFile);

const BROWSER_SOCKET_ROOT = '/tmp/hybridclaw-browser';
const BROWSER_ARTIFACT_ROOT = path.join(WORKSPACE_ROOT, '.browser-artifacts');
const BROWSER_DOWNLOAD_ROOT = path.join(BROWSER_ARTIFACT_ROOT, 'downloads');
const BROWSER_DEFAULT_TIMEOUT_MS = 45_000;
const BROWSER_DOWNLOAD_TIMEOUT_MS = 120_000;
const BROWSER_CLOSE_TIMEOUT_MS = 5_000;
// Long calendars and filter forms can put their submit button beyond 12k.
const BROWSER_MAX_SNAPSHOT_CHARS = 48_000;
const TWO_FACTOR_SCREENSHOT_MAX_BYTES = 12 * 1024 * 1024;
const BROWSER_RUNTIME_ROOT = path.join(
  WORKSPACE_STATE_ROOT,
  '.hybridclaw-runtime',
);
const BROWSER_TMP_HOME = path.join(BROWSER_RUNTIME_ROOT, 'home');
const BROWSER_NPM_CACHE = path.join(BROWSER_RUNTIME_ROOT, 'npm-cache');
const BROWSER_XDG_CACHE = path.join(BROWSER_RUNTIME_ROOT, 'cache');
const BROWSER_PLAYWRIGHT_CACHE = path.join(
  BROWSER_RUNTIME_ROOT,
  'ms-playwright',
);
const BROWSER_PROFILE_ROOT = path.join(
  BROWSER_RUNTIME_ROOT,
  'browser-profiles',
);
/**
 * Browser caches and profiles in the workspace: never a file for the user.
 * BROWSER_TMP_HOME is left out: in container mode it is the agent's HOME,
 * where a reply file can land.
 */
export const BROWSER_CACHE_DIRS: readonly string[] = [
  BROWSER_NPM_CACHE,
  BROWSER_XDG_CACHE,
  BROWSER_PLAYWRIGHT_CACHE,
  BROWSER_PROFILE_ROOT,
];
const ENV_FALSEY = new Set(['0', 'false', 'no', 'off']);
const SNAPSHOT_FLAGS = ['-C', '--urls'] as const;
const BOT_DETECTION_PATTERNS = [
  'access denied',
  'blocked',
  'bot detected',
  'captcha',
  'cloudflare',
  'checking your browser',
  'just a moment',
  'verification required',
];

const EXTRACT_IMAGES_SCRIPT = `(() => {
  const images = Array.from(document.images || []);
  return images
    .map((img) => ({
      src: String(img.currentSrc || img.src || ''),
      alt: String(img.alt || ''),
      width: Number(img.naturalWidth || img.width || 0),
      height: Number(img.naturalHeight || img.height || 0),
    }))
    .filter((img) => img.src && !img.src.startsWith('data:'));
})()`;

const EXTRACT_IFRAMES_SCRIPT = `(() => {
  const frames = Array.from(document.querySelectorAll('iframe, frame'));
  return frames.map((frame, index) => ({
    index,
    id: frame.id || null,
    name: frame.getAttribute('name') || null,
    title: frame.getAttribute('title') || null,
    src: frame.getAttribute('src') || '',
  }));
})()`;

const NETWORK_TIMINGS_SCRIPT = `(() => {
  const entries = performance.getEntriesByType('resource');
  return entries
    .map((entry) => ({
      url: String(entry.name || ''),
      type: String(entry.initiatorType || 'other'),
      duration: Math.round(Number(entry.duration || 0) * 100) / 100,
      transfer_size: typeof entry.transferSize === 'number' ? entry.transferSize : null,
      start_time: Math.round(Number(entry.startTime || 0) * 100) / 100,
    }))
    .filter((entry) => entry.url);
})()`;

const CLEAR_NETWORK_TIMINGS_SCRIPT = `(() => {
  performance.clearResourceTimings();
  return true;
})()`;

const FIND_FILE_INPUT_SELECTORS_SCRIPT = `(() => {
  const selectors = [];
  const seen = new Set();
  const esc = (value) => {
    const text = String(value || '');
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') {
      return CSS.escape(text);
    }
    return text.replace(/["\\\\]/g, '\\\\$&');
  };
  const push = (selector) => {
    const normalized = String(selector || '').trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    selectors.push(normalized);
  };
  const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
  for (const input of inputs) {
    const id = input.getAttribute('id');
    if (id) push(\`#\${esc(id)}\`);

    const name = input.getAttribute('name');
    if (name) push(\`input[type="file"][name="\${esc(name)}"]\`);

    const accept = input.getAttribute('accept');
    if (accept) push(\`input[type="file"][accept="\${esc(accept)}"]\`);

    const form = input.closest('form');
    const formId = form ? form.getAttribute('id') : null;
    if (formId) {
      if (name) {
        push(\`#\${esc(formId)} input[type="file"][name="\${esc(name)}"]\`);
      }
      push(\`#\${esc(formId)} input[type="file"]\`);
    }
  }
  push('input[type="file"]');
  return selectors.slice(0, 10);
})()`;

type SnapshotMode = 'default' | 'interactive' | 'full';
type FrameTarget = {
  raw: string;
  isMain: boolean;
};
type UploadTarget = {
  raw: string;
  source: 'ref' | 'selector';
};
type ClickTarget = {
  raw: string;
  source: 'ref' | 'selector' | 'text' | 'coordinate';
  x?: number;
  y?: number;
  button?: 'left' | 'right' | 'middle';
};
type BrowserRunner = {
  cmd: string;
  prefixArgs: string[];
};

type BrowserSession = {
  sessionKey: string;
  socketDir: string;
  profileDir?: string;
  stateName?: string;
  headed: boolean;
  createdAt: number;
  lastUsedAt: number;
};

type DownloadSnapshot = {
  path: string;
  size: number;
  mtimeMs: number;
};

type NativeDownloadObserver = {
  root: string;
  requestedPath: string;
  before: Map<string, DownloadSnapshot>;
  startedAt: number;
};

const activeSessions = new Map<string, BrowserSession>();
let cachedRunner: BrowserRunner | null | undefined;
let gatewayBaseUrl = '';
let gatewayApiToken = '';
let gatewayBrowserProvider = '';
let gatewayBrowserSessionId = '';
let gatewayBrowserAgentId = '';
let browserAllowPrivateNetwork =
  String(process.env.BROWSER_ALLOW_PRIVATE_NETWORK || '').toLowerCase() ===
  'true';
const suspendedSessionByBrowserSession = new Map<string, string>();

export function setBrowserGatewayContext(
  baseUrl?: string,
  apiToken?: string,
  browserProvider?: string,
  sessionId?: string,
  agentId?: string,
  allowPrivateNetwork?: boolean,
): void {
  gatewayBaseUrl = String(baseUrl || '').trim();
  gatewayApiToken = String(apiToken || '').trim();
  gatewayBrowserProvider = String(browserProvider || '').trim();
  gatewayBrowserSessionId = String(sessionId || '').trim();
  gatewayBrowserAgentId = String(agentId || '').trim();
  if (typeof allowPrivateNetwork === 'boolean') {
    browserAllowPrivateNetwork = allowPrivateNetwork;
  }
}

function normalizeSessionKey(sessionId: string): string {
  const normalized = String(sessionId || 'default')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+/, '')
    .slice(0, 80);
  return normalized || 'default';
}

function envFlagEnabled(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return defaultValue;
  return !ENV_FALSEY.has(raw.trim().toLowerCase());
}

function deriveStableId(raw: string, maxLength = 40): string {
  const base =
    String(raw || 'default')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'default';
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 10);
  const headLength = Math.max(1, maxLength - hash.length - 1);
  return `${base.slice(0, headLength)}_${hash}`;
}

function shouldPersistProfiles(): boolean {
  return envFlagEnabled('BROWSER_PERSIST_PROFILE', true);
}

function shouldPersistSessionState(): boolean {
  return envFlagEnabled('BROWSER_PERSIST_SESSION_STATE', true);
}

function shouldLaunchHeaded(): boolean {
  return (
    envFlagEnabled('BROWSER_HEADFUL', false) ||
    envFlagEnabled('BROWSER_HEADED', false) ||
    envFlagEnabled('AGENT_BROWSER_HEADED', false)
  );
}

function resolveProfileRoot(): string {
  const configured = String(process.env.BROWSER_PROFILE_ROOT || '').trim();
  if (!configured) return ensureWritableDir(BROWSER_PROFILE_ROOT);
  const resolved = path.isAbsolute(configured)
    ? configured
    : path.resolve(WORKSPACE_ROOT, configured);
  return ensureWritableDir(resolved);
}

/**
 * Return the shared (pre-authenticated) profile directory when the gateway
 * has mounted one.  All sessions reuse this single profile so that manual
 * logins performed via `hybridclaw browser login` are available to the agent
 * without per-session isolation overhead.
 *
 * When `BROWSER_SHARED_PROFILE_DIR` is unset the function returns
 * `undefined` and the regular per-session profile logic applies.
 */
function resolveSharedProfileDir(): string | undefined {
  const dir = String(process.env.BROWSER_SHARED_PROFILE_DIR || '').trim();
  if (!dir) return undefined;
  const resolved = path.isAbsolute(dir)
    ? dir
    : path.resolve(WORKSPACE_ROOT, dir);
  try {
    return ensureWritableDir(resolved);
  } catch (err) {
    process.stderr.write(
      `[browser-tools] Warning: shared profile dir ${resolved} is not writable, falling back to per-session profile: ${err}\n`,
    );
    return undefined;
  }
}

function resolveCdpUrl(explicit?: string): string | undefined {
  const direct = String(explicit || '').trim();
  if (direct) return direct;
  const configured = String(process.env.BROWSER_CDP_URL || '').trim();
  return configured || undefined;
}

function resolveRunner(): BrowserRunner | null {
  if (cachedRunner !== undefined) {
    return cachedRunner;
  }

  const configured = String(process.env.AGENT_BROWSER_BIN || '').trim();
  if (configured) {
    cachedRunner = { cmd: configured, prefixArgs: [] };
    return cachedRunner;
  }

  const localBin = '/app/node_modules/.bin/agent-browser';
  if (fs.existsSync(localBin)) {
    cachedRunner = { cmd: localBin, prefixArgs: [] };
    return cachedRunner;
  }

  const whichAgentBrowser = spawnSync('which', ['agent-browser'], {
    encoding: 'utf-8',
  });
  if (whichAgentBrowser.status === 0 && whichAgentBrowser.stdout.trim()) {
    cachedRunner = { cmd: whichAgentBrowser.stdout.trim(), prefixArgs: [] };
    return cachedRunner;
  }

  const whichNpx = spawnSync('which', ['npx'], { encoding: 'utf-8' });
  if (whichNpx.status === 0 && whichNpx.stdout.trim()) {
    cachedRunner = {
      cmd: whichNpx.stdout.trim(),
      prefixArgs: ['--yes', 'agent-browser'],
    };
    return cachedRunner;
  }

  cachedRunner = null;
  return cachedRunner;
}

function resolveHeadedBrowserExecutable(): string | undefined {
  const configured =
    process.env.AGENT_BROWSER_HEADED_EXECUTABLE_PATH?.trim() ||
    process.env.AGENT_BROWSER_EXECUTABLE_PATH?.trim();
  if (configured) return configured;

  const chromeBin = String(process.env.CHROME_BIN || '').trim();
  if (chromeBin) return chromeBin;

  if (process.platform === 'darwin') {
    const googleChrome =
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    return fs.existsSync(googleChrome) ? googleChrome : undefined;
  }

  if (process.platform === 'linux') {
    for (const name of ['google-chrome', 'google-chrome-stable']) {
      const result = spawnSync('which', [name], { encoding: 'utf-8' });
      if (result.status === 0 && result.stdout.trim()) {
        return result.stdout.trim();
      }
    }
  }

  return undefined;
}

function resolveBrowserLaunchArgs(session: BrowserSession): string | undefined {
  const configured = String(process.env.AGENT_BROWSER_ARGS || '').trim();
  if (!session.headed) return configured || undefined;

  const configuredArgs = configured
    ? configured
        .split(/[,\n]/)
        .map((arg) => arg.trim())
        .filter(Boolean)
    : [];
  const merged = [...configuredArgs];
  const existing = new Set(merged);
  for (const arg of BROWSER_PROFILE_CHROMIUM_ARGS) {
    if (!existing.has(arg)) merged.push(arg);
  }
  return merged.length > 0 ? merged.join('\n') : undefined;
}

function getSession(
  sessionId: string,
  options: { headed?: boolean } = {},
): BrowserSession {
  const sessionKey = normalizeSessionKey(sessionId);
  const existing = activeSessions.get(sessionKey);
  if (existing) {
    existing.lastUsedAt = Date.now();
    return existing;
  }

  fs.mkdirSync(BROWSER_SOCKET_ROOT, { recursive: true, mode: 0o700 });
  const runtimeKey = deriveStableId(sessionKey, 32);
  const socketDir = path.join(BROWSER_SOCKET_ROOT, runtimeKey);
  fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });

  let profileDir: string | undefined;
  // Prefer the shared pre-authenticated profile mounted by the gateway so
  // manual `hybridclaw browser login` sessions are visible to automation.
  const sharedDir = resolveSharedProfileDir();
  if (sharedDir) {
    profileDir = sharedDir;
  } else if (shouldPersistProfiles()) {
    try {
      profileDir = ensureWritableDir(
        path.join(resolveProfileRoot(), runtimeKey),
      );
    } catch {
      // Fallback to ephemeral browser context if profile dir cannot be created.
      profileDir = undefined;
    }
  }

  const stateName = shouldPersistSessionState()
    ? deriveStableId(sessionKey, 48)
    : undefined;

  const session: BrowserSession = {
    sessionKey,
    socketDir,
    profileDir,
    stateName,
    headed: options.headed ?? shouldLaunchHeaded(),
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
  };
  activeSessions.set(sessionKey, session);
  return session;
}

async function prepareSessionMode(
  sessionId: string,
  options: { headed?: boolean } = {},
): Promise<void> {
  if (options.headed == null) return;
  const sessionKey = normalizeSessionKey(sessionId);
  const existing = activeSessions.get(sessionKey);
  if (!existing || existing.headed === options.headed) return;
  await closeSession(sessionKey);
}

function ensureWritableDir(dirPath: string): string {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  return dirPath;
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return asRecord(parsed);
  } catch {
    return null;
  }
}

function setNestedValue(
  root: Record<string, unknown>,
  keys: string[],
  value: unknown,
): void {
  let current = root;
  for (const key of keys.slice(0, -1)) {
    const next = current[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      current[key] = {};
    }
    current = current[key] as Record<string, unknown>;
  }
  current[keys[keys.length - 1] || ''] = value;
}

function configureChromeDownloadDirectory(
  profileDir: string | undefined,
  downloadDir: string,
): void {
  if (!profileDir) return;
  try {
    const preferencesPath = path.join(profileDir, 'Default', 'Preferences');
    const prefs = readJsonObject(preferencesPath) ?? {};
    setNestedValue(prefs, ['download', 'default_directory'], downloadDir);
    setNestedValue(prefs, ['download', 'prompt_for_download'], false);
    setNestedValue(prefs, ['download', 'directory_upgrade'], true);
    setNestedValue(prefs, ['savefile', 'default_directory'], downloadDir);
    fs.mkdirSync(path.dirname(preferencesPath), { recursive: true });
    fs.writeFileSync(preferencesPath, JSON.stringify(prefs, null, 2));
  } catch (err) {
    process.stderr.write(
      `[browser-tools] Warning: failed to configure Chrome download directory: ${err}\n`,
    );
  }
}

function resolveWritableHome(): string {
  const currentHome = String(process.env.HOME || '').trim();
  if (currentHome) {
    try {
      fs.mkdirSync(currentHome, { recursive: true });
      fs.accessSync(currentHome, fs.constants.W_OK);
      return currentHome;
    } catch {
      // Fall through to tmp home.
    }
  }
  return ensureWritableDir(BROWSER_TMP_HOME);
}

function resolvePlaywrightBrowsersPath(): string {
  const configured = String(process.env.PLAYWRIGHT_BROWSERS_PATH || '').trim();
  if (configured) {
    return configured;
  }

  const homeDir = os.homedir();
  const candidates = [
    '/ms-playwright',
    homeDir ? path.join(homeDir, 'Library', 'Caches', 'ms-playwright') : '',
    homeDir ? path.join(homeDir, '.cache', 'ms-playwright') : '',
    homeDir ? path.join(homeDir, 'AppData', 'Local', 'ms-playwright') : '',
  ];
  for (const candidate of candidates) {
    const normalized = String(candidate || '').trim();
    if (normalized && fs.existsSync(normalized)) {
      return normalized;
    }
  }
  return BROWSER_PLAYWRIGHT_CACHE;
}

function removeSessionResources(session: BrowserSession): void {
  activeSessions.delete(session.sessionKey);
  try {
    fs.rmSync(session.socketDir, { recursive: true, force: true });
  } catch {
    // Best effort cleanup.
  }
}

function readSessionPid(session: BrowserSession): number | null {
  const pidPath = path.join(session.socketDir, 'default.pid');
  try {
    const raw = fs.readFileSync(pidPath, 'utf-8').trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ESRCH') {
      return false;
    }
    return true;
  }
}

async function waitForProcessExit(
  pid: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if (!isProcessRunning(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !isProcessRunning(pid);
}

async function terminateProcess(pid: number | null): Promise<void> {
  if (!pid || !isProcessRunning(pid)) return;

  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ESRCH')) {
      throw err;
    }
    return;
  }

  if (await waitForProcessExit(pid, 1_500)) return;

  try {
    process.kill(pid, 'SIGKILL');
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ESRCH')) {
      throw err;
    }
    return;
  }

  await waitForProcessExit(pid, 500);
}

async function terminateSessionProcess(session: BrowserSession): Promise<void> {
  await terminateProcess(readSessionPid(session));
}

async function closeSession(
  sessionId: string,
  options: { createIfMissing?: boolean } = {},
): Promise<string | null> {
  const sessionKey = normalizeSessionKey(sessionId);
  const session = options.createIfMissing
    ? getSession(sessionKey)
    : activeSessions.get(sessionKey);
  if (!session) return null;
  const pidBeforeClose = readSessionPid(session);

  const result = await runAgentBrowser(session.sessionKey, 'close', [], {
    timeoutMs: BROWSER_CLOSE_TIMEOUT_MS,
  });
  if (result.success) {
    let warning: string | null = null;
    try {
      await terminateProcess(pidBeforeClose);
    } catch (err) {
      warning =
        err instanceof Error && err.message
          ? `daemon termination failed: ${err.message}`
          : 'daemon termination failed';
    } finally {
      removeSessionResources(session);
    }
    return warning;
  }

  try {
    await terminateSessionProcess(session);
  } catch {
    // Best effort fallback. The warning below preserves the original error.
  } finally {
    removeSessionResources(session);
  }

  return result.error || 'session close returned non-success';
}

export async function cleanupAllBrowserSessions(): Promise<void> {
  const sessions = Array.from(activeSessions.values());
  for (const session of sessions) {
    await closeSession(session.sessionKey);
  }
}

function truncateSnapshot(text: string): { text: string; truncated: boolean } {
  if (text.length <= BROWSER_MAX_SNAPSHOT_CHARS) {
    return { text, truncated: false };
  }
  return {
    text:
      text.slice(0, BROWSER_MAX_SNAPSHOT_CHARS) +
      `\n\n[Snapshot truncated at ${BROWSER_MAX_SNAPSHOT_CHARS} chars]`,
    truncated: true,
  };
}

function ensureRef(raw: unknown): string {
  const ref = String(raw || '').trim();
  if (!ref) throw new Error('ref is required');
  return ref.startsWith('@') ? ref : `@${ref}`;
}

function resolveClickTarget(args: Record<string, unknown>): ClickTarget {
  const ref = String(args.ref || '').trim();
  const text = String(args.text || '').trim();
  const selector = String(args.selector || '').trim();
  const button = parseMouseButton(args.button);
  const coordinate = parseViewportCoordinates(args.x, args.y);

  if (ref) {
    const refCoordinate = parseViewportRef(ref);
    if (refCoordinate) {
      return {
        raw: ref.startsWith('@') ? ref : `@${ref}`,
        source: 'coordinate',
        x: refCoordinate.x,
        y: refCoordinate.y,
        button,
      };
    }
    return {
      raw: ref.startsWith('@') ? ref : `@${ref}`,
      source: 'ref',
    };
  }
  if (text) return { raw: text, source: 'text' };
  if (selector) return { raw: selector, source: 'selector' };
  if (coordinate) {
    return {
      raw: `${coordinate.x},${coordinate.y}`,
      source: 'coordinate',
      x: coordinate.x,
      y: coordinate.y,
      button,
    };
  }
  throw new Error('ref is required (or provide text, selector, or x/y)');
}

function parseMouseButton(raw: unknown): 'left' | 'right' | 'middle' {
  const button = String(raw || 'left')
    .trim()
    .toLowerCase();
  if (button === 'left' || button === 'right' || button === 'middle') {
    return button;
  }
  throw new Error('button must be one of "left", "right", or "middle"');
}

function parseViewportCoordinates(
  rawX: unknown,
  rawY: unknown,
): { x: number; y: number } | null {
  if (rawX == null && rawY == null) return null;
  const x = Number(rawX);
  const y = Number(rawY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('x and y must both be finite viewport coordinates');
  }
  if (x < 0 || y < 0) {
    throw new Error('x and y must be non-negative viewport coordinates');
  }
  return { x: Math.round(x), y: Math.round(y) };
}

function parseViewportRef(rawRef: string): { x: number; y: number } | null {
  const match = rawRef.match(/^@?viewport-(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/i);
  if (!match) return null;
  return {
    x: Math.round(Number(match[1])),
    y: Math.round(Number(match[2])),
  };
}

function resolveUploadTarget(args: Record<string, unknown>): UploadTarget {
  const selector = String(args.selector || args.target || '').trim();
  if (selector) return { raw: selector, source: 'selector' };

  const ref = String(args.ref || '').trim();
  if (!ref) {
    throw new Error('ref is required (or provide selector)');
  }
  return {
    raw: ref.startsWith('@') ? ref : `@${ref}`,
    source: 'ref',
  };
}

function normalizeUploadPath(rawPath: string): string | null {
  return resolveWorkspacePath(rawPath) || resolveMediaPath(rawPath);
}

function resolveUploadPaths(args: Record<string, unknown>): string[] {
  const candidates: string[] = [];
  const addPath = (value: unknown): void => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) candidates.push(trimmed);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (trimmed) candidates.push(trimmed);
      }
    }
  };

  addPath(args.path);
  addPath(args.file);
  addPath(args.files);
  addPath(args.paths);

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const normalized = normalizeUploadPath(raw);
    if (!normalized) {
      throw new Error(
        `invalid upload path "${raw}" (must stay within ${WORKSPACE_ROOT_DISPLAY} or ${DISCORD_MEDIA_CACHE_ROOT_DISPLAY})`,
      );
    }
    if (!fs.existsSync(normalized)) {
      throw new Error(`upload file not found: ${normalized}`);
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    deduped.push(normalized);
  }
  if (deduped.length === 0) {
    throw new Error('path is required (or provide files/paths)');
  }
  return deduped;
}

function resolveOutputPath(rawPath: unknown, extension: 'png' | 'pdf'): string {
  fs.mkdirSync(BROWSER_ARTIFACT_ROOT, { recursive: true });

  const fallbackName = `browser-${Date.now()}.${extension}`;
  const requested = String(rawPath || '').trim();
  if (!requested) {
    return path.join(BROWSER_ARTIFACT_ROOT, fallbackName);
  }

  if (path.isAbsolute(requested)) {
    throw new Error(
      'Absolute output paths are not allowed. Use a relative path.',
    );
  }
  const normalized = requested.replace(/\\/g, '/');
  const clean = path.posix.normalize(normalized);
  if (clean === '..' || clean.startsWith('../')) {
    throw new Error('Output path escapes browser artifacts directory.');
  }

  const withExt = clean.endsWith(`.${extension}`)
    ? clean
    : `${clean}.${extension}`;
  const resolved = path.resolve(BROWSER_ARTIFACT_ROOT, withExt);
  const root = path.resolve(BROWSER_ARTIFACT_ROOT);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error('Output path escapes browser artifacts directory.');
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

function resolveDownloadOutputPath(rawPath: unknown): string {
  fs.mkdirSync(BROWSER_DOWNLOAD_ROOT, { recursive: true });

  const fallbackName = `browser-download-${Date.now()}`;
  const requested = String(rawPath || '').trim() || fallbackName;
  if (path.isAbsolute(requested)) {
    throw new Error(
      'Absolute download paths are not allowed. Use a relative path.',
    );
  }
  const normalized = requested.replace(/\\/g, '/');
  const clean = path.posix.normalize(normalized);
  if (clean === '..' || clean.startsWith('../')) {
    throw new Error('Download path escapes browser downloads directory.');
  }

  const resolved = path.resolve(BROWSER_DOWNLOAD_ROOT, clean);
  const root = path.resolve(BROWSER_DOWNLOAD_ROOT);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error('Download path escapes browser downloads directory.');
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

function isTemporaryDownloadFile(filePath: string): boolean {
  const name = path.basename(filePath).toLowerCase();
  return (
    name.startsWith('.') ||
    name.endsWith('.crdownload') ||
    name.endsWith('.download') ||
    name.endsWith('.tmp') ||
    name.endsWith('.part')
  );
}

function listDownloadSnapshots(root: string): Map<string, DownloadSnapshot> {
  const snapshots = new Map<string, DownloadSnapshot>();
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    if (!dir) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const entryPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (!entry.isFile() || isTemporaryDownloadFile(entryPath)) continue;
      try {
        const stat = fs.statSync(entryPath);
        if (!stat.isFile() || stat.size <= 0) continue;
        snapshots.set(entryPath, {
          path: entryPath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        // Ignore files that disappear while Chrome is finalizing them.
      }
    }
  }
  return snapshots;
}

function createNativeDownloadObserver(
  requestedPath: string,
): NativeDownloadObserver {
  const root = ensureWritableDir(BROWSER_DOWNLOAD_ROOT);
  return {
    root,
    requestedPath,
    before: listDownloadSnapshots(root),
    startedAt: Date.now(),
  };
}

function findChangedDownloadSnapshots(
  observer: NativeDownloadObserver,
): DownloadSnapshot[] {
  const current = listDownloadSnapshots(observer.root);
  const changed: DownloadSnapshot[] = [];
  for (const snapshot of current.values()) {
    const previous = observer.before.get(snapshot.path);
    const sameAsBefore =
      previous &&
      previous.size === snapshot.size &&
      previous.mtimeMs === snapshot.mtimeMs;
    if (sameAsBefore) continue;
    if (
      snapshot.path === observer.requestedPath ||
      !previous ||
      snapshot.mtimeMs >= observer.startedAt - 1_000
    ) {
      changed.push(snapshot);
    }
  }
  return changed.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForNativeDownload(
  observer: NativeDownloadObserver,
  timeoutMs = 8_000,
): Promise<DownloadSnapshot | null> {
  const deadline = Date.now() + timeoutMs;
  const stableSince = new Map<string, DownloadSnapshot & { seenAt: number }>();

  while (Date.now() <= deadline) {
    for (const snapshot of findChangedDownloadSnapshots(observer)) {
      const previous = stableSince.get(snapshot.path);
      if (
        previous &&
        previous.size === snapshot.size &&
        previous.mtimeMs === snapshot.mtimeMs
      ) {
        if (Date.now() - previous.seenAt >= 400) {
          return snapshot;
        }
      } else {
        stableSince.set(snapshot.path, { ...snapshot, seenAt: Date.now() });
      }
    }
    await sleep(250);
  }

  return null;
}

async function adoptNativeDownload(
  observer: NativeDownloadObserver | undefined,
): Promise<Record<string, unknown> | null> {
  if (!observer) return null;
  const snapshot = await waitForNativeDownload(observer);
  if (!snapshot) return null;

  if (snapshot.path !== observer.requestedPath) {
    fs.mkdirSync(path.dirname(observer.requestedPath), { recursive: true });
    fs.copyFileSync(snapshot.path, observer.requestedPath);
  }

  const relativeDownloadPath = toWorkspaceRelativePath(observer.requestedPath);
  if (!relativeDownloadPath) return null;
  const observedPath = toWorkspaceRelativePath(snapshot.path);

  return {
    download_path: relativeDownloadPath,
    download_observer: 'filesystem',
    suggested_filename: path.basename(snapshot.path),
    observed_size_bytes: snapshot.size,
    ...(observedPath && observedPath !== relativeDownloadPath
      ? { observed_download_path: observedPath }
      : {}),
  };
}

function formatDownloadSnapshot(
  snapshot: DownloadSnapshot,
): Record<string, unknown> | null {
  const relativePath = toWorkspaceRelativePath(snapshot.path);
  if (!relativePath) return null;
  return {
    path: relativePath,
    filename: path.basename(snapshot.path),
    size_bytes: snapshot.size,
    modified_at: new Date(snapshot.mtimeMs).toISOString(),
  };
}

function listManagedDownloads(
  filter: string,
  limit: number,
): Record<string, unknown>[] {
  return Array.from(
    listDownloadSnapshots(ensureWritableDir(BROWSER_DOWNLOAD_ROOT)).values(),
  )
    .filter((snapshot) => {
      if (!filter) return true;
      const normalizedFilter = filter.toLowerCase();
      return (
        snapshot.path.toLowerCase().includes(normalizedFilter) ||
        path.basename(snapshot.path).toLowerCase().includes(normalizedFilter)
      );
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit)
    .map(formatDownloadSnapshot)
    .filter((item): item is Record<string, unknown> => item !== null);
}

async function waitForManagedDownloads(
  filter: string,
  limit: number,
  waitMs: number,
): Promise<Record<string, unknown>[]> {
  const deadline = Date.now() + waitMs;
  do {
    const downloads = listManagedDownloads(filter, limit);
    if (downloads.length > 0) return downloads;
    await sleep(250);
  } while (Date.now() <= deadline);
  return [];
}

function createTempScreenshotPath(prefix: string): string {
  fs.mkdirSync(BROWSER_ARTIFACT_ROOT, { recursive: true });
  const nonce = Math.random().toString(36).slice(2, 10);
  return path.join(
    BROWSER_ARTIFACT_ROOT,
    `${prefix}-${Date.now()}-${nonce}.png`,
  );
}

function resolveGatewayInteractiveEscalationUrl(): string | null {
  const base = gatewayBaseUrl.replace(/\/+$/, '');
  return base ? `${base}/api/interactive-escalations` : null;
}

function assertGatewayInteractiveEscalationConfigured(): void {
  if (!resolveGatewayInteractiveEscalationUrl()) {
    throw new Error(
      'gatewayBaseUrl is not configured; cannot park browser interaction.',
    );
  }
}

function safeUrlHost(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

async function detectBrowserTwoFactorChallenge(
  effectiveSessionId: string,
  args: Record<string, unknown> = {},
): Promise<TwoFactorDetectionResult> {
  const [textEval, selectorEval] = await Promise.all([
    runBrowserEval(effectiveSessionId, EXTRACT_TEXT_PREVIEW_SCRIPT, 10_000),
    runBrowserEval(
      effectiveSessionId,
      TWO_FACTOR_SELECTOR_HINTS_SCRIPT,
      10_000,
    ),
  ]);
  const textData = asRecord(textEval.success ? textEval.result : null);
  const selectors = Array.isArray(selectorEval.result)
    ? selectorEval.result.filter(
        (selector): selector is string => typeof selector === 'string',
      )
    : [];
  return detectTwoFactorChallenge({
    args,
    text: typeof textData?.preview === 'string' ? textData.preview : '',
    selectors,
  });
}

async function callGatewayInteractiveEscalation(
  pathSuffix: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!resolveGatewayInteractiveEscalationUrl()) {
    throw new Error(
      'gatewayBaseUrl is not configured; cannot park browser interaction.',
    );
  }
  return postToGateway(`/api/interactive-escalations${pathSuffix}`, payload);
}

/** A POST to one of the gateway's agent routes; throws with its error. */
async function postToGateway(
  pathname: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const base = gatewayBaseUrl.replace(/\/+$/, '');
  if (!base) throw new Error('gatewayBaseUrl is not configured.');
  const url = `${base}${pathname}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (gatewayApiToken) {
    headers.Authorization = `Bearer ${gatewayApiToken}`;
  }
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = asRecord(JSON.parse(text) as unknown);
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const message =
      typeof parsed?.error === 'string'
        ? parsed.error
        : text || `HTTP ${response.status}`;
    throw new Error(message);
  }
  return parsed || { raw: text };
}

async function createGatewayInteractiveEscalation(
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return callGatewayInteractiveEscalation('', payload);
}

async function consumeGatewayInteractiveEscalation(
  sessionId: string,
): Promise<Record<string, unknown>> {
  return callGatewayInteractiveEscalation('/consume', { sessionId });
}

async function parkBrowserTwoFactorInteraction(params: {
  effectiveSessionId: string;
  args?: Record<string, unknown>;
  detection?: TwoFactorDetectionResult;
}): Promise<Record<string, unknown>> {
  assertGatewayInteractiveEscalationConfigured();
  const args = params.args || {};
  const detection =
    params.detection ||
    (await detectBrowserTwoFactorChallenge(params.effectiveSessionId, args));
  const modality =
    detection.modality || normalizeTwoFactorModality(args.modality) || 'totp';
  const prompt =
    String(args.prompt || '').trim() ||
    `A ${modality} challenge needs operator input.`;
  const skillId = String(args.skillId || args.skill_id || '').trim();
  const userId = String(args.userId || args.user_id || '').trim();
  const targetChannel = String(
    args.escalationChannel || args.escalation_channel || '',
  ).trim();
  const targetRecipient = String(
    args.escalationRecipient || args.escalation_recipient || '',
  ).trim();
  const ttlMs =
    typeof args.ttlMs === 'number' && Number.isFinite(args.ttlMs)
      ? args.ttlMs
      : null;

  const screenshotPath = createTempScreenshotPath('two-factor');
  try {
    const [snapshotResult, screenshotResult] = await Promise.all([
      runAgentBrowser(params.effectiveSessionId, 'snapshot', [], {
        timeoutMs: 30_000,
      }),
      runAgentBrowser(
        params.effectiveSessionId,
        'screenshot',
        [screenshotPath],
        {
          timeoutMs: 60_000,
        },
      ),
    ]);
    const screenshotRef = screenshotResult.success
      ? toWorkspaceRelativePath(screenshotPath)
      : null;
    let screenshotBase64 = '';
    if (screenshotResult.success) {
      const screenshotSize = fs.statSync(screenshotPath).size;
      if (screenshotSize > TWO_FACTOR_SCREENSHOT_MAX_BYTES) {
        throw new Error(
          `2FA screenshot exceeds ${TWO_FACTOR_SCREENSHOT_MAX_BYTES} bytes (${screenshotSize} bytes).`,
        );
      }
      screenshotBase64 = fs.readFileSync(screenshotPath).toString('base64');
    }
    const snapshotData = asRecord(
      snapshotResult.success ? snapshotResult.data : null,
    );
    const url =
      String(snapshotData?.url || snapshotData?.origin || '').trim() ||
      'about:blank';
    const title = String(snapshotData?.title || '').trim();

    const gatewayResult = await createGatewayInteractiveEscalation({
      prompt,
      modality,
      ...(userId ? { userId } : {}),
      ...(skillId ? { skillId } : {}),
      ...(ttlMs ? { ttlMs } : {}),
      ...(targetChannel && targetRecipient
        ? {
            escalationTarget: {
              channel: targetChannel,
              recipient: targetRecipient,
            },
          }
        : {}),
      frameSnapshot: {
        url,
        title,
        browserSessionKey: params.effectiveSessionId,
        screenshotRef,
      },
      ...(screenshotBase64 ? { screenshotBase64 } : {}),
      context: {
        host: safeUrlHost(url),
        pageTitle: title || null,
        url,
        screenshotRef,
      },
    });
    const gatewaySession = asRecord(gatewayResult.session);
    const suspendedSessionId = String(gatewaySession?.sessionId || '').trim();
    if (suspendedSessionId) {
      suspendedSessionByBrowserSession.set(
        params.effectiveSessionId,
        suspendedSessionId,
      );
    }
    const gatewayFrameSnapshot = asRecord(gatewaySession?.frameSnapshot);
    const persistedScreenshotRef =
      typeof gatewayFrameSnapshot?.screenshotRef === 'string'
        ? gatewayFrameSnapshot.screenshotRef
        : screenshotRef;
    return {
      parked: true,
      modality,
      two_factor_detection: detection,
      detected_selectors: detection.selectors,
      text_preview: String(detection.textPreview || '').slice(0, 1000),
      screenshot: persistedScreenshotRef,
      interaction: gatewayResult,
    };
  } finally {
    fs.rmSync(screenshotPath, { force: true });
  }
}

async function addTwoFactorAutoPark(
  effectiveSessionId: string,
  args: Record<string, unknown>,
  fields: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (args.disable_2fa_detection === true) return fields;
  if (suspendedSessionByBrowserSession.has(effectiveSessionId)) return fields;
  const detection = await detectBrowserTwoFactorChallenge(
    effectiveSessionId,
    args,
  );
  if (!detection.detected) return fields;
  const parked = await parkBrowserTwoFactorInteraction({
    effectiveSessionId,
    args,
    detection,
  });
  return {
    ...fields,
    ...parked,
  };
}

function normalizeSnapshotMode(rawMode: unknown): SnapshotMode {
  if (rawMode == null || String(rawMode).trim() === '') return 'default';
  const mode = String(rawMode).trim().toLowerCase();
  if (mode === 'default' || mode === 'interactive' || mode === 'full')
    return mode;
  throw new Error('mode must be one of "default", "interactive", or "full"');
}

function buildSnapshotCommandArgs(mode: SnapshotMode, full: boolean): string[] {
  if (mode === 'interactive') return ['-i', ...SNAPSHOT_FLAGS];
  if (mode === 'full' || full) return [...SNAPSHOT_FLAGS];
  return ['-i', '-c', ...SNAPSHOT_FLAGS];
}

function buildElementClickResultScript(extraFields = ''): string {
  return `
  const resolveClickableTarget = (start) => {
    let current = start;
    while (current) {
      const tag = String(current.tagName || '').toLowerCase();
      const role =
        typeof current.getAttribute === 'function'
          ? String(current.getAttribute('role') || '').toLowerCase()
          : '';
      const tabIndexValue =
        typeof current.tabIndex === 'number' && Number.isFinite(current.tabIndex)
          ? current.tabIndex
          : typeof current.getAttribute === 'function'
              ? Number.parseInt(String(current.getAttribute('tabindex') || ''), 10)
              : Number.NaN;
      const style =
        typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(current)
          : null;
      const cursor = style && typeof style.cursor === 'string'
        ? style.cursor.toLowerCase()
        : '';
      const isNativeInteractive =
        tag === 'a' ||
        tag === 'button' ||
        tag === 'input' ||
        tag === 'select' ||
        tag === 'textarea' ||
        tag === 'summary' ||
        tag === 'label';
      const isSemanticInteractive = role === 'button' || role === 'link';
      const isFocusable =
        Number.isFinite(tabIndexValue) && Number(tabIndexValue) >= 0;
      if (
        isNativeInteractive ||
        isSemanticInteractive ||
        cursor === 'pointer' ||
        isFocusable ||
        typeof current.onclick === 'function'
      ) {
        return current;
      }
      current = current.parentElement || null;
    }
    return start;
  };
  const clickTarget = resolveClickableTarget(element);
  if (typeof clickTarget.scrollIntoView === 'function') {
    clickTarget.scrollIntoView({ block: 'center', inline: 'center' });
  }
  if (typeof clickTarget.click === 'function') {
    clickTarget.click();
  } else {
    clickTarget.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
      }),
    );
  }
  const preview =
    String(
      ('innerText' in clickTarget ? clickTarget.innerText : clickTarget.textContent) ||
        (typeof clickTarget.getAttribute === 'function'
          ? clickTarget.getAttribute('alt') ||
            clickTarget.getAttribute('title') ||
            clickTarget.getAttribute('aria-label')
          : '') ||
        '',
    )
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 200);
  return {
    ok: true,
    tag: String(clickTarget.tagName || '').toLowerCase(),${extraFields}
    text: preview,
  };`;
}

function buildSelectorClickScript(selector: string): string {
  return `(() => {
  const selector = ${JSON.stringify(selector)};
  let element;
  try {
    element = document.querySelector(selector);
  } catch (error) {
    return {
      ok: false,
      error: 'invalid selector: ' + String(error && error.message ? error.message : error),
    };
  }
  if (!element) {
    return {
      ok: false,
      error: 'no element matches selector "' + selector + '"',
    };
  }
${buildElementClickResultScript()}
})()`;
}

function buildTextClickScript(text: string, exact: boolean): string {
  return `(() => {
  const query = ${JSON.stringify(text)};
  const exact = ${JSON.stringify(exact)};
  const normalize = (value) =>
    String(value || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .toLowerCase();
  const needle = normalize(query);
  if (!needle) {
    return { ok: false, error: 'text is required' };
  }
  const isVisible = (element) => {
    if (!element || typeof element.getBoundingClientRect !== 'function') {
      return false;
    }
    const style = window.getComputedStyle(element);
    if (!style || style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const findMatch = (matchMode) => {
    if (!document.body) return null;
    const kindPriority = {
      'aria-label': 0,
      text: 1,
      alt: 2,
      title: 3,
    };
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT,
    );
    let current = walker.currentNode;
    let bestMatch = null;
    while (current) {
      const element = current;
      const tag = String(element.tagName || '').toLowerCase();
      if (
        tag !== 'script' &&
        tag !== 'style' &&
        tag !== 'noscript' &&
        isVisible(element)
      ) {
        const candidateValues = [
          { kind: 'aria-label', value: element.getAttribute('aria-label') || '' },
          {
            kind: 'text',
            value:
              ('innerText' in element ? element.innerText : element.textContent) ||
              '',
          },
          { kind: 'alt', value: element.getAttribute('alt') || '' },
          { kind: 'title', value: element.getAttribute('title') || '' },
        ];
        for (const entry of candidateValues) {
          const normalized = normalize(entry.value);
          if (!normalized) continue;
          const matches =
            matchMode === 'exact'
              ? normalized === needle
              : normalized.includes(needle);
          if (!matches) continue;
          const rect = element.getBoundingClientRect();
          const area = Math.round(rect.width * rect.height);
          const candidate = {
            element,
            matchedKind: entry.kind,
            textLength: normalized.length,
            area,
            kindRank:
              kindPriority[entry.kind] !== undefined
                ? kindPriority[entry.kind]
                : Number.MAX_SAFE_INTEGER,
          };
          if (
            !bestMatch ||
            candidate.textLength < bestMatch.textLength ||
            (candidate.textLength === bestMatch.textLength &&
              candidate.area < bestMatch.area) ||
            (candidate.textLength === bestMatch.textLength &&
              candidate.area === bestMatch.area &&
              candidate.kindRank < bestMatch.kindRank)
          ) {
            bestMatch = candidate;
          }
        }
      }
      current = walker.nextNode();
    }
    return bestMatch;
  };
  const match = findMatch('exact') || (!exact ? findMatch('substring') : null);
  if (!match) {
    return {
      ok: false,
      error: 'no visible element matches text "' + query + '"',
    };
  }
  const element = match.element;
${buildElementClickResultScript('\n    matched_kind: match.matchedKind,')}
})()`;
}

function buildTextDownloadTargetScript(
  text: string,
  exact: boolean,
  marker: string,
): string {
  return `(() => {
  const query = ${JSON.stringify(text)};
  const exact = ${JSON.stringify(exact)};
  const marker = ${JSON.stringify(marker)};
  const normalize = (value) =>
    String(value || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .toLowerCase();
  const needle = normalize(query);
  if (!needle) {
    return { ok: false, error: 'text is required' };
  }
  const isVisible = (element) => {
    if (!element || typeof element.getBoundingClientRect !== 'function') {
      return false;
    }
    const style = window.getComputedStyle(element);
    if (!style || style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const resolveClickableTarget = (start) => {
    let current = start;
    while (current) {
      const tag = String(current.tagName || '').toLowerCase();
      const role =
        typeof current.getAttribute === 'function'
          ? String(current.getAttribute('role') || '').toLowerCase()
          : '';
      const tabIndexValue =
        typeof current.tabIndex === 'number' && Number.isFinite(current.tabIndex)
          ? current.tabIndex
          : typeof current.getAttribute === 'function'
              ? Number.parseInt(String(current.getAttribute('tabindex') || ''), 10)
              : Number.NaN;
      const style =
        typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(current)
          : null;
      const cursor = style && typeof style.cursor === 'string'
        ? style.cursor.toLowerCase()
        : '';
      if (
        tag === 'a' ||
        tag === 'button' ||
        tag === 'input' ||
        tag === 'select' ||
        tag === 'textarea' ||
        tag === 'summary' ||
        tag === 'label' ||
        role === 'button' ||
        role === 'link' ||
        cursor === 'pointer' ||
        (Number.isFinite(tabIndexValue) && Number(tabIndexValue) >= 0) ||
        typeof current.onclick === 'function'
      ) {
        return current;
      }
      current = current.parentElement || null;
    }
    return start;
  };
  const findMatch = (matchMode) => {
    if (!document.body) return null;
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT,
    );
    let current = walker.currentNode;
    let bestMatch = null;
    while (current) {
      const element = current;
      const tag = String(element.tagName || '').toLowerCase();
      if (
        tag !== 'script' &&
        tag !== 'style' &&
        tag !== 'noscript' &&
        isVisible(element)
      ) {
        const value =
          ('innerText' in element ? element.innerText : element.textContent) ||
          element.getAttribute('aria-label') ||
          element.getAttribute('alt') ||
          element.getAttribute('title') ||
          '';
        const normalized = normalize(value);
        const matches =
          matchMode === 'exact'
            ? normalized === needle
            : normalized.includes(needle);
        if (normalized && matches) {
          const rect = element.getBoundingClientRect();
          const candidate = {
            element,
            textLength: normalized.length,
            area: Math.round(rect.width * rect.height),
          };
          if (
            !bestMatch ||
            candidate.textLength < bestMatch.textLength ||
            (candidate.textLength === bestMatch.textLength &&
              candidate.area < bestMatch.area)
          ) {
            bestMatch = candidate;
          }
        }
      }
      current = walker.nextNode();
    }
    return bestMatch;
  };
  const match = findMatch('exact') || (!exact ? findMatch('substring') : null);
  if (!match) {
    return {
      ok: false,
      error: 'no visible element matches text "' + query + '"',
    };
  }
  const target = resolveClickableTarget(match.element);
  target.setAttribute('data-hybridclaw-download-target', marker);
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'center', inline: 'center' });
  }
  return {
    ok: true,
    selector: '[data-hybridclaw-download-target="' + marker + '"]',
    text: String(('innerText' in target ? target.innerText : target.textContent) || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 200),
  };
})()`;
}

function buildCoordinateDownloadTargetScript(
  x: number,
  y: number,
  marker: string,
): string {
  return `(() => {
  const x = ${JSON.stringify(x)};
  const y = ${JSON.stringify(y)};
  const marker = ${JSON.stringify(marker)};
  const start = document.elementFromPoint(x, y);
  if (!start) {
    return { ok: false, error: 'no element at viewport coordinate ' + x + ',' + y };
  }
  const isClickable = (element) => {
    const tag = String(element.tagName || '').toLowerCase();
    const role =
      typeof element.getAttribute === 'function'
        ? String(element.getAttribute('role') || '').toLowerCase()
        : '';
    const tabIndexValue =
      typeof element.tabIndex === 'number' && Number.isFinite(element.tabIndex)
        ? element.tabIndex
        : typeof element.getAttribute === 'function'
            ? Number.parseInt(String(element.getAttribute('tabindex') || ''), 10)
            : Number.NaN;
    const style =
      typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(element)
        : null;
    const cursor = style && typeof style.cursor === 'string'
      ? style.cursor.toLowerCase()
      : '';
    return (
      tag === 'a' ||
      tag === 'button' ||
      tag === 'input' ||
      tag === 'select' ||
      tag === 'textarea' ||
      tag === 'summary' ||
      tag === 'label' ||
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      (Number.isFinite(tabIndexValue) && Number(tabIndexValue) >= 0) ||
      typeof element.onclick === 'function'
    );
  };
  let target = start;
  while (target && !isClickable(target)) {
    target = target.parentElement || null;
  }
  target = target || start;
  target.setAttribute('data-hybridclaw-download-target', marker);
  return {
    ok: true,
    selector: '[data-hybridclaw-download-target="' + marker + '"]',
    tag: String(target.tagName || '').toLowerCase(),
    text: String(('innerText' in target ? target.innerText : target.textContent) || '')
      .replace(/\\s+/g, ' ')
      .trim()
      .slice(0, 200),
  };
})()`;
}

function buildCoordinateFrameTargetScript(
  x: number,
  y: number,
  marker: string,
): string {
  return `(() => {
  const x = ${JSON.stringify(x)};
  const y = ${JSON.stringify(y)};
  const marker = ${JSON.stringify(marker)};
  const element = document.elementFromPoint(x, y);
  if (!element) {
    return { ok: false, error: 'no element at viewport coordinate ' + x + ',' + y };
  }
  const tag = String(element.tagName || '').toLowerCase();
  if (tag !== 'iframe' && tag !== 'frame') {
    return { ok: true, iframe: false };
  }
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { ok: false, error: 'iframe at viewport coordinate has no visible bounds' };
  }
  element.setAttribute('data-hybridclaw-frame-target', marker);
  return {
    ok: true,
    iframe: true,
    selector: '[data-hybridclaw-frame-target="' + marker + '"]',
    x: Math.max(0, Math.round(x - rect.left)),
    y: Math.max(0, Math.round(y - rect.top)),
    frame_left: Math.round(rect.left),
    frame_top: Math.round(rect.top),
  };
})()`;
}

function parseOptionalFrame(raw: unknown): FrameTarget | null {
  if (raw == null) return null;
  const frame = String(raw).trim();
  if (!frame) throw new Error('frame must be a non-empty string when provided');
  return {
    raw: frame,
    isMain: frame.toLowerCase() === 'main',
  };
}

async function applyFrameTarget(
  sessionId: string,
  target: FrameTarget | null,
): Promise<void> {
  if (!target) return;
  const commandArgs = target.isMain ? ['main'] : [target.raw];
  const frameResult = await runAgentBrowser(sessionId, 'frame', commandArgs);
  if (!frameResult.success) {
    throw new Error(
      frameResult.error || `failed to switch to frame "${target.raw}"`,
    );
  }
}

async function runBrowserEval(
  sessionId: string,
  script: string,
  timeoutMs = 30_000,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
  const response = await runAgentBrowser(sessionId, 'eval', [script], {
    timeoutMs,
  });
  if (!response.success) {
    return { success: false, error: response.error || 'browser eval failed' };
  }
  const data = asRecord(response.data);
  return { success: true, result: data ? data.result : undefined };
}

/** One expression in this chat's page, in whichever browser the provider drives. */
async function evaluateInPage(
  sessionKey: string,
  expression: string,
  frame: unknown,
): Promise<unknown> {
  if (usesGatewayManagedBrowser()) {
    const payload = await callGatewayManagedBrowser('browser_evaluate', {
      expression,
      ...(frame == null ? {} : { frame }),
    });
    return payload.result;
  }
  await applyFrameTarget(sessionKey, parseOptionalFrame(frame));
  const evaluated = await runBrowserEval(sessionKey, expression, 60_000);
  if (!evaluated.success) {
    throw new Error(evaluated.error || 'evaluation failed');
  }
  return evaluated.result;
}

async function collectClickDownloadResult(
  downloadPromise: Promise<{
    success: boolean;
    data?: unknown;
    error?: string;
  }> | null,
  downloadPath: string,
  observer?: NativeDownloadObserver,
): Promise<
  { ok: true; fields: Record<string, unknown> } | { ok: false; error: string }
> {
  if (!downloadPromise) return { ok: true, fields: {} };
  const download = await downloadPromise;
  if (!download.success) {
    const observedDownload = await adoptNativeDownload(observer);
    if (observedDownload) return { ok: true, fields: observedDownload };
    return {
      ok: false,
      error:
        download.error ||
        'click completed but no download was captured in browser automation or the managed downloads directory',
    };
  }

  const downloadData = asRecord(download.data);
  const savedPath =
    typeof downloadData?.path === 'string' ? downloadData.path : downloadPath;
  const relativeDownloadPath = toWorkspaceRelativePath(savedPath);
  if (!relativeDownloadPath) {
    return { ok: false, error: 'failed to normalize download artifact path' };
  }
  const suggestedFilename =
    typeof downloadData?.filename === 'string'
      ? downloadData.filename
      : typeof downloadData?.suggestedFilename === 'string'
        ? downloadData.suggestedFilename
        : undefined;
  return {
    ok: true,
    fields: {
      download_path: relativeDownloadPath,
      ...(suggestedFilename ? { suggested_filename: suggestedFilename } : {}),
      ...(typeof downloadData?.url === 'string'
        ? { download_url: downloadData.url }
        : {}),
    },
  };
}

async function clearDownloadTargetMarker(
  sessionId: string,
  selector: string,
): Promise<void> {
  await runBrowserEval(
    sessionId,
    `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (element) element.removeAttribute('data-hybridclaw-download-target');
      return true;
    })()`,
    10_000,
  ).catch(() => undefined);
}

async function runBrowserDownloadTarget(
  sessionId: string,
  selector: string,
  downloadPath: string,
  options: { clearTargetMarker?: boolean } = {},
): Promise<
  { ok: true; fields: Record<string, unknown> } | { ok: false; error: string }
> {
  const downloadObserver = createNativeDownloadObserver(downloadPath);
  const result = await runAgentBrowser(
    sessionId,
    'download',
    [selector, downloadPath],
    { timeoutMs: BROWSER_DOWNLOAD_TIMEOUT_MS },
  );
  if (options.clearTargetMarker === true) {
    await clearDownloadTargetMarker(sessionId, selector);
  }
  return collectClickDownloadResult(
    Promise.resolve(result),
    downloadPath,
    downloadObserver,
  );
}

function normalizeFrameMetadata(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const frames: Record<string, unknown>[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (!entry) continue;
    const index =
      typeof entry.index === 'number' && Number.isFinite(entry.index)
        ? entry.index
        : null;
    const id = typeof entry.id === 'string' ? entry.id : null;
    const name = typeof entry.name === 'string' ? entry.name : null;
    const title = typeof entry.title === 'string' ? entry.title : null;
    const src = typeof entry.src === 'string' ? entry.src : '';
    if (!id && !name && !title && !src) continue;
    frames.push({ index, id, name, title, src });
  }
  return frames;
}

function normalizeImageList(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const images: Record<string, unknown>[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (!entry) continue;
    const src = typeof entry.src === 'string' ? entry.src : '';
    if (!src || src.startsWith('data:')) continue;
    const alt = typeof entry.alt === 'string' ? entry.alt : '';
    const width =
      typeof entry.width === 'number' && Number.isFinite(entry.width)
        ? entry.width
        : null;
    const height =
      typeof entry.height === 'number' && Number.isFinite(entry.height)
        ? entry.height
        : null;
    images.push({ src, alt, width, height });
  }
  return images;
}

function normalizeStringList(raw: unknown, max = 10): string[] {
  if (!Array.isArray(raw)) return [];
  const values: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    values.push(normalized);
    if (values.length >= max) break;
  }
  return values;
}

function isUploadTypeMismatchError(message: string): boolean {
  const normalized = String(message || '').toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes('setinputfiles') ||
    normalized.includes('not an htmlinputelement')
  );
}

function normalizeTrackedRequests(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const requests: Record<string, unknown>[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (!entry) continue;
    const url = typeof entry.url === 'string' ? entry.url : '';
    if (!url) continue;
    const method = typeof entry.method === 'string' ? entry.method : null;
    const type =
      typeof entry.resourceType === 'string' ? entry.resourceType : null;
    const timestamp =
      typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
        ? entry.timestamp
        : null;
    requests.push({
      url,
      method,
      type,
      status: null,
      duration: null,
      timestamp,
      source: 'agent-browser',
    });
  }
  return requests;
}

function normalizePerformanceRequests(
  raw: unknown,
  filter?: string,
): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const loweredFilter = (filter || '').toLowerCase();
  const requests: Record<string, unknown>[] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (!entry) continue;
    const url = typeof entry.url === 'string' ? entry.url : '';
    if (!url) continue;
    if (loweredFilter && !url.toLowerCase().includes(loweredFilter)) continue;
    const type = typeof entry.type === 'string' ? entry.type : null;
    const duration =
      typeof entry.duration === 'number' && Number.isFinite(entry.duration)
        ? entry.duration
        : null;
    const transferSize =
      typeof entry.transfer_size === 'number' &&
      Number.isFinite(entry.transfer_size)
        ? entry.transfer_size
        : null;
    const startTime =
      typeof entry.start_time === 'number' && Number.isFinite(entry.start_time)
        ? entry.start_time
        : null;
    requests.push({
      url,
      method: 'GET',
      type,
      status: null,
      duration,
      transfer_size: transferSize,
      start_time: startTime,
      source: 'performance',
    });
  }
  return requests;
}

function buildBotDetectionWarning(
  titleValue: unknown,
): Record<string, unknown> | null {
  const title = String(titleValue || '').trim();
  if (!title) return null;
  const lower = title.toLowerCase();
  const matched = BOT_DETECTION_PATTERNS.find((pattern) =>
    lower.includes(pattern),
  );
  if (!matched) return null;
  const hintOverride = String(process.env.BROWSER_STEALTH_HINT || '').trim();
  const hint =
    hintOverride ||
    'Possible anti-bot page detected. Retry with a persisted profile, slower interaction pacing, and manual verification if prompted.';
  return {
    detected: true,
    title,
    matched_pattern: matched,
    hint,
  };
}

async function callVisionModel(
  question: string,
  imageBase64: string,
): Promise<{ model: string; analysis: string }> {
  const runtimeContext = captureAuxiliaryRuntimeContext();
  if (!runtimeContext.visualMediaAllowed)
    throw new Error(
      'Visual analysis is disabled by visual-data delivery policy.',
    );
  const vision = await callAuxiliaryModel({
    task: 'vision',
    ...runtimeContext,
    question,
    imageDataUrl: `data:image/png;base64,${imageBase64}`,
    toolName: 'browser_vision',
    missingContextSource: 'active request',
  });
  return {
    model: vision.model,
    analysis: vision.analysis,
  };
}

async function runAgentBrowser(
  sessionId: string,
  command: string,
  commandArgs: string[] = [],
  options: {
    timeoutMs?: number;
    cdpUrl?: string;
    headed?: boolean;
    /** agent-browser's own limit for a wait, below its 25 s default. */
    actionTimeoutMs?: number;
  } = {},
): Promise<{ success: boolean; data?: unknown; error?: string }> {
  const runner = resolveRunner();
  if (!runner) {
    return {
      success: false,
      error:
        'agent-browser is not available in this container. Install it (global or /app/node_modules/.bin) ' +
        'or switch to another browser provider in /admin/config.',
    };
  }

  const timeoutMs = Math.max(
    1_000,
    Math.min(options.timeoutMs ?? BROWSER_DEFAULT_TIMEOUT_MS, 180_000),
  );
  await prepareSessionMode(sessionId, { headed: options.headed });
  const session = getSession(sessionId, { headed: options.headed });
  const homeDir = resolveWritableHome();
  const npmCacheDir = ensureWritableDir(BROWSER_NPM_CACHE);
  const xdgCacheDir = ensureWritableDir(BROWSER_XDG_CACHE);
  const playwrightBrowsersPath = ensureWritableDir(
    resolvePlaywrightBrowsersPath(),
  );
  const downloadPath = ensureWritableDir(BROWSER_DOWNLOAD_ROOT);
  configureChromeDownloadDirectory(session.profileDir, downloadPath);
  const args = [...runner.prefixArgs];
  const cdpUrl = resolveCdpUrl(options.cdpUrl);
  if (cdpUrl) {
    args.push('--cdp', cdpUrl);
  }
  args.push('--json', command, ...commandArgs);

  const browserEnv: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_BROWSER_SOCKET_DIR: session.socketDir,
    AGENT_BROWSER_SESSION: 'default',
    HOME: homeDir,
    XDG_CACHE_HOME: xdgCacheDir,
    NPM_CONFIG_CACHE: npmCacheDir,
    npm_config_cache: npmCacheDir,
    PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath,
    AGENT_BROWSER_DOWNLOAD_PATH: downloadPath,
    AGENT_BROWSER_HEADED: session.headed ? '1' : '0',
  };
  if (options.actionTimeoutMs) {
    browserEnv.AGENT_BROWSER_DEFAULT_TIMEOUT = String(options.actionTimeoutMs);
  }
  if (session.stateName) {
    browserEnv.AGENT_BROWSER_SESSION_NAME = session.stateName;
  }
  if (!cdpUrl && session.profileDir) {
    browserEnv.AGENT_BROWSER_PROFILE = session.profileDir;
  }
  const launchArgs = resolveBrowserLaunchArgs(session);
  if (launchArgs) {
    browserEnv.AGENT_BROWSER_ARGS = launchArgs;
  } else {
    delete browserEnv.AGENT_BROWSER_ARGS;
  }
  if (session.headed && !cdpUrl) {
    const executablePath = resolveHeadedBrowserExecutable();
    if (!executablePath) {
      return {
        success: false,
        error:
          'Headful browser control requires Google Chrome. Install Google Chrome or switch to another browser provider in /admin/config. Refusing to fall back to Playwright Chrome for Testing because it is unstable for headed macOS launches.',
      };
    }
    browserEnv.AGENT_BROWSER_EXECUTABLE_PATH = executablePath;
  }

  try {
    const { stdout, stderr } = await execFileAsync(runner.cmd, args, {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: browserEnv,
    });

    const output = String(stdout || '').trim();
    if (!output) {
      if (stderr?.trim()) {
        return { success: false, error: stderr.trim() };
      }
      return { success: true, data: {} };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(output);
    } catch {
      return { success: true, data: { raw: output } };
    }

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const parsedRecord = parsed as Record<string, unknown>;
      if (parsedRecord.success === false) {
        return {
          success: false,
          error: String(parsedRecord.error || 'browser command failed'),
        };
      }
      if ('data' in parsedRecord) {
        return { success: true, data: parsedRecord.data };
      }
    }
    return { success: true, data: parsed };
  } catch (err: unknown) {
    const errorRecord = err as {
      stderr?: unknown;
      stdout?: unknown;
      code?: unknown;
      message?: unknown;
    };
    const stderr =
      typeof errorRecord.stderr === 'string' ? errorRecord.stderr.trim() : '';
    const stdout =
      typeof errorRecord.stdout === 'string' ? errorRecord.stdout.trim() : '';
    const timeoutHint =
      errorRecord.code === 'ETIMEDOUT' ||
      /timed out/i.test(String(errorRecord.message || ''))
        ? ` (timeout ${timeoutMs}ms)`
        : '';
    const msg = stderr || stdout || String(errorRecord.message || err);
    return {
      success: false,
      error: `browser command failed${timeoutHint}: ${msg}`,
    };
  }
}

function success(payload: Record<string, unknown>): string {
  return JSON.stringify({ success: true, ...payload }, null, 2);
}

function failure(message: string): string {
  return JSON.stringify({ success: false, error: message }, null, 2);
}

// Every provider but `local` is gateway code (a core or plugin provider), so
// the sandbox drives it through /api/browser/tool instead of its own browser.
export function usesGatewayManagedBrowser(): boolean {
  return gatewayBrowserProvider !== '' && gatewayBrowserProvider !== 'local';
}

export function getBrowserProviderLogLabel(): string {
  return gatewayBrowserProvider || 'local';
}

function shouldUseGatewayManagedBrowser(name: string): boolean {
  return usesGatewayManagedBrowser() && name.startsWith('browser_');
}

function gatewayBrowserResultContext(
  effectiveSessionId: string,
): Record<string, string> {
  return {
    provider: getBrowserProviderLogLabel(),
    audit_session_id: gatewayBrowserSessionId || effectiveSessionId,
  };
}

function extractSuspendedSessionId(payload: Record<string, unknown>): string {
  const direct = String(payload.suspended_session_id || '').trim();
  if (direct) return direct;
  const interaction = asRecord(payload.interaction);
  const session = asRecord(interaction?.session);
  return String(session?.sessionId || '').trim();
}

function rememberGatewayManagedSuspension(
  effectiveSessionId: string,
  payload: Record<string, unknown>,
): void {
  const suspendedSessionId = extractSuspendedSessionId(payload);
  if (suspendedSessionId) {
    suspendedSessionByBrowserSession.set(
      effectiveSessionId,
      suspendedSessionId,
    );
  }
}

function prepareGatewayManagedBrowserArgs(
  name: string,
  args: Record<string, unknown>,
  effectiveSessionId: string,
): Record<string, unknown> {
  if (name !== 'browser_resume_interaction') return args;
  const explicitSessionId = String(args.sessionId || '').trim();
  if (explicitSessionId) return args;
  const suspendedSessionId =
    suspendedSessionByBrowserSession.get(effectiveSessionId);
  return suspendedSessionId ? { ...args, sessionId: suspendedSessionId } : args;
}

async function callGatewayManagedBrowser(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!gatewayBaseUrl || !gatewayApiToken) {
    throw new Error(
      `${gatewayBrowserProvider} browser provider requires gatewayBaseUrl and gatewayApiToken`,
    );
  }
  const response = await fetch(
    `${gatewayBaseUrl.replace(/\/+$/u, '')}/api/browser/tool`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${gatewayApiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        toolName: name,
        sessionId: gatewayBrowserSessionId || 'default',
        agentId: gatewayBrowserAgentId || 'main',
        args,
      }),
      signal: AbortSignal.timeout(90_000),
    },
  );
  const payload = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok || payload.success === false) {
    throw new Error(
      String(
        payload.error || `gateway browser tool failed: ${response.status}`,
      ),
    );
  }
  return payload;
}

async function executeGatewayManagedBrowserTool(
  name: string,
  args: Record<string, unknown>,
  effectiveSessionId: string,
): Promise<string> {
  if (name === 'browser_screenshot') {
    const outPath = resolveOutputPath(args.path, 'png');
    const payload = await callGatewayManagedBrowser(name, {
      fullPage: args.fullPage === true,
    });
    const imageBase64 = String(payload.imageBase64 || '');
    if (!imageBase64) return failure('managed browser screenshot was empty');
    fs.writeFileSync(outPath, Buffer.from(imageBase64, 'base64'));
    const relativePath = toWorkspaceRelativePath(outPath);
    if (!relativePath) {
      return failure('failed to normalize screenshot artifact path');
    }
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      path: relativePath,
      image_url: relativePath,
      full_page: args.fullPage === true,
    });
  }

  if (name === 'browser_vision') {
    const question = String(args.question || '').trim();
    if (!question) return failure('question is required');
    const payload = await callGatewayManagedBrowser('browser_screenshot', {
      fullPage: true,
    });
    const imageBase64 = String(payload.imageBase64 || '');
    if (!imageBase64) return failure('managed browser screenshot was empty');
    const vision = await callVisionModel(question, imageBase64);
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      model: vision.model,
      analysis: vision.analysis,
    });
  }

  if (name === 'browser_pdf') {
    const outPath = resolveOutputPath(args.path, 'pdf');
    const payload = await callGatewayManagedBrowser(name, {
      printBackground: args.printBackground !== false,
      format: typeof args.format === 'string' ? args.format : undefined,
    });
    const pdfBase64 = String(payload.pdfBase64 || '');
    if (!pdfBase64) return failure('managed browser PDF was empty');
    fs.writeFileSync(outPath, Buffer.from(pdfBase64, 'base64'));
    const relativePath = toWorkspaceRelativePath(outPath);
    if (!relativePath) {
      return failure('failed to normalize PDF artifact path');
    }
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      path: relativePath,
    });
  }

  if (name === 'browser_upload') {
    const filePaths = resolveUploadPaths(args);
    const filePayloads = filePaths.map((filePath) => ({
      name: path.basename(filePath),
      dataBase64: fs.readFileSync(filePath).toString('base64'),
    }));
    const payload = await callGatewayManagedBrowser(name, {
      ...args,
      filePayloads,
    });
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      target: payload.target || args.selector || args.ref || '',
      ...(payload.selector ? { selector: payload.selector } : {}),
      uploaded_count: payload.uploaded_count || filePaths.length,
      files: filePaths,
    });
  }

  const gatewayArgs = prepareGatewayManagedBrowserArgs(
    name,
    args,
    effectiveSessionId,
  );
  const payload = await callGatewayManagedBrowser(name, gatewayArgs);
  rememberGatewayManagedSuspension(effectiveSessionId, payload);
  if (name === 'browser_navigate') {
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      url: payload.url || args.url || '',
      title: payload.title || '',
      session_id: effectiveSessionId,
      // Whether the gateway's session shows a window on its host.
      headed: payload.headed === true,
    });
  }

  if (name === 'browser_close') {
    suspendedSessionByBrowserSession.delete(effectiveSessionId);
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      closed: true,
    });
  }

  if (name === 'browser_resume_interaction' && payload.resumed === true) {
    suspendedSessionByBrowserSession.delete(effectiveSessionId);
  }

  if (name === 'browser_snapshot') {
    // Refs name the elements for the checkout guard; the model reads them in
    // the snapshot text already.
    const { refs, ...rest } = payload;
    recordBrowserPage({ url: payload.url, title: payload.title });
    recordBrowserSnapshotRefs(refs);
    return success({
      ...gatewayBrowserResultContext(effectiveSessionId),
      ...rest,
    });
  }

  return success({
    ...gatewayBrowserResultContext(effectiveSessionId),
    ...payload,
  });
}

// Browser calls after which the page may look different. Typing is left out:
// it rarely changes the page, and a typed secret must not reach a frame.
const BROWSER_FRAME_TOOLS = new Set([
  'browser_navigate',
  'browser_click',
  'browser_press',
  'browser_scroll',
  'browser_back',
  'browser_upload',
  'browser_resume_interaction',
  'browser_evaluate',
  TAKE_OVER_TOOL_NAME,
]);
const BROWSER_FRAME_ROOT = path.join(BROWSER_ARTIFACT_ROOT, 'frames');
const BROWSER_FRAME_KEEP = 24;
const BROWSER_FRAME_QUALITY = '55';
const BROWSER_PAGE_INFO_SCRIPT =
  '(() => ({ url: location.href, title: document.title }))()';
/** Stderr prefix the gateway reads to attach a frame to the tool's progress. */
export const BROWSER_FRAME_LOG_PREFIX = '[browser-frame] ';

function liveFramesEnabled(): boolean {
  return envFlagEnabled('BROWSER_LIVE_FRAMES', true);
}

/** Origin and path only: a query can carry tokens or personal data. */
function displayPageUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return `${url.origin}${url.pathname}`;
  } catch {
    return '';
  }
}

function pruneBrowserFrames(): void {
  let names: string[];
  try {
    names = fs
      .readdirSync(BROWSER_FRAME_ROOT)
      .filter((name) => name.endsWith('.jpg'))
      .sort();
  } catch {
    return;
  }
  for (const name of names.slice(0, -BROWSER_FRAME_KEEP)) {
    fs.rmSync(path.join(BROWSER_FRAME_ROOT, name), { force: true });
  }
}

function newBrowserFramePath(): string {
  fs.mkdirSync(BROWSER_FRAME_ROOT, { recursive: true });
  return path.join(
    BROWSER_FRAME_ROOT,
    `frame-${Date.now()}-${randomUUID().slice(0, 8)}.jpg`,
  );
}

function emitBrowserFrame(url: string, frame: string | null): void {
  console.error(
    `${BROWSER_FRAME_LOG_PREFIX}${JSON.stringify({
      url,
      title: currentBrowserPage().title.slice(0, 200),
      ...(frame ? { frame } : {}),
    })}`,
  );
}

/**
 * Ask the user's client for a website sign-in or a payment card: a frame line
 * without a picture whose `signIn` or `paymentCard` names the host, so the
 * user's chat shows a card for it that takes the details without the model.
 * Sent with live frames off too, since it carries no image.
 */
export function emitBrowserUserRequest(
  page: { url: string; title: string },
  ask: 'signIn' | 'paymentCard',
  host: string,
): void {
  console.error(
    `${BROWSER_FRAME_LOG_PREFIX}${JSON.stringify({
      url: displayPageUrl(page.url) || `https://${host}/`,
      title: page.title.slice(0, 200),
      [ask]: { host },
    })}`,
  );
}

/**
 * Read where the browser is and, unless frames are off or paused, save a small
 * JPEG of the viewport. The gateway turns the stderr line into the `browser`
 * field of this tool's progress event, which is how a client watches the
 * agent work. Never fails the tool call.
 */
async function observeBrowserPage(sessionId: string): Promise<void> {
  try {
    const page = await runBrowserEval(
      sessionId,
      BROWSER_PAGE_INFO_SCRIPT,
      5_000,
    );
    const info = page.success ? asRecord(page.result) : null;
    recordBrowserPage({ url: info?.url, title: info?.title });
    if (!liveFramesEnabled()) return;
    const current = currentBrowserPage();
    const url = displayPageUrl(current.url);
    if (!url) return;
    let frame: string | null = null;
    if (!current.framesPaused) {
      const outPath = newBrowserFramePath();
      const shot = await runAgentBrowser(
        sessionId,
        'screenshot',
        [
          '--screenshot-format',
          'jpeg',
          '--screenshot-quality',
          BROWSER_FRAME_QUALITY,
          outPath,
        ],
        { timeoutMs: 15_000 },
      );
      if (shot.success && fs.existsSync(outPath)) {
        frame = toWorkspaceRelativePath(outPath);
        pruneBrowserFrames();
      }
    }
    emitBrowserFrame(url, frame);
  } catch {
    // A missing frame only means the client keeps showing the previous one.
  }
}

/**
 * The same live view for a browser the gateway drives: the gateway reads its
 * window and hands back a JPEG, or nothing when the provider has no live
 * frames. The image is dropped unsaved when frames are paused for a typed
 * secret.
 */
async function observeGatewayBrowserPage(): Promise<void> {
  try {
    const payload = await callGatewayManagedBrowser('browser_frame', {
      image: liveFramesEnabled(),
    });
    // No url: this provider's sessions have no live frames.
    if (!payload.url) return;
    recordBrowserPage({ url: payload.url, title: payload.title });
    if (!liveFramesEnabled()) return;
    const current = currentBrowserPage();
    const url = displayPageUrl(current.url);
    if (!url) return;
    let frame: string | null = null;
    const imageBase64 = String(payload.imageBase64 || '');
    if (imageBase64 && !current.framesPaused) {
      const outPath = newBrowserFramePath();
      fs.writeFileSync(outPath, Buffer.from(imageBase64, 'base64'));
      frame = toWorkspaceRelativePath(outPath);
      pruneBrowserFrames();
    }
    emitBrowserFrame(url, frame);
  } catch {
    // A missing frame only means the client keeps showing the previous one.
  }
}

// Calls whose result carries the page they leave the browser on, as a full
// browser_snapshot shows it. Reading the page from the result saves the model
// a round trip per browser step (~5.5 s each in the 2026-10-01 turn audit).
const BROWSER_PAGE_RESULT_TOOLS = new Set([
  'browser_navigate',
  'browser_click',
]);

// Calls that hand the model a picture or a PDF of the page.
const PAGE_PICTURE_TOOLS = new Set([
  'browser_screenshot',
  'browser_pdf',
  'browser_vision',
]);

// Many pages fill themselves in after they load: a cart, search results, a
// product. A snapshot taken at once shows them empty, and the model acts on
// that. Wait for the page's requests to settle, but not for long: a page that
// polls never goes quiet.
const PAGE_SETTLE_TIMEOUT_MS = 2_500;

async function addPageSnapshot(
  result: Record<string, unknown>,
  args: Record<string, unknown>,
  sessionId: string,
): Promise<string> {
  if (!shouldUseGatewayManagedBrowser('browser_snapshot')) {
    // A page still busy after the wait is read as it is.
    await runAgentBrowser(
      normalizeSessionKey(sessionId || 'default'),
      'wait',
      ['--load', 'networkidle'],
      {
        timeoutMs: PAGE_SETTLE_TIMEOUT_MS + 5_000,
        actionTimeoutMs: PAGE_SETTLE_TIMEOUT_MS,
      },
    );
  }
  const page = asRecord(
    safeJsonParse(
      await runBrowserTool(
        'browser_snapshot',
        {
          mode: 'full',
          // The action itself already looked for a 2FA challenge.
          disable_2fa_detection: true,
          ...(args.frame ? { frame: args.frame } : {}),
        },
        sessionId,
      ),
    ),
  );
  if (page?.success !== true) {
    return success({ ...result, snapshot_error: page?.error });
  }
  const { success: _success, mode: _mode, ...fields } = page;
  return success({ ...result, ...fields, url: fields.url || result.url });
}

export async function executeBrowserTool(
  name: string,
  args: Record<string, unknown>,
  sessionId: string,
): Promise<string> {
  // A gateway browser types the secret itself; no live frame or page script
  // until the page changes.
  if (name === 'browser_secret_type') pauseBrowserFramesUntilNavigation();
  // A picture or a PDF of the page would show what was typed into it.
  if (PAGE_PICTURE_TOOLS.has(name) && currentBrowserPage().framesPaused) {
    return failure(
      'A secret was typed into this page, so pictures of it are off until the browser leaves it. Use browser_snapshot here.',
    );
  }
  let output = await runBrowserTool(name, args, sessionId);
  const result = asRecord(safeJsonParse(output));
  const sessionKey = normalizeSessionKey(sessionId || 'default');
  if (
    BROWSER_PAGE_RESULT_TOOLS.has(name) &&
    result?.success === true &&
    args.waitForDownload !== true &&
    // A page parked for 2FA waits for browser_await_two_factor instead.
    !suspendedSessionByBrowserSession.has(sessionKey)
  ) {
    output = await addPageSnapshot(result, args, sessionId);
  }
  if (BROWSER_FRAME_TOOLS.has(name) && result?.success === true) {
    if (!shouldUseGatewayManagedBrowser(name)) {
      await observeBrowserPage(sessionKey);
    } else {
      await observeGatewayBrowserPage();
    }
  }
  if (name === 'browser_close') resetBrowserPage();
  return output;
}

export async function inspectCheckoutOrder(
  sessionId: string,
  toolName: string,
  argsJson: string,
  reviewedOrder = false,
  expected?: string,
): Promise<WooCheckout> {
  const args = asRecord(safeJsonParse(argsJson)) || {};
  const action = classifyBrowserCheckout(toolName, args);
  if (!reviewedOrder && action?.kind !== 'purchase')
    return { status: 'unsupported' };
  const click =
    toolName === 'browser_click' && !args.frame && !args.waitForDownload;
  const label = click && (args.ref || args.text) ? action?.label : undefined;
  const target = {
    selector:
      click && args.selector === '#place_order' && !args.ref && !args.text,
    label,
    replay: reviewedOrder && click,
  };
  const unavailable: WooCheckout = { status: 'unavailable' };
  const response = asRecord(
    safeJsonParse(
      await runBrowserTool(
        'browser_evaluate',
        { expression: wooCheckoutScript(target, expected) },
        sessionId,
      ),
    ),
  );
  const result = asRecord(response?.result);
  if (!result) return reviewedOrder ? unavailable : { status: 'unsupported' };
  if (result.status === 'unsupported')
    return reviewedOrder ? unavailable : { status: 'unsupported' };
  if (result.status === 'changed') return { status: 'changed' };
  if (result.status === 'submitted' && expected) return { status: 'submitted' };
  if (
    expected ||
    result.status !== 'ready' ||
    typeof result.url !== 'string' ||
    typeof result.label !== 'string' ||
    typeof result.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(result.digest)
  )
    return unavailable;
  const review = safeJsonParse(hideTypedSecrets(JSON.stringify(result.review)));
  if (!OrderReviewSchema.check(review)) return unavailable;
  return {
    status: 'ready',
    url: result.url,
    label: result.label,
    digest: result.digest,
    review,
  };
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function runBrowserTool(
  name: string,
  args: Record<string, unknown>,
  sessionId: string,
): Promise<string> {
  try {
    const effectiveSessionId = normalizeSessionKey(sessionId || 'default');
    if (name === TAKE_OVER_TOOL_NAME) {
      if (usesGatewayManagedBrowser()) {
        return failure(
          'Taking over works only with the browser in this sandbox (browser provider "local").',
        );
      }
      return success(
        await runBrowserTakeOver(gatewayBrowserSessionId || sessionId, args, {
          browser: (command, commandArgs) =>
            runAgentBrowser(effectiveSessionId, command, commandArgs, {
              timeoutMs: 15_000,
            }),
          gateway: postToGateway,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: Date.now,
        }),
      );
    }
    if (name === 'browser_evaluate') {
      // A script runs as the page, so a private host stays as closed to it
      // as browser_navigate keeps it.
      const url = await evaluateInPage(
        effectiveSessionId,
        'location.href',
        args.frame,
      );
      await assertBrowserNavigationUrl(url, {
        allowPrivateNetwork: browserAllowPrivateNetwork,
      });
      const result = await evaluateInPage(
        effectiveSessionId,
        String(args.expression || ''),
        args.frame,
      );
      return success({ url, result });
    }
    if (shouldUseGatewayManagedBrowser(name)) {
      return await executeGatewayManagedBrowserTool(
        name,
        args,
        effectiveSessionId,
      );
    }
    switch (name) {
      case 'browser_navigate': {
        const parsed = await assertBrowserNavigationUrl(args.url, {
          allowPrivateNetwork: browserAllowPrivateNetwork,
        });
        const headed = parseOptionalBoolean(args.headed ?? args.headful);
        const result = await runAgentBrowser(
          effectiveSessionId,
          'open',
          [parsed.toString()],
          { timeoutMs: 60_000, headed },
        );
        if (!result.success)
          return failure(result.error || 'navigation failed');
        const data = (result.data || {}) as Record<string, unknown>;
        const title = String(data.title || '');
        const botWarning = buildBotDetectionWarning(title);
        // Best-effort priming so browser_network has request listeners active quickly.
        await runAgentBrowser(effectiveSessionId, 'network', [
          'requests',
        ]).catch(() => undefined);
        return success(
          await addTwoFactorAutoPark(effectiveSessionId, args, {
            url: data.url || parsed.toString(),
            title,
            session_id: effectiveSessionId,
            headed: getSession(effectiveSessionId).headed,
            ...(botWarning ? { bot_detection_warning: botWarning } : {}),
          }),
        );
      }

      case 'browser_snapshot': {
        const mode = normalizeSnapshotMode(args.mode);
        const full = args.full === true;
        const commandArgs = buildSnapshotCommandArgs(mode, full);
        const frame = parseOptionalFrame(args.frame);
        await applyFrameTarget(effectiveSessionId, frame);

        const result = await runAgentBrowser(
          effectiveSessionId,
          'snapshot',
          commandArgs,
          { timeoutMs: 45_000 },
        );
        if (!result.success) return failure(result.error || 'snapshot failed');
        const data = (result.data || {}) as Record<string, unknown>;
        if (!frame) {
          recordBrowserPage({ url: data.url || data.origin });
          recordBrowserSnapshotRefs(data.refs);
        }
        const rawSnapshot = String(data.snapshot || '');
        const truncated = truncateSnapshot(rawSnapshot);
        const frameEval = await runBrowserEval(
          effectiveSessionId,
          EXTRACT_IFRAMES_SCRIPT,
          15_000,
        );
        const frames = frameEval.success
          ? normalizeFrameMetadata(frameEval.result)
          : [];
        const twoFactorSelectorEval = await runBrowserEval(
          effectiveSessionId,
          TWO_FACTOR_SELECTOR_HINTS_SCRIPT,
          10_000,
        );
        const twoFactorSelectors = Array.isArray(twoFactorSelectorEval.result)
          ? twoFactorSelectorEval.result.filter(
              (selector): selector is string => typeof selector === 'string',
            )
          : [];
        const snapshotTwoFactorDetection = detectTwoFactorChallenge({
          args,
          text: rawSnapshot,
          selectors: twoFactorSelectors,
        });
        return success(
          await addTwoFactorAutoPark(effectiveSessionId, args, {
            snapshot: truncated.text,
            truncated: truncated.truncated,
            element_count:
              data.refs && typeof data.refs === 'object'
                ? Object.keys(data.refs as Record<string, unknown>).length
                : 0,
            url: data.url || data.origin || '',
            mode,
            ...(frame ? { frame: frame.raw } : {}),
            ...(frames.length > 0
              ? { frames, frame_count: frames.length }
              : {}),
            ...(snapshotTwoFactorDetection.detected
              ? { two_factor_detection: snapshotTwoFactorDetection }
              : {}),
          }),
        );
      }

      case 'browser_click': {
        const target = resolveClickTarget(args);
        const frame = parseOptionalFrame(args.frame);
        const waitForDownload = args.waitForDownload === true;
        const downloadPath = waitForDownload
          ? resolveDownloadOutputPath(args.downloadPath || args.path)
          : '';
        const finishClick = async (fields: Record<string, unknown>) =>
          success(await addTwoFactorAutoPark(effectiveSessionId, args, fields));
        await applyFrameTarget(effectiveSessionId, frame);
        if (target.source === 'coordinate') {
          if (waitForDownload) {
            if (
              typeof target.x !== 'number' ||
              typeof target.y !== 'number' ||
              !Number.isFinite(target.x) ||
              !Number.isFinite(target.y)
            ) {
              return failure(
                'x and y must both be finite viewport coordinates',
              );
            }
            const marker = `download-${Date.now()}-${Math.random()
              .toString(36)
              .slice(2, 10)}`;
            const frameMarker = `frame-${Date.now()}-${Math.random()
              .toString(36)
              .slice(2, 10)}`;
            let downloadX = target.x;
            let downloadY = target.y;
            let iframeSelector = '';
            const cleanupIframeTarget = async () => {
              if (!iframeSelector) return;
              await runAgentBrowser(effectiveSessionId, 'frame', [
                'main',
              ]).catch(() => undefined);
              await runBrowserEval(
                effectiveSessionId,
                `(() => {
                  const element = document.querySelector(${JSON.stringify(iframeSelector)});
                  if (element) element.removeAttribute('data-hybridclaw-frame-target');
                  return true;
                })()`,
                10_000,
              ).catch(() => undefined);
            };
            const frameEval = await runBrowserEval(
              effectiveSessionId,
              buildCoordinateFrameTargetScript(target.x, target.y, frameMarker),
              30_000,
            );
            if (!frameEval.success) {
              return failure(
                frameEval.error ||
                  `failed to inspect viewport coordinate ${target.x},${target.y} for iframe target`,
              );
            }
            const frameData = asRecord(frameEval.result);
            if (frameData?.ok !== true) {
              return failure(
                typeof frameData?.error === 'string'
                  ? frameData.error
                  : `failed to inspect viewport coordinate ${target.x},${target.y} for iframe target`,
              );
            }
            if (frameData.iframe === true) {
              iframeSelector =
                typeof frameData.selector === 'string'
                  ? frameData.selector
                  : '';
              const localX = Number(frameData.x);
              const localY = Number(frameData.y);
              if (
                !iframeSelector ||
                !Number.isFinite(localX) ||
                !Number.isFinite(localY)
              ) {
                return failure(
                  `failed to resolve iframe-local coordinate for viewport coordinate ${target.x},${target.y}`,
                );
              }
              const switchFrame = await runAgentBrowser(
                effectiveSessionId,
                'frame',
                [iframeSelector],
              );
              if (!switchFrame.success) {
                await runBrowserEval(
                  effectiveSessionId,
                  `(() => {
                    const element = document.querySelector(${JSON.stringify(iframeSelector)});
                    if (element) element.removeAttribute('data-hybridclaw-frame-target');
                    return true;
                  })()`,
                  10_000,
                ).catch(() => undefined);
                return failure(
                  switchFrame.error ||
                    `failed to switch to iframe at viewport coordinate ${target.x},${target.y}`,
                );
              }
              downloadX = Math.round(localX);
              downloadY = Math.round(localY);
            }
            const selectorEval = await runBrowserEval(
              effectiveSessionId,
              buildCoordinateDownloadTargetScript(downloadX, downloadY, marker),
              30_000,
            );
            if (!selectorEval.success) {
              await cleanupIframeTarget();
              return failure(
                selectorEval.error ||
                  `failed to resolve viewport coordinate ${target.x},${target.y} for download`,
              );
            }
            const selectorData = asRecord(selectorEval.result);
            if (selectorData?.ok !== true) {
              await cleanupIframeTarget();
              return failure(
                typeof selectorData?.error === 'string'
                  ? selectorData.error
                  : `failed to resolve viewport coordinate ${target.x},${target.y} for download`,
              );
            }
            const selector =
              typeof selectorData.selector === 'string'
                ? selectorData.selector
                : '';
            if (!selector) {
              await cleanupIframeTarget();
              return failure(
                'failed to create download selector for coordinate target',
              );
            }
            const downloadResult = await runBrowserDownloadTarget(
              effectiveSessionId,
              selector,
              downloadPath,
              { clearTargetMarker: true },
            );
            await cleanupIframeTarget();
            if (!downloadResult.ok) return failure(downloadResult.error);
            return success({
              clicked: target.raw,
              x: target.x,
              y: target.y,
              button: target.button || 'left',
              ...(typeof selectorData.text === 'string'
                ? { matched_text: selectorData.text }
                : {}),
              ...(typeof selectorData.tag === 'string'
                ? { matched_tag: selectorData.tag }
                : {}),
              ...(iframeSelector
                ? {
                    iframe: iframeSelector,
                    frame_x: downloadX,
                    frame_y: downloadY,
                  }
                : {}),
              ...downloadResult.fields,
              ...(frame ? { frame: frame.raw } : {}),
            });
          }
          if (
            typeof target.x !== 'number' ||
            typeof target.y !== 'number' ||
            !Number.isFinite(target.x) ||
            !Number.isFinite(target.y)
          ) {
            return failure('x and y must both be finite viewport coordinates');
          }
          const move = await runAgentBrowser(effectiveSessionId, 'mouse', [
            'move',
            String(target.x),
            String(target.y),
          ]);
          if (!move.success) {
            return failure(
              move.error ||
                `failed to move mouse to viewport coordinate ${target.x},${target.y}`,
            );
          }
          const down = await runAgentBrowser(effectiveSessionId, 'mouse', [
            'down',
            target.button || 'left',
          ]);
          if (!down.success) {
            return failure(down.error || 'failed to press mouse button');
          }
          const up = await runAgentBrowser(effectiveSessionId, 'mouse', [
            'up',
            target.button || 'left',
          ]);
          if (!up.success) {
            return failure(up.error || 'failed to release mouse button');
          }
          return finishClick({
            clicked: target.raw,
            x: target.x,
            y: target.y,
            button: target.button || 'left',
            ...(frame ? { frame: frame.raw } : {}),
          });
        }
        if (target.source === 'ref') {
          if (waitForDownload) {
            const downloadResult = await runBrowserDownloadTarget(
              effectiveSessionId,
              target.raw,
              downloadPath,
            );
            if (!downloadResult.ok) return failure(downloadResult.error);
            return success({
              clicked: target.raw,
              ref: target.raw,
              ...downloadResult.fields,
              ...(frame ? { frame: frame.raw } : {}),
            });
          }
          const result = await runAgentBrowser(effectiveSessionId, 'click', [
            target.raw,
          ]);
          if (!result.success)
            return failure(result.error || `failed to click ${target.raw}`);
          return finishClick({
            clicked: target.raw,
            ref: target.raw,
            ...(frame ? { frame: frame.raw } : {}),
          });
        }

        if (target.source === 'selector' && waitForDownload) {
          const downloadResult = await runBrowserDownloadTarget(
            effectiveSessionId,
            target.raw,
            downloadPath,
          );
          if (!downloadResult.ok) return failure(downloadResult.error);
          return success({
            clicked: target.raw,
            selector: target.raw,
            ...downloadResult.fields,
            ...(frame ? { frame: frame.raw } : {}),
          });
        }
        if (target.source === 'text' && waitForDownload) {
          const marker = `download-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 10)}`;
          const selectorEval = await runBrowserEval(
            effectiveSessionId,
            buildTextDownloadTargetScript(
              target.raw,
              args.exact === true,
              marker,
            ),
            30_000,
          );
          if (!selectorEval.success) {
            return failure(
              selectorEval.error ||
                `failed to resolve visible text "${target.raw}" for download`,
            );
          }
          const selectorData = asRecord(selectorEval.result);
          if (selectorData?.ok !== true) {
            return failure(
              typeof selectorData?.error === 'string'
                ? selectorData.error
                : `failed to resolve visible text "${target.raw}" for download`,
            );
          }
          const selector =
            typeof selectorData.selector === 'string'
              ? selectorData.selector
              : '';
          if (!selector) {
            return failure(
              'failed to create download selector for text target',
            );
          }
          const downloadResult = await runBrowserDownloadTarget(
            effectiveSessionId,
            selector,
            downloadPath,
            { clearTargetMarker: true },
          );
          if (!downloadResult.ok) return failure(downloadResult.error);
          return success({
            clicked: target.raw,
            text: target.raw,
            exact: args.exact === true,
            ...(typeof selectorData.text === 'string'
              ? { matched_text: selectorData.text }
              : {}),
            ...downloadResult.fields,
            ...(frame ? { frame: frame.raw } : {}),
          });
        }

        const clickEval = await runBrowserEval(
          effectiveSessionId,
          target.source === 'selector'
            ? buildSelectorClickScript(target.raw)
            : buildTextClickScript(target.raw, args.exact === true),
          30_000,
        );
        if (!clickEval.success) {
          return failure(
            clickEval.error ||
              `failed to click ${target.source} "${target.raw}"`,
          );
        }
        const clickData = asRecord(clickEval.result);
        if (clickData?.ok !== true) {
          const error =
            typeof clickData?.error === 'string'
              ? clickData.error
              : `failed to click ${target.source} "${target.raw}"`;
          return failure(error);
        }
        return finishClick({
          clicked: target.raw,
          ...(target.source === 'selector'
            ? { selector: target.raw }
            : { text: target.raw, exact: args.exact === true }),
          ...(typeof clickData.tag === 'string' ? { tag: clickData.tag } : {}),
          ...(typeof clickData.text === 'string'
            ? { matched_text: clickData.text }
            : {}),
          ...(typeof clickData.matched_kind === 'string'
            ? { matched_kind: clickData.matched_kind }
            : {}),
          ...(frame ? { frame: frame.raw } : {}),
        });
      }

      case 'browser_type': {
        const selector = String(args.selector || '').trim();
        const ref = selector ? '' : ensureRef(args.ref);
        const target = selector || ref;
        const text = String(args.text || '');
        if (!text) return failure('text is required');
        const frame = parseOptionalFrame(args.frame);
        await applyFrameTarget(effectiveSessionId, frame);
        const preFill = await addTwoFactorAutoPark(effectiveSessionId, args, {
          ...(selector ? { selector } : { element: ref }),
          typed_chars: 0,
          code_injected: false,
          ...(frame ? { frame: frame.raw } : {}),
        });
        if (preFill.parked === true) {
          return success(preFill);
        }
        const result = await runAgentBrowser(effectiveSessionId, 'fill', [
          target,
          text,
        ]);
        if (!result.success)
          return failure(result.error || `failed to fill ${target}`);
        return success(
          await addTwoFactorAutoPark(effectiveSessionId, args, {
            ...(selector ? { selector } : { element: ref }),
            typed_chars: text.length,
            ...(frame ? { frame: frame.raw } : {}),
          }),
        );
      }

      case 'browser_upload': {
        const target = resolveUploadTarget(args);
        const filePaths = resolveUploadPaths(args);
        const frame = parseOptionalFrame(args.frame);
        await applyFrameTarget(effectiveSessionId, frame);
        const result = await runAgentBrowser(effectiveSessionId, 'upload', [
          target.raw,
          ...filePaths,
        ]);
        if (
          !result.success &&
          target.source === 'ref' &&
          isUploadTypeMismatchError(result.error || '')
        ) {
          const selectorEval = await runBrowserEval(
            effectiveSessionId,
            FIND_FILE_INPUT_SELECTORS_SCRIPT,
            15_000,
          );
          const selectors = selectorEval.success
            ? normalizeStringList(selectorEval.result, 10)
            : [];
          for (const selector of selectors) {
            const retry = await runAgentBrowser(effectiveSessionId, 'upload', [
              selector,
              ...filePaths,
            ]);
            if (!retry.success) continue;
            return success({
              element: target.raw,
              selector,
              target: selector,
              uploaded_count: filePaths.length,
              files: filePaths,
              fallback_from_ref: true,
              ...(frame ? { frame: frame.raw } : {}),
            });
          }
        }
        if (!result.success) {
          return failure(result.error || `failed to upload via ${target.raw}`);
        }
        return success({
          target: target.raw,
          ...(target.source === 'ref'
            ? { element: target.raw }
            : { selector: target.raw }),
          uploaded_count: filePaths.length,
          files: filePaths,
          ...(frame ? { frame: frame.raw } : {}),
        });
      }

      case 'browser_press': {
        const key = String(args.key || '').trim();
        if (!key) return failure('key is required');
        const frame = parseOptionalFrame(args.frame);
        await applyFrameTarget(effectiveSessionId, frame);
        const result = await runAgentBrowser(effectiveSessionId, 'press', [
          key,
        ]);
        if (!result.success)
          return failure(result.error || `failed to press ${key}`);
        return success(
          await addTwoFactorAutoPark(effectiveSessionId, args, {
            key,
            ...(frame ? { frame: frame.raw } : {}),
          }),
        );
      }

      case 'browser_scroll': {
        const direction = String(args.direction || '')
          .trim()
          .toLowerCase();
        if (direction !== 'up' && direction !== 'down') {
          return failure('direction must be "up" or "down"');
        }
        const pixelsRaw = Number(args.pixels);
        const pixels =
          Number.isFinite(pixelsRaw) && pixelsRaw > 0
            ? Math.floor(pixelsRaw)
            : 800;
        const result = await runAgentBrowser(effectiveSessionId, 'scroll', [
          direction,
          String(pixels),
        ]);
        if (!result.success)
          return failure(result.error || `failed to scroll ${direction}`);
        return success(
          await addTwoFactorAutoPark(effectiveSessionId, args, {
            direction,
            pixels,
          }),
        );
      }

      case 'browser_back': {
        const result = await runAgentBrowser(effectiveSessionId, 'back', []);
        if (!result.success)
          return failure(result.error || 'failed to navigate back');
        const data = (result.data || {}) as Record<string, unknown>;
        return success(
          await addTwoFactorAutoPark(effectiveSessionId, args, {
            url: data.url || '',
          }),
        );
      }

      case 'browser_screenshot': {
        const outPath = resolveOutputPath(args.path, 'png');
        const fullPage = args.fullPage === true;
        const commandArgs = fullPage ? ['--full', outPath] : [outPath];
        const result = await runAgentBrowser(
          effectiveSessionId,
          'screenshot',
          commandArgs,
          { timeoutMs: 60_000 },
        );
        if (!result.success)
          return failure(result.error || 'failed to capture screenshot');
        const relativePath = toWorkspaceRelativePath(outPath);
        if (!relativePath) {
          return failure('failed to normalize screenshot artifact path');
        }
        return success({
          path: relativePath,
          image_url: relativePath,
          full_page: fullPage,
        });
      }

      case 'browser_pdf': {
        const outPath = resolveOutputPath(args.path, 'pdf');
        const result = await runAgentBrowser(
          effectiveSessionId,
          'pdf',
          [outPath],
          { timeoutMs: 60_000 },
        );
        if (!result.success)
          return failure(result.error || 'failed to generate pdf');
        const relativePath = toWorkspaceRelativePath(outPath);
        if (!relativePath) {
          return failure('failed to normalize pdf artifact path');
        }
        return success({ path: relativePath });
      }

      case 'browser_vision': {
        const question = String(args.question || '').trim();
        if (!question) return failure('question is required');

        const tempPath = createTempScreenshotPath('browser-vision');
        try {
          const screenshotResult = await runAgentBrowser(
            effectiveSessionId,
            'screenshot',
            [tempPath],
            {
              timeoutMs: 60_000,
            },
          );
          if (!screenshotResult.success) {
            return failure(
              screenshotResult.error ||
                'failed to capture screenshot for vision analysis',
            );
          }

          const imageBuffer = await fs.promises.readFile(tempPath);
          const base64 = imageBuffer.toString('base64');
          const vision = await callVisionModel(question, base64);
          return success({
            model: vision.model,
            analysis: vision.analysis,
          });
        } finally {
          await fs.promises.unlink(tempPath).catch(() => undefined);
        }
      }

      case 'browser_get_images': {
        const evalResult = await runBrowserEval(
          effectiveSessionId,
          EXTRACT_IMAGES_SCRIPT,
          20_000,
        );
        if (!evalResult.success)
          return failure(evalResult.error || 'failed to extract images');
        const images = normalizeImageList(evalResult.result);
        return success({ count: images.length, images });
      }

      case 'browser_console': {
        const clear = args.clear === true;
        const commandArgs = clear ? ['--clear'] : [];
        const result = await runAgentBrowser(
          effectiveSessionId,
          'console',
          commandArgs,
          { timeoutMs: 20_000 },
        );
        if (!result.success)
          return failure(result.error || 'failed to read console logs');
        const data = asRecord(result.data) || {};
        if (clear) {
          return success({ cleared: true, count: 0, messages: [] });
        }
        const rawMessages = Array.isArray(data.messages) ? data.messages : [];
        const messages = rawMessages
          .map((item) => {
            const entry = asRecord(item);
            if (!entry) return null;
            const text = typeof entry.text === 'string' ? entry.text : '';
            const level = typeof entry.type === 'string' ? entry.type : 'log';
            const timestamp =
              typeof entry.timestamp === 'number' &&
              Number.isFinite(entry.timestamp)
                ? entry.timestamp
                : null;
            if (!text) return null;
            return { level, text, timestamp };
          })
          .filter(
            (
              item,
            ): item is {
              level: string;
              text: string;
              timestamp: number | null;
            } => item !== null,
          );
        return success({
          messages,
          count: messages.length,
          url: data.origin || '',
        });
      }

      case 'browser_network': {
        const clear = args.clear === true;
        const filter = String(args.filter || '').trim();
        if (clear) {
          const clearRequestsResult = await runAgentBrowser(
            effectiveSessionId,
            'network',
            ['requests', '--clear'],
            {
              timeoutMs: 20_000,
            },
          );
          if (!clearRequestsResult.success) {
            return failure(
              clearRequestsResult.error ||
                'failed to clear network request history',
            );
          }
          await runBrowserEval(
            effectiveSessionId,
            CLEAR_NETWORK_TIMINGS_SCRIPT,
            10_000,
          ).catch(() => undefined);
          return success({ cleared: true, count: 0, requests: [] });
        }

        const networkArgs = ['requests'];
        if (filter) networkArgs.push('--filter', filter);
        const trackedResult = await runAgentBrowser(
          effectiveSessionId,
          'network',
          networkArgs,
          { timeoutMs: 20_000 },
        );
        const trackedData = asRecord(trackedResult.data);
        const trackedRequests = trackedResult.success
          ? normalizeTrackedRequests(trackedData?.requests)
          : [];

        const timingsEval = await runBrowserEval(
          effectiveSessionId,
          NETWORK_TIMINGS_SCRIPT,
          20_000,
        );
        const perfRequests = timingsEval.success
          ? normalizePerformanceRequests(timingsEval.result, filter)
          : [];

        if (!trackedResult.success && !timingsEval.success) {
          return failure(
            trackedResult.error ||
              timingsEval.error ||
              'failed to read network requests',
          );
        }

        const dedupe = new Set<string>();
        const requests = [...trackedRequests, ...perfRequests].filter(
          (entry) => {
            const url = typeof entry.url === 'string' ? entry.url : '';
            const method = typeof entry.method === 'string' ? entry.method : '';
            const type = typeof entry.type === 'string' ? entry.type : '';
            const key = `${method}|${type}|${url}`;
            if (!url || dedupe.has(key)) return false;
            dedupe.add(key);
            return true;
          },
        );

        return success({
          count: requests.length,
          requests,
          ...(filter ? { filter } : {}),
        });
      }

      case 'browser_downloads': {
        const filter = String(args.filter || '').trim();
        const rawLimit = Number(args.limit);
        const limit =
          Number.isFinite(rawLimit) && rawLimit > 0
            ? Math.min(Math.floor(rawLimit), 50)
            : 10;
        const rawWaitMs = Number(args.waitMs);
        const waitMs =
          Number.isFinite(rawWaitMs) && rawWaitMs > 0
            ? Math.min(Math.floor(rawWaitMs), 30_000)
            : 0;
        const downloads =
          waitMs > 0
            ? await waitForManagedDownloads(filter, limit, waitMs)
            : listManagedDownloads(filter, limit);
        return success({
          count: downloads.length,
          downloads,
          root: toWorkspaceRelativePath(BROWSER_DOWNLOAD_ROOT),
          ...(filter ? { filter } : {}),
          ...(waitMs > 0 ? { waited_ms: waitMs } : {}),
        });
      }

      case 'browser_await_two_factor': {
        return success(
          await parkBrowserTwoFactorInteraction({
            effectiveSessionId,
            args: { ...args, expects_2fa: true },
          }),
        );
      }

      case 'browser_resume_interaction': {
        // The parked page lives in this worker's browser. A restarted worker
        // has lost it, and consuming the operator's reply would waste it.
        if (!suspendedSessionByBrowserSession.has(effectiveSessionId)) {
          return failure(
            'No browser interaction is parked in this sandbox, so the operator reply was not used. If browser_await_two_factor ran before the sandbox restarted, the page waiting for the code is gone: open the login page again and repeat the step.',
          );
        }
        const ref = ensureRef(args.ref);
        const sessionId = String(
          args.sessionId ||
            suspendedSessionByBrowserSession.get(effectiveSessionId) ||
            effectiveSessionId,
        ).trim();
        const frame = parseOptionalFrame(args.frame);
        await applyFrameTarget(effectiveSessionId, frame);
        const gatewayResult =
          await consumeGatewayInteractiveEscalation(sessionId);
        const response = asRecord(gatewayResult.response);
        const kind = String(response?.kind || '').trim();
        if (kind === 'code') {
          const value = String(response?.value || '').trim();
          if (!value) {
            return failure('operator code response was empty');
          }
          const result = await runAgentBrowser(effectiveSessionId, 'fill', [
            ref,
            value,
          ]);
          if (!result.success) {
            return failure(result.error || `failed to fill ${ref}`);
          }
          suspendedSessionByBrowserSession.delete(effectiveSessionId);
          return success({
            resumed: true,
            response_kind: 'code',
            code_injected: true,
            element: ref,
            ...(frame ? { frame: frame.raw } : {}),
          });
        }
        if (kind === 'approved' || kind === 'scanned') {
          suspendedSessionByBrowserSession.delete(effectiveSessionId);
          return success({
            resumed: true,
            response_kind: kind,
            operator_completed_challenge: true,
          });
        }
        return success({
          resumed: false,
          response_kind: kind || 'unknown',
        });
      }

      case 'browser_close': {
        const warning = await closeSession(effectiveSessionId, {
          createIfMissing: true,
        });
        if (warning) {
          return success({
            closed: true,
            warning,
          });
        }
        return success({ closed: true });
      }

      default:
        return failure(`Unknown browser tool: ${name}`);
    }
  } catch (err) {
    if (err instanceof IncompleteVisionAnalysisError) return err.output;
    return failure(err instanceof Error ? err.message : String(err));
  }
}

export const BROWSER_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: TAKE_OVER_TOOL_NAME,
      description:
        'Hand the open browser page to the user, who drives it from their phone, and wait until they are done (up to 10 minutes). Use it when the user asks to take over, to do something in your browser themselves, or to show you how to do a task; and when a page needs a person: a 2FA or identity check, a CAPTCHA. For a username and password, use browser_sign_in instead. It needs the paired phone of the owner and fails right away without one. Open the page first with browser_navigate. Before calling, say in one short sentence that the browser is theirs. The result says whether the user handed it back, or showed you a task to remember, with the steps they took.',
      parameters: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            description:
              'What the user should do, in a few words in their language, shown on their phone. Example: "Sign in to example.com".',
          },
        },
        required: ['reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_await_two_factor',
      description:
        'Park the active browser session when a human must complete a 2FA or interactive challenge. Captures page context and screenshot, then asks the gateway to create a durable suspended session. Use this instead of trying to solve TOTP, push, QR, SMS, or recovery-code challenges automatically.',
      parameters: {
        type: 'object',
        properties: {
          modality: {
            type: 'string',
            enum: ['totp', 'push', 'qr', 'sms', 'recovery_code'],
            description: 'Challenge type.',
          },
          prompt: {
            type: 'string',
            description: 'Operator-facing prompt explaining what is needed.',
          },
          skillId: {
            type: 'string',
            description: 'Optional skill id that reached the waypoint.',
          },
          userId: {
            type: 'string',
            description: 'Optional operator id for the response.',
          },
          escalationChannel: {
            type: 'string',
            description: 'Optional F8 target channel for operator routing.',
          },
          escalationRecipient: {
            type: 'string',
            description: 'Optional F8 target recipient for operator routing.',
          },
          ttlMs: {
            type: 'number',
            description:
              'Optional timeout in milliseconds. Defaults to the gateway F14 timeout.',
          },
        },
        required: ['modality', 'prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_resume_interaction',
      description:
        'Resume a browser session after the operator responds to browser_await_two_factor. If the response is a code, this consumes it from the gateway and injects it directly into the target element without returning the cleartext in the tool result. For native/mac-cua parked sessions, omit ref when browser_snapshot does not expose DOM refs; the gateway uses the parked 2FA target.',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description:
              'Optional element reference for the 2FA/code input from browser_snapshot. Required only for local DOM-backed sessions.',
          },
          sessionId: {
            type: 'string',
            description:
              'Optional suspended session id. Defaults to the current browser session.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_navigate',
      description:
        'Open a URL and return the rendered page text and element refs, including content loaded by JavaScript. Use for app-like/dynamic websites, interaction, login/consent/challenge flows, or web_fetch escalation. Navigate directly when the source URL is known. Prefer web_fetch for static articles/docs and direct data endpoints. Read the returned snapshot; do not request another snapshot immediately. Use headed=true when headed browsing is requested. It persists for the session and uses a virtual display in hosted sandboxes. Private/loopback URLs are blocked by default.',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'URL to open (http:// or https://)',
          },
          headed: {
            type: 'boolean',
            description:
              'Use a headed browser when the user explicitly requests it.',
          },
          expects_2fa: {
            type: 'boolean',
            description:
              'Set true for a skill-declared step that expects a 2FA challenge; the runtime parks via F14 instead of filling any second factor.',
          },
          modality: {
            type: 'string',
            enum: ['totp', 'push', 'qr', 'sms', 'recovery_code'],
            description: 'Expected 2FA modality when expects_2fa is true.',
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_snapshot',
      description:
        'Return an accessibility-tree snapshot of the current page with element refs usable by browser_click/browser_type. browser_navigate and browser_click already return one. Call this after browser_scroll, browser_type or browser_press, for an iframe, or with mode="interactive" when the page was cut off before the controls you need.',
      parameters: {
        type: 'object',
        properties: {
          full: {
            type: 'boolean',
            description:
              'If true, request fuller snapshot output (default: false).',
          },
          mode: {
            type: 'string',
            enum: ['default', 'interactive', 'full'],
            description:
              'Snapshot mode. "default" keeps legacy behavior, "interactive" returns interactive refs only, "full" requests full tree.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use this to snapshot an embedded iframe, or "main" to target the main document again.',
          },
          expects_2fa: {
            type: 'boolean',
            description:
              'Set true for a skill-declared step that expects a 2FA challenge; the runtime parks via F14.',
          },
          modality: {
            type: 'string',
            enum: ['totp', 'push', 'qr', 'sms', 'recovery_code'],
            description: 'Expected 2FA modality when expects_2fa is true.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_click',
      description:
        'Click an element by snapshot ref (example: "@e5"), visible text, CSS selector, or exact viewport coordinates with x/y. Use the fallback chain ref -> text -> selector -> coordinates. For downloads, use waitForDownload with the same fallback chain; x/y download capture auto-enters an iframe when the coordinate hits one, then restores the main frame. Returns the page after the click as a full browser_snapshot, so read it from the result instead of calling browser_snapshot (not for downloads).',
      parameters: {
        type: 'object',
        properties: {
          x: {
            type: 'number',
            description:
              'Fallback viewport x coordinate to click. Provide together with y for a real mouse click at that point when refs/text are not viable.',
          },
          y: {
            type: 'number',
            description:
              'Fallback viewport y coordinate to click. Provide together with x for a real mouse click at that point when refs/text are not viable.',
          },
          button: {
            type: 'string',
            enum: ['left', 'right', 'middle'],
            description:
              'Mouse button for coordinate clicks. Defaults to left.',
          },
          waitForDownload: {
            type: 'boolean',
            description:
              'When true, capture the download triggered by the click and return download_path. Works with ref, visible text, selector, or x/y when the coordinate can be resolved to a DOM element.',
          },
          downloadPath: {
            type: 'string',
            description:
              'Optional filename or subpath under .browser-artifacts/downloads for waitForDownload clicks, for example "invoice.pdf".',
          },
          ref: {
            type: 'string',
            description:
              'Preferred element reference from browser_snapshot. Legacy @viewport-X-Y coordinate refs are accepted.',
          },
          selector: {
            type: 'string',
            description:
              'Optional CSS selector fallback when no snapshot ref or visible text target is available.',
          },
          text: {
            type: 'string',
            description:
              'Optional visible-text fallback when no snapshot ref is available.',
          },
          exact: {
            type: 'boolean',
            description:
              'When using text, require an exact match instead of substring matching.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
          expects_2fa: {
            type: 'boolean',
            description:
              'Set true when this click is expected to reveal a 2FA challenge; the runtime parks via F14.',
          },
          modality: {
            type: 'string',
            enum: ['totp', 'push', 'qr', 'sms', 'recovery_code'],
            description: 'Expected 2FA modality when expects_2fa is true.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_type',
      description:
        'Type text into an input element by snapshot ref or CSS selector (clears then fills). Provide either ref or selector.',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description:
              'Element reference from browser_snapshot. Required when selector is omitted.',
          },
          selector: {
            type: 'string',
            description:
              'CSS selector fallback when a stable snapshot ref is unavailable. Required when ref is omitted.',
          },
          text: { type: 'string', description: 'Text to type.' },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
          expects_2fa: {
            type: 'boolean',
            description:
              'Set true only for skill-declared 2FA waypoints; the runtime parks instead of typing into second-factor fields.',
          },
          modality: {
            type: 'string',
            enum: ['totp', 'push', 'qr', 'sms', 'recovery_code'],
            description: 'Expected 2FA modality when expects_2fa is true.',
          },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_secret_type',
      description:
        'Inject a stored secret into a browser element without exposing the secret text to the model. Use only for login/API credential fields after navigating to the target host.',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description: 'Element reference from browser_snapshot.',
          },
          selector: {
            type: 'string',
            description:
              'CSS selector for policy allowlists and elements without stable refs.',
          },
          secretName: {
            type: 'string',
            description: 'Stored secret name to inject.',
          },
          skillName: {
            type: 'string',
            description:
              'Optional skill name for secret resolution policy and audit.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
          expects_2fa: {
            type: 'boolean',
            description:
              'Set true only for skill-declared 2FA waypoints; the runtime parks instead of injecting secrets into second-factor fields.',
          },
          modality: {
            type: 'string',
            enum: ['totp', 'push', 'qr', 'sms', 'recovery_code'],
            description: 'Expected 2FA modality when expects_2fa is true.',
          },
        },
        required: ['secretName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_sign_in',
      description:
        'Sign in on the current page with the username and password the user saved for this site. The gateway types them into the fields you name; you never see them. Name the fields this page shows: both, or only one on a page that asks for the username and the password separately, then submit the form yourself. If nothing is saved for the site, or replace is true, the user sees a Sign in card in their chat that saves it, and you stop and tell them. Never ask for a username, password or code in chat.',
      parameters: {
        type: 'object',
        properties: {
          username_ref: {
            type: 'string',
            description:
              'Username or email field reference from browser_snapshot.',
          },
          username_selector: {
            type: 'string',
            description: 'CSS selector for the username field, without a ref.',
          },
          password_ref: {
            type: 'string',
            description: 'Password field reference from browser_snapshot.',
          },
          password_selector: {
            type: 'string',
            description: 'CSS selector for the password field, without a ref.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
          replace: {
            type: 'boolean',
            description:
              'Set true when the site rejected the saved sign-in, to ask the user for a new one.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_fill_payment',
      description:
        "Fill a payment form on the current page with the card the user entered for this site. The gateway types the details into the fields you name; you never see them. Name each card field this page shows, then check the order and place it yourself. If no card is held for the site, or replace is true, the user sees a card in their chat that takes the details, and you stop and tell them. Never ask for card details in chat. Type the cardholder's name with browser_type. Dropdowns are not filled; for those, use browser_take_over so the user picks them.",
      parameters: {
        type: 'object',
        properties: {
          number_ref: {
            type: 'string',
            description: 'Card number field reference from browser_snapshot.',
          },
          expiry_ref: {
            type: 'string',
            description:
              'Reference of a single expiry field (MM/YY) from browser_snapshot.',
          },
          expiry_month_ref: {
            type: 'string',
            description: 'Expiry month text field (MM), when it is separate.',
          },
          expiry_year_ref: {
            type: 'string',
            description: 'Expiry year text field, when it is separate.',
          },
          expiry_year_format: {
            type: 'string',
            enum: ['YY', 'YYYY'],
            description:
              'What the separate year field takes, from its placeholder or label. Default YY.',
          },
          cvc_ref: {
            type: 'string',
            description: 'Security code (CVC/CVV) field reference.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector for card fields inside a payment iframe. Use "main" to target the main document again.',
          },
          replace: {
            type: 'boolean',
            description:
              'Set true when the site rejected the card, or the user wants another one, to ask the user again.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_upload',
      description:
        'Upload one or more local files to a file input. Prefer a snapshot ref (for example "@e12"); if that ref points to a wrapper (like a span/button), provide selector for the underlying input[type=file].',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description:
              'Optional element reference from browser_snapshot (for example "@e12").',
          },
          selector: {
            type: 'string',
            description:
              'Optional CSS selector for the actual file input (for example input[type="file"]).',
          },
          path: {
            type: 'string',
            description:
              'Primary local file path to upload (relative to /workspace or absolute /discord-media-cache path).',
          },
          files: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Optional additional local file paths for multi-file inputs.',
          },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_press',
      description:
        'Press a keyboard key in the active page (Enter, Tab, Escape, etc.).',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Keyboard key name.' },
          frame: {
            type: 'string',
            description:
              'Optional frame selector. Use "main" to target the main document again.',
          },
        },
        required: ['key'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_scroll',
      description: 'Scroll the current page up or down.',
      parameters: {
        type: 'object',
        properties: {
          direction: {
            type: 'string',
            description: 'Scroll direction: "up" or "down".',
          },
          pixels: {
            type: 'number',
            description: 'Optional pixel amount (default: 800).',
          },
        },
        required: ['direction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_back',
      description: 'Navigate back in browser history.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_screenshot',
      description:
        'Capture a screenshot. Output path is constrained under /workspace/.browser-artifacts for safety.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'Optional filename or subpath relative to .browser-artifacts, for example "shot.png". Do not include a .browser-artifacts/ prefix.',
          },
          fullPage: {
            type: 'boolean',
            description: 'Capture full page when true.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_pdf',
      description:
        'Save the current page as PDF artifact. Output path is constrained under /workspace/.browser-artifacts for safety. Use for export/sharing only, not for text extraction or summarization.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'Optional relative output path under .browser-artifacts.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_vision',
      description:
        'Capture the current browser page screenshot and analyze it with a vision model. Use only for active browser-tab/page tasks, not for Discord-uploaded files.',
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: 'Question to ask about the current page screenshot.',
          },
        },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_get_images',
      description: 'Extract image URLs and alt text from the current page.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_console',
      description:
        'Return console messages captured from the current page; optionally clear them.',
      parameters: {
        type: 'object',
        properties: {
          clear: {
            type: 'boolean',
            description:
              'When true, clear stored console messages before returning.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_network',
      description:
        'Return recorded network requests and resource timings from the current page; optionally clear them.',
      parameters: {
        type: 'object',
        properties: {
          filter: {
            type: 'string',
            description: 'Optional URL substring filter.',
          },
          clear: {
            type: 'boolean',
            description:
              'When true, clear recorded network request history first.',
          },
        },
        required: [],
      },
    },
  },
  BROWSER_EVALUATE_TOOL_DEFINITION,
  {
    type: 'function',
    function: {
      name: 'browser_downloads',
      description:
        'List recent files in the managed browser downloads directory. Use after download clicks to verify the file path when the page or Chrome UI downloads outside the normal automation event.',
      parameters: {
        type: 'object',
        properties: {
          filter: {
            type: 'string',
            description:
              'Optional filename/path substring filter, for example an invoice number when the requested downloadPath included it.',
          },
          limit: {
            type: 'number',
            description:
              'Maximum files to return, newest first. Defaults to 10.',
          },
          waitMs: {
            type: 'number',
            description:
              'Optional time in milliseconds to wait for at least one matching stable download. Maximum 30000.',
          },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_close',
      description:
        'Close the current browser session and release associated resources.',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
];
