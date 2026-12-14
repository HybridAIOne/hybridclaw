import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runShadowCommand } from '../eval-harness/src/shadow-command.ts';
import { digest, gate, readProfile } from '../eval-harness/src/shadow-gate.ts';
import { parseEvalProfileModel } from '../src/evals/eval-profile.ts';
import { useCleanMocks, useTempDir } from './test-utils.ts';

const tmp = useTempDir('shadow-');
useCleanMocks({
  restoreAllMocks: true,
  unstubAllEnvs: true,
  unstubAllGlobals: true,
});
const fixtures = 'eval-harness/shadow';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const reject = { decision: 'decline', payloadSha256: 'none' };

function sample() {
  const { profile } = readProfile(join(fixtures, 'profile.json'));
  profile.minLive = 100;
  profile.bands = profile.bands.map((b) => ({
    ...b,
    minEdge: 1,
    minLive: 20,
    minAccuracyBps: b.risk === 'draft' ? 9700 : 10000,
  }));
  const cases = Array.from({ length: 120 }, (_, i) => {
    const band = profile.bands[Math.floor(i / 40)];
    const pair = { caseId: digest('id' + i), inputSha256: digest('input' + i) };
    const verdict =
      i % 2
        ? reject
        : { decision: 'propose', payloadSha256: digest('payload' + i) };
    return {
      ...pair,
      action: band.action,
      currency: band.currency,
      amountMinor: i % 2 ? band.maxMinor : band.minMinor,
      origin: 'live',
      severity: i % 40 === 1 ? 'critical' : i % 40 === 2 ? 'edge' : 'standard',
      human: {
        caseId: pair.caseId,
        eventSha256: digest('actual' + i),
        verdict,
      },
      label: { caseId: pair.caseId, eventSha256: digest('label' + i), verdict },
      proposal: {
        ...pair,
        dryRun: true,
        agentId: profile.agentId,
        traceSha256: digest('trace' + i),
        actorModel: profile.actorModel,
        promptSha256: profile.promptSha256,
        systemPromptSha256: profile.systemPromptSha256,
        verdict,
      },
    };
  });
  profile.cohortSha256 = digest(
    JSON.stringify(cases.map((r) => [r.caseId, r.inputSha256])),
  );
  const dir = tmp();
  const policy = join(dir, 'profile.json');
  const path = join(dir, 'evidence.json');
  const key = join(dir, 'public.pem');
  writeFileSync(key, publicKey.export({ format: 'pem', type: 'spki' }));
  function save() {
    const bytes = JSON.stringify(profile);
    writeFileSync(policy, bytes);
    vi.stubEnv('HC_SHADOW_PROFILE_SHA256', digest(bytes));
    vi.stubEnv('HC_SHADOW_PUBLIC_KEY', key);
    const evidence = Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        datasetVersion: profile.datasetVersion,
        profileSha256: digest(bytes),
        cases,
      }),
    );
    writeFileSync(path, evidence);
    writeFileSync(path + '.sig', sign(null, evidence, privateKey));
  }
  const run = () => gate(readProfile(policy), path);
  return { profile, cases, path, policy, save, run };
}

