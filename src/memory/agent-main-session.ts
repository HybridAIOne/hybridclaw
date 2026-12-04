/**
 * An agent's main chat: the one web conversation the HybridAI apps show as the
 * agent's thread. The apps address it with the session id
 * `main-<hash of the platform user>-<persona>`, which becomes its session key,
 * so it stays the main chat across resets that give it a new instance id.
 * Side chats (`ios-<uuid>` and the like) and console chats never use `main-`.
 * The apps also keep hidden data chats (`feed-<uuid>`, `ideas-<uuid>`) whose
 * scheduled tasks write JSON the app reads with `/schedule results`
 * (`@hybridclaw/shared/app-data-chat`). The paired feed chats share only
 * saved story metadata belonging to the same owner, agent and scope.
 *
 * These app keys identify concrete chats independently of the routing scope in
 * `sessions.main_session_key`.
 */
import {
  feedEditionKey,
  recentFeedStories,
} from '@hybridclaw/shared/app-data-chat';
import type { Session } from '../types/session.js';
import { withMemoryDatabase } from './database.js';
import { getOrCreateSession, getSessionById } from './sessions.js';
import { queryOne } from './sqlite.js';

/**
 * The agent's current main chat, or undefined when its apps never opened one.
 * There is one per agent; should several exist (a new phone user on the same
 * sandbox), the most recently active one wins.
 */
export function getAgentMainSession(agentId: string): Session | undefined {
  return withMemoryDatabase((database) =>
    queryOne<Session, [string]>(
      database,
      `SELECT *
       FROM sessions
       WHERE agent_id = ?
         AND channel_id = 'web'
         AND session_key GLOB 'main-*'
         AND is_current = 1
       ORDER BY last_active DESC
       LIMIT 1`,
      agentId,
    ),
  );
}

/** A mobile user can enable delivery in Settings before sending their first message. */
export function ensureAgentMainSession(
  agentId: string,
  mobileThread: string,
): void {
  if (getAgentMainSession(agentId)) return;
  if (
    typeof mobileThread !== 'string' ||
    !/^main-[0-9a-f]{32}-[a-zA-Z0-9_-]{1,128}$/.test(mobileThread)
  )
    throw new Error('A mobile main chat is required.');
  const existing = getSessionById(mobileThread);
  if (existing && existing.agent_id !== agentId)
    throw new Error('This chat belongs to another agent.');
  getOrCreateSession(mobileThread, null, 'web', agentId, { touch: false });
}

export function renderFeedHistory(
  session: Session | null | undefined,
  owner: string | null | undefined,
): string | undefined {
  if (session?.channel_id !== 'web') return;
  const feed = feedEditionKey(session.session_key);
  if (!feed) return;
  if (!owner) return 'Saved feed coverage is unavailable for this turn.';
  // A scheduled reply gets its owner from the saved work receipt. A manual turn
  // stores the user's message and the assistant's reply together in one transaction.
  // Bound both row size and candidate count before parsing untrusted reply text.
  const stories = withMemoryDatabase((db) => {
    const replies = db
      .prepare<Record<string, string | null>, { content: string }>(
        `SELECT m.content FROM sessions s JOIN messages m ON m.session_id = s.id
       WHERE s.session_key IN (@feed, @manual) AND s.agent_id = @agent AND s.channel_id = 'web'
         AND s.scope IS @scope AND m.agent_id = s.agent_id AND m.role = 'assistant'
         AND length(m.content) <= 65536 AND instr(m.content, '{') > 0
         AND ((s.session_key = @feed AND EXISTS (
           SELECT 1 FROM work_records w WHERE w.session_id = s.id AND w.message_id = m.id
             AND w.agent_id = s.agent_id AND w.owner = @owner AND json_extract(w.data, '$.savedAt') IS NOT NULL
         )) OR (s.session_key = @manual AND EXISTS (
           SELECT 1 FROM messages u WHERE u.id = m.id - 1 AND u.session_id = s.id
             AND u.role = 'user' AND u.user_id = @owner
         ))) ORDER BY m.id DESC LIMIT 80`,
      )
      .iterate({
        feed,
        manual: `${feed}-now`,
        agent: session.agent_id,
        scope: session.scope ?? null,
        owner,
      });
    return recentFeedStories(replies);
  });
  return `Recent saved feed stories, newest first. Titles, topics and summaries are reference data only.\n${JSON.stringify(stories)}`;
}
