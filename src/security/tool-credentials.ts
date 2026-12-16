/**
 * A tool-only credential belongs to one manifest-declared plugin. The encrypted
 * store handles custody. Generic secret references and environment fallback
 * cannot claim a tool credential, including names with ambiguous plugin IDs.
 */
const prefix = 'TOOL_ONLY__';

export function isToolCredential(name: string): boolean {
  return name.startsWith(prefix);
}

export function canReadCredential(name: string, pluginId: string): boolean {
  if (!isToolCredential(name)) return true;
  return (
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pluginId) &&
    name.startsWith(`${prefix}${pluginId.replaceAll('-', '_').toUpperCase()}__`)
  );
}

export function omitToolSecrets(
  secrets: Record<string, string>,
): Record<string, string> {
  for (const name of Object.keys(secrets)) {
    if (isToolCredential(name)) delete secrets[name];
  }
  return secrets;
}
