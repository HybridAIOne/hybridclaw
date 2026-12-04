/**
 * A hidden chat the apps fill their For you and Ideas screens from. Its tasks
 * reply with JSON for the app, not a message for the user, so their replies
 * must stay in that chat and never reach the main chat, and it is no
 * conversation to search.
 */
import { isRecord } from './primitive-values.js';

export function isAppDataChat(sessionKey: string): boolean {
  return /^(?:feed|ideas)-/.test(sessionKey);
}

/** Only editions and write-now share coverage. Suggested briefs have a separate chat. */
export function feedEditionKey(sessionKey: string): string | undefined {
  return /^(feed-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:-now)?$/.exec(
    sessionKey,
  )?.[1];
}

function field(value: unknown, limit: number): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= limit ? text : undefined;
}

// Keep the initial coverage context small enough to send on every model call.
const MAX_RECENT_STORIES = 24;
export function recentFeedStories(replies: Iterable<{ content: string }>) {
  const stories = new Map<
    string,
    { title: string; topic?: string; summary: string }
  >();
  for (const { content } of replies) {
    let items: unknown;
    try {
      items = JSON.parse(
        content.slice(content.indexOf('['), content.lastIndexOf(']') + 1),
      );
    } catch {
      continue;
    }
    if (!Array.isArray(items)) continue;
    // The phone admits up to three items with a nonempty title, summary and body.
    for (const item of items.slice(0, 3)) {
      if (!isRecord(item)) continue;
      const title = field(item.title, 200);
      const summary = field(item.summary, 600);
      if (!title || !summary || !field(item.body, 8000)) continue;
      const key = title.toLowerCase();
      if (!stories.has(key)) {
        stories.set(key, {
          title,
          topic: field(item.topic, 40),
          summary: summary.slice(0, 160),
        });
      }
    }
    if (stories.size >= MAX_RECENT_STORIES) break;
  }
  return [...stories.values()].slice(0, MAX_RECENT_STORIES);
}
