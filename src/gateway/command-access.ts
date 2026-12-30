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
const SKILL_READS = new Set(['inspect', 'runs', 'history', 'revisions']);

/** Null when every caller that may chat may run the command. */
export function scopedCommandAction(args: string[]): AdminRbacAction | null {
  const sub = parseLowerArg(args, 1);
  switch (parseLowerArg(args, 0)) {
    case 'agent':
      // It can replace an agent and brings skills and plugins along.
      return sub === 'install' ? 'admin.agents.write' : null;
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
    case 'plugin':
      if (!sub || sub === 'list') return 'admin.plugins.read';
      return sub === 'config' && !args.slice(4).join(' ').trim()
        ? 'admin.config.read'
        : 'admin.config.write';
    case 'reset':
      // Deletes the agent's workspace, which all its chats share.
      return sub === 'no' ? null : 'admin.agents.delete';
    case 'sessions':
      // Both stay within the caller's own chat.
      if (sub === 'list' || sub === 'switch') return null;
      return sub === 'prune' || sub === 'clear-active'
        ? 'admin.sessions.delete'
        : 'admin.sessions.read';
    case 'skill':
      if (!sub || sub === 'list') return null;
      if (sub === 'unblock') return 'admin.skills.unblock';
      return SKILL_READS.has(sub) ? 'admin.skills.read' : 'admin.skills.write';
    case 'usage':
      // The summary covers the chat's agent, the rest all of them.
      return !sub || sub === 'summary' ? null : 'admin.statistics.read';
    default:
      return null;
  }
}
