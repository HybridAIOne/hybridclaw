# Contributing To HybridClaw

This document is the fast path for humans contributing to HybridClaw.

## Start Here

Use the right document for the job:

- `README.md` for product overview and end-user setup
- `SUPPORT.md` for where to ask questions, get setup help, or report bugs
- `SECURITY.md` for private vulnerability reporting
- `AGENTS.md` for the canonical repo-level coding-agent rules
- `CLAUDE.md` as a thin Claude shim that points back to `AGENTS.md`
- `docs/content/` for the browsable docs source and maintainer reference docs

## What We Want Most

Highest-signal contributions usually look like this:

- reproducible bug fixes with targeted tests
- docs fixes that remove setup ambiguity or stale instructions
- onboarding, diagnostics, and workflow improvements that help users self-serve
- focused runtime hardening with clear boundary tests
- release/tooling improvements that reduce maintainer toil without broad refactors

Please discuss large feature work or architectural changes in
[GitHub Discussions](https://github.com/HybridAIOne/hybridclaw/discussions)
before opening a large PR. Keep refactor-only changes out of the queue unless
they are required to land a concrete fix.

## Where To Ask What

- Confirmed bugs or regressions: open a GitHub issue with the bug report form
- Setup and installation problems: use the setup-help issue form or Discord
- Feature ideas and design questions: start in GitHub Discussions
- Docs gaps or broken examples: open a docs issue or send a PR directly
- Security issues: do not file a public issue; follow [SECURITY.md](./SECURITY.md)

## Prerequisites

- Node.js `>=22.23.4 <23`
- npm 11.10+ — run `corepack enable` to pick up the repo's `packageManager`
  pin (`npm@11.21.1`), which keeps npm's `min-release-age` supply-chain gate
  active during dependency updates
- Docker if you need to build or debug the container runtime
- Optional credentials for live flows such as HybridAI auth or Discord

## Development Setup

```bash
npm install
npm run setup
npm run build
```

Notes:

- `npm install` runs the `prepare` script and installs Husky git hooks when the
  checkout is writable.
- `npm run setup` installs the container runtime dependencies under
  `container/` and the skill libraries under `container/tools/` that the
  office skill tests load.
- `npm run build` bundles the gateway (`dist/cli.js`) and the agent runtime
  (`container/dist/index.js`) with esbuild, and emits the plugin SDK types.
- Core setup, build, lint, typecheck, and tests do not install or compile the
  opt-in WhatsApp plugin. Contribute to that GPL-licensed package in
  [`HybridAIOne/hybridclaw-whatsapp`](https://github.com/HybridAIOne/hybridclaw-whatsapp).

### Verify the Teams app download

From a fresh checkout with the Node.js and npm versions above, run these
commands at the repository root.

```bash
npm ci --ignore-scripts
npm rebuild better-sqlite3 --ignore-scripts=false
npm --prefix container ci --ignore-scripts
npm --prefix container/tools ci --ignore-scripts --omit=dev
npx playwright install --only-shell chromium
npm run verify:teams-app
```

On Linux, add `--with-deps` to the Playwright install command if browser
libraries are missing. The verifier builds the console and gateway, then
launches Chromium against an isolated loopback gateway. It tries the download
without a tenant, saves a synthetic tenant in Channels and checks the downloaded
ZIP's app IDs, domain and hub URL. No Teams account or running gateway is needed.

Each run clears the previous evidence in `output/playwright/teams-app/`.
Success requires the named case to pass and both `missing-tenant.png` and
`ready.png` to be present. `result.json` records the Git revision, passing case
and checked manifest values. CI runs `npm run verify:teams-app -- --all-console`
against its existing build to cover the full console suite once and uploads
these three files as the `teams-app` artifact.

## Everyday Commands

```bash
# TypeScript checks
npm run typecheck
npm run lint

# Biome
npm run check
npm run format

# Tests
npm run typecheck:tests
npm run test:unit
npm run test:integration
npm run test:e2e
npm run test:live

# Full console suite after building and installing Chromium (see Teams setup above)
npm run verify:teams-app -- --all-console

# Runtime and packaging
npm run build
npm run release:check
npm --prefix container run lint
npm --prefix container run release:check
```

Install root and container dependencies first so TypeScript can resolve both
copies of the MCP SDK. `npm run typecheck:tests` requires each file's diagnostic
fingerprints and counts to match `scripts/test-type-baseline.json` exactly.
New errors and stale entries both fail. After fixing errors, run
`npm run typecheck:tests -- --prune` and commit the removals. Pruning leaves the
file untouched if new errors remain. CI also rejects new fingerprints and
increased counts relative to the PR base, even when the submitted baseline
matches. To reproduce that check locally, fetch main and run
`npm run typecheck:tests -- --base origin/main`. To see all diagnostics, run
`npx tsc -p tsconfig.tests.json`.

## Console Dev Server

Iterating on the React console with HMR while the gateway handles real auth and
APIs:

```bash
npm run dev:console
```

That starts the gateway daemon with `HYBRIDCLAW_DEV_VITE_URL=http://127.0.0.1:4173`
then runs Vite in the foreground. Open http://127.0.0.1:9090/chat — the gateway
proxies SPA HTML, Vite source modules, and the HMR WebSocket to Vite, so the
page loads under the gateway origin and reuses the existing localhost session
cookie. Plain `npm run dev` still serves the prebuilt `console/dist`. Stop the
gateway daemon with `npx tsx src/cli.ts gateway stop`.

## Validation Expectations

Choose the smallest set of checks that actually covers your change:

| Change scope | Minimum checks |
| --- | --- |
| Docs-only | Verify links, commands, and examples |
| `src/` changes | `npm run typecheck`, `npm run lint`, and targeted Vitest coverage |
| `container/` changes | `npm --prefix container run lint`, `npm run build`, and host/container boundary tests |
| `skills/` changes | `hybridclaw skill list` plus targeted coverage |
| Release or packaging | Both `release:check` scripts |
| Security-sensitive paths | Boundary and failure-mode tests |

Live tests may require credentials or external services. Skip them unless your
change needs them, and say so in the PR.

To check newly unused production exports locally, install the pinned analyzer
with `npm --prefix scripts/unused-exports ci --ignore-scripts` and run
`npm run check:unused-exports`. After removing unused exports, pass
`-- --prune` to trim the baseline.

## Git Hooks

This repo uses Husky with a pre-commit hook that runs:

```bash
npx biome check --write --staged
```

Stage files before committing so the hook can validate and auto-format the
staged diff.

## Repository Map

- `src/` main application code for the CLI, gateway, auth, providers, audit,
  scheduler, and runtime plumbing
- `container/` sandboxed runtime that executes tools and model calls
- `skills/` bundled skills shipped with the package
- `templates/` bootstrap files copied into HybridClaw agent workspaces at
  runtime
- `tests/` Vitest suites
- `docs/` static site assets and published entrypoints
- `docs/content/` browsable markdown source for user, operator, and developer docs

## Pull Request Expectations

- Keep changes scoped and explain the user-visible or maintainer-visible impact.
- Update docs when commands, config, release flow, or architecture assumptions
  change.
- Add or update tests when behavior changes.
- Say which checks you ran. If you skipped a relevant check, say why.
- Keep unrelated local changes out of the diff.
- Include screenshots or recordings for UI or visual workflow changes.
- Call out riskier surfaces explicitly when touching security, audit, approval,
  gateway, or container boundaries.

The repository includes issue forms and a PR template to keep bug reports,
feature requests, docs fixes, and validation details consistent. Use them.

### Release Notes

`CHANGELOG.md` and `console/src/release-notes.ts` are release-owned. Do not
edit them in ordinary PRs or when merging those PRs. In the PR template's
`Release note` section, write a short user-facing description, or `None` for
internal-only changes. Include migration instructions for breaking changes.
When opening a PR through the CLI or API, include this section in its body too.

Maintainers review merged PR notes and direct commits since the previous
published release tag, then curate the changelog and console highlights in
one release commit. See [the release procedure](./AGENTS.md#77-bump-release).

For an existing open PR with changelog additions, move those additions into
its description and remove them from the diff, preserving the changelog
content inherited from its base.

## npm Release Publishing

The [Publish Release workflow](./.github/workflows/publish-release.yml) checks
whether the version is public before installing dependencies. For a new version,
it verifies registry signatures, builds and checks the package once, creates a
tarball, generates SBOMs, and publishes that tarball with provenance. Packaging
and publishing skip lifecycle scripts because the explicit `prepack` step has
already run the build and release checks.

npm can accept an upload before the version becomes installable. The workflow
polls up to 60 times, 30 seconds apart (plus registry request time). A retry that
finds the same version already staged waits for it rather than failing on the
duplicate upload. Other publication and registry errors still fail the job.
If the availability wait expires, inspect npm's scan/staging status before
rerunning the failed job. Do not bump the version just to escape a pending scan.

## Licensing And Sign-Off (DCO)

HybridClaw is licensed under the [MIT License](./LICENSE). Contributions are
accepted under the same license ("inbound = outbound"): by submitting a pull
request you license your contribution under MIT.

Every commit must additionally carry a `Signed-off-by:` trailer certifying the
[Developer Certificate of Origin 1.1](https://developercertificate.org/) — your
statement that you wrote the change or otherwise have the right to submit it
under the project license. Sign off with:

```bash
git commit -s
```

To backfill sign-offs on an existing branch:

```bash
git rebase --signoff origin/main
```

CI rejects pull requests containing commits without a sign-off. This applies to
all contributions, including `community-skills/`, docs, and AI-assisted
changes; the sign-off is always made by the human author who owns the diff.

## AI-Assisted Contributions

AI-assisted contributions are acceptable, but the author owns the diff:

- review generated code before asking for review
- verify that tests and docs match the actual behavior
- disclose meaningful AI assistance in the PR description
- never paste real secrets, tokens, or personal data into prompts

## A Few Easy Ways To Help

- improve setup docs where a new operator could get stuck
- add missing edge-case tests for bugs that were hard to reproduce
- tighten examples, diagnostics, or error messages
- improve release and maintainer workflow docs when you find ambiguity

## Community Standards

Participation in this repository is covered by [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
Use [SUPPORT.md](./SUPPORT.md) when you are not sure whether something belongs
in Issues, Discussions, Discord, or a private security channel.

## Deeper Reference Docs

- [Development Docs Index](./docs/content/README.md)
- [Getting Started Docs](./docs/content/getting-started/README.md)
- [Architecture](./docs/content/developer-guide/architecture.md)
- [Runtime Internals](./docs/content/developer-guide/runtime.md)
- [Reference Docs](./docs/content/reference/README.md)
- [Extensibility Docs](./docs/content/extensibility/README.md)
