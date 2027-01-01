#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
TARGET="both"
SCOPE="user"
PROJECT_DIR="$PWD"
SELECTED=()
SELECTOR_PROVIDED=0
FORCE=0
DRY_RUN=0
LIST_ONLY=0
PLAN=0
TEMP_ROOT=""
ROLLBACK_DESTINATION=""
ROLLBACK_BACKUP=""

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Install converted Cursor skills for Claude Code and/or Codex.

Options:
  --target claude|codex|both   Installation target (default: both)
  --scope user|project        User or project installation (default: user)
  --project-dir PATH          Project root for --scope project (default: cwd)
  --skill NAME                Install one skill; repeat to select more
  --force                     Replace conflicts after creating timestamped backups
  --dry-run                   Print operations without changing files
  --plan                      Explain selected Skill requirements offline without writes
  --list                      List available skill names and exit
  -h, --help                  Show this help
EOF
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

path_exists() {
  [ -e "$1" ] || [ -L "$1" ]
}

cleanup_on_exit() {
  status=$?
  trap - EXIT

  if [ -n "$ROLLBACK_BACKUP" ] && path_exists "$ROLLBACK_BACKUP"; then
    if ! path_exists "$ROLLBACK_DESTINATION"; then
      if mv "$ROLLBACK_BACKUP" "$ROLLBACK_DESTINATION"; then
        printf 'restored %s after failed update\n' "$ROLLBACK_DESTINATION" >&2
      else
        printf 'error: failed to restore %s from %s\n' \
          "$ROLLBACK_DESTINATION" "$ROLLBACK_BACKUP" >&2
      fi
    else
      printf 'error: preserved backup at %s; destination also exists\n' \
        "$ROLLBACK_BACKUP" >&2
    fi
  fi

  if [ -n "$TEMP_ROOT" ] && [ -d "$TEMP_ROOT" ]; then
    rm -rf -- "$TEMP_ROOT"
  fi
  exit "$status"
}

trap cleanup_on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

while [ "$#" -gt 0 ]; do
  case "$1" in
    --target)
      [ "$#" -ge 2 ] || die "--target requires a value"
      TARGET=$2
      shift 2
      ;;
    --scope)
      [ "$#" -ge 2 ] || die "--scope requires a value"
      SCOPE=$2
      shift 2
      ;;
    --project-dir)
      [ "$#" -ge 2 ] || die "--project-dir requires a value"
      PROJECT_DIR=$2
      shift 2
      ;;
    --skill)
      [ "$#" -ge 2 ] || die "--skill requires a value"
      [ -n "$2" ] || die "--skill requires a non-empty value"
      SELECTOR_PROVIDED=1
      SELECTED+=("$2")
      shift 2
      ;;
    --force)
      FORCE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --plan)
      PLAN=1
      shift
      ;;
    --list)
      LIST_ONLY=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1"
      ;;
  esac
done

case "$TARGET" in claude|codex|both) ;; *) die "invalid target: $TARGET" ;; esac
case "$SCOPE" in user|project) ;; *) die "invalid scope: $SCOPE" ;; esac
[ -d "$SCRIPT_DIR/skills/claude-code/skills" ] || die "missing generated skills; run scripts/build_skills.py"
[ -d "$SCRIPT_DIR/skills/codex" ] || die "missing generated skills; run scripts/build_skills.py"

if [ "$PLAN" -eq 1 ]; then
  [ "$SELECTOR_PROVIDED" -eq 1 ] || die "--plan requires --skill"
  [ "$LIST_ONLY" -eq 0 ] || die "--plan cannot be combined with --list"
fi

if [ "$LIST_ONLY" -eq 1 ]; then
  find "$SCRIPT_DIR/skills/codex" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | LC_ALL=C sort
  exit 0
fi

if [ "$SCOPE" = "project" ]; then
  [ -d "$PROJECT_DIR" ] || die "project directory does not exist: $PROJECT_DIR"
  PROJECT_DIR=$(CDPATH='' cd -- "$PROJECT_DIR" && pwd)
