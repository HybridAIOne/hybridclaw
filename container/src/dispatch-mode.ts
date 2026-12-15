/**
 * The gateway fixes the control directory at spawn, before per-turn env.
 * Recheck the dry-run boundary after approvals and delays. This grants no
 * permission and leaves turn storage to the gateway.
 */
import { readOnlyEnabled } from '@hybridclaw/shared/dispatch-mode';

const control = process.env.HYBRIDCLAW_DISPATCH_DIR;
const managed = Boolean(process.env.HYBRIDCLAW_AGENT_SANDBOX_MODE);

export function readOnlyDenial(
  {
    tier,
    baseTier = tier,
    writeIntent,
  }: { tier?: string; baseTier?: string; writeIntent?: boolean },
  dryRun = false,
): string | null {
  // A prior success can promote yellow to green after the initial check.
  if (tier === 'green' && baseTier === 'green' && writeIntent === false)
    return null;
  if (dryRun)
    return 'this is a dry run, which only reads and changes or sends nothing';
  return (control ? readOnlyEnabled(control) : managed)
    ? 'gateway is read-only'
    : null;
}
