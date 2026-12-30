import { execFileSync, execSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  cleanupStaleContainers,
  dockerE2eGate,
  getAvailablePort,
  removeContainer,
  startContainer,
  waitForHealth,
} from './helpers/docker-test-setup.js';
import { writeZipArchive } from './helpers/zip-archive.js';
import { useTempDir } from './test-utils.js';

/**
 * When HYBRIDAI_API_KEY is set (CI secret), the gateway uses a real key and
 * provider health probes and the chat API test hit the live API. Without it,
 * a dummy key lets the gateway start for static-content and endpoint tests.
 */

const { image: IMAGE, enabled: DOCKER_E2E } = dockerE2eGate(
  'HYBRIDCLAW_E2E_IMAGE',
);
const CI_FALLBACK_KEY = 'hai-ci-placeholder-not-a-real-key';
const API_KEY = process.env.HYBRIDAI_API_KEY || CI_FALLBACK_KEY;
const HAS_REAL_KEY = !!process.env.HYBRIDAI_API_KEY;
const WEB_API_TOKEN = 'e2e-test-token';
const CONTAINER_NAME = `hc-e2e-gw-${process.pid}`;
const STARTUP_TIMEOUT_MS = 45_000;
const REQUEST_TIMEOUT_MS = 5_000;

let HOST_PORT: number;
let GATEWAY_URL: string;

