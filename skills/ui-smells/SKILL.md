---
name: ui-smells
description: Build or review user interfaces without LLM UI slop — unmotivated decoration, fake status badges, context leaking into copy, marketing filler, purple gradients, card nesting, and emoji icons. Use when generating, restyling, or auditing a page, component, dashboard, or UI copy.
user-invocable: true
metadata:
  hybridclaw:
    category: development
    short_description: "Restrained UI: every flourish must earn its place."
    tags:
      - ui
      - design
      - frontend
      - copywriting
      - review
    related_skills:
      - code-review
---

# UI Smells

Visual flourish exists to orient the user, communicate state, or reduce
friction. Anything else is an unmotivated move: cut it. Before keeping a
gradient, animation, border, badge, label, or sentence, ask whether it tells
the user what this is, where they are, what changed, or what to do next.

Adapted from "LLM UI Smells" by birep
(https://gist.github.com/birep/bb865b2799d3f86d55fde62d7911afbb).

## When to use

- Generating a new page, screen, component, dashboard, or artifact.
- Restyling or reviewing existing UI, or editing UI strings.
- Auditing a diff that touches markup, CSS, or user-facing copy.

## Why models produce slop

- **Statistical mean:** unconstrained output converges on the average
  template page — indigo gradients, rounded cards, Inter, three-column
  feature grids.
- **Flashiness bias:** output that looks high-effort at a glance gets
  rewarded, so decoration and enthusiastic copy creep in.
- **Context leakage:** instructions, implementation details, and data model
  names given to the model end up on the canvas as user-facing text.

## Smells and fixes

1. **Monospace eyebrows.** Tiny uppercase tracked labels above headings
   (`01 — OVERVIEW // ACTIVE`). Delete them; the heading already names the
   section. Reserve monospace for real code, terminal output, and IDs.
2. **Context leakage in copy.** Text about the stack, architecture, the
   brief, or server-side state ("processed locally in your browser", "built
   with X", "not processed yet"), or labels derived from field names
   ("Save as known people" from `relation: known`). Rewrite every string for
   the person's task; delete what they do not need.
3. **Pulsing badges and fake telemetry.** `LIVE`, `ACTIVE`, `VERIFIED`,
   `SYSTEM READY`, or animated dots on static or always-true state. Show a
   badge only for exceptional or changing state (`Disconnected`, `Error`,
   `Syncing 3 items`). Animate only while a background process is running.
4. **Purple/aurora monoculture.** Default indigo/violet primaries, diagonal
   gradients, blurred background blobs, glassmorphism. Use neutrals plus one
   deliberate accent from the product's own palette; prefer flat fills.
5. **Fingernail cards and card inception.** Tabs or notches sticking out of
   cards, cards nested in cards, everything in a uniform auto-fit grid. Use
   spacing, dividers, and type scale for structure. Give the primary
   workspace room; keep secondary detail compact.
6. **Emoji decoration.** Emoji prefixes on headings, nav items, buttons, and
   bullets. Remove them. If an icon helps, use one consistent icon set and
   only where it adds meaning.
7. **Performative copy.** Elevate, supercharge, unleash, seamless, empower,
   unlock, transform; "it's not just X — it's Y"; stacked slogans on a login
   screen; a hint that repeats its button; a disabled button labelled with
   an instruction. Write literal, plain copy: functional nouns and verbs
   ("Assign bugs, track progress"), headings that name the content
   ("Projects"), button labels that say the action, no explanatory sentence
   when the label suffices.
8. **The "tasteful AI" over-correction.** Escaping purple by defaulting to
   cream paper, editorial serif plus mono, terracotta or sage accents, and
   `//` headings. That is a second template. Match the visual language to
   the domain and medium instead.

## Pre-ship checklist

| Check | Pass | Red flag |
| --- | --- | --- |
| Motivation | Each animation, gradient, and border signals state or hierarchy | "It looked too plain" |
| Eyebrows | Mono only for real output or identifiers | Numbered mono tag above an H2 |
| Telemetry | Badges only for dynamic or non-default state | Pulsing dot on static content |
| Leakage | Copy is about the user's task | Stack, brief, or schema names in the UI |
| Voice | Plain functional words | Elevate, unleash, seamless, intuitive |
| Containers | Whitespace and type carry structure | Grid of identical bordered cards |
| Icons | One set, each with a job | Emoji on headings and buttons |

## Reviewing existing UI

When asked to audit, report each finding as smell number, location (file and
line, or element), the offending text or style, and the concrete
replacement. Fix the loudest smells first: leakage and fake state mislead
users; decoration only costs attention. Do not restyle beyond the request,
and keep an existing brand palette even when it is purple.

## Rule of thumb

If a design choice exists only to show that its author could make it, delete
it.
