---
sidebar_position: 6
title: Migrating from Asterweave
description: Move an existing Asterweave installation and repository to DeliveryIQ safely.
---

# Migrating from Asterweave

DeliveryIQ is Asterweave, renamed and extended. Nothing is migrated behind your back, and a repository that has not migrated keeps working.

## What changed

| Asterweave | DeliveryIQ |
| --- | --- |
| Plugin `asterweave`, commands `/asterweave:*`, agents `asterweave:*` | `deliveryiq`, `/deliveryiq:*`, `deliveryiq:*` |
| `/asterweave:scaffold` | `/deliveryiq:init` |
| `.claude/asterweave.json` | `.claude/deliveryiq.json` |
| `.claude/asterweave/` (workflow state) | `.claude/deliveryiq/` |
| `.claude/asterweave-scaffold.json` | `.claude/deliveryiq-scaffold.json` |
| `ASTERWEAVE_*` environment variables | `DELIVERYIQ_*` |
| `asterweave` CLI | `deliveryiq` (the old name still runs and prints a one-line deprecation notice) |
| User directory `asterweave` | `deliveryiq` |

## Compatibility you get without doing anything

- Plugin scripts and the CLI keep using the legacy state directory, adapter and manifest until you migrate, so an in-flight delivery is never split across two directories.
- `ASTERWEAVE_*` variables are read when the `DELIVERYIQ_*` one is unset; the new name wins.
- The CLI reads an existing `asterweave` user directory in place (trust records, sessions, memory) and honors trust you already granted for an unchanged repository. Credentials, worktree markers and memory tags written by the old name are recognized.
- The marketplace entry carries a `renames` map, so Claude Code rewrites `asterweave@at-digital-labs` to `deliveryiq@at-digital-labs` in your settings when you update.

## Migrate a repository

```text
/deliveryiq:sync            # shows the plan; changes nothing
/deliveryiq:sync --migrate  # applies it
```

or `node plugins/deliveryiq/scripts/migrate.mjs plan|apply|rollback|status`. The plan lists exact moves and rewrites first.

- State, adapter and manifest are **renamed byte for byte**; history is untouched.
- `asterweave:` namespaces and `.claude/asterweave*` paths are rewritten only inside artifacts the manifest proves DeliveryIQ generated and nobody edited. The manifest hashes follow. Edited artifacts, `CLAUDE.md`, CI workflows, `package.json` and settings are only **listed** for you to update.
- `.gitignore` gets `.claude/deliveryiq/` appended; the old line stays.
- An unfinished delivery blocks the state move unless you pass `--include-active`.
- Repeating it is a no-op. If both layouts already exist, it stops instead of merging.
- `migrate.mjs rollback` restores every file byte for byte, and refuses (changing nothing) if a migrated file was edited since, unless `--force`.

## Manual steps DeliveryIQ will not do for you

- Update CI workflows, scripts and documentation that call `/asterweave:*`, `asterweave` or `ASTERWEAVE_*`.
- Update hooks an old install wrote into your own Claude settings; they point at the old install path.
- Existing `asterweave/<name>` worktree branches keep their names.
- The GitHub repository is now `anjotadena/deliveryiq` and the docs live at `anjotadena.github.io/deliveryiq`. GitHub redirects the old repository URL, so an existing clone or a marketplace added as `anjotadena/asterweave` keeps updating; to record the new name, run `git remote set-url origin` with the new URL, or remove the `at-digital-labs` marketplace and add `anjotadena/deliveryiq` again. Links to the old docs path (`/asterweave/...`) do not redirect.
- The CLI package is not published yet; check the name is available before publishing it.
- Replace the logo artwork (`website/static/img/deliveryiq.png` is the old image under a new file name).
