/**
 * Mistral 5 always reasons. Only the direct API uses max on the wire;
 * the hosted route uses the shared xhigh setting.
 */
import type { ReasoningEffort } from '@hybridclaw/contracts/reasoning-effort';

export function mistral5Size(model: string): 'nano' | 'flash' | null {
  const size =
    /^(?:hybridai\/)?(?:mistral\/)?mistral-5-(?:0-)?(nano|flash)$/.exec(
      model,
    )?.[1];
  return size === 'nano' || size === 'flash' ? size : null;
}

export function mistral5Effort(effort: ReasoningEffort) {
  if (effort === 'xhigh') return 'max';
  return effort === 'high' || effort === 'medium' ? 'high' : 'low';
}
