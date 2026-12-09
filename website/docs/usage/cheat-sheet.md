---
sidebar_position: 9
title: Daily cheat sheet
description: The scannable, copy-paste version of everything on this page.
---

# Daily cheat sheet

**First time in a repository**

```text
/deliveryiq:scaffold
```

**Normal ticket**

```text
/deliveryiq:deliver <id>
```

**Finish a half-built repository, module by module**

```text
/deliveryiq:complete-project
```

**Understand a ticket before committing to it**

```text
/deliveryiq:analyze <id>
/deliveryiq:challenge <id>
```

**Review changes you wrote manually (staff + security)**

```text
/deliveryiq:review
```

**Resume interrupted work**

```text
/deliveryiq:resume
```

**Hand a long session to a fresh one**

```text
/deliveryiq:handoff
claude "/deliveryiq:handoff resume --task <slug>"
/deliveryiq:handoff status
```

**Check repository alignment without changing anything**

```text
/deliveryiq:scaffold --check
```

**Triage today**

```text
/deliveryiq:daily
```

**Health check**

```text
/deliveryiq:doctor
```

**Learn from a finished or blocked workflow**

```text
/deliveryiq:retro
```

:::note
There is no separate `bootstrap`, `analyze-user-story`, `security-review`, or `resolve-pr-comments` command — use `scaffold`, `analyze`/`challenge`, `review`, and `deliver`/`resume` respectively. See the [command overview](/commands/overview).
:::

## Related

[Common scenarios](/usage/common-scenarios), [Command overview](/commands/overview).
