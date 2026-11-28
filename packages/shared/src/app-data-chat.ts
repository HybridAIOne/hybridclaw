/**
 * A hidden chat the apps fill their For you and Ideas screens from. Its tasks
 * reply with JSON for the app, not a message for the user, so their replies
 * must stay in that chat and never reach the main chat, and it is no
 * conversation to search.
 */
export function isAppDataChat(sessionKey: string): boolean {
  return /^(?:feed|ideas)-/.test(sessionKey);
}
