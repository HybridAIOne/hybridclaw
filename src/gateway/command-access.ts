/**
 * The admin action a slash command needs from a scoped caller, such as a
 * paired phone or an API token: the one the matching admin route asks for.
 *
 * These commands also run in chat channels, so this does not ask where the
 * chat is. A caller without claims (the local operator, a channel user) passes.
 *
 * NOT the guard of commands that only run in a local session
 * (`isLocalOperator` in `gateway-service.ts`) or of plugin commands
 * (`plugin-command-access.ts`).
 */
import { parseLowerArg } from '../command-parsing.js';
import type { AdminRbacAction } from '../security/admin-rbac.js';

const STATUS_WORDS = new Set(['', 'status', 'info', 'help']);

/** Null when every caller that may chat may run the command. */
export function scopedCommandAction(args: string[]): AdminRbacAction | null {
  const sub = parseLowerArg(args, 1);
  switch (parseLowerArg(args, 0)) {
    case 'bot':
      // Clears the default bot of every chat, not just this one's.
      return sub === 'clear' || sub === 'auto' ? 'admin.config.write' : null;
    case 'channel':
      return parseLowerArg(args, 2) ? 'admin.channels.write' : null;
    case 'dream':
    case 'ralph':
      return STATUS_WORDS.has(sub) ? null : 'admin.config.write';
    case 'mcp':
      if (!sub || sub === 'list' || sub === 'status') return 'admin.mcp.read';
      return sub === 'remove' ? 'admin.mcp.delete' : 'admin.mcp.write';
    case 'sessions':
      // Both stay within the caller's own chat.
      if (sub === 'list' || sub === 'switch') return null;
      return sub === 'prune' || sub === 'clear-active'
        ? 'admin.sessions.delete'
        : 'admin.sessions.read';
    default:
      return null;
  }
}
