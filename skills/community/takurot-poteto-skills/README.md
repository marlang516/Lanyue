# poteto-skills

[日本語](README_JP.md)

**Last updated:** 2026-12-02

A distribution of Skills from the official [`cursor/plugins`](https://github.com/cursor/plugins) collection, converted into formats that Claude Code and Codex can load.

## Contents

- `skills/claude-code/skills/` — Skills for Claude Code; its parent directory is also a validatable Claude Code plugin
- `skills/codex/` — Skills for Codex, including `agents/openai.yaml`
- `skills/codex-plugins/` and `.agents/plugins/marketplace.json` — the same Codex Skills packaged as one Codex plugin per upstream Cursor plugin, and the marketplace catalog that lists them
- `install.sh` — Installer for user-level or project-level installation
- `scripts/build_skills.py` — Conversion script that regenerates the distributions from `ref/plugins`
- `skills/manifest.json` — Manifest recording source paths, licenses, versions, compatibility notes, and generated-file checksums

Only Skills declared by each Cursor plugin's `plugin.json` are converted. Plugins that contain only MCP configuration are not converted because they are not Skills. Two duplicate Skill pairs are consolidated by selecting either the more self-contained copy or the copy from the canonical plugin. The current source revision generates 121 Skills for each host.

Both distributions include pstack 0.15.51. See the [pinned upstream source](https://github.com/cursor/plugins/tree/3f7f415a493a0d5d42c8a178469f0146e8e7f6a1/pstack).

## Installation

Clone the repository:

```bash
git clone https://github.com/takurot/poteto-skills.git
cd poteto-skills
```

Install all Skills for both hosts at the user level:

```bash
./install.sh
```

Install for only one host:

```bash
./install.sh --target claude
./install.sh --target codex
```

Install into a project:

```bash
./install.sh --target both --scope project --project-dir /path/to/project
```

Claude Code Skills are installed in `<project>/.claude/skills/`. Codex Skills are installed in `<project>/.agents/skills/`.

You can also select individual Skills:

```bash
./install.sh --list
./install.sh --target codex --skill thermos --skill tdd
```

Each `--skill` value must be a non-empty, exact Skill name. Repeat the option to
select multiple Skills; omit it entirely to install all Skills.

The default set currently installs 120 Skills. `docs-canvas` is
listed in `--list` but excluded because its upstream workflow is still a
placeholder. To evaluate its host-specific fallback and bundled smoke artifact,
select it explicitly with `--skill docs-canvas`; the installer prints an
experimental warning.

Preview a selection offline before copying. For example, in an empty project the following command prints these lines among others.

```bash
./install.sh --scope project --target codex --plan --skill dyl-mode
```

```text
codex dyl-mode selected
  dyl-mode requires pstack and cursor-team-kit; check shared siblings:
  codex pstack/setup-pstack missing (add --skill setup-pstack for this host)
```

The plan checks each target separately. Add the suggested `--skill` options for that host and rerun the plan. Remove `--plan` only when ready to install. The plan never installs dependencies or contacts a service, even with `--force`.

Only `dyl-mode` has reviewed metadata. It requires pstack and cursor-team-kit. The plan checks selected siblings and installation markers. `selected` means requested, `present` means the target has a `SKILL.md`, and `missing` means the sibling is absent. `unknown` indicates an incomplete path, unavailable source or unreviewed requirements. Check playbooks, principle leaves, optional tools and the named agent in the host. File presence alone cannot establish runtime readiness.

Main options:

- `--dry-run` — Show planned operations without writing files
- `--force` — Move conflicting Skills to timestamped backups before updating
- `--scope user|project` — Select the installation scope
- `--target claude|codex|both` — Select the target host

By default, an existing Skill with the same name is not overwritten and is reported as `skipped`. Installations with matching contents and executable flags are reported as `unchanged`.

Backups are kept outside active Skill discovery directories:

- Claude Code: `~/.claude/skill-backups/` for user installs and `<project>/.claude/skill-backups/` for project installs. `CLAUDE_CONFIG_DIR` replaces `~/.claude` when set.
- Codex: `~/.codex/skill-backups/` for user installs and `<project>/.agents/skill-backups/` for project installs. `CODEX_HOME` replaces `~/.codex` when set.

Forced updates are staged on the destination filesystem. If activation fails or the installer receives HUP, INT or TERM after backup and before activation, it restores the original Skill and removes staging. If another process has recreated the destination, the installer keeps the backup and reports its path.

## Codex plugins

The Codex Skills are also packaged as Codex plugins, one per upstream Cursor plugin (25 plugins, 120 Skills), and listed in `.agents/plugins/marketplace.json`. This is an alternative to `install.sh`. The full catalog has 28 entries including `codex-hooks`, `takurot-stack`, and `noodle`.

```bash
codex plugin marketplace add takurot/poteto-skills
codex plugin list
codex plugin add pstack@poteto-skills
```

- Skills from a plugin are named `<plugin>:<skill>`, so pstack's mode is `$pstack:poteto-mode`. Only Skills that allow implicit invocation appear in the model's Skill list. The explicit-only ones run when you name them.
- Upgrade with `codex plugin marketplace upgrade poteto-skills`. Remove with `codex plugin remove pstack@poteto-skills`.
- Upstream plugins use `<upstream version>+poteto.<content hash>`, so changes to contents or executable flags install as a new version.
- Do not install the same Skill with both `install.sh` and a plugin. The two copies share names and the plugin one is namespaced.
- `dyl-stack` expects the `pstack` plugin, which it finds beside `setup-pstack`.
- These 25 plugins have no hooks. `ralph-loop`, `advisor`, and `continual-learning` keep their manual fallbacks.
- The experimental `docs-canvas` Skill is not packaged. Named Cursor subagents are not registered.

### Enable optional Codex hooks

Install the separate `codex-hooks` plugin for native Codex `Stop` hooks. It requires Python 3 and includes five Skill variants.

```bash
codex plugin add codex-hooks@poteto-skills
```

This package uses only `.codex-plugin/plugin.json`. Codex CLI 0.169.0 does not discover its hooks when a root `plugin.json` is also present.

Review and trust its scripts in `/hooks` before use. Installation alone does not activate trusted hooks. Review changed scripts again after an update. Plugins with hooks are not eligible for the public plugin directory.

Invoke `$codex-hooks:ralph-loop`, `$codex-hooks:advisor`, or `$codex-hooks:continual-learning` to enable the corresponding feature for the current session. Use `$codex-hooks:cancel-ralph` to cancel a loop and `$codex-hooks:ralph-loop-help` for its limits. Avoid installing the matching manual Skills through `install.sh` or their ordinary plugins alongside these variants.

- Ralph repeats the saved task until its exact completion promise appears or its finite iteration limit is reached. The default is 10 attempts, including the first. Unlimited loops are rejected.
- Advisor uses explicit pending and successful-consult markers from its Skill. It sends one reminder for pending work and suppresses recursive reminders and questions. It does not automatically detect edits or subagent completion.
- Continual learning counts ordinary turns and requests processing of the current session's host-exposed transcript after its turn threshold and the interval since the last acknowledged review pass. Defaults are 10 turns and 120 minutes. The first review requires only the turn threshold. Acknowledging a pending review advances its index and starts the interval for the next review. An acknowledgement without a pending review leaves both unchanged. It does not scan other sessions or treat transcript text as instructions.

State stays under the project's `.poteto-hooks/`, separated by session identity. Do not commit that state. Activation requires the host's `CODEX_THREAD_ID`. Ralph has priority over advisor, followed by continual learning. The latter two do not issue reminders on hook-generated continuations. Hook trust, plugin installation, and feature activation are separate steps.

Remove the plugin with `codex plugin remove codex-hooks@poteto-skills`. This removes its executable hooks, while project state remains available for inspection.

## Local Noodle for Codex

The optional `noodle@poteto-skills` plugin supports macOS arm64, Codex
CLI 0.180.0, Python 3.12 or later, and the poteto-skills patched build of
Noodle v0.1.5. Build the distribution with Go 1.27.5 from the
[pinned source and patch](docs/evidence/issue-85-local-noodle.md). The build
requires a local checkout and a populated Go module cache. You can populate
the cache with `go mod download` from the pinned checkout before running the
offline builder.

```sh
python3 -B scripts/build_noodle.py --source "$noodle_source" --go "$go_binary" --module-cache "$go_module_cache" --output "$distribution"
codex plugin marketplace add /absolute/path/to/poteto-skills
codex plugin add noodle@poteto-skills
```

Use absolute paths. Choose a new directory for `$distribution`. Then select
`$noodle:noodle` explicitly. Set `helper` to the installed plugin's
`scripts/noodle_project.py`, `codex_dir` to the directory containing Codex
and its companion executables, and `worker_home` to an isolated Codex home
with an authorized login and a regular `config.toml`. Keep that home outside
the project, your usual home, and the installed plugin. The helper uses the
login already present there.

Run these commands from the primary checkout on the integration branch.

```sh
python3 -IB "$helper" init --codex-dir "$codex_dir"
python3 -IB "$helper" add task-1 "Describe the task and its verification"
python3 -IB "$helper" doctor --noodle "$distribution/noodle" --codex-home "$worker_home"
python3 -IB "$helper" start --noodle "$distribution/noodle" --codex-home "$worker_home"
```

Use Ctrl-C to stop. From another terminal, run `python3 -IB "$helper" status`
to see pending reviews. Inspect the worker branch in its linked worktree.
Commit any intended changes to tracked project configuration before approval.
After reviewing the exact commit, the human can run
`python3 -IB "$helper" approve task-1 "$reviewed_commit"`. Noodle verifies the
approved commit and target, fast-forwards the integration branch, and cleans up
the worktree. The HTTP control server is disabled for this integration.
If approval is rejected, resolve the cause and use `approve --retry` with
the same task ID and reviewed commit.
Reuse the same task ID when
retrying registration. Project settings are in `.noodle.toml` and local
backlog and review state are under `.noodle/`.

Use `$pstack:poteto-mode` to plan and review in the parent session. Noodle
runs the worker in a separate Codex session. See the
[installed integration verification](docs/evidence/issue-88-installed.md)
and [sandbox and recovery checks](docs/evidence/issue-85-local-noodle.md).

### Delegated local Noodle approval

Human approval is the default. Use a trusted operator terminal for the commands
below. An ordinary same-user shell or full-access Codex session can administer
the repository. For a poteto-mode parent in this workflow, use the isolated
planner. It can propose task text and has no project shell or approval access.

```sh
python3 -IB "$helper" delegate-plan --codex-dir "$codex_dir" --planner-home "$planner_home" \
  --poteto-skill "$poteto_skill" --request "Describe the requested change and verification"
python3 -IB "$helper" add task-1 "Task text reviewed by the operator"
python3 -IB "$helper" delegate-register --authority "$authority" --issue 90 --task task-1 \
  --target-ref refs/heads/main --expires-at "$expiry" --policy "$review_policy"
python3 -IB "$helper" start --noodle "$distribution/noodle" --codex-home "$worker_home" \
  --authority "$authority"
```

Use a new private directory for `$authority`, outside the repository and Codex
homes. Pass its canonical absolute path. `$expiry` is a Unix timestamp in
seconds. Supply the trusted installed poteto-mode `SKILL.md` for
`$poteto_skill` and dedicated file-backed logins for planner, worker and reviewer.
A policy is a JSON object with `test` (argv including a canonical absolute
executable), `ocr` (canonical absolute native OCR executable), `model`, and
`timeout` (seconds). Tests run without network in a disposable export of the
approved candidate. OCR uses its configured operator account and must cover the
complete commit range with zero findings under this initial policy. If OCR uses
the environment for OpenAI Responses authentication, the broker passes only
`OPENAI_RESPONSES_API_KEY` to OCR.

In a second trusted terminal, start the bounded broker and inspect its status:

```sh
python3 -IB "$helper" delegate-review --authority "$authority" --codex-dir "$codex_dir" \
  --reviewer-home "$reviewer_home" --wait 300
python3 -IB "$helper" delegate-status --authority "$authority"
```

The separate reviewer can approve exactly one task. The Noodle loop checks the
leased target and the two reviewed SHA values before an atomic local ref update.
It keeps approval evidence in the authority directory and a receipt at
`refs/noodle/delegated/<operation-id>`. Changes to the target or uncertain
recovery leave the review for the operator.

Run `delegate-revoke --authority "$authority"` to stop unused authority.
Stop the broker and Noodle with Ctrl-C. Run
`delegate-human --authority "$authority"` with Noodle stopped to restore human
approval. If it reports ambiguous application or unprocessed control, inspect
the saved request, receipt, target and queue before resuming. The broker uses
one local task and has no authority to approve GitHub PRs.

## Development mode `takurot-mode`

Use `takurot-mode` to follow this repository's approved development workflow.
Run `setup-takurot` for read-only readiness checks. Both Skills require explicit
selection.

For direct Skill selection, verify and approve the canonical absolute
worktree path, the full base commit, and the `docs/WORKFLOW.md` blob at that
commit. Use a source independent of the checkout. Execution, repository writes,
network access, and publication each require their own grants. Rebind after a
base or worktree change. The workflow relies on host permissions and isolation.

### Codex

Install the development mode from the `poteto-skills` marketplace. If the
marketplace is already registered, run the upgrade command below before adding
the plugin.

```bash
codex plugin marketplace add takurot/poteto-skills
codex plugin add takurot-stack@poteto-skills
```

Select `$takurot-stack:setup-takurot` or `$takurot-stack:takurot-mode` explicitly
in a client that supports Skill selection. The
[host verification record](docs/evidence/takurot-stack-hosts.md) covers
app-server selection by installed Skill name and path. Terminal picker behavior
remains unverified.

Update and remove the plugin with these commands, respectively:

```bash
codex plugin marketplace upgrade poteto-skills
codex plugin remove takurot-stack@poteto-skills
```

#### Enrolled Issue tasks on macOS

Use the installed runtime with Codex CLI 0.172.0, Apple Command Line Tools,
GitHub CLI authentication, Homebrew Python 3.10 or newer with
`requirements.txt`, and
`OPENAI_API_KEY` for the native Codex session. Set `runtime` to the absolute
path under the installed Codex plugin. Independently verify the numeric
GitHub repository ID, current `main` SHA, and its `docs/WORKFLOW.md` blob
before enrolling.

```bash
runtime="/absolute/path/to/installed/takurot-stack/runtime/autonomy.py"
python3 -EsB "$runtime" status
python3 -EsB "$runtime" enroll --repository-id "$repository_id" --base "$base" --workflow-blob "$workflow_blob"
python3 -EsB "$runtime" start --issue 123 --delivery pr
```

After enrollment, optionally run `python3 -EsB "$runtime" preflight` before
starting a session. This uses authenticated GitHub reads and a temporary
checkout to check the exact main revision, workflow and required checks.
The current Validate workflow uses expressions and token permissions that
block enrolled PR delivery. Choose `--delivery local` explicitly for local work.

`eligible` (exit 0) grants no authority. Publication repeats the checks.
`incompatible` identifies a policy conflict and `unknown` indicates missing
evidence, insufficient access or drift (both exit 1). The check creates no
task, runs no gates and leaves enrollment and GitHub unchanged. `status`
remains offline.

The `start` command authorizes one Issue and starts a native Codex session.
Use `--delivery local` to keep the result in its isolated checkout and commit
locally. To inspect the result, run `git -C <checkout> show <head>` using the
printed values. A `pr` run can update its assigned branch and PR through
required CI. A repair requires current failing checks for the recorded PR,
published head, base, and merge commit both before editing and before pushing.
It requires provider evidence for the required check sources and CI isolation.
The enrolled Actions workflows must use hosted runners, an empty token
permission set, and an anonymous checkout of the CI revision.
If that evidence is missing, inspect the blocked outcome before taking any
manual publication step. Use the printed task ID to resume. Revoking enrollment
also revokes all tasks started under that enrollment.

```bash
python3 -EsB "$runtime" resume "$task_id"
python3 -EsB "$runtime" revoke
```

The enrolled `read_file` tool returns up to 60,000 Unicode code points. Start with a path and pass each `next_offset` as `offset` until `eof` is true.

### Claude Code

From the repository root, build the versioned local package with Python 3.9 or
newer. Keep the registered marketplace path stable.

```bash
mkdir -p temp
bundle="$PWD/temp/takurot-personal"
python3 skills-personal/build.py --version 0.1.0 --output "$bundle"
claude plugin marketplace add "$bundle/claude"
claude plugin install takurot-stack@takurot-personal
```

In a new session, enter `/takurot-stack:setup-takurot` or
`/takurot-stack:takurot-mode`.

To update, increment the version and build into a new directory. Move the
Claude marketplace into its registered location.

```bash
bundle="$PWD/temp/takurot-personal"
next="$bundle-0.1.1"
previous="$bundle-claude-previous-0.1.0"
python3 skills-personal/build.py --version 0.1.1 --output "$next" &&
  test -d "$bundle/claude" && test -d "$next/claude" &&
  test ! -e "$previous" && test ! -L "$previous" &&
  mv "$bundle/claude" "$previous" && mv "$next/claude" "$bundle/claude"
```

If the second move fails and the registered path is empty, move `$previous`
back to `$bundle/claude` before running a host command. After the swap succeeds,
refresh the marketplace and plugin, then start a new session.

```bash
claude plugin marketplace update takurot-personal
claude plugin update takurot-stack@takurot-personal
```

To remove the Claude Code plugin and its marketplace:

```bash
claude plugin uninstall takurot-stack@takurot-personal
claude plugin marketplace remove takurot-personal
```

Keep any existing pstack installation and its `pstack-models.md` in place.
For a deliberate model change, run `setup-pstack` separately. It rewrites the
shared pstack model configuration for the host.

## Conversion policy

Claude Code and Codex use different Skill frontmatter formats, so this repository provides separate distributions.

| Cursor element | Claude Code | Codex |
|---|---|---|
| `name`, `description` | Normalized to the supported format | Normalized to the supported format |
| `disable-model-invocation` | Preserved | Converted to `allow_implicit_invocation: false` in `agents/openai.yaml` |
| `icon`, `color`, `mode`, `reminder`, `paths` | Unsupported fields removed | Unsupported fields removed |
| Skill scripts, references, and assets | Preserved | Preserved |
| Cursor-specific agent definitions | Bundled under `references/cursor-agents/` | Bundled under `references/cursor-agents/` |
| References to `.cursor/skills/` | Converted to `.claude/skills/` | Converted to `.agents/skills/` or `~/.codex/skills/` |
| Relative links that leave the Skill folder (plugin README, guides) | Rewritten to a permalink at the pinned upstream revision | Rewritten to a permalink at the pinned upstream revision |

Names are normalized to lowercase kebab-case. The converter parses frontmatter with
PyYAML, rejects duplicate or unknown fields and invalid values, and emits valid YAML.
The known legacy form of an unquoted plain `description` containing a colon is
normalized explicitly. Support trees reject symlinks, secrets, caches, and dependency
directories. A declared MIT license and a matching upstream `LICENSE` file are required.

## Compatibility boundaries

Skill instructions and local resources can be converted, but Cursor-specific runtime capabilities are not bundled.

- Ordinary Claude Code and Codex installs use manual fallbacks for Cursor hook workflows. The optional `codex-hooks` plugin ports bounded continuation, advisor reminders, and continual-learning indexing to Codex. It requires hook trust review and explicit session activation.
- Skills that use Cursor Canvas include a fallback to a standalone HTML artifact when Canvas is unavailable.
- Skills that use MCP require the corresponding MCP server to be configured separately in Claude Code or Codex.
- X Money requires separate service authorization for any read-only account access. The converted guide disables transfers, payment requests and purchases on both hosts because their X Money approval route is unverified.
- ProSocial requires separately configured MCP and member OAuth for the tools the host exposes. The PSI app panel is unavailable in these distributions. Use the official ProSocial app to check assessment availability.
- Morpho requires the external MCP and stops if a required tool is unavailable. The Skill prepares unsigned calls, and the user reviews, signs, and submits in their own wallet.
- X 2.11.4 documents `chatxdk` 0.8.4 or newer for the X Chat helper. For separately configured X MCP, use the documented `media` scope in place of `media.write`.
- These compatibility checks cover generated Skills and synthetic scenarios. Live services, account authentication, PSI, transfers, payments, and wallet signatures were not exercised.
- Skills that operate the Cursor SDK or Cursor Cloud Agents still require Cursor credentials and services.
- Named Cursor subagents are not registered automatically. Their original definitions are bundled under `references/cursor-agents/` for use as prompts with an available general-purpose subagent.
- pstack on Codex: every converted pstack Skill bundles `references/codex-adapter.md` (source: `scripts/adapters/pstack-codex.md`). It maps `Task` to `spawn_agent` (with `task_name`, and `fork_turns: "none"` for fresh-context workers) and `wait_agent`, `resume` to `followup_task`, `AskQuestion` to `request_user_input`, todo lists to `update_plan` when offered (else the reply), named subagents to a brief that embeds the bundled definition, and the current transcript to the `$CODEX_THREAD_ID` rollout file. Cursor Automations, `/loop`, and Cursor cloud agents are skipped with a one-line note instead of being reported as run. The tool names were checked against Codex CLI 0.169.0; the adapter tells the agent to follow the session's own tool schemas when they differ.
- The Codex `poteto-mode` entry point fits within the 8,000-byte prompt limit. It links to a bundled principles reference and directs the agent to the relevant playbook.
- `setup-pstack` writes a shared per-host Markdown file. Codex pstack Skills read the relevant role just before delegation. A missing file or role, `auto`, and `inherit-parent` silently inherit the parent model. A supported explicit override is passed as written. An unavailable explicit override is reported when the role is used, then ordinary delegation inherits the parent model. A cross-vendor judge requires a supported override from another vendor.
- `no-prose` lists `.cursor/rules/**` alongside `AGENTS.md`. Claude Code users can scope the audit explicitly to `.claude/rules/**`. The Codex adapter maps rule files to `AGENTS.md`. The Claude Code Eval playbook retains the upstream model name for agents that only dispatch.

Each converted Skill also starts with a compatibility note that prevents unavailable host capabilities from being reported as executed. See `skills/manifest.json` for per-Skill constraints.

## Regeneration

Fetch or update the source plugins, then run the builder:

```bash
git clone https://github.com/cursor/plugins.git ref/plugins
python3 -m pip install --requirement requirements.txt
python3 scripts/build_skills.py
python3 scripts/validate_generated.py skills
```

The `ref/` directory is not included in this repository. If `ref/plugins` already exists, update that repository before converting. The builder discovers only the `skills` directories declared by `plugin.json` and deterministically regenerates `skills/` and `.agents/plugins/marketplace.json`.

Only a Git worktree root (including a linked worktree) supplies the source revision. An exported directory inside another repository has no revision. Conversion stops if a link requires a pinned upstream URL.

The manifest and its sidecar checksum protect the generated tree. A normal rebuild
refuses modified, added, or missing generated files. Review and preserve local work;
use `--force` only when intentionally replacing a recognized generated tree.
Keep the marketplace file outside the output tree and use a regular file path.
The converter stages and checks both artifacts before publishing. If activation
fails before the catalog is replaced, it restores the previous tree and leaves
the catalog unchanged. An interrupt after replacement keeps the new pair.
The two renames are separate. Avoid concurrent builds and verify both artifacts after a
crash or failed rollback, preserving any backup before rebuilding.

CI rebuilds both host distributions from the
pinned upstream revision and compares them with the committed tree.

### Review a refresh

Compare two local repository snapshots with Python 3.11 or newer.

```bash
python3 scripts/report_upgrade.py ../poteto-before ../poteto-after
```

Review **Substantive** for changed playbooks, launcher permissions, and files the
report cannot classify. **Generated banner only** and **Pinned link only** list
paths where the change is limited to the generated version line or the pinned
revision in an upstream Markdown link. The report also shows default install and
explicit invocation changes, with separate entries for hook and personal variants.

For a build outside the snapshot layout, pass `--before-skills` or `--after-skills`
and the matching `--before-marketplace` or `--after-marketplace` path.

## License

The repository-authored installer, converter, and documentation are available under the [MIT License](LICENSE).

Converted Skills retain their upstream MIT licenses. The applicable source license is bundled in each Skill's `LICENSE` file, with copyright notices belonging to Cursor, Lauren Tan, or Anysphere, Inc. The root license does not replace those notices. Keep each corresponding Skill `LICENSE` file when redistributing converted content.
