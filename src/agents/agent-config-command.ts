import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '@hybridclaw/shared/atomic-write';
import { readOptionalString } from '@hybridclaw/shared/primitive-values';
import { agentWorkspaceDir } from '../infra/ipc.js';
import { normalizeOptionalTrimmedUniqueStringArray } from '../utils/normalized-strings.js';
import { isRecord } from '../utils/type-guards.js';
import { ensureBootstrapFiles } from '../workspace.js';
import { turnOffAgentOnboarding } from './agent-onboarding.js';
import {
  getAgentById,
  getStoredAgentConfig,
  upsertRegisteredAgent,
} from './agent-registry.js';
import {
  activateAgentInRuntimeConfig,
  syncConfiguredAgentInRuntimeConfig,
} from './agent-runtime-config.js';
import {
  type AgentConfig,
  type AgentModelConfig,
  hasSnakeCamelAlias,
  normalizeAgentCv,
  normalizeAgentEscalationTarget,
  normalizeAgentProxyConfig,
  normalizeAgentReasoningEffort,
  normalizeAgentWebSearchConfig,
  resolveSnakeCamelAlias,
} from './agent-types.js';

const MARKDOWN_MAX_BYTES = 200_000;
const IMAGE_ASSET_MAX_BYTES = 5_000_000;
const IMAGE_ASSET_DIR = 'assets';
const IMAGE_EXTENSIONS = new Set([
  '.gif',
  '.jpeg',
  '.jpg',
  '.png',
  '.svg',
  '.webp',
]);
const IMAGE_EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
};
const TOP_LEVEL_MARKDOWN_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;

export interface ApplyAgentConfigJsonOptions {
  activate?: boolean;
  replace?: boolean;
}

export interface ApplyAgentConfigJsonResult {
  agent: AgentConfig;
  workspacePath: string;
  markdownFiles: string[];
  runtimeConfigChanged: boolean;
}

type AgentConfigJsonPayload = Record<string, unknown> & {
  agent?: unknown;
  files?: unknown;
  markdown?: unknown;
};

function normalizeRequiredStringField(
  fieldName: string,
  value: unknown,
): string {
  if (typeof value !== 'string') {
    throw new Error(`\`${fieldName}\` must be a string.`);
  }
  const normalized = value.trim();
  if (!normalized) {
    throw new Error(`Agent config JSON requires a non-empty \`${fieldName}\`.`);
  }
  return normalized;
}

function normalizeOptionalStringField(
  fieldName: string,
  value: unknown,
): string | undefined {
  if (value === null) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`\`${fieldName}\` must be a string or null.`);
  }
  const normalized = value.trim();
  return normalized || undefined;
}

function normalizeOptionalStringArrayField(
  fieldName: string,
  value: unknown,
): string[] | undefined {
  if (value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`\`${fieldName}\` must be an array of strings or null.`);
  }
  if (value.some((entry) => typeof entry !== 'string')) {
    throw new Error(`\`${fieldName}\` must be an array of strings or null.`);
  }
  return normalizeOptionalTrimmedUniqueStringArray(value);
}

function normalizeModelConfig(value: unknown): AgentModelConfig | undefined {
  if (typeof value === 'string') {
    const normalized = value.trim();
    return normalized || undefined;
  }
  if (!isRecord(value)) return undefined;

  const primary = readOptionalString(value.primary);
  if (!primary) return undefined;
  return { primary };
}