fi

validate_selectors() {
  local requested source_skill
  for requested in "${SELECTED[@]}"; do
    for source_skill in "$1"/*; do
      if [ -d "$source_skill" ] && [ "${source_skill##*/}" = "$requested" ]; then
        continue 2
      fi
    done
    die "unknown skill: $requested"
  done
}

if [ "$SELECTOR_PROVIDED" -eq 1 ]; then
  if [ "$TARGET" != "codex" ]; then
    validate_selectors "$SCRIPT_DIR/skills/claude-code/skills"
  fi
  if [ "$TARGET" != "claude" ]; then
    validate_selectors "$SCRIPT_DIR/skills/codex"
  fi
fi

is_selected() {
  candidate=$1
  [ "$SELECTOR_PROVIDED" -eq 0 ] && return 0
  for requested in "${SELECTED[@]}"; do
    [ "$requested" = "$candidate" ] && return 0
  done
  return 1
}

destination_for() {
  platform=$1
  if [ "$SCOPE" = "project" ]; then
    if [ "$platform" = "claude-code" ]; then
      printf '%s/.claude/skills\n' "$PROJECT_DIR"
    else
      printf '%s/.agents/skills\n' "$PROJECT_DIR"
    fi
  elif [ "$platform" = "claude-code" ]; then
    printf '%s/skills\n' "${CLAUDE_CONFIG_DIR:-${HOME:?HOME is required}/.claude}"
  else
    printf '%s/skills\n' "${CODEX_HOME:-${HOME:?HOME is required}/.codex}"
  fi
}

backup_for() {
  platform=$1
  name=$2
  timestamp=$3
  if [ "$platform" = "codex" ]; then
    if [ "$SCOPE" = "project" ]; then
      printf '%s/.agents/skill-backups/%s.backup.%s\n' "$PROJECT_DIR" "$name" "$timestamp"
    else
      printf '%s/skill-backups/%s.backup.%s\n' \
        "${CODEX_HOME:-${HOME:?HOME is required}/.codex}" "$name" "$timestamp"
    fi
  elif [ "$SCOPE" = "project" ]; then
    printf '%s/.claude/skill-backups/%s.backup.%s\n' \
      "$PROJECT_DIR" "$name" "$timestamp"
  else
    printf '%s/skill-backups/%s.backup.%s\n' \
      "${CLAUDE_CONFIG_DIR:-${HOME:?HOME is required}/.claude}" "$name" "$timestamp"
  fi
}

executable_files() (
  cd "$1" || exit 1
  find . -type f -perm -100 -print0 | while IFS= read -r -d '' file; do
    printf '%q\n' "$file"
  done | LC_ALL=C sort
)

identical_skill() {
  local source_executables destination_executables
  diff -qr "$1" "$2" >/dev/null 2>&1 || return 1
  source_executables=$(executable_files "$1") || return 1
  destination_executables=$(executable_files "$2") || return 1
  [ "$source_executables" = "$destination_executables" ]
}

