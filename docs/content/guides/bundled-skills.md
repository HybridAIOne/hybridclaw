---
title: Bundled Skills
description: Notable built-in skills, install helpers, and skill management commands.
sidebar_position: 4
---

# Bundled Skills

The production business skills are
implemented as helper-backed workflows with targeted tests, eval scenarios,
credential boundaries, and approval tiers. `Qwen/Qwen3.6-27B-FP8` is the
small-model validation baseline for the business-skill path, so the catalog is
optimized for practical work on compact models instead of prompt-only demos.

A few notable categories:

- office workflows: `pdf`, `xlsx`, `docx`, `pptx`, `outlook-msg`, `office-workflows`
- planning, coworker creation, and engineering: `project-manager`, `feature-planning`, `human-distill`, `miro`, `code-review`, `code-simplification`, `gh-issues`, `warehouse-sql`
- visual explainers and video: `diagram`, `manim-video`, `excalidraw`, `video.from-script`
- platform integrations: `github-pr-workflow`, `notion`, `trello`, `stripe`, `mailchimp`, `posthog`, `langfuse`, `download-platform-invoices`, `wordpress`, `gog`, `google-workspace`, `microsoft-365`, `zoho`, `google-ads`, `ga4`, `airtable`, `fastbill`, `hubspot`, `lexware-office`, `firecrawl`, `heygen`, `hermes3000-writing`, `discord`
- infrastructure, production ops, home automation, and energy monitoring: `hetzner-cloud`, `hetzner-dns`, `hetzner-storage-box`, `mittwald`, `t-cloud-public`, `zabbix`, `shelly`, `homematic`, `fronius`, `byd-battery`, `alexa`, `blink`, `hue`, `warehouse-sql`
- security and privacy: `distil-pii-redactor`
- knowledge workflows: `llm-wiki`, `obsidian`, `zettelkasten`
- search workflows: `search.web`, `search.news`, `search.images`
- personal and Apple workflows: `apple-calendar`, `apple-passwords`, `apple-music`
- marketplace and automation workflows: `sokosumi`
- communication and runtime utilities: `fax-send`, `hybridclaw-help`, `current-time`, `personality`, `channel-catchup`
- delivery and travel handoffs: `handoff-links`
- Austrian public records via the HybridAI connector: `austrian-data` (Vienna places, AGES bathing samples, Parliament)
- saving money in Germany and the EU (prices, subscriptions, contracts, delay compensation): `money-saving`
- portfolio weights, hypothetical trades and historical tail loss: `portfolio-analysis`

Image, video, and speech skills (`image-generation`, `video-generation`,
`speech.transcribe`, `speech.detect-language`) ship with the `media-tools`
plugin and appear once it is installed: `hybridclaw plugin install media-tools`.

## Commands

```bash
hybridclaw skill list
hybridclaw skill install 1password op
hybridclaw skill enable <name>
hybridclaw skill disable <name>
hybridclaw skill list blocked
hybridclaw skill unblock <name>
hybridclaw skill inspect <name>
```

`hybridclaw skill list` groups bundled, imported, and higher-precedence
personal/project skills by category and shows missing dependencies inline.
Skills can be disabled globally or per channel kind (`discord`, `msteams`,
`whatsapp`, `email`) through `hybridclaw skill enable|disable ...` or the
TUI `/skill config` screen. The admin `Skills` page uses the same category
metadata for filtering, review, local skill authoring, credential status,
example prompts, and package text-file edits.

If the scanner blocks an imported or workspace skill, review
`hybridclaw skill list blocked` before taking action. `hybridclaw skill unblock
<name>` and the Admin Skills page record a scanner-bypass marker for that
installed copy only; they do not change the source skill package.

For per-skill descriptions, prerequisites, example prompts, and
troubleshooting, see the [Skills Catalog](./skills/README.md).

For the underlying resolution rules and runtime behavior, see
[Skills Internals](../extensibility/skills.md).
