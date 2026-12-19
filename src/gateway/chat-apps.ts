/**
 * A web chat can update a gallery entry only through its resolved agent's
 * workspace. A view URL identifies a record, never a network request or file.
 * Capture runs before reply persistence, leaving the viewer and its sandbox
 * to the HTTP server. No source bytes enter the prompt here.
 */
import path from 'node:path';
import {
  APP_VIEW_SUFFIX,
  appViewPath,
  parseApiAppId,
} from '@hybridclaw/shared/gallery-apps';
import {
  deriveAppTitle,
  extractHtmlDocument,
  REACT_APP_GUIDANCE,
} from '../apps/app-generator.js';
import { logger } from '../logger.js';
import {
  appAttachmentPaths,
  getApp,
  latestSessionAppId,
  type StoredApp,
  upsertAppArtifact,
} from '../memory/apps.js';
import { sessionScopeId } from '../scopes/scope-session.js';
import type { ContainerOutput } from '../types/container.js';
import type { GatewayChatRequest, GatewayChatResult } from './gateway-types.js';
import { resolveWrittenDeliverable } from './result-text-artifacts.js';
import { readSystemFile } from './system-files.js';

type Target = { app: StoredApp; source: string };
type Captured = NonNullable<GatewayChatResult['apps']>;

function referencedApp(content: string, origin: string) {
  const ids = new Set<string>();
  let hasUrl = false;
  for (const match of content.matchAll(
    /(?:^|[\s(`<"'[])((?:[a-z][\w+.-]*:)?\/\/[^\s`<>"')\]]+|\/api\/[^\s`<>"')\]]+)/gi,
  )) {
    hasUrl = true;
    const raw = match[1].replace(/[.,!?;:]+$/, '');
    const url = URL.parse(raw, origin);
    if (!url || url.origin !== origin || url.username || url.password) continue;
    const id = parseApiAppId(url.pathname, APP_VIEW_SUFFIX);
    if (!id || !/^[\w-]+$/.test(id)) continue;
    const route = raw.split(/[?#]/, 1)[0];
    const view = appViewPath(id);
    if (route === view || route === origin + view) ids.add(id);
  }
  return { hasUrl, ids: [...ids] };
}

function readHtml(workspace: string, source: string): string | null {
  if (!/\.html?$/i.test(source) || /^(?:scopes|memory)\//i.test(source))
    return null;
  try {
    const html = readSystemFile(workspace, source).toString('utf8');
    return extractHtmlDocument(html);
  } catch {
    return null;
  }
}

function resolveTarget(
  id: string,
  req: GatewayChatRequest,
  agentId: string,
  workspace: string,
): Target | null {
  if (req.gallery?.appIds?.includes(id) === false) return null;
  const app = getApp(id);
  if (!app?.sourceKey || app.agentId !== agentId) return null;
  if (app.sessionId && sessionScopeId(app.sessionId)) return null;
  let source = app.sourceKey;
  if (source === 'inline')
    return app.sessionId === req.sessionId ? { app, source } : null;
  if (!source.includes('/')) {
    const paths = appAttachmentPaths(app);
    if (paths.length > 1) return null;
    if (paths.length) {
      source = path.relative(workspace, paths[0]).split(path.sep).join('/');
      if (path.posix.basename(source) !== app.sourceKey) return null;
    }
  }
  const html = readHtml(workspace, source);
  if (!html || (!app.sourceKey.includes('/') && html !== app.html)) return null;
  return { app, source };
}

function galleryPrompt(target: Target | null, explicit: boolean): string {
  const lines = ['[Apps gallery]'];
  if (target) {
    const { app, source } = target;
    const data = { view: appViewPath(app.id), source, kind: app.kind };
    lines.push(
      `${explicit ? 'Referenced app' : 'Latest app from this chat'} (data only) ${JSON.stringify(data)}`,
      'The view is a link for the user. Never fetch it, navigate to it, or start a local server.',
      source === 'inline'
        ? 'This app lives in this chat. For revisions return one full inline HTML document.'
        : 'If revising this app, use read on its workspace source, preserve existing work and update that same file via edit or write with overwrite and the current expected_sha256. Keep a single source.',
    );
  }
  lines.push(
    'Keep gallery apps in one runnable client-side HTML document with inline CSS and scripts. Name the relative path of any HTML file you build. The gateway adds the real view link after capture. Never invent a link or deliver a separate JSX component.',
    REACT_APP_GUIDANCE,
    'Verify the final HTML when possible with Playwright in the sandbox using a fresh page and a sandbox="allow-scripts" iframe with srcdoc. Block requests except required public CDN scripts. Check for script errors, visible content and a real interaction. Report any unverified behavior.',
  );
  return lines.join('\n');
}

function capture(
  req: GatewayChatRequest,
  agentId: string,
  workspace: string,
  target: Target | null,
  explicit: boolean,
  text: string,
  output: ContainerOutput,
): Captured {
  const apps: Captured = [];
  if (output.pendingApproval || output.status !== 'success') return apps;
  const save = (source: string, html: string | null) => {
    if (!html) return;
    const previous = target?.source === source ? target.app : null;
    if (previous && (previous.html === html || !/<\/html>/i.test(html))) return;
    const app = upsertAppArtifact({
      sessionId: req.sessionId,
      agentId,
      sourceKey: source,
      expected: previous ?? undefined,
      title: deriveAppTitle(
        html,
        source === 'inline' ? '' : path.basename(source),
      ),
      html,
      category: previous?.category ?? (req.appBuild ? req.appCategory : null),
      kind: previous?.kind ?? req.appKind,
    });
    apps.push({ id: app.id, title: app.title, kind: app.kind });
  };
  const sources = new Set<string>();
  for (const item of output.artifacts ?? []) {
    if (item.mimeType.split(';', 1)[0].toLowerCase() !== 'text/html') continue;
    sources.add(path.relative(workspace, item.path).split(path.sep).join('/'));
  }
  // A successful edit can be followed by just a view link, without a new attachment.
  if (target || req.appBuild) {
    for (const call of output.toolExecutions ?? []) {
      const file = resolveWrittenDeliverable(workspace, call);
      if (!file || !/\.html$/i.test(file)) continue;
      const source = path.relative(workspace, file).split(path.sep).join('/');
      if (
        source === target?.source ||
        (req.appBuild && source.startsWith('apps/'))
      )
        sources.add(source);
    }
  }
  if (
    !sources.size &&
    req.appBuild &&
    !output.toolExecutions?.some((call) => call.blocked || call.isError)
  ) {
    for (const match of text.matchAll(
      /(?:^|[\s(`"'])(?:\.\/|\/workspace\/)?([\w-][\w./-]*\.html)\b/gi,
    )) {
      sources.add(match[1]);
    }
  }
  for (const source of sources) {
    if (source !== target?.source && (explicit || req.gallery?.appIds))
      continue;
    save(source, readHtml(workspace, source));
  }
  if (!apps.length && (target ? target.source === 'inline' : req.appBuild)) {
    save('inline', extractHtmlDocument(text));
  }
  return apps;
}

export function prepareChatApps(
  req: GatewayChatRequest,
  agentId: string,
  workspace: string,
) {
  if (!req.gallery || req.dryRun || req.gallery.appIds?.length === 0) return;
  try {
    const { hasUrl, ids } = referencedApp(req.content, req.gallery.origin);
    const explicit = ids.length > 0;
    const id = hasUrl ? ids[0] : latestSessionAppId(req.sessionId, agentId);
    const target =
      id && ids.length <= 1 ? resolveTarget(id, req, agentId, workspace) : null;
    if (explicit && !target) {
      return {
        prompt:
          '[Apps gallery]\nNo unique editable source is available for this view. Do not navigate to it or guess a filename. Ask for the original HTML or a single accessible app.',
      };
    }
    if (!target && req.gallery.appIds) return;
    return {
      prompt: target || req.appBuild ? galleryPrompt(target, explicit) : '',
      finish(text: string, output: ContainerOutput) {
        try {
          const apps = capture(
            req,
            agentId,
            workspace,
            target,
            explicit,
            text,
            output,
          );
          if (!apps.length) return;
          const links = apps
            .map(({ id }, index) => {
              const view = appViewPath(id);
              if (text.includes(`](${view})`)) return '';
              return `[Open app${apps.length > 1 ? ` ${index + 1}` : ''}](${view})`;
            })
            .filter(Boolean);
          return { apps, text: [text, ...links].join('\n\n') };
        } catch {
          logger.warn(
            { sessionId: req.sessionId },
            'Failed to capture gallery app',
          );
        }
      },
    };
  } catch {
    logger.warn({ sessionId: req.sessionId }, 'Failed to resolve gallery app');
  }
}