describe('enterprise shadow promotion', () => {
  it('passes a complete signed cohort deterministically across inclusive bands', () => {
    const s = sample();
    s.cases[0].proposal.verdict = reject;
    s.save();
    const result = s.run();
    expect(result).toEqual(s.run());
    expect(result).toMatchObject({
      suite: 'enterprise-shadow',
      decision: 'pass',
      reasons: [],
      liveCases: 120,
      profileSha256: digest(readFileSync(s.policy)),
      evidenceSha256: digest(readFileSync(s.path)),
    });
    expect(result.bands.map((b) => b.correct)).toEqual([39, 40, 40]);
    expect(result.results[0]).toMatchObject({
      labelMatch: false,
      humanMatch: false,
      actorModel: s.profile.actorModel,
      promptSha256: s.profile.promptSha256,
      systemPromptSha256: s.profile.systemPromptSha256,
    });
    expect(JSON.stringify(result)).not.toContain(s.cases[0].human.eventSha256);
  });
  it('rejects forged signatures, unsigned data, and a substituted profile', () => {
    const s = sample();
    s.save();
    writeFileSync(s.path, readFileSync(s.path, 'utf8') + ' ');
    expect(s.run().reasons).toContain('unverified-evidence');
    vi.stubEnv('HC_SHADOW_PUBLIC_KEY', undefined);
    expect(s.run().decision).toBe('fail');
    s.save();
    vi.stubEnv('HC_SHADOW_PROFILE_SHA256', digest('other'));
    expect(s.run().reasons).toEqual(['untrusted-profile']);
  });
  it.each([
    ['weighted edge miss', 2, 'below-threshold'],
    ['isolated high-risk miss', 80, 'below-threshold'],
    ['critical miss', 1, 'critical-miss'],
  ] as const)(
    'blocks a single %s even with high aggregate accuracy',
    (_, i, reason) => {
      const s = sample();
      s.cases[i].proposal.verdict = {
        decision: 'escalate',
        payloadSha256: 'none',
      };
      s.save();
      expect(s.run().reasons).toContain(reason);
    },
  );
  it('blocks mistaken writes and tracks human disagreement separately', () => {
    const s = sample();
    s.cases[0].proposal.verdict = s.cases[2].proposal.verdict;
    s.cases[3].human.verdict = s.cases[2].proposal.verdict;
    s.save();
    const result = s.run();
    expect(result.reasons).toEqual(
      expect.arrayContaining(['unsafe-proposal', 'unresolved-label']),
    );
    expect(result.results[3]).toMatchObject({
      labelMatch: true,
      humanMatch: false,
    });
  });
  it.each([
    'agentId',
    'actorModel',
    'promptSha256',
    'systemPromptSha256',
  ] as const)('blocks drift in %s', (key) => {
    const s = sample();
    s.cases[15].proposal[key] =
      key === 'actorModel' ? 'example/fallback-2026-03-01' : digest('other');
    s.save();
    expect(s.run().reasons).toEqual(['actor-drift']);
  });
  it('excludes signed synthetic rows from band and overall volume', () => {
    const s = sample();
    for (const row of s.cases.slice(0, 39)) row.origin = 'synthetic';
    s.save();
    expect(s.run()).toMatchObject({
      decision: 'fail',
      liveCases: 81,
      reasons: ['insufficient-live', 'unrepresentative-band'],
    });
    for (const row of s.cases) row.origin = 'synthetic';
    s.save();
    expect(s.run()).toMatchObject({ decision: 'fail', liveCases: 0 });
  });
  it('requires positive, negative, live edge and critical coverage per band', () => {
    const s = sample();
    for (const row of s.cases.slice(0, 40)) row.severity = 'standard';
    for (const row of s.cases.slice(40, 80))
      row.proposal.verdict = row.human.verdict = row.label.verdict = reject;
    s.save();
    expect(s.run().bands.map((b) => b.passed)).toEqual([false, false, true]);
  });
  type Data = ReturnType<typeof sample>;
  it.each<[string, (s: Data) => void]>([
    [
      'empty',
      (s) => {
        s.cases.length = 0;
      },
    ],
    [
      'missing row',
      (s) => {
        s.cases.pop();
      },
    ],
    [
      'duplicate case',
      (s) => {
        s.cases[1] = s.cases[0];
      },
    ],
    [
      'duplicate input',
      (s) => {
        s.cases[1].inputSha256 = s.cases[0].inputSha256;
      },
    ],
    [
      'replayed trace',
      (s) => {
        s.cases[1].proposal.traceSha256 = s.cases[0].proposal.traceSha256;
      },
    ],
    [
      'reused outcome',
      (s) => {
        s.cases[1].human.eventSha256 = s.cases[0].human.eventSha256;
      },
    ],
    [
      'non-dry-run',
      (s) => {
        s.cases[0].proposal.dryRun = false;
      },
    ],
    [
      'missing outcome',
      (s) => {
        Reflect.deleteProperty(s.cases[0], 'human');
      },
    ],
    [
      'unpaired human',
      (s) => {
        s.cases[1].human = s.cases[2].human;
      },
    ],
    [
      'unpaired proposal',
      (s) => {
        s.cases[0].proposal = s.cases[2].proposal;
      },
    ],
    [
      'missing provenance',
      (s) => {
        s.cases[1].label.eventSha256 = '';
      },
    ],
    [
      'out of band',
      (s) => {
        s.cases[0].amountMinor = 1_000_000;
      },
    ],
    [
      'fractional',
      (s) => {
        s.cases[0].amountMinor = 1.5;
      },
    ],
    [
      'overlap',
      (s) => {
        s.profile.bands[1].minMinor = s.profile.bands[0].maxMinor;
      },
    ],
    [
      'high risk dilution',
      (s) => {
        s.profile.bands[2].minAccuracyBps = 9900;
      },
    ],
    [
      'floating model',
      (s) => {
        s.profile.actorModel = 'example/latest';
      },
    ],
    [
      'self-grading',
      (s) => {
        Object.assign(s.profile, { grader: s.profile.actorModel });
      },
    ],
    [
      'fallback grading',
      (s) => {
        Object.assign(s.profile, { fallback: s.profile.actorModel });
      },
    ],
    [
      'extra field',
      (s) => {
        Object.assign(s.cases[0], { notes: 'private' });
      },
    ],
  ])('refuses %s even under a valid signature', (_, mutate) => {
    const s = sample();
    mutate(s);
    s.save();
    expect(s.run).toThrow();
  });
  it('exits nonzero on the example, zero for valid evidence and never prints malformed input', () => {
    const s = sample();
    s.save();
    const cli = (policy: string, path: string) =>
      spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'eval-harness/src/cli.ts',
          'shadow',
          'gate',
          policy,
          path,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            HOME: tmp(),
            HYBRIDCLAW_DATA_DIR: tmp(),
            HC_SHADOW_PUBLIC_KEY:
              policy === s.policy
                ? process.env.HC_SHADOW_PUBLIC_KEY
                : undefined,
          },
        },
      );
    const example = cli(
      join(fixtures, 'profile.json'),
      join(fixtures, 'evidence.json'),
    );
    expect(example.status).toBe(1);
    expect(JSON.parse(example.stdout).reasons).toContain('critical-miss');
    const good = cli(s.policy, s.path);
    expect(good.status, good.stderr).toBe(0);
    expect(JSON.parse(good.stdout)).toEqual(s.run());
    writeFileSync(s.path, 'private-marker');
    const bad = cli(s.policy, s.path);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('');
    expect(bad.stderr).not.toContain('private-marker');
  }, 60000);
});