plan_platform() {
  local platform=$1 destination_root=$2 source_root=$3
  local skill dependency name path status
  # Reviewed markers and shared resources from dyl-mode/SKILL.md and
  # dyl-mode/references/requirements.md. Never parse free-form instructions.
  local dyl_requirements=(
    pstack/setup-pstack pstack/poteto-mode pstack/bro pstack/unslop
    cursor-team-kit/control-ui cursor-team-kit/control-cli
    cursor-team-kit/verify-this cursor-team-kit/deslop
    dyl-stack/principle-the-algorithm
  )
  printf 'Checking %s in %s (files only; tools and named agents unverified)\n' \
    "$platform" "$destination_root"
  for skill in "${SELECTED[@]}"; do
    printf '%s %s selected\n' "$platform" "$skill"
    if [ "$skill" != dyl-mode ]; then
      printf '  requirements unknown (no reviewed metadata)\n'
      continue
    fi
    printf '  dyl-mode requires pstack and cursor-team-kit; check shared siblings:\n'
    for dependency in "${dyl_requirements[@]}"; do
      name=${dependency#*/}
      path="$destination_root/$name"
      if is_selected "$name"; then
        status=selected
      elif [ -f "$path/SKILL.md" ]; then
        status=present
      elif path_exists "$path"; then
        status="unknown (inspect existing installation)"
      elif [ -f "$source_root/$name/SKILL.md" ]; then
        status="missing (add --skill $name for this host)"
      else
        status="unknown (unavailable in this distribution)"
      fi
      printf '  %s %s %s\n' "$platform" "$dependency" "$status"
    done
    printf '  Verify playbooks, principle leaves and dyl-agent in the host before use.\n'
  done
}

install_platform() {
  platform=$1
  destination_root=$(destination_for "$platform")
  source_root="$SCRIPT_DIR/skills/$platform"
  if [ "$platform" = "claude-code" ]; then
    source_root="$source_root/skills"
  fi
  if [ "$PLAN" -eq 1 ]; then
    plan_platform "$platform" "$destination_root" "$source_root"
    return
  fi
  timestamp=$(date '+%Y%m%d%H%M%S')

  if [ "$DRY_RUN" -eq 0 ]; then
    mkdir -p "$destination_root"
  fi

  found=0
  for source_skill in "$source_root"/*; do
    [ -d "$source_skill" ] || continue
    name=${source_skill##*/}
    is_selected "$name" || continue
    if [ -f "$source_skill/EXPERIMENTAL.md" ]; then
      if [ "$SELECTOR_PROVIDED" -eq 0 ]; then
        printf 'excluded  %s: %s (experimental; select explicitly with --skill)\n' \
          "$platform" "$name"
        continue
      fi
      printf 'warning: %s is experimental and is not installed by default\n' "$name"
    fi
    found=$((found + 1))
    destination="$destination_root/$name"

    if [ -d "$destination" ] && [ ! -L "$destination" ] && \
      identical_skill "$source_skill" "$destination"; then
      printf 'unchanged %s: %s\n' "$platform" "$name"
      continue
    fi
    if path_exists "$destination" && [ "$FORCE" -eq 0 ]; then
      printf 'skipped   %s: %s (already exists; use --force)\n' "$platform" "$name"
      continue
    fi
    if [ "$DRY_RUN" -eq 1 ]; then
      if path_exists "$destination"; then
        backup=$(backup_for "$platform" "$name" "$timestamp")
        printf 'would back up %s to %s\n' "$destination" "$backup"
      fi
      printf 'would install %s to %s\n' "$name" "$destination"
      continue
    fi

    TEMP_ROOT=$(mktemp -d "$destination_root/.poteto-skills.XXXXXX")
    staged="$TEMP_ROOT/$name"
    cp -R "$source_skill" "$staged"
    if path_exists "$destination"; then
      backup=$(backup_for "$platform" "$name" "$timestamp")
      ! path_exists "$backup" || die "backup already exists: $backup"
      mkdir -p "${backup%/*}"
      ROLLBACK_DESTINATION=$destination
      ROLLBACK_BACKUP=$backup
      mv "$destination" "$backup"
      printf 'backed up %s to %s\n' "$destination" "$backup"
    fi
    mv "$staged" "$destination"
    ROLLBACK_DESTINATION=""
    ROLLBACK_BACKUP=""
    rmdir "$TEMP_ROOT"
    TEMP_ROOT=""
    printf 'installed %s: %s\n' "$platform" "$name"
  done

  if [ "$SELECTOR_PROVIDED" -eq 1 ] && [ "$found" -eq 0 ]; then
    die "none of the requested skills exist for $platform"
  fi
}

case "$TARGET" in
  claude) install_platform claude-code ;;
  codex) install_platform codex ;;
  both)
    install_platform claude-code
    install_platform codex
    ;;
esac
