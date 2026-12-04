export interface SensitiveEnvRules {
  exact: ReadonlySet<string>;
  prefixes: readonly string[];
  suffixes: readonly string[];
}

// Names are not listed one per provider: every provider and runtime-secret key
// ends in a suffix below, and tests/sensitive-env.test.ts fails if one does not.
// The host runner adds the names of stored runtime secrets at spawn time.
export const SENSITIVE_ENV_RULES: SensitiveEnvRules = {
  exact: new Set([
    'GIT_ASKPASS',
    'SSH_AGENT_PID',
    'SSH_ASKPASS',
    'SSH_AUTH_SOCK',
  ]),
  prefixes: ['AWS_'],
  // Callers must explicitly re-add any legitimate runtime config that matches
  // these broad secret-shaped patterns; a bare suffix (`KEY`, `TOKEN`) matches
  // too. `_KEY` rather than `_API_KEY` (fail closed, owner call 2026-12-04):
  // `API_KEY`, `BREVO_SMTP_KEY` and `HYBRIDCLAW_MASTER_KEY` reached host-mode
  // workers.
  suffixes: [
    '_AUTH',
    '_AUTH_CONFIG',
    '_CREDENTIAL',
    '_CREDENTIALS',
    '_KEY',
    '_PASS',
    '_PASSWORD',
    '_SECRET',
    '_TOKEN',
  ],
};

export function isSensitiveEnvName(
  name: string,
  rules: SensitiveEnvRules = SENSITIVE_ENV_RULES,
): boolean {
  const normalized = String(name || '')
    .trim()
    .toUpperCase();
  if (!normalized) return false;
  if (rules.exact.has(normalized)) return true;
  if (rules.prefixes.some((prefix) => normalized.startsWith(prefix))) {
    return true;
  }
  return rules.suffixes.some(
    (suffix) => normalized.endsWith(suffix) || `_${normalized}` === suffix,
  );
}

/** `extraNames` are further credential names, matched case-insensitively. */
export function buildSanitizedEnv(
  sourceEnv: Record<string, string | undefined>,
  extraNames: Iterable<string> = [],
): Record<string, string> {
  if (!sourceEnv || typeof sourceEnv !== 'object' || Array.isArray(sourceEnv)) {
    throw new TypeError('buildSanitizedEnv: sourceEnv must be an object');
  }
  const extra = new Set(
    [...extraNames].map((name) => name.trim().toUpperCase()),
  );
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(sourceEnv)) {
    if (typeof value !== 'string') continue;
    if (isSensitiveEnvName(name)) continue;
    if (extra.has(name.trim().toUpperCase())) continue;
    env[name] = value;
  }
  return env;
}
