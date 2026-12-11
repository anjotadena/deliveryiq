---
name: pr-prepare
description: Prepare a contribution for maintainer review. Produces a focused diff, commits where authorized, a PR title and body, issue linkage and a validation summary, without publishing.
argument-hint: "[base-branch] [issue]"
model: sonnet
effort: medium
deliveryiq-skill: 1
aliases: prepare-pr, contribution-package
triggers: prepare a PR, write the PR description, package the contribution, get this ready for review
inputs: base branch (optional), linked issue (optional)
prerequisites: test-verify and pr-review completed or their gaps stated
outputs: focused diff summary, commits where authorized, PR title and body, issue linkage, validation summary with exact checks, remaining blockers
capabilities: read, git-local
verification: the PR body lists only checks that were executed
stop-when: package written locally; publishing needs the submit-pr skill and authorization
follow-ups: submit-pr
---

# PR prepare

Alias of the local part of the [submit-pr skill](../submit-pr/SKILL.md) for `$ARGUMENTS`: run its steps up to the drafted commit message and PR body, commit only if the user authorized commits, and stop. Never push or open a PR from here; publishing is `submit-pr` with authorization naming the action and target.