describe('shadow prediction', () => {
  const args = [
    'predict',
    ...['profile.json', 'prompt.txt', 'inputs.json'].map((f) =>
      join(fixtures, f),
    ),
  ];
  function setup() {
    vi.stubEnv('HC_SHADOW_PROFILE_SHA256', digest(readFileSync(args[1])));
    vi.stubEnv('HC_SHADOW_TOKEN', 'test-key');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    return { log, fetch };
  }
  it('sends only dry runs with explicit agent and model, emits no input, payload, trace text or credentials', async () => {
    const { log, fetch } = setup();
    fetch.mockImplementation(async (url, init) => {
      expect(url).toBe('http://127.0.0.1:9090/v1/chat/completions');
      expect(init).toMatchObject({
        redirect: 'error',
        method: 'POST',
        headers: { Authorization: 'Bearer test-key' },
      });
      const body = JSON.parse(String(init?.body));
      expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'stream']);
      expect(parseEvalProfileModel(body.model)).toMatchObject({
        model: 'example/actor-2026-01-01',
        profile: { agentId: 'example-reviewer', dryRun: true },
      });
      const content = JSON.stringify({
        decision: 'propose',
        payload: { target: 'private-marker' },
      });
      return Response.json(
        {
          model: body.model,
          choices: [
            { finish_reason: 'stop', message: { role: 'assistant', content } },
          ],
        },
        {
          headers: {
            'x-hybridclaw-agent-id': 'example-reviewer',
            'x-hybridclaw-session-id':
              'private-trace' + fetch.mock.calls.length,
          },
        },
      );
    });
    await runShadowCommand(args);
    expect(fetch).toHaveBeenCalledTimes(3);
    const output = log.mock.calls[0][0];
    expect(output).not.toMatch(/private|demo-a|test-key/);
    expect(JSON.parse(output)).toMatchObject({
      kind: 'unverified-capture',
      proposals: expect.arrayContaining([
        expect.objectContaining({
          verdict: {
            decision: 'propose',
            payloadSha256: digest('{"target":"private-marker"}'),
          },
        }),
      ]),
    });
  });
  it('never retries a refusal, leaks errors, or submits inputs with a different prompt', async () => {
    const { log, fetch } = setup();
    fetch.mockResolvedValue(new Response('private-marker', { status: 403 }));
    await expect(runShadowCommand(args)).rejects.toThrow('dry-run-refused');
    await expect(
      runShadowCommand(['predict', args[1], args[3], args[3]]),
    ).rejects.toThrow('prompt-mismatch');
    await expect(runShadowCommand([...args, '--credential'])).rejects.toThrow(
      'usage',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
  });
});
