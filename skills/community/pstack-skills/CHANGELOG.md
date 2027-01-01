# Changelog

All notable changes to the **pstack-skills** pack.

Versioning: patch bumps `0.0.1` → `0.0.99`, then `0.1.0`.

## [Unreleased]

## [0.0.6] — 2026-12-19

Sync with the official Cursor pstack plugin **0.15.51** (`cursor/plugins`, folder `pstack/`, commit `aa9d1df`, 2026-12-03 20:00 UTC-6, PR cursor/plugins#1422). Upstream author: Lauren Tan (poteto), MIT; see `LICENSE-UPSTREAM`. Regenerated with `scripts/port-upstream.py` (no script changes needed). Pack is now router + 60 leaves.

### Added

- `ps-no-prose` (upstream `no-prose`, `disable-model-invocation: true`): audit agent-facing prose, encode enforceable rules in code/types/lints/tests, prune survivors by blinded ablation.
- `ps-reframe` (upstream `reframe`, `disable-model-invocation: true`): teach expert vocabulary for what the operator is building, borrow neighboring-field terms, rewrite their description.
- `ps-statechart`: Lean 4 proof compilation path (`scripts/lean/`), plus Windows/TLC line-end and process helpers (`janitor.ts`, `kill.ts`). Lean corpus and tests land under `tests/upstream-ps-statechart/` (not installed).

### Changed

- `ps-setup-pstack` / panel defaults: Gemini seat is `gemini-4-neon-xhigh` (migrates older `gemini-4-carbon-*` / `gemini-4-neon-high` panel entries).
- `ps-poteto-mode` Eval playbook: change-scaled eval sizing, preregistration, paired control and negative-control tasks, ablation, deterministic checks before cross-vendor judging, swapped-order pairwise judging, baseline piloting, repeat trials, transcript adherence and contamination audits, blinded pairs for human-read outputs.
- `ps-poteto-help` (+ recipes): catalogs `/ps-no-prose` and `/ps-reframe`.
- `ps-arena`, `ps-statechart` (+ `references/render.md`), and related statechart scripts: upstream text and Lean/Windows fixes.
- All leaves re-stamped `v0.0.6` / `metadata.version: "0.0.6"`. Router and install proof count: 61 skills.

### Removed (upstream)

- No skills removed.

## [0.0.5] — 2026-11-18

Sync with the official Cursor pstack plugin **0.15.43** (`cursor/plugins`, folder `pstack/`, commit `2f87c85`, 2026-11-16 18:47 UTC-3, PR cursor/plugins#1249). Upstream author: Lauren Tan (poteto), MIT; see `LICENSE-UPSTREAM`. Regenerated with `scripts/port-upstream.py` (no script changes needed; `worker.md` lives inside the skill folder, so it is copied and installed with `ps-poteto-mode`).

### Added

- `ps-poteto-mode/worker.md`: standing rules for every agent a run spawns (operator bar, no extra gates, no question tools, PRs opened ready, PR title/body shape). Kickoffs start with `Read <path>/worker.md before anything else.`

### Changed

- Routing: Opus-first defaults (`claude-opus-5-5-xhigh-fast` for code, prose and judgment), nothing above `xhigh`. `ps-setup-pstack` writes `# defaults: 3`, drops the `unlimited` budget, retires the `hardest tasks`, `architect runners`, and `reflect …` roles, and migrates older rules.
- `ps-poteto-mode`: shorter SKILL and playbooks; Orchestrate playbook removed; `multi-phase-plan` cut to five steps (no `check-plan.mjs`); `opening-a-pr` cut to three paragraphs; `babysit` cut to six rules.
- `ps-architect`: one file; sketch two shapes yourself, use `ps-arena` for large or contested designs.
- `ps-reflect`: one short file, no subagents; new description.
- `ps-unslop` and `ps-technical-writing`: shorter bodies (unslop keeps its rule numbers).
- 14 principle leaves cut to shorter bodies, frontmatter unchanged.
- Smaller edits across other leaves. All leaves re-stamped `v0.0.5` / `metadata.version: "0.0.5"`.

### Removed (upstream)

- No skills removed. Files removed inside leaves: `ps-architect/references/{design-red-flags,rationale-template,runner-prompt}.md`, `ps-poteto-mode/playbooks/orchestrate.md`, `ps-poteto-mode/scripts/check-plan.{mjs,test.ts}`, `ps-reflect/references/{divergent-reviewer,judgment-reviewer,synthesizer,tooling-reviewer}.md`.

## [0.0.4] — 2026-11-15

Sync with the official Cursor pstack plugin **0.15.42** (`cursor/plugins`, folder `pstack/`, commit `bf0c7cd`, 2026-11-15 00:36 UTC-3, PR cursor/plugins#1236). Upstream author: Lauren Tan (poteto), MIT; see `LICENSE-UPSTREAM`. Regenerated with `scripts/port-upstream.py` (no script changes needed).

### Changed

- `ps-how`: one-file skill. One read-only subagent explores and explains in a single pass; upstream deleted `references/explainer-prompt.md` and `references/explorer-prompt.md` and the `how explorer` / `how explainer` model roles.
- `ps-why`: one-file skill; description shortened. Upstream deleted `references/` (epistemics, investigator and synthesizer prompts, source playbook, and the per-source guides for code archaeology, Databricks, Datadog, incident postmortems, Linear, Notion, Sentry, Slack) and the `why investigators` / `why synthesizer` roles.
- `ps-setup-pstack`: new default models (`claude-opus-5-5-xhigh` for code/prose/judgment, `claude-fable-5-2-max` for hardest tasks, `claude-opus-5-5-high-fast` for swarm workers/reflect tooling, three-model panels incl. `gemini-4-carbon-high`), a `# defaults: 2` marker, migration of old `grok-*` defaults, and per-role budget effort targets.
- `ps-poteto-mode` (+ playbooks): new default models; tells the user to rerun `/ps-setup-pstack` when the rule lacks `# defaults: 2`; drops the `how` trigger.
- `ps-sharpen`: rewritten prompt asks the agent to prototype choices an experiment can settle. `ps-reflect`: synthesizer example swapped.
- `ps-statechart`: SANY parse errors report line/column; Mermaid arrows enter a parent state through its border. New upstream test helper `drawn.ts` lands in `tests/upstream-ps-statechart/` (not installed).
- New default model names and fewer hand-offs to `ps-how` / `ps-why` in `ps-architect`, `ps-arena`, `ps-blast-radius`, `ps-no-comments`, `ps-poteto-help`, `ps-recall`, `ps-swarm`, `ps-teach`.
- All leaves re-stamped `v0.0.4` / `metadata.version: "0.0.4"`.

### Removed (upstream)

- No skills removed. Files removed only inside `ps-how` and `ps-why`, as listed above.

## [0.0.3] — 2026-10-30

Sync with the official Cursor pstack plugin **0.15.36** (`cursor/plugins`, folder `pstack/`, commit `c742dd6`, 2026-10-27). Upstream author: Lauren Tan (poteto), MIT; see `LICENSE-UPSTREAM`. Port is regenerated by `scripts/port-upstream.py` (reproduces 0.0.2 byte-for-byte from `4ec7ffa`).

### Added

- `ps-ketchup-video` (upstream `ketchup-video`, `disable-model-invocation: true`). Pack is now router + 58 leaves.
- `scripts/port-upstream.py`: deterministic upstream → `ps-*` port.

### Changed

- `ps-statechart`: test suite + TLC corpus moved to `tests/upstream-ps-statechart/` (not installed). Upstream rewrote the compiler in TypeScript (`scripts/*.ts`, `backends/`, `frontends/`, `passes/`, test corpus); old `.mjs` scripts removed upstream.
- `ps-poteto-mode`: Orchestrate playbook is now agentic; upstream deleted `scripts/orch/` (`orch.ts`, `store.ts`, test).
- `ps-interrogate`: upstream folded `references/*.md` into `SKILL.md`.
- Upstream edits in `ps-arena`, `ps-create-formal-verification-skill`, `ps-poteto-help`, `ps-principle-explain-the-number`, `ps-reflect`, `ps-setup-pstack`, `ps-swarm`.
- All leaves re-stamped `v0.0.3` / `metadata.version: "0.0.3"`.

### Removed (upstream)

- No skills removed. Files removed only inside leaves, as listed above.

## [0.0.2] — 2026-10-22

Sync with the official Cursor pstack plugin **0.15.30** (`cursor/plugins`, folder `pstack/`, commit `4ec7ffa`, 2026-10-22). Upstream author: Lauren Tan (poteto), MIT; see `LICENSE-UPSTREAM`.

### Added

- 10 new leaves from upstream: `ps-benchmark-checklist`, `ps-correct`, `ps-create-formal-verification-skill`, `ps-in-your-own-words`, `ps-ketchup`, `ps-maintain-formal-verification-skill`, `ps-poteto-help`, `ps-principle-explain-the-number`, `ps-sharpen`, `ps-statechart`. Pack is now router + 57 leaves.
- `LICENSE-UPSTREAM` with the upstream MIT notice.

### Changed

- All 47 existing leaves re-ported from upstream 0.15.30 (bodies and `references/`), keeping pack conventions: `ps-` folder/name, `v0.0.2` description prefix, `metadata.version`, `ps-*` cross-refs.
- Router catalog, README skill table, AGENTS.md and tests updated for 0.0.2.

## [0.0.1] — 2026-09-17

First public port of the Cursor pstack plugin skills as an installable Agent Skills pack.

This GitHub repo is **Pedro Knigge's public port**. It is **not** published by poteto or Cursor. Skill bodies keep poteto/pstack meaning; this cut does not invent new skill verbs.

### Added

- Parent router `skills/pstack` (`name: pstack`, aliases `/pstack` `/ps`) listing every leaf and when to use it
- All 47 Desktop leaves under `skills/ps-<original-slug>/` with frontmatter `name:` matching the folder
- Internal skill invokes and sibling links rewritten to `ps-*` (e.g. `/how` → `/ps-how`, `the how skill` → `the ps-how skill`)
- Pack files: `README.md`, `LICENSE` (MIT, Copyright (c) 2026 Pedro Knigge), `VERSION`, `CHANGELOG.md`, `install.sh`, `AGENTS.md`
- Glance version on **every** `SKILL.md` (parent + 47 leaves): `description` starts with `v0.0.1`; `license: MIT`; `metadata.version: "0.0.1"`; `metadata.author: pedroknigge`. Stale-install sentence matches vibe-proof-auditor.
- HITL issue module: `scripts/ps-issue.sh` always targets `pedroknigge/pstack-skills` (never consumer origin). Documented in parent `SKILL.md` and `skills/pstack/references/issue.md`. Children draft only; leader confirms in the same turn.
- Sibling bridges (sensor, not fusion) under `skills/pstack/references/`: ArkGate, Orderfield, documentation-manager (reciprocal; live names `ps-architect` / `ps-figure-it-out` / parent `pstack`), vibe-proof-auditor. Parent announces `ArkGate|Orderfield|Docs|Vibe-proof: none|detected`. Optional `scripts/ps-detect-siblings.sh`.
- Stdlib HTML renderer `scripts/render-report.py` (also `skills/pstack/scripts/`). Parent and `ps-show-me-your-work` emit an `.html` twin when the user asks for a report / HTML / dashboard. No invented scores.
- Dogfood → backlog → release cycle: `docs/dogfood-cycle.md`, parent triggers (`dogfood` / `blindtest` / `probar pstack en un repo random`), `evals/` planted-vs-live stub. Issue labels: `dogfood`, `blindtest`, `bug`, `enhancement` (repeatable `--label`).
- Per-release global install checklist: `docs/release-checklist.md` — after tag/merge, `npx skills add pedroknigge/pstack-skills -g -y` on whichever of Pedro's Macs are on (M5 and/or M1). Confirm `description` prefix matches `VERSION`. No cloud-agent SSH.

### Notes

- Primary install path: `npx skills add pedroknigge/pstack-skills -g -y`
- `./install.sh` copies every `skills/*` folder into detected agent skill dirs (Claude, Grok, Cursor / `~/.agents/skills`, Gemini/AGY when present)
- Registry publish is not part of this cut
