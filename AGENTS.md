# AGENTS.md — civ-engine

## What this is

A general-purpose, headless, AI-native 2D grid-based game engine in TypeScript: strict ECS, deterministic ticks, session recording/replay, and autonomous playtest tooling. Zero runtime dependencies, plus an `mcp/` MCP-server subpackage. The engine ships reusable infrastructure that downstream game repos (e.g. `../aoe2`) consume — no game-specific logic, rendering, or UI code lives here.

<!-- FLEET-CANON:BEGIN sha=9aa6cadc4547 From ../fleet/FLEET.md. Do not edit. Local rules in docs/policies/local-rules.md -->
## Fleet constitution

Read `../fleet/docs/work-rules.md` first. Local rules may only tighten these. [R13]

- Main agent owns delivery. Use subagents for independent work to save main-thread tokens or improve speed or quality. Summarize results. Keep small or tightly coupled tasks local. [R2, R3]
- `main` in primary checkout only. No side branches or linked worktrees. Check status first. Commit only your paths. Never revert or overwrite others' work. [R7]
- Ask before force-pushing, history rewrites, deploying/publishing, major product/architecture/dependency changes, persistent format or security changes and external actions. Edit rules, skills, runbooks or memory only on request. [R8]
- Fast checks and small commits at each working step and stop. Pass full gates and inspect outgoing commits before pushing to `main`. Follow code CI. Docs alone need content and docs gates. [R14, R15]
- Batch reads. Script routine work. Back off empty polls. Serialize shared writes and heavy gates. Fix contention. Trim stale context at milestones. [R5, R6, R22]
- For substantial or high-risk changes, use independent review when available. Review the exact revision against the task's criteria; `../fleet/docs/skills/multi-cli-review.md` provides the review mechanics. [R10]
- Desktop by default. Verify headlessly at full resolution via real controls, fixed and random views. Rethink after 2 failures per cause, stop at 5. [R11, R16]
- Test invariants and owner defects. Log defects in `docs/learning/defect-register.md`. Gitignore raw output. No binaries >512 KiB, files >1 MiB or `docs/devlog/`. Plans/reviews in `docs/work/`. [R9, R17, R23, R24]
- Node 24 baseline; plain words, one line per paragraph. Reviewers never hardcode CLI versions or model IDs; use the latest flagship model at highest thinking effort with fallback per `../fleet/docs/skills/multi-cli-review.md`. [R25, R28, R29]
<!-- FLEET-CANON:END -->

## Gates

`npm run gates` on a tree that touches code before it is handed back or lands, and before every push — eleven steps, exactly what CI runs, in CI's order: both audits (`npm audit --audit-level=high`, full tree and `--omit=dev`), test, typecheck, lint, build, pack, the benchmark gate, then the `mcp/` subpackage, sequenced after the root build because its `file:..` dep resolves against `dist/`. It runs the whole list past the first failure, so one invocation surfaces every failure instead of one per remote round trip.

While iterating, the four fast gates are enough — `npm test` · `npm run typecheck` · `npm run lint` · `npm run build`, with only affected tests until confident. They are not enough to push on. The audit gate is time-dependent, not diff-dependent: a newly published advisory against an unchanged dependency turns a green tree red with no commit at all, so there is no diff to key a conditional on. That is how `main` went red for 47 days and 27 pushes behind four green local gates — [docs/learning/defect-register.md](docs/learning/defect-register.md).

Node 24 is the baseline, pinned in `.nvmrc`; `engines.node` still promises `>=20`, so CI's matrix runs 20, 22, and 24 and every one of them is a real promise. A failure on one major only is a version mismatch, not a code failure — read it that way before debugging the diff.

## Session start

Read `docs/architecture/ARCHITECTURE.md`'s section map before starting work, then only the sections the work needs. Use `git log --first-parent -10` for recent history.

## Invariants & boundaries

- Downstreams consume the prebuilt engine tarball, not a local build: on every push to `main`, CI's `publish-dist` job packs the built engine and refreshes the rolling `engine-dist` release that downstream CI (e.g. aoe2) fetches. Keep `main` green and pushed — a red or unpushed engine blocks downstream builds. The consumer-side upgrade and breaking-change contract lives in the downstream repos' AGENTS.md files; this repo's obligation is truthful semver plus a migration-focused changelog.
- Version `a.b.c` under semver, post-1.0 rules (since 2026-06-12): `a` (major) = breaking changes ONLY, and only when the user says so — removals go through the deprecation policy (deprecate in a minor, remove in the next major; `docs/guides/public-api-and-invariants.md`). `b` (minor) = additive surface (new exports, methods, options), with the surface-pin fixture diff (`tests/public-surface.test.ts`) as the review artifact. `c` (patch) = fixes, docs, internal changes — no surface additions. Pre-1.0 changelog entries used `b` as the breaking axis. One bump per coherent shipped change — independent features land as separate commits with separate bumps, while a feature's follow-up fix commits stay on the original version.
- Recursive-loop ownership: the engine owns the loop's validators and machine contracts — the `ImprovementFinding` contract, marker bridge, and run-manifest lifecycle (shipped v1.6.0; honesty invariants on by default since 2.0.0). Gates, browser/provider adapters, and auto-fix policy remain game-repo-owned. See `../fleet/docs/work-rules.md#standing-loops-and-unattended-runs` for running a standing loop.
- TDD for behavior changes: tests first, testing the contract (app experience and mechanisms), not the code.
- Respect the boundaries documented in `docs/architecture/ARCHITECTURE.md`; if a boundary seems wrong, flag it instead of silently violating it.
- File size: keep every file under 500 LOC (hard ceiling 1000) — split god-objects by lifecycle/role; prefer composition over inheritance.

## Conventions

- Changelog `docs/changelog.md`: one entry per version — external audience, migration focus, validation and behavior callouts. Each version bump updates `package.json` and the README version badge.
- API surface changes (new, removed, or renamed exports/methods/types): update `docs/api-reference.md` (every public type, method, and standalone utility gets its own section; removed APIs get removed, not struck through; no stale signatures), the README Feature Overview / Public Surface bullets when user-visible, and the `docs/README.md` index when a guide is added.
- Structural changes: update `docs/architecture/ARCHITECTURE.md` (component-map row, boundaries paragraph, tick-lifecycle ASCII). Non-structural fixes, refactors, UI tweaks, and test-only work touch none of these.
- Guide routing — update every `docs/guides/<topic>.md` whose subject overlaps the change: resource APIs → `resources.md`; system features → `systems-and-simulation.md`; spatial primitives → `spatial-grid.md` / `rts-primitives.md`; AI-facing surfaces → `ai-integration.md`; field-data utilities → `map-generation.md`; tutorial-grade features → `building-a-game.md` and `getting-started.md`; `concepts.md`'s standalone-utilities list and tick-lifecycle ASCII track new utilities and lifecycle changes. Guides demonstrate the current API — replace deprecated demos rather than adding "new way" sidebars. A feature too small for a guide update still gets a sentence in the relevant existing guide; silence is not a valid signal.
- Doc-accuracy sweep before declaring a change done: grep removed/renamed API names across `docs/` and `README.md` (or invoke the doc-review skill). Stale references are intentional only in historical changelog entries; every other surface reflects current reality.
- Cross-work roadmaps and historical design notes live in `docs/design/`.
- Lessons: `docs/learning/lessons.md` per the fleet evidence-anchor rule; code lessons need a real test node id (`n/a` reserved for genuinely process-level lessons), and engine/sim lessons include the affected bundle ID / replay seed / behavioral metric in the behavior delta.
