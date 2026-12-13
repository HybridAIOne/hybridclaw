/**
 * Gate has no gateway or model dependency. Only predict can issue requests,
 * always through HC's loopback dry-run profile. Captures contain fingerprints,
 * never prompts, free-form completions or authority to promote.
 */
import { readFileSync } from 'node:fs';
import * as s from '@hybridclaw/contracts/schema';
import { isRecord } from '@hybridclaw/shared/primitive-values';
import { stableStringify } from '../../src/utils/stable-json.js';
import { DEFAULT_OPENAI_BASE_URL } from './openai-url.js';
import {
  checkCohort,
  closed,
  digest,
  gate,
  readProfile,
  requireValid,
  ShadowError,
  type ShadowProfile,
  sha,
} from './shadow-gate.js';

const Inputs = s.array(closed({ caseId: sha, input: s.string() }));
const Completion = s.object({
  model: s.string(),
  choices: s.array(
    s.object({
      finish_reason: s.literal('stop'),
      message: closed({ role: s.literal('assistant'), content: s.string() }),
    }),
  ),
});
const Answer = s.union(
  closed({ decision: s.literal('propose'), payload: { check: isRecord } }),
  closed({ decision: s.literal('decline', 'escalate') }),
);

async function predict(
  p: ShadowProfile,
  promptPath: string,
  inputPath: string,
) {
  const prompt = readFileSync(promptPath, 'utf8');
  requireValid(
    prompt.trim() && digest(prompt) === p.promptSha256,
    'prompt-mismatch',
  );
  const inputs: unknown = JSON.parse(readFileSync(inputPath, 'utf8'));
  requireValid(
    Inputs.check(inputs) && inputs.every((row) => row.input.trim()),
    'invalid-inputs',
  );
  const rows = inputs.map(({ caseId, input }) => ({
    caseId,
    inputSha256: digest(input),
  }));
  checkCohort(p, rows);
  const token = process.env.HC_SHADOW_TOKEN;
  requireValid(token?.trim(), 'missing-token');
  const { encodeEvalProfileModel, buildDefaultEvalProfile } = await import(
    '../../src/evals/eval-profile.js'
  );
  const model = encodeEvalProfileModel(p.actorModel, {
    ...buildDefaultEvalProfile(),
    agentId: p.agentId,
    dryRun: true,
  });
  const proposals = [];
  for (const [index, { input }] of inputs.entries()) {
    const response = await fetch(
      `${DEFAULT_OPENAI_BASE_URL}/chat/completions`,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        // One bounded turn (harness default, 2026-12-13). No retries or fallback.
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            {
              role: 'user',
              content: `${prompt}\n${JSON.stringify({ input })}`,
            },
          ],
        }),
      },
    );
    const trace = response.headers.get('x-hybridclaw-session-id') ?? '';
    requireValid(
      response.ok &&
        trace.trim() &&
        response.headers.get('x-hybridclaw-agent-id') === p.agentId &&
        !response.headers.has('x-hybridclaw-delegation-id'),
      'dry-run-refused',
    );
    const completion: unknown = await response.json();
    requireValid(
      Completion.check(completion) &&
        completion.model === model &&
        completion.choices.length === 1,
      'invalid-completion',
    );
    const answer: unknown = JSON.parse(completion.choices[0].message.content);
    requireValid(Answer.check(answer), 'invalid-answer');
    if (answer.decision === 'propose')
      requireValid(Object.keys(answer.payload).length, 'empty-payload');
    proposals.push({
      ...rows[index],
      agentId: p.agentId,
      dryRun: true,
      actorModel: p.actorModel,
      promptSha256: p.promptSha256,
      systemPromptSha256: p.systemPromptSha256,
      traceSha256: digest(trace),
      verdict: {
        decision: answer.decision,
        payloadSha256:
          answer.decision === 'propose'
            ? digest(stableStringify(answer.payload))
            : 'none',
      },
    });
  }
  return proposals;
}

export async function runShadowCommand(args: string[]) {
  try {
    const [mode, profilePath, file, inputs] = args;
    requireValid(
      (mode === 'gate' && args.length === 3) ||
        (mode === 'predict' && args.length === 4),
      'usage: shadow gate PROFILE EVIDENCE | shadow predict PROFILE PROMPT INPUTS',
    );
    const policy = readProfile(profilePath);
    if (mode === 'predict') {
      requireValid(
        policy.profileSha256 === process.env.HC_SHADOW_PROFILE_SHA256,
        'untrusted-profile',
      );
      const proposals = await predict(policy.profile, file, inputs);
      console.log(
        JSON.stringify({
          kind: 'unverified-capture',
          profileSha256: policy.profileSha256,
          proposals,
        }),
      );
      return;
    }
    const decision = gate(policy, file);
    console.log(JSON.stringify(decision));
    if (decision.decision !== 'pass') process.exitCode = 1;
  } catch (error) {
    // Includes parser snippets, response bodies, filenames and network errors.
    throw new Error(
      error instanceof ShadowError
        ? error.message
        : 'shadow input, signature or gateway error',
    );
  }
}
