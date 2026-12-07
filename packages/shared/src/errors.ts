/**
 * Message text for a caught value of unknown type.
 *
 * An `Error` yields its trimmed message, or its `name` when the message is
 * blank; anything else (a thrown string, `undefined`) yields `String(value)`.
 * It does not redact secrets or add a fallback label; callers that show the
 * text to users decide that.
 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message.trim() || error.name;
  return String(error);
}
