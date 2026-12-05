import { normalizeBaseUrl } from './base-url.js';
import { providerModelPrefix } from './provider-ids.ts';

export const ANTHROPIC_MODEL_PREFIX: 'anthropic/' =
  providerModelPrefix('anthropic');
export const ANTHROPIC_DEFAULT_BASE_URL: 'https://api.anthropic.com/v1' =
  'https://api.anthropic.com/v1';

export function normalizeAnthropicModelName(modelId: string): string {
  const normalized = String(modelId || '').trim();
  if (!normalized) return '';
  if (normalized.toLowerCase().startsWith(ANTHROPIC_MODEL_PREFIX)) {
    return normalized;
  }
  return `${ANTHROPIC_MODEL_PREFIX}${normalized}`;
}

export function stripAnthropicModelPrefix(modelId: string): string {
  const normalized = String(modelId || '').trim();
  if (!normalized.toLowerCase().startsWith(ANTHROPIC_MODEL_PREFIX)) {
    return normalized;
  }
  return normalized.slice(ANTHROPIC_MODEL_PREFIX.length) || normalized;
}

export function normalizeAnthropicBaseUrl(rawBaseUrl: string): string {
  const normalized = normalizeBaseUrl(String(rawBaseUrl || ''));
  if (!normalized) return ANTHROPIC_DEFAULT_BASE_URL;
  return /\/v1$/i.test(normalized) ? normalized : `${normalized}/v1`;
}

export function isAnthropicOAuthToken(value: string): boolean {
  return String(value || '').includes('sk-ant-oat');
}