function parseAgentConfigJson(rawJson: string): AgentConfigJsonPayload {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!isRecord(parsed)) {
      throw new Error('Agent config JSON must be an object.');
    }
    return parsed;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid agent config JSON: ${error.message}`);
    }
    throw error;
  }
}

function resolveAgentConfigInput(
  payload: AgentConfigJsonPayload,
): Record<string, unknown> {
  if (payload.agent !== undefined) {
    if (!isRecord(payload.agent)) {
      throw new Error('`agent` must be an object when provided.');
    }
    return payload.agent;
  }
  return payload;
}

function applyAgentConfigFieldUpdates(
  base: AgentConfig,
  updates: Record<string, unknown>,
): AgentConfig {
  const id = Object.hasOwn(updates, 'id')
    ? normalizeRequiredStringField('id', updates.id)
    : base.id;

  const next: AgentConfig = { ...base, id };
  if (Object.hasOwn(updates, 'name')) {
    const name = normalizeOptionalStringField('name', updates.name);
    if (name) next.name = name;
    else delete next.name;
  }
  if (Object.hasOwn(updates, 'displayName')) {
    const displayName = normalizeOptionalStringField(
      'displayName',
      updates.displayName,
    );
    if (displayName) next.displayName = displayName;
    else delete next.displayName;
  }
  if (Object.hasOwn(updates, 'imageAsset')) {
    const imageAsset = normalizeOptionalStringField(
      'imageAsset',
      updates.imageAsset,
    );
    if (imageAsset) next.imageAsset = imageAsset;
    else delete next.imageAsset;
  }
  if (Object.hasOwn(updates, 'emptyChatHeader')) {
    const emptyChatHeader = normalizeOptionalStringField(
      'emptyChatHeader',
      updates.emptyChatHeader,
    );
    if (emptyChatHeader) next.emptyChatHeader = emptyChatHeader;
    else delete next.emptyChatHeader;
  }
  if (Object.hasOwn(updates, 'model')) {
    const model = normalizeModelConfig(updates.model);
    if (model) next.model = model;
    else delete next.model;
  }
  if (Object.hasOwn(updates, 'reasoningEffort')) {
    next.reasoningEffort =
      normalizeAgentReasoningEffort(updates.reasoningEffort) ?? undefined;
  }
  if (Object.hasOwn(updates, 'skills')) {
    const skills = normalizeOptionalStringArrayField('skills', updates.skills);
    if (skills !== undefined) next.skills = skills;
    else delete next.skills;
  }
  if (Object.hasOwn(updates, 'tools')) {
    const tools = normalizeOptionalStringArrayField('tools', updates.tools);
    if (tools !== undefined) next.tools = tools;
    else delete next.tools;
  }
  if (Object.hasOwn(updates, 'workspace')) {
    const workspace = normalizeOptionalStringField(
      'workspace',
      updates.workspace,
    );
    if (workspace) next.workspace = workspace;
    else delete next.workspace;
  }
  if (Object.hasOwn(updates, 'chatbotId')) {
    const chatbotId = normalizeOptionalStringField(
      'chatbotId',
      updates.chatbotId,
    );
    if (chatbotId) next.chatbotId = chatbotId;
    else delete next.chatbotId;
  }
  if (Object.hasOwn(updates, 'enableRag')) {
    if (typeof updates.enableRag === 'boolean') {
      next.enableRag = updates.enableRag;
    } else if (updates.enableRag === null) {
      delete next.enableRag;
    } else {
      throw new Error('`enableRag` must be a boolean or null.');
    }
  }
  if (Object.hasOwn(updates, 'onboarding')) {
    if (typeof updates.onboarding === 'boolean') {
      next.onboarding = updates.onboarding;
    } else if (updates.onboarding === null) {
      delete next.onboarding;
    } else {
      throw new Error('`onboarding` must be a boolean or null.');
    }
  }
  if (Object.hasOwn(updates, 'extends')) {
    const parentId = normalizeOptionalStringField('extends', updates.extends);
    if (parentId) next.extends = parentId;
    else delete next.extends;
  }
  if (Object.hasOwn(updates, 'role')) {
    const role = normalizeOptionalStringField('role', updates.role);
    if (role) next.role = role;
    else delete next.role;
  }
  if (hasSnakeCamelAlias(updates, 'reportsTo', 'reports_to')) {
    const reportsTo = normalizeOptionalStringField(
      'reportsTo',
      resolveSnakeCamelAlias(updates, 'reportsTo', 'reports_to'),
    );
    if (reportsTo) next.reportsTo = reportsTo;
    else delete next.reportsTo;
  }
  if (hasSnakeCamelAlias(updates, 'delegatesTo', 'delegates_to')) {
    const delegatesTo = normalizeOptionalStringArrayField(
      'delegatesTo',
      resolveSnakeCamelAlias(updates, 'delegatesTo', 'delegates_to'),
    );
    if (delegatesTo !== undefined) next.delegatesTo = delegatesTo;
    else delete next.delegatesTo;
  }
  if (Object.hasOwn(updates, 'peers')) {
    const peers = normalizeOptionalStringArrayField('peers', updates.peers);
    if (peers !== undefined) next.peers = peers;
    else delete next.peers;
  }
  if (Object.hasOwn(updates, 'cv')) {
    if (updates.cv === null) {
      delete next.cv;
    } else {
      const cv = normalizeAgentCv(updates.cv);
      if (!cv) {
        throw new Error(
          '`cv` must include at least one populated summary, background, capabilities, or asset field, or null.',
        );
      }
      next.cv = cv;
    }
  }
  if (Object.hasOwn(updates, 'escalationTarget')) {
    if (updates.escalationTarget === null) {
      delete next.escalationTarget;
    } else {
      const escalationTarget = normalizeAgentEscalationTarget(
        updates.escalationTarget,
      );
      if (!escalationTarget) {
        throw new Error(
          '`escalationTarget` must include non-empty string `channel` and `recipient` fields, or null.',
        );
      }
      next.escalationTarget = escalationTarget;
    }
  }
  if (Object.hasOwn(updates, 'webSearch')) {
    if (updates.webSearch === null) {
      delete next.webSearch;
    } else {
      const webSearch = normalizeAgentWebSearchConfig(
        updates.webSearch,
        'webSearch',
      );
      if (!webSearch) {
        throw new Error(
          '`webSearch` must include searxngBaseUrl or searxngBearerTokenRef fields, or null.',
        );
      }
      next.webSearch = webSearch;
    }
  }
  if (Object.hasOwn(updates, 'proxy')) {
    if (updates.proxy === null) {
      delete next.proxy;
    } else {
      const proxy = normalizeAgentProxyConfig(updates.proxy, 'proxy');
      if (!proxy) {
        throw new Error(
          '`proxy` must include kind, baseUrl, chatbotId, and apiKey fields, or null.',
        );
      }
      next.proxy = proxy;
    }
  }
  return next;
}

function resolveMarkdownInput(
  payload: AgentConfigJsonPayload,
): Record<string, string> {
  if (payload.markdown !== undefined && payload.files !== undefined) {
    throw new Error('Provide either `markdown` or `files`, not both.');
  }
  const markdown = payload.markdown ?? payload.files;
  if (markdown === undefined) return {};
  if (!isRecord(markdown)) {
    throw new Error(
      '`markdown`/`files` must be an object of filename to text.',
    );
  }
  const result: Record<string, string> = {};
  for (const [fileName, content] of Object.entries(markdown)) {
    if (typeof content !== 'string') {
      throw new Error(`Markdown file "${fileName}" must have string content.`);
    }
    result[fileName] = content;
  }
  return result;
}

function normalizeTopLevelMarkdownFileName(fileName: string): string {
  const normalized = fileName.trim();
  if (!TOP_LEVEL_MARKDOWN_FILE_RE.test(normalized)) {
    throw new Error(
      `Unsupported markdown file "${fileName}". Use a top-level .md filename such as IDENTITY.md.`,
    );
  }
  return normalized;
}

function parseImageAssetUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function normalizeImageExtension(value: string): string {
  const ext = path.extname(value).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext) ? ext : '';
}

function safeImageAssetFileName(
  sourceName: string,
  fallbackExt: string,
): string {
  const ext = normalizeImageExtension(sourceName) || fallbackExt;
  if (!ext) {
    throw new Error(
      '`imageAsset` must reference a supported image file: .gif, .jpg, .jpeg, .png, .svg, or .webp.',
    );
  }
  const rawBase = path.basename(sourceName, path.extname(sourceName));
  const safeBase = rawBase
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  return `${safeBase || 'agent-avatar'}${ext}`;
}

function writeImportedImageAsset(params: {
  workspacePath: string;
  fileName: string;
  content: Buffer;
}): string {
  if (params.content.byteLength > IMAGE_ASSET_MAX_BYTES) {
    throw new Error(
      `Image asset "${params.fileName}" exceeds the ${IMAGE_ASSET_MAX_BYTES}-byte limit.`,
    );
  }
  const relativePath = `${IMAGE_ASSET_DIR}/${params.fileName}`;
  writeFileAtomic(
    path.join(params.workspacePath, relativePath),
    params.content,
  );
  return relativePath;
}

async function downloadImageAsset(
  workspacePath: string,
  url: URL,
): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to download imageAsset from ${url.toString()}: ${response.status} ${response.statusText}`,
    );
  }
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > IMAGE_ASSET_MAX_BYTES) {
    throw new Error(
      `Image asset "${url.toString()}" exceeds the ${IMAGE_ASSET_MAX_BYTES}-byte limit.`,
    );
  }
  const contentType =
    response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ||
    '';
  if (contentType && !contentType.startsWith('image/')) {
    throw new Error('`imageAsset` URL must return an image content type.');
  }
  const fallbackExt = IMAGE_EXTENSION_BY_MIME_TYPE[contentType] || '';
  const sourceName = decodeURIComponent(path.basename(url.pathname) || '');
  const fileName = safeImageAssetFileName(sourceName, fallbackExt);
  const content = Buffer.from(await response.arrayBuffer());
  return writeImportedImageAsset({ workspacePath, fileName, content });
}

