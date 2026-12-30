import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { useTempDir } from './test-utils.js';

const makeTempDir = useTempDir('hybridclaw-runtime-paths-');

describe.sequential('container runtime path aliases', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  test('maps configured host bind paths into the workspace root', async () => {
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', '/workspace');
    vi.stubEnv(
      'HYBRIDCLAW_AGENT_EXTRA_MOUNTS',
      JSON.stringify([
        {
          hostPaths: [
            '/Users/example/OneDrive - Example/Buchhaltung',
            '/Users/example/Library/CloudStorage/OneDrive-Example/Buchhaltung',
          ],
          containerPath: '/workspace/extra/buchhaltung',
          readonly: true,
        },
      ]),
    );

    const { resolveWorkspacePath, resolveFileToolGlob } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(
      resolveWorkspacePath(
        '/Users/example/OneDrive - Example/Buchhaltung/Rechnung.pdf',
      ),
    ).toBe('/workspace/extra/buchhaltung/Rechnung.pdf');

    expect(
      resolveFileToolGlob(
        '/Users/example/OneDrive - Example/Buchhaltung/**/*.pdf',
      ),
    ).toEqual({ root: '/workspace/extra/buchhaltung', pattern: '**/*.pdf' });
  });

  test('allows host-mode absolute paths under configured allowed roots', async () => {
    const workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-workspace-'),
    );
    const projectRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-project-'),
    );
    const targetFile = path.join(projectRoot, 'docs', 'index.html');
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, '<html></html>');

    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);
    vi.stubEnv('HYBRIDCLAW_AGENT_ALLOWED_ROOTS', JSON.stringify([projectRoot]));
    vi.resetModules();

    const { resolveWorkspacePath, resolveFileToolGlob } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(resolveWorkspacePath(targetFile)).toBe(path.resolve(targetFile));
    expect(
      resolveFileToolGlob(path.join(projectRoot, 'docs', '*.html')),
    ).toEqual({ root: path.join(projectRoot, 'docs'), pattern: '*.html' });

    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  });

  test('expands ~/ paths before resolving files under allowed host roots', async () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-home-'));
    const workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-workspace-'),
    );
    const projectRoot = path.join(tempHome, 'src', 'hybridclaw');
    const targetFile = path.join(projectRoot, 'docs', 'index.html');
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, '<html></html>');

    vi.stubEnv('HOME', tempHome);
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);
    vi.stubEnv(
      'HYBRIDCLAW_AGENT_ALLOWED_ROOTS',
      JSON.stringify(['~/src/hybridclaw']),
    );
    vi.resetModules();

    const { resolveWorkspacePath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(resolveWorkspacePath('~/src/hybridclaw/docs/index.html')).toBe(
      path.resolve(targetFile),
    );

    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(tempHome, { recursive: true, force: true });
  });

  test.each([
    ['WhatsApp', 'hybridclaw-wa-', true],
    ['Slack', 'hybridclaw-slack-', true],
    ['unmanaged', 'hybridclaw-other-', false],
  ])('%s temp media dir is readable: %s', async (_label, prefix, allowed) => {
    const tempFile = path.join(makeTempDir(prefix), 'voice-note.ogg');
    fs.writeFileSync(tempFile, 'audio');

    const { resolveMediaPath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(resolveMediaPath(tempFile)).toBe(
      allowed ? fs.realpathSync.native(tempFile) : null,
    );
  });

  test('maps overridden /app display root into the actual workspace root', async () => {
    const workspaceRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-app-root-'),
    );
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_DISPLAY_ROOT', '/app');
    vi.resetModules();

    const { resolveWorkspacePath, WORKSPACE_ROOT_DISPLAY } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(WORKSPACE_ROOT_DISPLAY).toBe('/app');
    expect(resolveWorkspacePath('/app/ars.R')).toBe(
      path.join(workspaceRoot, 'ars.R'),
    );
    expect(resolveWorkspacePath('app/ars.R')).toBe(
      path.join(workspaceRoot, 'app', 'ars.R'),
    );
    expect(resolveWorkspacePath('ars.R')).toBe(
      path.join(workspaceRoot, 'ars.R'),
    );

    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });

  test('prefers real absolute workspace paths over the /workspace display alias', async () => {
    const workspaceRoot = '/workspace/.data/data/agents/main/workspace';
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_DISPLAY_ROOT', '/workspace');
    vi.resetModules();

    const { resolveWorkspacePath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(
      resolveWorkspacePath(
        '/workspace/.data/data/agents/main/workspace/output.pdf',
      ),
    ).toBe('/workspace/.data/data/agents/main/workspace/output.pdf');
  });

  test('prefers real paths under allowed roots over the workspace display alias', async () => {
    const workspaceRoot = '/workspace/.data/data/agents/main/workspace';
    const uploadedRoot = '/workspace/.data/data/uploaded-media-cache';
    const uploadedFile = `${uploadedRoot}/2026-08-21/note.txt`;
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_DISPLAY_ROOT', '/workspace');
    vi.stubEnv(
      'HYBRIDCLAW_AGENT_ALLOWED_ROOTS',
      JSON.stringify([uploadedRoot]),
    );
    vi.resetModules();

    const { resolveWorkspacePath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(resolveWorkspacePath(uploadedFile)).toBe(uploadedFile);
  });

  test('does not remap uploaded-media cache host paths through the workspace display alias', async () => {
    // Cloud sandboxes: DATA_DIR sits under the /workspace display root, so a
    // host media path must not be rewritten into <workspace>/.data/... by
    // resolveWorkspacePath; resolveMediaPath owns it.
    const workspaceRoot = '/workspace/.data/data/agents/main/workspace';
    const uploadedRoot = '/workspace/.data/data/uploaded-media-cache';
    const discordRoot = '/workspace/.data/data/discord-media-cache';
    const uploadedFile = `${uploadedRoot}/2026-09-04/original.png`;
    const discordFile = `${discordRoot}/2026-09-04/photo.jpg`;
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspaceRoot);
    vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_DISPLAY_ROOT', '/workspace');
    vi.stubEnv('HYBRIDCLAW_AGENT_UPLOADED_MEDIA_ROOT', uploadedRoot);
    vi.stubEnv('HYBRIDCLAW_AGENT_MEDIA_ROOT', discordRoot);
    vi.stubEnv(
      'HYBRIDCLAW_AGENT_ALLOWED_ROOTS',
      JSON.stringify([workspaceRoot]),
    );
    vi.resetModules();

    const { resolveWorkspacePath, resolveMediaPath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(resolveWorkspacePath(uploadedFile)).toBeNull();
    expect(resolveWorkspacePath(discordFile)).toBeNull();
    expect(resolveMediaPath(uploadedFile)).toBe(uploadedFile);
    expect(resolveMediaPath(discordFile)).toBe(discordFile);
    expect(
      resolveWorkspacePath(uploadedFile) || resolveMediaPath(uploadedFile),
    ).toBe(uploadedFile);
    expect(resolveWorkspacePath('/workspace/notes/todo.md')).toBe(
      `${workspaceRoot}/notes/todo.md`,
    );
  });

  describe('a cache path re-rooted under the workspace', () => {
    // Cloud sandboxes: the model is told /workspace is its workspace, so it
    // can prepend the actual workspace to a cache path under /workspace.
    const workspaceRoot = '/workspace/.data/data/agents/main/workspace';
    const uploadedRoot = '/workspace/.data/data/uploaded-media-cache';
    const discordRoot = '/workspace/.data/data/discord-media-cache';

    async function hostModePaths(root = workspaceRoot) {
      vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', root);
      vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_DISPLAY_ROOT', '/workspace');
      vi.stubEnv('HYBRIDCLAW_AGENT_UPLOADED_MEDIA_ROOT', uploadedRoot);
      vi.stubEnv('HYBRIDCLAW_AGENT_MEDIA_ROOT', discordRoot);
      vi.stubEnv('HYBRIDCLAW_AGENT_ALLOWED_ROOTS', JSON.stringify([root]));
      vi.resetModules();
      return await import('../container/src/runtime-paths.ts');
    }

    test.each([
      [
        `${workspaceRoot}/.data/data/uploaded-media-cache/2026-11-10/photo.jpg`,
        `${uploadedRoot}/2026-11-10/photo.jpg`,
      ],
      [
        '.data/data/uploaded-media-cache/2026-11-10/photo.jpg',
        `${uploadedRoot}/2026-11-10/photo.jpg`,
      ],
      [
        `${workspaceRoot}/.data/data/discord-media-cache/2026-11-10/photo.jpg`,
        `${discordRoot}/2026-11-10/photo.jpg`,
      ],
    ])('resolves %s to the cache file', async (rerooted, cacheFile) => {
      const { resolveWorkspacePath, resolveMediaPath } = await hostModePaths();

      expect(resolveWorkspacePath(rerooted)).toBeNull();
      expect(resolveMediaPath(rerooted)).toBe(cacheFile);
    });

    test('leaves other workspace paths to the workspace', async () => {
      const { resolveWorkspacePath, resolveMediaPath } = await hostModePaths();

      const file = `${workspaceRoot}/.data/notes/photo.jpg`;
      expect(resolveWorkspacePath(file)).toBe(file);
      expect(resolveMediaPath(file)).toBe(file);
    });

    test('keeps a file that is in the workspace at that path', async () => {
      const root = makeTempDir();
      const file = path.join(
        root,
        '.data/data/uploaded-media-cache/2026-11-10/photo.jpg',
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'image');
      const { resolveWorkspacePath } = await hostModePaths(root);

      expect(resolveWorkspacePath(file)).toBe(file);
    });
  });

  test('resolves uploaded-media cache display paths', async () => {
    const { resolveMediaPath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(
      resolveMediaPath('/uploaded-media-cache/2026-03-24/upload.pdf'),
    ).toBe('/uploaded-media-cache/2026-03-24/upload.pdf');
  });

  test('resolves absolute uploaded-media cache host paths when the runtime root is configured', async () => {
    const uploadedRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'hybridclaw-uploaded-media-'),
    );
    const uploadedFile = path.join(uploadedRoot, '2026-03-24', 'upload.png');
    fs.mkdirSync(path.dirname(uploadedFile), { recursive: true });
    fs.writeFileSync(uploadedFile, 'image');

    vi.stubEnv('HYBRIDCLAW_AGENT_UPLOADED_MEDIA_ROOT', uploadedRoot);
    vi.resetModules();

    const { resolveMediaPath } = await import(
      '../container/src/runtime-paths.ts'
    );

    expect(resolveMediaPath(uploadedFile)).toBe(path.resolve(uploadedFile));

    fs.rmSync(uploadedRoot, { recursive: true, force: true });
  });

  describe('display-root paths in a host shell command', () => {
    const ws = '/workspace/.data/data/agents/main/workspace';

    test.each([
      ['cat /workspace/notes.md', `cat ${ws}/notes.md`],
      ['cd /workspace && ls', `cd ${ws} && ls`],
      ['cat /workspace/my\\ file.txt', `cat ${ws}/my\\ file.txt`],
      ['echo /workspace/a;touch x', `echo ${ws}/a;touch x`],
      ['cp -r /workspace/src/. dst', `cp -r ${ws}/src/. dst`],
      ['curl -F f=@/workspace/r.pdf u', `curl -F f=@${ws}/r.pdf u`],
      ['cat {/workspace/a,/workspace/b}', `cat {${ws}/a,${ws}/b}`],
      ['ls "/workspace/$NAME"', `ls "${ws}/$NAME"`],
      [
        'docker run -v /data:/workspace img',
        'docker run -v /data:/workspace img',
      ],
      ['scp host:/workspace/x .', 'scp host:/workspace/x .'],
      [`cat ${ws}/notes.md`, `cat ${ws}/notes.md`],
      ['ls /workspace/.data/home/x', 'ls /workspace/.data/home/x'],
      ['cat /workspace/../etc/passwd', 'cat /workspace/../etc/passwd'],
      ['ls /workspaces /workspace.bak', 'ls /workspaces /workspace.bak'],
    ])('%s', async (command, expected) => {
      vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', ws);
      vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_DISPLAY_ROOT', '/workspace');
      vi.stubEnv(
        'HYBRIDCLAW_AGENT_ALLOWED_ROOTS',
        JSON.stringify([ws, '/workspace/.data/home']),
      );
      vi.resetModules();
      const { resolveDisplayRootInCommand } = await import(
        '../container/src/runtime-paths.ts'
      );

      expect(resolveDisplayRootInCommand(command)).toBe(expected);
    });
  });
});
