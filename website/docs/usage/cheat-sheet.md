---
sidebar_position: 9
title: Daily cheat sheet
description: The scannable, copy-paste version of everything on this page.
---

# Daily cheat sheet

**First time in a repository**

```text
/deliveryiq:init
```

**Normal ticket**

```text
/deliveryiq:deliver <id>
```

**Several tickets, as few pull requests as is safe**

```text
/deliveryiq:deliver <id> <id> <id>
/deliveryiq:deliver <ids> --mode batch --scope <domain>
/deliveryiq:deliver <parent-issue> --mode parent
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
/deliveryiq:init --check
```

**Triage today**

```text
/deliveryiq:daily
```

**Health check**

```text
/deliveryiq:doctor
```

**See how DeliveryIQ fits this repository's existing `.claude` setup (read-only)**

```text
/deliveryiq:sync --report
/deliveryiq:status
```

**Let DeliveryIQ improve the configuration it manages, or provision domain experts**

```text
/deliveryiq:sync --grant enhance create,managed
/deliveryiq:sync
```

**Write or update documentation**

```text
/deliveryiq:doc-coauthoring update <what changed, for whom>
/deliveryiq:doc-coauthoring audit
```

**Move a repository from the Asterweave layout**

```text
/deliveryiq:sync --migrate
```

**Learn from a finished or blocked workflow**

```text
/deliveryiq:retro
```

:::note
There is no separate `bootstrap`, `analyze-user-story`, `security-review`, or `resolve-pr-comments` command — use `init`, `analyze`/`challenge`, `review`, and `deliver`/`resume` respectively. See the [command overview](/commands/overview).
:::

## Related

[Common scenarios](/usage/common-scenarios), [Command overview](/commands/overview).
