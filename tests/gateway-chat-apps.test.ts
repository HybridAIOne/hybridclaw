import { once } from 'node:events';
import fs from 'node:fs';
import http, { type RequestListener } from 'node:http';
import path from 'node:path';
import { assertBrowserNavigationUrl } from '@hybridclaw/shared/browser-navigation';
import { appViewPath } from '@hybridclaw/shared/gallery-apps';
import { expect, test, vi } from 'vitest';
import type { ExecutorRequest } from '../src/agent/executor-types.js';
import type {
  GatewayChatRequest,
  GatewayChatResult,
} from '../src/gateway/gateway-types.js';
import type { ContainerOutput } from '../src/types/container.js';
import {
  createHttpDriver,
  DEFAULT_TEST_GATEWAY_API_TOKEN,
  makeRequest,
} from './helpers/gateway-http.js';
import { setupGatewayTest } from './helpers/gateway-test-setup.js';

const { runAgent } = vi.hoisted(() => ({
  runAgent: vi.fn<(request: ExecutorRequest) => Promise<ContainerOutput>>(),
}));
vi.mock('../src/agent/agent.js', () => ({ runAgent }));
vi.mock('../src/session/session-title.js', async (original) => ({
  ...(await original<object>()),
  startSessionTitle: () => null,
}));

const { setupHome } = setupGatewayTest({
  tempHomePrefix: 'hybridclaw-chat-gallery-',
  envVars: ['GATEWAY_API_TOKEN'],
  cleanup: () => {
    runAgent.mockReset();
  },
});

const origin = 'http://127.0.0.1:9090';
const source = 'apps/tally.html';
const original = '<html><title>Tally</title><body>Zero</body></html>';
const changed = '<html><title>Score</title><body>One</body></html>';
const request: GatewayChatRequest = {
  sessionId: 'web:counter',
  guildId: null,
  channelId: 'web',
  userId: 'user_a',
  username: 'web',
  content: 'Make a counter',
  agentId: 'main',
  gallery: { origin },
};

function reply(result: string, file?: string): ContainerOutput {
  return {
    status: 'success',
    result,
    toolsUsed: file ? ['edit'] : [],
    toolExecutions: file
      ? [
          {
            name: 'edit',
            arguments: JSON.stringify({ path: file }),
            result: 'ok',
            durationMs: 1,
          },
        ]
      : [],
  };
}

function lastPrompt() {
  return String(runAgent.mock.calls.at(-1)?.[0].messages.at(-1)?.content);
}

async function setup() {
  setupHome({ GATEWAY_API_TOKEN: DEFAULT_TEST_GATEWAY_API_TOKEN });
  const db = await import('../src/memory/db.js');
  db.initDatabase({ quiet: true });
  const store = await import('../src/memory/apps.js');
  const { agentWorkspaceDir } = await import('../src/infra/ipc.js');
  const { prepareChatApps } = await import('../src/gateway/chat-apps.js');
  const workspace = agentWorkspaceDir('main');
  function write(ref: string, html: string) {
    const file = path.join(workspace, ref);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
    return { path: file, filename: path.basename(file), mimeType: 'text/html' };
  }
  const prepare = (turn: Partial<GatewayChatRequest> = {}) =>
    prepareChatApps({ ...request, ...turn }, 'main', workspace);
  const create = (sourceKey = source, agentId = 'main') =>
    store.createApp({
      title: 'Tally',
      html: original,
      sourceKey,
      agentId,
      sessionId: request.sessionId,
    });
  return { db, store, workspace, write, prepare, create };
}

