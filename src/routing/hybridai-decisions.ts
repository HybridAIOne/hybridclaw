import { getHybridAIApiKey } from '../auth/hybridai-auth.js';
import { HYBRIDAI_BASE_URL } from '../config/config.js';
import { normalizeBaseUrl } from '../providers/utils.js';
import { parseJevResponse, type TypedClassifier } from './jev-adapter.js';
import { routingTierCriteria, TIER_CLASSIFICATION_QUESTION } from './policy.js';

export const hybridAIDecisionClassifier: TypedClassifier = {
  async evaluate({ text, model, tiers, signal }) {
    const choices = Object.entries(routingTierCriteria(tiers)).map(
      ([value, description]) => ({ value, description }),
    );
    const response = await fetch(
      `${normalizeBaseUrl(HYBRIDAI_BASE_URL)}/v1/decisions`,
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${getHybridAIApiKey()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          input: text,
          questions: [
            {
              type: 'choice',
              name: 'tier',
              instructions: TIER_CLASSIFICATION_QUESTION,
              choices,
            },
          ],
        }),
      },
    );
    if (!response.ok) throw new Error(`provider-http-${response.status}`);
    const raw = await response.json();
    const answer = raw?.answers?.[0];
    if (
      raw?.model !== model ||
      raw.answers?.length !== 1 ||
      answer?.name !== 'tier' ||
      !Array.isArray(answer.probabilities) ||
      answer.probabilities.length !== tiers.length
    )
      throw new Error('invalid-response');
    const probabilities = Object.fromEntries(
      answer.probabilities.map(
        (entry: { value: string; probability: number }) => [
          entry.value,
          entry.probability,
        ],
      ),
    );
    const result = parseJevResponse(
      {
        model: model.slice('melious/'.length),
        answers: { tier: { ...answer, probabilities } },
        usage: raw.usage,
      },
      tiers,
    );
    return { ...result, model };
  },
};