function resolveLocalImageAssetPath(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return fileURLToPath(url);
    return null;
  } catch {
    // Not a URL; continue with local path checks.
  }
  if (
    path.isAbsolute(value) ||
    value.startsWith('./') ||
    value.startsWith('../')
  ) {
    return path.resolve(value);
  }
  const cwdRelativePath = path.resolve(value);
  if (fs.existsSync(cwdRelativePath)) return cwdRelativePath;
  return null;
}

function copyLocalImageAsset(
  workspacePath: string,
  sourcePath: string,
): string {
  let stats: fs.Stats;
  try {
    stats = fs.statSync(sourcePath);
  } catch {
    throw new Error(`Image asset file not found: ${sourcePath}`);
  }
  if (!stats.isFile()) {
    throw new Error(`Image asset is not a file: ${sourcePath}`);
  }
  if (stats.size > IMAGE_ASSET_MAX_BYTES) {
    throw new Error(
      `Image asset "${sourcePath}" exceeds the ${IMAGE_ASSET_MAX_BYTES}-byte limit.`,
    );
  }
  const workspaceRelative = path.relative(workspacePath, sourcePath);
  if (
    workspaceRelative &&
    !workspaceRelative.startsWith('..') &&
    !path.isAbsolute(workspaceRelative)
  ) {
    return workspaceRelative.split(path.sep).join('/');
  }
  const fileName = safeImageAssetFileName(path.basename(sourcePath), '');
  return writeImportedImageAsset({
    workspacePath,
    fileName,
    content: fs.readFileSync(sourcePath),
  });
}