describe.skipIf(!DOCKER_E2E)('gateway Docker image', () => {
  beforeAll(async () => {
    cleanupStaleContainers('gw');

    HOST_PORT = await getAvailablePort(9199);
    GATEWAY_URL = `http://127.0.0.1:${HOST_PORT}`;

    startContainer({
      image: IMAGE,
      name: CONTAINER_NAME,
      port: { host: HOST_PORT, container: 9090 },
      env: {
        HYBRIDCLAW_ACCEPT_TRUST: 'true',
        HEALTH_HOST: '0.0.0.0',
        HYBRIDAI_API_KEY: API_KEY,
        WEB_API_TOKEN: WEB_API_TOKEN,
      },
    });

    try {
      await waitForHealth(`${GATEWAY_URL}/health`, STARTUP_TIMEOUT_MS);
    } catch (err) {
      try {
        const logs = execSync(`docker logs ${CONTAINER_NAME}`, {
          encoding: 'utf-8',
          timeout: 5_000,
        });
        console.error('--- gateway container logs ---\n', logs);
      } catch {
        // ignore
      }
      throw err;
    }
  }, STARTUP_TIMEOUT_MS + 10_000);

  afterAll(() => {
    removeContainer(CONTAINER_NAME);
  });

  // ── Runtime file checks ──────────────────────────────────────────────

  const requiredFiles = [
    // Browsable docs (markdown source)
    'docs/content/README.md',
    'docs/content/getting-started/README.md',
    'docs/content/getting-started/installation.md',
    'docs/content/getting-started/quickstart.md',
    'docs/content/getting-started/authentication.md',
    // SPA entry points
    'docs/index.html',
    'docs/agents.html',
    // Admin console
    'console/dist/index.html',
    // Gateway and container runtime bundles
    'dist/cli.js',
    'dist/plugin-sdk.js',
    'container/dist/index.js',
    'container/tools/package.json',
    // Agent templates and skills
    'templates/SOUL.md',
    'templates/TOOLS.md',
    'skills/hybridclaw-help/SKILL.md',
    'community-skills/competitor-monitoring/SKILL.md',
    // Browser provider plugins an upgraded config enables
    'plugins/browser-use-cloud/hybridclaw.plugin.yaml',
    'plugins/camofox/hybridclaw.plugin.yaml',
    'plugins/mac-cua/hybridclaw.plugin.yaml',
    'plugins/managed-cloud/hybridclaw.plugin.yaml',
    // Security docs (required by trust acceptance)
    'SECURITY.md',
    'TRUST_MODEL.md',
  ];

  test.each(requiredFiles)('image contains %s', (filePath) => {
    const result = execSync(
      `docker exec ${CONTAINER_NAME} test -f ${filePath} && echo exists`,
      { encoding: 'utf-8', timeout: 10_000 },
    ).trim();
    expect(result).toBe('exists');
  });

  test('the image runs only dist bundles without shared source or a second gateway tree', () => {
    const result = execFileSync(
      'docker',
      [
        'exec',
        CONTAINER_NAME,
        'node',
        '--input-type=module',
        '-e',
        `
      import fs from 'node:fs';
      console.log(JSON.stringify({
        shared: fs.existsSync('/app/packages'),
        source: fs.existsSync('/app/src'),
        bundle: fs.existsSync('/app/bundle'),
        nestedJs: fs.readdirSync('/app/dist', { recursive: true })
          .filter((name) => name.endsWith('.js') && name.includes('/')),
      }));
    `,
      ],
      { encoding: 'utf8', timeout: 10_000 },
    );
    expect(JSON.parse(result)).toEqual({
      shared: false,
      source: false,
      bundle: false,
      nestedJs: [],
    });
  });

  // ── Native module checks ────────────────────────────────────────────

  test('node-pty native binary loads', () => {
    const result = execSync(
      `docker exec ${CONTAINER_NAME} node -e "require('node-pty')" && echo ok`,
      { encoding: 'utf-8', timeout: 10_000 },
    ).trim();
    expect(result).toBe('ok');
  });

  test('amd64 image includes signal-cli for admin Signal QR linking', () => {
    const arch = execSync(`docker exec ${CONTAINER_NAME} uname -m`, {
      encoding: 'utf-8',
      timeout: 10_000,
    }).trim();
    if (arch !== 'x86_64') {
      return;
    }

    const result = execSync(
      `docker exec ${CONTAINER_NAME} signal-cli --version`,
      { encoding: 'utf-8', timeout: 10_000 },
    ).trim();
    expect(result).toContain('signal-cli 0.14.7');

    const signalConfig = execSync(
      `docker exec ${CONTAINER_NAME} cat /etc/signal-cli/config.json`,
      { encoding: 'utf-8', timeout: 10_000 },
    ).trim();
    expect(JSON.parse(signalConfig)).toEqual({
      dataDir: '/workspace/.data/signal-cli',
    });

    const dataDirResult = execSync(
      `docker exec ${CONTAINER_NAME} sh -lc 'signal-cli listAccounts >/dev/null 2>&1 && test -d /workspace/.data/signal-cli && test ! -e /root/.local/share/signal-cli && echo ok'`,
      { encoding: 'utf-8', timeout: 10_000 },
    ).trim();
    expect(dataDirResult).toBe('ok');
  });

  // ── HTTP endpoint checks ─────────────────────────────────────────────

  test('public health is minimal and authenticated status reports the version', async () => {
    const health = await fetch(`${GATEWAY_URL}/health`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      status: 'ok',
      webAuthConfigured: true,
    });

    const status = await fetch(`${GATEWAY_URL}/api/status`, {
      headers: { Authorization: `Bearer ${WEB_API_TOKEN}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    expect(status.status).toBe(200);
    const body = (await status.json()) as { status: string; version: string };
    expect(body.status).toBe('ok');
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  test('/docs renders Getting Started content', async () => {
    const res = await fetch(`${GATEWAY_URL}/docs`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Getting Started');
    expect(html).toContain('Installation');
  });

  test('/docs/getting-started renders section page', async () => {
    const res = await fetch(`${GATEWAY_URL}/docs/getting-started`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Getting Started');
    expect(html).toContain('authentication');
  });

  test('/docs/getting-started/README.md serves raw markdown', async () => {
    const res = await fetch(`${GATEWAY_URL}/docs/getting-started/README.md`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    const md = await res.text();
    expect(md).toContain('# Getting Started');
  });

  test('/ redirects to chat (auth enforced in container)', async () => {
    const res = await fetch(GATEWAY_URL, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/chat');
  });

  test('/about serves the landing page', async () => {
    const res = await fetch(`${GATEWAY_URL}/about`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(
      '<title>HybridClaw \u2014 Enterprise AI Digital Coworker</title>',
    );
  });

  test('/chat redirects to HybridAI sign-in and back (auth enforced in container)', async () => {
    const res = await fetch(`${GATEWAY_URL}/chat`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(
      /\/hybridclaw\/open\?next=%2Fchat$/,
    );
  });

  test('/agents redirects to HybridAI sign-in and back (auth enforced in container)', async () => {
    const res = await fetch(`${GATEWAY_URL}/agents`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(
      /\/hybridclaw\/open\?next=%2Fagents$/,
    );
  });

  test('image contains agents SPA with correct title', () => {
    const result = execSync(
      `docker exec ${CONTAINER_NAME} sh -c 'grep -m1 -o "<title>[^<]*</title>" docs/agents.html'`,
      { encoding: 'utf-8', timeout: 10_000 },
    ).trim();
    expect(result).toBe('<title>HybridClaw Agents</title>');
  });

  test('/admin redirects to HybridAI sign-in and back (auth enforced in container)', async () => {
    const res = await fetch(`${GATEWAY_URL}/admin`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(
      /\/hybridclaw\/open\?next=%2Fadmin$/,
    );
  });

  test('/development redirects to /docs', async () => {
    const res = await fetch(`${GATEWAY_URL}/development`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'manual',
    });
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/docs');
    expect(res.headers.get('x-hybridclaw-docs-redirect')).toBe('legacy');
  });

  test('/development/getting-started redirects to /docs/getting-started', async () => {
    const res = await fetch(`${GATEWAY_URL}/development/getting-started`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'manual',
    });
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/docs/getting-started');
    expect(res.headers.get('x-hybridclaw-docs-redirect')).toBe('legacy');
  });

  // ── Provider health (real key only) ──────────────────────────────────

  test.skipIf(!HAS_REAL_KEY)(
    '/api/status reports HybridAI provider reachable for an authenticated caller',
    async () => {
      await expect
        .poll(
          async () => {
            const res = await fetch(`${GATEWAY_URL}/api/status`, {
              headers: { Authorization: `Bearer ${WEB_API_TOKEN}` },
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
            if (!res.ok) return false;
            const body = (await res.json()) as {
              providerHealth?: { hybridai?: { reachable: boolean } };
            };
            return body.providerHealth?.hybridai?.reachable === true;
          },
          { timeout: 30_000, interval: 500 },
        )
        .toBe(true);
    },
    35_000,
  );

  // ── Chat API: send a message, get a response (real key only) ────────

  test.skipIf(!HAS_REAL_KEY)(
    'POST /api/chat returns a response to a simple message',
    async () => {
      const res = await fetch(`${GATEWAY_URL}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${WEB_API_TOKEN}`,
        },
        body: JSON.stringify({ content: 'Reply with exactly: e2e-ok' }),
        signal: AbortSignal.timeout(30_000),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        status: string;
        result: string | null;
        sessionId?: string;
      };
      expect(body.status).toBe('success');
      expect(typeof body.result).toBe('string');
      expect(body.result!.length).toBeGreaterThan(0);
      expect(body.sessionId).toBeTruthy();
    },
    60_000,
  );

  // ── Agent install ────────────────────────────────────────────────────
  // In v0.40.0 /health stayed green while `node /app/dist/cli.js` could not
  // load; the platform has provisioned agents through both launchers.

  const ARCHIVE_PATH = '/tmp/e2e-agent.claw';
  const makeTempDir = useTempDir('hybridclaw-docker-e2e-');
  const LAUNCHERS = [['hybridclaw'], ['node', '/app/dist/cli.js']];

  function hybridclaw(...args: string[]): string {
    return runCli(LAUNCHERS[0], args);
  }

  function runCli(launcher: string[], args: string[]): string {
    return execFileSync(
      'docker',
      ['exec', CONTAINER_NAME, ...launcher, ...args],
      { encoding: 'utf-8', timeout: 60_000 },
    );
  }

  async function copyAgentArchiveIntoContainer(): Promise<void> {
    const archivePath = path.join(makeTempDir(), 'e2e-agent.claw');
    await writeZipArchive(archivePath, [
      {
        name: 'manifest.json',
        content: JSON.stringify({
          formatVersion: 1,
          name: 'E2E Agent',
          id: 'e2e-agent',
          skills: { bundled: ['e2e-skill'] },
        }),
      },
      { name: 'workspace/SOUL.md', content: '# Soul\n' },
      {
        name: 'skills/e2e-skill/SKILL.md',
        content: '---\nname: e2e-skill\ndescription: Test skill\n---\n',
      },
    ]);
    execFileSync('docker', [
      'cp',
      archivePath,
      `${CONTAINER_NAME}:${ARCHIVE_PATH}`,
    ]);
  }

  test.each(
    LAUNCHERS.map((launcher, index) => ({
      name: launcher.join(' '),
      launcher,
      agentId: `e2e-cli-agent-${index}`,
    })),
  )(
    '$name installs and activates an agent like platform provisioning',
    async ({ launcher, agentId }) => {
      await copyAgentArchiveIntoContainer();
      runCli(launcher, ['agent', 'inspect', ARCHIVE_PATH]);
      runCli(launcher, [
        'agent',
        'install',
        ARCHIVE_PATH,
        '--id',
        agentId,
        '--yes',
        '--force',
        '--skip-skill-scan',
        '--skip-import-errors',
      ]);
      try {
        runCli(launcher, ['agent', 'activate', agentId]);
        expect(runCli(launcher, ['agent', 'list'])).toMatch(
          new RegExp(`^${agentId}\\t`, 'm'),
        );
      } finally {
        hybridclaw('agent', 'activate', 'main');
      }
    },
    120_000,
  );

  test('gateway command installs an agent in-process', async () => {
    await copyAgentArchiveIntoContainer();
    const res = await fetch(`${GATEWAY_URL}/api/command`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${WEB_API_TOKEN}`,
      },
      body: JSON.stringify({
        sessionId: 'e2e-agent-install',
        channelId: 'web',
        args: [
          'agent',
          'install',
          ARCHIVE_PATH,
          '--id',
          'e2e-gateway-agent',
          '--yes',
        ],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await res.json()) as { kind: string };
    expect(body).toMatchObject({ kind: 'info' });
    expect(res.status).toBe(200);
    expect(hybridclaw('agent', 'list')).toMatch(/^e2e-gateway-agent\t/m);
  }, 90_000);
});
