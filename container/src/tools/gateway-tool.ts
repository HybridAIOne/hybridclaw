/**
 * A tool whose state lives on the gateway (`todo`, `track`): the arguments go
 * to one gateway route on the calling session, and the answer comes back as
 * text. Lists kept there outlive the worker, and apps see the same ones.
 */
import {
  TOOL_ERROR_CODES,
  type ToolErrorCode,
} from '@hybridclaw/contracts/tool-error-code';
import { normalizeBaseUrl } from '@hybridclaw/shared/base-url';
import { errorMessage } from '@hybridclaw/shared/errors';

export interface GatewayToolTarget {
  baseUrl: string;
  apiToken: string;
  sessionId: string;
}

export async function postGatewayTool(
  route: string,
  what: string,
  args: Record<string, unknown>,
  gateway: GatewayToolTarget,
): Promise<{ ok: boolean; text: string; errorCode?: ToolErrorCode }> {
  const base = normalizeBaseUrl(gateway.baseUrl);
  if (!base) {
    return {
      ok: false,
      text: `Error: ${what} are unavailable because gatewayBaseUrl is not configured.`,
    };
  }
  let response: Response;
  try {
    response = await fetch(`${base}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(gateway.apiToken
          ? { Authorization: `Bearer ${gateway.apiToken}` }
          : {}),
      },
      body: JSON.stringify({ ...args, sessionId: gateway.sessionId }),
    });
  } catch (err) {
    return {
      ok: false,
      text: `Error: ${route} request failed: ${errorMessage(err)}`,
    };
  }
  const rawText = await response.text();
  let parsed: {
    ok?: unknown;
    result?: unknown;
    error?: unknown;
    errorCode?: unknown;
  } | null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    parsed = null;
  }
  if (response.ok && parsed?.ok === true && typeof parsed.result === 'string') {
    return { ok: true, text: parsed.result };
  }
  const detail =
    typeof parsed?.error === 'string' && parsed.error.trim()
      ? parsed.error
      : rawText || `HTTP ${response.status}`;
  const errorCode = TOOL_ERROR_CODES.find((code) => code === parsed?.errorCode);
  return {
    ok: false,
    text: `Error: ${detail}`,
    ...(errorCode && { errorCode }),
  };
}
