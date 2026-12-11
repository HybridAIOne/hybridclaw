/**
 * What the MCP App views on screen report about their state for the model
 * (`ui/update-model-context`). A view's report is kept while the view is
 * shown, and each chat turn takes the current ones along. The console shows
 * one chat at a time, so the views on screen are that chat's.
 */
import {
  MCP_APP_CONTEXT_MAX_VIEWS,
  type McpAppViewContext,
} from '@hybridclaw/shared/mcp-apps';

// In the order they were last reported.
const reported = new Map<string, McpAppViewContext>();

/** `view` names the view; null when it reports nothing or leaves the page. */
export function reportMcpAppContext(
  view: string,
  context: McpAppViewContext | null,
): void {
  reported.delete(view);
  if (context) reported.set(view, context);
}

/** The latest reports, for the next turn. */
export function currentMcpAppContexts(): McpAppViewContext[] {
  return [...reported.values()].slice(-MCP_APP_CONTEXT_MAX_VIEWS);
}
