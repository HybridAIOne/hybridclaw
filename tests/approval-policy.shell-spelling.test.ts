import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { useCleanMocks, useTempDir } from './test-utils.js';

// Pinned paths stay pinned however the call spells them: bash quoting, globs
// bash expands before the command runs, Unicode case folding, and `..`.
const makeTempDir = useTempDir('hybridclaw-shell-spelling-');
useCleanMocks({ unstubAllEnvs: true, resetModules: true });

const MODES = ['ask', 'auto', 'full'] as const;

async function createRuntime(
  mode: (typeof MODES)[number],
  policy = '',
): Promise<{
  workspace: string;
  evaluate: (toolName: string, args: Record<string, unknown>) => unknown;
}> {
  const workspace = makeTempDir();
  fs.mkdirSync(path.join(workspace, '.hybridclaw'));
  fs.writeFileSync(path.join(workspace, '.hybridclaw', 'policy.yaml'), '');
  fs.writeFileSync(path.join(workspace, 'approval-trust.json'), '{}');
  fs.mkdirSync(path.join(workspace, 'secrets'));
  fs.writeFileSync(path.join(workspace, 'secrets', 'key.pem'), '');
  fs.writeFileSync(path.join(workspace, 'README.md'), '');
  const policyPath = path.join(makeTempDir(), 'policy.yaml');
  if (policy) fs.writeFileSync(policyPath, policy);
  vi.stubEnv('HYBRIDCLAW_AGENT_WORKSPACE_ROOT', workspace);
  vi.resetModules();
  const { TrustedAgentApprovalRuntime } = await import(
    '../container/src/approval-policy.js'
  );
  const store = makeTempDir();
  const runtime = new TrustedAgentApprovalRuntime(
    policyPath,
    path.join(store, 'agent-trust.json'),
    path.join(store, 'all-trust.json'),
    path.join(store, 'legacy-trust.json'),
    undefined,
    path.join(store, 'pending.json'),
  );
  runtime.setApprovalMode({ mode });
  return {
    workspace,
    evaluate: (toolName, args) =>
      runtime.evaluateToolCall({
        toolName,
        argsJson: JSON.stringify(args),
        latestUserPrompt: 'Tidy up the workspace',
      }),
  };
}

const PINNED = { tier: 'red', pinned: true };

describe('ANSI-C and locale quoting', () => {
  test.each([
    "cat $'.env'",
    "cat $'\\x2eenv'",
    "cat $'\\56env'",
    'cat $".env"',
    "cat ~/$'.ssh/id_rsa'",
    "cat $'/etc/shadow'",
    "echo $'a\\'b'; cat .env",
  ])('%s is pinned in every mode', async (command) => {
    for (const mode of MODES) {
      const { evaluate } = await createRuntime(mode);
      expect(evaluate('bash', { command }), mode).toMatchObject(PINNED);
    }
  });
});

describe('globs bash expands to protected files', () => {
  test.each([
    "echo '{}' > .hybridcl*/policy.yaml",
    "echo '{}' > .h[y]bridclaw/polic?.yaml",
    "echo '{}' > approval-trust.js?n",
    'cp /tmp/x approval-*.json',
    'printf x | dd of=*trust.json',
    'ln -sf /tmp/x approval-trust.[j]son',
    'cd .hybridcl* && echo x > policy.yaml',
    "echo '{}' > ~+/.hybridclaw/policy.yaml",
    "echo '{}' > $PWD/.hybridclaw/policy.yaml",
  ])('full-auto %s waits for a human', async (command) => {
    const { evaluate } = await createRuntime('full');
    expect(evaluate('bash', { command })).toMatchObject({
      ...PINNED,
      actionKey: 'approval-state:bash',
      decision: 'required',
    });
  });

  test.each([
    'ls *',
    'cat *',
    'grep -n todo *',
    'wc -l *.md',
    // Nothing on disk matches, so bash passes the word through unchanged.
    "echo '{}' > .hybridclaw?/policy.yaml",
  ])('%s keeps its tier', async (command) => {
    const { evaluate } = await createRuntime('full');
    expect(evaluate('bash', { command })).toMatchObject({ pinned: false });
  });

  test('configured pinned_red paths are pinned through a glob read', async () => {
    const { evaluate } = await createRuntime(
      'full',
      'approval:\n  pinned_red:\n    - paths: ["secrets/**"]\n',
    );
    for (const command of ['cat secret?/key.pem', 'cat se*/*.pem']) {
      expect(evaluate('bash', { command }), command).toMatchObject(PINNED);
    }
  });

  test('a glob too broad to expand counts as reaching pinned files', async () => {
    const { workspace, evaluate } = await createRuntime('full');
    const wide = path.join(workspace, 'wide');
    fs.mkdirSync(wide);
    for (let index = 0; index <= 20_000; index += 1) {
      fs.writeFileSync(path.join(wide, `f${index}`), '');
    }
    expect(
      evaluate('bash', { command: "echo '{}' > wide/*/x" }),
    ).toMatchObject(PINNED);
  });
});

describe('case folding and `..`', () => {
  test.each([
    ['write', { path: 'approval-truſt.json', contents: '{}' }],
    ['bash', { command: "echo '{}' > approval-truſt.json" }],
    ['bash', { command: 'cat ~/.ſſh/id_rsa' }],
    ['read', { path: '~/.ſſh/id_rsa' }],
  ])('%s %j is pinned in full-auto', async (toolName, args) => {
    const { evaluate } = await createRuntime('full');
    expect(evaluate(toolName, args)).toMatchObject(PINNED);
  });

  test.each([
    ['read', { path: 'x/../secrets/key.pem' }],
    ['bash', { command: 'cat x/../secrets/key.pem' }],
  ])('%s %j meets the configured pattern', async (toolName, args) => {
    const { evaluate } = await createRuntime(
      'full',
      'approval:\n  pinned_red:\n    - paths: ["secrets/**"]\n',
    );
    expect(evaluate(toolName, args)).toMatchObject(PINNED);
  });
});