async function httpDriver() {
  const { startGatewayHttpServer } = await import(
    '../src/gateway/gateway-http-server.js'
  );
  const listen = vi.spyOn(http.Server.prototype, 'listen').mockReturnThis();
  startGatewayHttpServer().setReady();
  const server = listen.mock.contexts[0] as http.Server;
  const send = createHttpDriver(
    server.listeners('request')[0] as RequestListener,
  );
  return async (
    url: string,
    body?: unknown,
    token = DEFAULT_TEST_GATEWAY_API_TOKEN,
  ) => {
    const response = send(
      makeRequest({
        url,
        method: body ? 'POST' : 'GET',
        body,
        headers: {
          host: new URL(origin).host,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
      }),
    );
    if (!response.writableFinished) await once(response, 'finish');
    expect(response.statusCode).toBe(200);
    return response;
  };
}

test('ordinary web chat → React conversion → pasted view URL updates one sandboxed HTML app', async () => {
  const { db, store, write } = await setup();
  const send = await httpDriver();
  const chat = async (content: string, stream = false) => {
    const res = await send('/api/chat', {
      content,
      stream,
      sessionId: request.sessionId,
      agentId: 'main',
    });
    const last = JSON.parse(
      stream ? res.body.trim().split('\n').at(-1)! : res.body,
    );
    return (stream ? last.result : last) as GatewayChatResult;
  };
  runAgent.mockImplementationOnce(async () => ({
    ...reply(source),
    artifacts: [write(source, original)],
  }));
  const built = await chat(request.content);
  const id = built.apps![0].id;
  const view = appViewPath(id);
  expect(store.getApp(id)?.sourceKey).toBe(source);
  expect(built.result).toContain(`](${view})`);
  const { REACT_APP_GUIDANCE } = await import('../src/apps/app-generator.js');
  const react =
    '<html><title>Tally</title><body>' +
    REACT_APP_GUIDANCE.slice(REACT_APP_GUIDANCE.indexOf('<div')) +
    '</body></html>';
  runAgent.mockImplementationOnce(async () => {
    write(source, react);
    return reply('Converted.', '/workspace/' + source);
  });
  const converted = await chat('Use React for this.', true);
  expect(lastPrompt()).toContain(source);
  expect(lastPrompt()).toContain(view);
  expect(lastPrompt()).toContain('ReactDOM.createRoot');
  expect(lastPrompt()).toContain('srcdoc');
  expect(lastPrompt()).not.toContain(original);
  expect(converted.apps?.map((app) => app.id)).toEqual([id]);
  expect(converted.artifacts ?? []).toHaveLength(0);
  expect(store.getApp(id)?.html).toBe(react);
  expect(converted.result).toContain(view);
  const rendered = await send(view);
  expect(rendered.getHeader('content-security-policy')).toMatch(
    /sandbox allow-scripts/,
  );
  expect(rendered.getHeader('content-security-policy')).not.toContain(
    'allow-same-origin',
  );
  expect(rendered.body).toBe(react);
  await expect(assertBrowserNavigationUrl(origin + view)).rejects.toThrow(
    /SSRF guard/,
  );
  const edit = `Change this [counter](${origin}${view}).`;
  runAgent.mockImplementationOnce(async () => {
    write(source, changed);
    return reply('Updated.', source);
  });
  const updated = await chat(edit);
  expect(lastPrompt()).toContain(source);
  expect(updated.apps?.[0].id).toBe(id);
  expect(store.listApps()).toHaveLength(1);
  expect((await send(view)).body).toBe(changed);
  const history = db.getConversationHistory(updated.sessionId!, 2);
  expect(history[0].content).toBe(updated.result);
  expect(history[1].content).toBe(edit);
}, 30_000);

test('HTTP claims and the per-app token allowlist gate both source resolution and capture', async () => {
  const { store, create, write } = await setup();
  const send = await httpDriver();
  const { createApiToken } = await import('../src/security/api-tokens.js');
  const { id } = create();
  write(source, original);
  const actions = ['chat.send', 'apps.read', 'apps.view', 'apps.write'];
  for (const [allowed, claims] of [
    [false, { actions: ['chat.send'], appIds: [id] }],
    [false, { actions: actions.slice(0, -1), appIds: [id] }],
    [false, { actions, appIds: ['other'] }],
    [false, { actions: ['chat.send'], agentIds: ['main'], appIds: [id] }],
    [false, { actions }],
    [true, { actions, appIds: [id] }],
  ] as const) {
    const { token } = createApiToken({ label: 'Gallery test', claims });
    runAgent.mockImplementationOnce(async () => ({
      ...reply(source),
      artifacts: [write(source, changed)],
    }));
    const { body } = await send(
      '/api/chat',
      { ...request, content: appViewPath(id), appBuild: true },
      token,
    );
    expect(lastPrompt().includes(source)).toBe(allowed);
    expect(Boolean(JSON.parse(body).apps)).toBe(allowed);
    expect(store.getApp(id)?.html).toBe(allowed ? changed : original);
  }
}, 30_000);

test('a saved attachment disambiguates a shortened source and the selected ID survives recapture', async () => {
  const { db, store, write, create, prepare } = await setup();
  const session = db.getOrCreateSession(request.sessionId, null, 'web', 'main');
  const item = write(source, original);
  const app = store.createApp({
    title: 'Tally',
    html: original,
    sourceKey: item.filename,
    category: 'productivity',
    kind: 'live',
    agentId: 'main',
    sessionId: session.id,
  });
  db.storeMessage(session.id, 'assistant', null, 'assistant', source, 'main', [
    item,
  ]);
  const sibling = create('other/tally.html');
  const turn = prepare({ content: appViewPath(app.id) });
  expect(turn?.prompt).toContain(source);
  const response = turn?.finish?.('Done.', {
    ...reply('Done.'),
    artifacts: [write(source, changed)],
  });
  expect(response?.apps[0].id).toBe(app.id);
  expect(store.getApp(app.id)).toMatchObject({
    sourceKey: source,
    kind: 'live',
    category: 'productivity',
    html: changed,
  });
  expect(store.getApp(sibling.id)?.html).toBe(original);
});

test('a shortened source must match one unambiguous attachment and its saved HTML', async () => {
  const { db, create, write, prepare } = await setup();
  const session = db.getOrCreateSession(request.sessionId, null, 'web', 'main');
  const app = create('tally.html');
  const turn = { content: appViewPath(app.id) };
  const attach = (file: string, html: string) =>
    db.storeMessage(session.id, 'assistant', null, 'assistant', file, 'main', [
      write(file, html),
    ]);
  attach(source, changed);
  expect(prepare(turn)?.finish).toBeUndefined();
  write(source, original);
  expect(prepare(turn)?.prompt).toContain(source);
  attach('other/tally.html', original);
  expect(prepare(turn)?.finish).toBeUndefined();
});

test('rejects unrelated, malformed and ambiguous links without falling back to session context', async () => {
  const { create, write, prepare } = await setup();
  write(source, original);
  const view = appViewPath(create().id);
  expect(
    prepare({ sessionId: 'web:another', content: view })?.prompt,
  ).toContain(source);
  for (const content of [
    'https://example.com' + view,
    'http://127.0.0.1:9091' + view,
    '//example.com' + view,
    'file:///' + view,
    '/api/status',
    origin + '/admin',
    origin + '/other?next=' + view,
    origin + '/api/apps/%2F/view',
    'http://user@127.0.0.1:9090' + view,
    view + '/extra',
    view.replace('/view', '/bridge/tool'),
    view + ' ' + appViewPath('different'),
    origin + '/a/..' + view,
  ])
    expect(prepare({ content })?.prompt).not.toContain(source);
  expect(prepare({ content: `<${view}?transient=discard>` })?.prompt).toContain(
    source,
  );
  expect(
    prepare({ content: `<${view}?transient=discard>` })?.prompt,
  ).not.toContain('discard');
  expect(prepare({ sessionId: 'web:another' })?.prompt).not.toContain(source);
  expect(prepare({ gallery: undefined })).toBeUndefined();
});

test('wrong agent, missing, unsafe and scoped sources never identify a file or accept replacement HTML', async () => {
  const { create, write, prepare, workspace } = await setup();
  const item = write(source, original);
  const outside = write('../outside.html', changed);
  fs.symlinkSync(outside.path, path.join(workspace, 'apps/link.html'));
  write('scopes/private/tally.html', original);
  for (const app of [
    create(source, 'other'),
    create('../outside.html'),
    create(outside.path),
    create('apps/missing.html'),
    create('apps/link.html'),
    create('scopes/private/tally.html'),
    create('inline'),
  ]) {
    const turn = prepare({
      sessionId: 'web:another',
      content: appViewPath(app.id),
      appBuild: true,
    });
    expect(turn?.prompt).not.toContain(app.sourceKey!);
    expect(
      turn?.finish?.(changed, { ...reply(changed), artifacts: [item] }),
    ).toBeUndefined();
  }
});

test('failed edits, JSX-only replies, corrupt HTML and deletion during the turn cannot replace the app', async () => {
  const { create, write, prepare, store } = await setup();
  const { id } = create();
  write(source, original);
  const turn = prepare({ content: appViewPath(id), appBuild: true });
  for (const output of [
    reply('apps/tally.jsx', 'apps/tally.jsx'),
    { ...reply('Done.'), artifacts: [write('other/tally.html', changed)] },
    {
      ...reply('Done.'),
      artifacts: [write('apps/widget.html', changed)].map((a) => ({
        ...a,
        mimeType: 'application/vnd.hybridai.widget+html',
      })),
    },
    { ...reply('Done.'), status: 'error' as const, error: 'failed' },
  ])
    expect(turn?.finish?.(output.result ?? '', output)).toBeUndefined();
  write(source, changed);
  for (const failure of [{ blocked: true }, { isError: true }]) {
    const failed = reply(source, source);
    Object.assign(failed.toolExecutions![0], failure);
    expect(turn?.finish?.(source, failed)).toBeUndefined();
  }
  for (const invalid of ['export default App', '<html><body>partial']) {
    expect(
      turn?.finish?.(source, {
        ...reply(source),
        artifacts: [write(source, invalid)],
      }),
    ).toBeUndefined();
  }
  expect(store.getApp(id)?.html).toBe(original);
  store.deleteApp(id);
  expect(
    turn?.finish?.(source, {
      ...reply(source),
      artifacts: [write(source, changed)],
    }),
  ).toBeUndefined();
  expect(store.listApps()).toHaveLength(0);
});

test('builder file references and attachments converge, while inline HTML stays in its own session', async () => {
  const { store, write, prepare } = await setup();
  write(source, original);
  const built = prepare({
    appBuild: true,
    appKind: 'live',
    appCategory: 'productivity',
  })?.finish?.(source, reply(source));
  const app = built!.apps[0];
  const turn = prepare({ content: appViewPath(app.id) });
  const text = `[View](${appViewPath(app.id)})`;
  const updated = turn?.finish?.(text, {
    ...reply(text),
    artifacts: [write(source, changed)],
  });
  expect(updated?.text).toBe(text);
  expect(store.getApp(app.id)).toMatchObject({
    sourceKey: source,
    kind: 'live',
    category: 'productivity',
    html: changed,
  });
  const sessionId = 'web:inline';
  const inline = prepare({ sessionId, appBuild: true })?.finish?.(
    original,
    reply(original),
  );
  const id = inline!.apps[0].id;
  expect(
    prepare({ sessionId, content: appViewPath(id) })?.finish?.(
      changed,
      reply(changed),
    )?.apps[0].id,
  ).toBe(id);
  expect(prepare({ content: appViewPath(id) })?.finish).toBeUndefined();
  expect(store.listApps()).toHaveLength(2);
});

test('a concurrent gallery update or pending approval leaves the previous capture intact', async () => {
  const { create, write, store, prepare } = await setup();
  const app = create();
  write(source, original);
  const turn = prepare({ content: appViewPath(app.id) });
  const output = { ...reply(source), artifacts: [write(source, changed)] };
  expect(
    turn?.finish?.(source, {
      ...output,
      pendingApproval: {
        approvalId: 'test',
        intent: 'edit',
        prompt: 'edit',
        reason: 'edit',
        allowAll: false,
        allowAgent: false,
        allowSession: false,
        expiresAt: null,
      },
    }),
  ).toBeUndefined();
  expect(store.getApp(app.id)?.html).toBe(original);
  const latest = '<html>concurrent</html>';
  store.upsertAppArtifact({
    agentId: 'main',
    sessionId: request.sessionId,
    sourceKey: source,
    title: 'Other',
    html: latest,
  });
  expect(turn?.finish?.(source, output)).toBeUndefined();
  expect(store.getApp(app.id)?.html).toBe(latest);
});

test('a scoped request cannot read or recapture the unscoped workspace app', async () => {
  const { create, write, store } = await setup();
  const app = create();
  write(source, original);
  const { createScope } = await import('../src/scopes/scope-store.js');
  const scope = createScope({
    agentId: 'main',
    name: 'Project',
    connectors: [],
  });
  const send = await httpDriver();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline');
    }),
  );
  runAgent.mockImplementationOnce(async () => ({
    ...reply(source),
    artifacts: [write(source, changed)],
  }));
  const res = await send('/api/chat', {
    ...request,
    sessionId: 'web:scoped',
    scope: scope.id,
    content: appViewPath(app.id),
  });
  expect(JSON.parse(res.body).scope).toBe(scope.id);
  expect(lastPrompt()).not.toContain(source);
  expect(JSON.parse(res.body).apps).toBeUndefined();
  expect(store.getApp(app.id)?.html).toBe(original);
}, 30_000);
