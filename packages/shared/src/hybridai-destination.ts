import { normalizeBaseUrl } from './base-url.js';
/**
 * Destination contract shared by gateway and worker transports.
 * A contracted offer binds every request to its advertised destination; this
 * verifies protocol agreement, not the infrastructure claims of the operator.
 */
export interface HybridAIDestination {
  protocol: 'hybridai-destination-v1';
  id: string;
  zone: 'hai' | 'region' | 'cloud';
  operator: string;
  region: string;
  retention: string;
  fallback: 'deny';
  apiBaseUrl: string;
}

export function parseHybridAIDestination(
  value: unknown,
  baseUrl: string,
): HybridAIDestination | null {
  if (value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid HybridAI destination contract');
  const {
    protocol,
    id,
    zone,
    operator,
    region,
    retention,
    fallback,
    apiBaseUrl,
  } = value as Record<string, unknown>;
  if (
    protocol !== 'hybridai-destination-v1' ||
    typeof id !== 'string' ||
    !/^[A-Za-z0-9._-]{1,128}$/.test(id) ||
    !['hai', 'region', 'cloud'].includes(zone as string) ||
    fallback !== 'deny' ||
    [operator, region, retention].some(
      (field) =>
        typeof field !== 'string' || !field.trim() || field.length > 256,
    ) ||
    typeof apiBaseUrl !== 'string' ||
    normalizeBaseUrl(apiBaseUrl) !== normalizeBaseUrl(baseUrl) ||
    (zone === 'region' && region !== 'EU')
  ) {
    throw new Error('Incomplete or mismatched HybridAI destination contract');
  }
  return {
    protocol,
    id,
    zone,
    operator,
    region,
    retention,
    fallback,
    apiBaseUrl,
  } as HybridAIDestination;
}

export function hybridAIDestinationHeaders(
  destination: HybridAIDestination | null,
): Record<string, string> {
  return destination
    ? {
        'X-HybridAI-Destination-Protocol': destination.protocol,
        'X-HybridAI-Destination-ID': destination.id,
        'X-HybridAI-Destination-Zone': destination.zone,
        'X-HybridAI-Destination-Fallback': 'deny',
      }
    : {};
}

export async function fetchHybridAIDestination(
  url: string,
  init: RequestInit,
  destinationHeaders: Record<string, string> | undefined,
): Promise<Response> {
  // Expected contract comes from resolved credentials, independently of request
  // header assembly. A caller dropping any header must fail before egress.
  const expected = new Headers(destinationHeaders);
  const headers = new Headers(init.headers);
  const names = [
    'X-HybridAI-Destination-Protocol',
    'X-HybridAI-Destination-ID',
    'X-HybridAI-Destination-Zone',
    'X-HybridAI-Destination-Fallback',
  ];
  const contracted = names.some(
    (name) => expected.has(name) || headers.has(name),
  );
  if (
    contracted &&
    (expected.get(names[0]) !== 'hybridai-destination-v1' ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(expected.get(names[1]) || '') ||
      !['hai', 'region', 'cloud'].includes(expected.get(names[2]) as string) ||
      expected.get(names[3]) !== 'deny' ||
      names.some((name) => headers.get(name) !== expected.get(name)))
  )
    throw new Error(
      'Missing or mismatched HybridAI destination request contract',
    );
  const response = await fetch(url, { ...init, redirect: 'error' });
  if (contracted && response.ok) {
    for (const name of names) {
      if (response.headers.get(name) !== expected.get(name)) {
        await response.body?.cancel();
        throw new Error(
          'HybridAI did not acknowledge the requested destination; response rejected',
        );
      }
    }
  }
  return response;
}
