---
title: Skills Catalog
description: Per-skill reference with descriptions, prerequisites, installation, tips, example prompts, and troubleshooting.
sidebar_position: 1
---

# Skills Catalog

HybridClaw ships **75 bundled skills**, plus skills that come with bundled
plugins. The pages below cover the main user-facing catalog groups with
prerequisites, install commands, tips & tricks, ready-to-try example prompts,
and troubleshooting.

The strongest part of the catalog is the production business skill set: CRM,
marketing, analytics, finance, cloud, office, and operations workflows use
helper scripts, fixtures, eval scenarios, targeted tests, credential
boundaries, and approval tiers. `Qwen/Qwen3.6-27B-FP8` is the small-model
validation baseline for that path.

For CLI management commands see [Bundled Skills](../bundled-skills.md); for
resolution rules and runtime internals see
[Skills Internals](../../extensibility/skills.md).
For authoring conventions, helper-script patterns, approval handling, and
testing expectations see
[Skill Authoring Best Practices](../../extensibility/skills.md#skill-authoring-best-practices).
For production package requirements see
[How to Ship a Business Skill](./business-skills.md).

> **Quick install pattern** — most skills work out of the box. When a skill
> needs a host-side dependency, install it with:
>
> ```bash
> hybridclaw skill install <skill> <dependency-id>
> ```

## Categories

| Category | Skills | Page |
|---|---|---|
| Office | pdf, xlsx, docx, pptx, office-workflows | [Office Skills](./office.md) |
| Development | code-review, gh-issues, github-pr-workflow, salesforce, skill-creator, ui-smells, warehouse-sql | [Development Skills](./development.md) |
| Infrastructure, Production Ops, Smart Home & Energy | hetzner-cloud, hetzner-dns, hetzner-storage-box, mittwald, t-cloud-public, zabbix, shelly, homematic, fronius, byd-battery, alexa, blink, hue | [Development Skills](./development.md#hetzner-devops) |
| Communication | brand-voice, discord, channel-catchup, fax-send | [Communication Skills](./communication.md) |
| Apple | apple-calendar, apple-music, apple-passwords | [Apple Skills](./apple.md) |
| Productivity | feature-planning, human-distill, project-manager, miro, trello | [Productivity Skills](./productivity.md) |
| Memory & Knowledge | llm-wiki, notion, obsidian, personality, zettelkasten | [Memory & Knowledge Skills](./memory-knowledge.md) |
| Publishing | diagram, excalidraw, hermes3000-writing, image-generation (media-tools plugin), manim-video, video-generation (media-tools plugin), video.from-script, wordpress, write-blog-post | [Publishing Skills](./publishing.md) |
| Integrations & Utilities | 1password, stripe, mailchimp, download-platform-invoices, airtable, fastbill, hubspot, lexware-office, firecrawl, ga4, google-ads, heygen, sokosumi, gog, google-workspace, microsoft-365, zoho, current-time, handoff-links, hybridclaw-help, iss-position, money-saving, search.web, search.news, search.images | [Integrations & Utilities](./integrations.md) |
| Security & Privacy | distil-pii-redactor | [Integrations & Utilities](./integrations.md#distil-pii-redactor) |

## Evaluating Example Prompts

The 🎯 **Try it yourself** prompts on each skill page double as fixtures for
the `hybridai-skills` eval suite. When you add or rename a prompt, the eval
picks up the change automatically — no separate fixture file to keep in sync.
Run it from a source checkout against a running gateway:

```bash
npm run eval -- hybridai-skills setup                   # harvest fixtures from these pages
npm run eval -- hybridai-skills list --skill code-review
npm run eval -- hybridai-skills run --dry-run           # validate fixture shape + skill existence
npm run eval -- hybridai-skills run --max 3             # live-run against the local gateway
```

The runner grades each prompt by inspecting the model's tool trace with the
same `resolveObservedSkillName` oracle the gateway uses, so "skill X was
activated" means the same thing here as in production. See
[Eval Harness](../../developer-guide/eval-harness.md)
for the full surface.
Use `npm run eval -- hybridai-skills run --explicit ...` when you want the
runner to rewrite each prompt as `/<skill> ...` and compare explicit
invocation against the natural-language prompt path. Live summaries also show
the observed skill, whether artifacts were produced, and counted tool-call
totals for each prompt.

## Internal Skills

The following skills are used internally by HybridClaw and are not directly
invocable:

| Skill | Purpose |
|---|---|
| `office` | Shared OOXML helper scripts for DOCX/XLSX/PPTX unpacking and repacking |
| `code-simplification` | Behavior-safe refactoring, activated during code-review workflows |
