---
name: pr-review
description: Review a diff or pull request and report prioritized, actionable findings with file references, evidence, impact and a suggested resolution.
argument-hint: "[pr-url|pr-number|base-branch]"
model: opus
effort: high
deliveryiq-skill: 1
aliases: review-pr
triggers: review this PR, review the diff, review my changes, look over the pull request
inputs: PR reference or branch (optional, default current diff)
prerequisites: diff readable
outputs: findings by severity with file:line, evidence, impact, suggested resolution; verdict
capabilities: read, search, tracker-read
verification: each finding was checked against the code and is introduced or exposed by the change
stop-when: verdict given
follow-ups: bug-fix, feature-implement, pr-prepare
---

# PR review

Alias of the [review skill](../review/SKILL.md) for `$ARGUMENTS` (a PR, branch or the current diff). Follow it as written, including its rule for posting comments on a remote PR.