async function importImageAssetIfNeeded(
  workspacePath: string,
  imageAsset: string,
): Promise<string> {
  const url = parseImageAssetUrl(imageAsset);
  if (url) return downloadImageAsset(workspacePath, url);
  const localPath = resolveLocalImageAssetPath(imageAsset);
  if (localPath) return copyLocalImageAsset(workspacePath, localPath);
  return imageAsset;
}

function writeWorkspaceMarkdownFile(
  workspacePath: string,
  fileName: string,
  content: string,
): void {
  writeFileAtomic(path.join(workspacePath, fileName), content);
}

function normalizeMarkdownEntries(
  markdown: Record<string, string>,
): Array<{ fileName: string; content: string }> {
  return Object.entries(markdown).map(([fileName, content]) => {
    const normalizedFileName = normalizeTopLevelMarkdownFileName(fileName);
    const sizeBytes = Buffer.byteLength(content, 'utf-8');
    if (sizeBytes > MARKDOWN_MAX_BYTES) {
      throw new Error(
        `Markdown file "${normalizedFileName}" exceeds the ${MARKDOWN_MAX_BYTES}-byte limit.`,
      );
    }
    return {
      fileName: normalizedFileName,
      content,
    };
  });
}

export async function applyAgentConfigJson(
  rawJson: string,
  options: ApplyAgentConfigJsonOptions = {},
): Promise<ApplyAgentConfigJsonResult> {
  const payload = parseAgentConfigJson(rawJson);
  const configInput = resolveAgentConfigInput(payload);
  const id = readOptionalString(configInput.id);
  if (!id) {
    throw new Error('Agent config JSON requires a non-empty `id`.');
  }
  const markdownEntries = normalizeMarkdownEntries(
    resolveMarkdownInput(payload),
  );

  const existing = options.replace
    ? { id }
    : (getStoredAgentConfig(id) ?? getAgentById(id) ?? { id });
  const nextAgent = applyAgentConfigFieldUpdates(existing, configInput);
  ensureBootstrapFiles(nextAgent.id);
  const workspacePath = path.resolve(agentWorkspaceDir(nextAgent.id));
  fs.mkdirSync(workspacePath, { recursive: true });
  if (
    Object.hasOwn(configInput, 'imageAsset') &&
    typeof nextAgent.imageAsset === 'string'
  ) {
    nextAgent.imageAsset = await importImageAssetIfNeeded(
      workspacePath,
      nextAgent.imageAsset,
    );
  }
  const saved = upsertRegisteredAgent(nextAgent);
  const markdownFiles: string[] = [];
  for (const entry of markdownEntries) {
    writeWorkspaceMarkdownFile(workspacePath, entry.fileName, entry.content);
    markdownFiles.push(entry.fileName);
  }
  // A markdown BOOTSTRAP.md never restarts onboarding that is off or done.
  if (saved.onboarding === false) turnOffAgentOnboarding(saved.id);
  else if (markdownFiles.includes('BOOTSTRAP.md'))
    ensureBootstrapFiles(saved.id);
  // The saved view includes inherited defaults. Persist only local settings
  // so an effort edit cannot pin the parent's model or allowlists.
  const runtimeConfigChanged = options.activate
    ? activateAgentInRuntimeConfig(nextAgent)
    : false;
  // Without it the agent's `agents.list[]` entry, if any, would undo this
  // edit at the next config reload.
  if (!options.activate) {
    syncConfiguredAgentInRuntimeConfig(saved.id, nextAgent, {
      route: `agent.config:${saved.id}`,
      source: 'cli',
    });
  }

  return {
    agent: saved,
    workspacePath,
    markdownFiles,
    runtimeConfigChanged,
  };
}

export function validateAgentDefaultJson(rawJson: string): string {
  const payload = parseAgentConfigJson(rawJson);
  const input = resolveAgentConfigInput(payload);
  const id = normalizeRequiredStringField('id', input.id);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)) {
    throw new Error('Invalid agent id.');
  }
  const agent = applyAgentConfigFieldUpdates({ id }, input);
  if (agent.workspace || agent.extends || agent.imageAsset) {
    throw new Error(
      'Reset defaults require an independent workspace and no image asset.',
    );
  }
  const markdown = Object.fromEntries(
    normalizeMarkdownEntries(resolveMarkdownInput(payload)).map((entry) => [
      entry.fileName,
      entry.content,
    ]),
  );
  return JSON.stringify({ agent, markdown });
}
