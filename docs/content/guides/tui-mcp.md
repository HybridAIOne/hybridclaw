---
title: TUI MCP Quickstart
description: Run host-dependent MCP servers and manage them directly from the TUI.
sidebar_position: 3
---

# TUI MCP Quickstart

For stdio MCP servers that depend on host binaries such as `docker`, `node`,
or `npx`, start the gateway in host sandbox mode:

```bash
hybridclaw gateway start --foreground --sandbox=host
hybridclaw tui
```

If a reachable gateway is already running in host mode, `hybridclaw tui`
follows that active sandbox mode during preflight, so you do not need to flip
local config first just to attach the TUI.

Then use the TUI slash commands:

```text
/mcp list
/mcp add                # guided wizard: name, transport, URL/command, auth
/mcp edit <name>        # re-run the wizard prefilled with the saved config
/mcp toggle filesystem
/mcp reconnect filesystem
/mcp remove filesystem
```

`/mcp add` (without a JSON payload) starts an interactive wizard that asks for
the transport, the URL or command, and the authentication method. The raw form
`/mcp add <name> <json>` still works for scripted setups.

Enabled MCP tools show up in prompts as namespaced tool names such as
`filesystem__read_file` or `github__list_issues`.

These `mcp list|add|remove|toggle|reconnect` commands update
`~/.hybridclaw/config.json` and hot-reload future turns.

## OAuth for remote MCP servers

Remote `http`/`sse` servers that require OAuth (Linear, Notion, Sentry, and
other hosted MCP servers) can be connected without handling tokens manually.
Set `"auth": "oauth"` on the server — the wizard offers this as the default
for remote servers — then log in:

```text
/mcp add                # choose http transport, then "OAuth"
/mcp login <name>       # opens the provider's consent page in your browser
/mcp status <name>      # shows connected / expired / login required
/mcp logout <name>      # clears the stored credentials
```

The gateway performs the full OAuth 2.1 flow on the host: it discovers the
authorization server (RFC 9728/8414), registers a client dynamically
(RFC 7591), runs the PKCE authorization-code exchange through
`/api/mcp/oauth/callback`, and stores tokens encrypted at rest in the runtime
secret store (`~/.hybridclaw/credentials.json`, one `MCP_OAUTH_*` entry per
server). A fresh `Authorization` header is injected into the container's
MCP config on every turn, and tokens are refreshed automatically.

The same flow is available in the web console on the MCP page via the
**Connect** button, and from chat channels with `/mcp login <name>` (the
authorization URL is printed for you to open).

If the authorization server does not support dynamic client registration,
configure the server with a static header instead:
`{"transport":"http","url":"https://...","headers":{"Authorization":"Bearer <token>"}}`.

## MCP Apps: tools that show a view

A remote MCP server can attach an interactive view to a tool, such as a chart,
a form or a board ([MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)).
When the agent calls such a tool from the web chat, the view appears under
the reply. Nothing needs to be configured.

- Views are shown in the web chat. The TUI and chat channels show the tool's
  text result.
- Only remote (`http`/`sse`) servers show views. A stdio server's tools work
  without a view.
- A view is isolated from the console and from your sign-in. It can load only
  from the domains its server declares.
- A view can refresh its own data through tools its server marks read-only. To
  let a view call another tool that only reads, map it to `read-only` in the
  server's `toolBehavior.overrides`. A tool you disabled (`tools.disabled`)
  stays off for views too. Changes always go through the agent, with the usual
  approvals.
- A view can suggest a message. It is placed in the composer when the composer
  is empty and no file is attached; you decide whether to send it.
- A view can tell the agent what it shows, such as the item you selected in
  it. The agent reads that with your next message, as data and not as
  instructions.
- A view can fill the page when you ask it to, for example with its own
  expand button. The bar on top with the close button is the console's;
  Escape closes it too.
