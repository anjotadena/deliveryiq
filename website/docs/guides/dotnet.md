---
sidebar_position: 1
title: .NET, ASP.NET Core, WPF, Windows Forms
description: What DeliveryIQ applies automatically once it detects a .NET stack.
---

# .NET, ASP.NET Core, WPF, Windows Forms

Applied only after DeliveryIQ detects .NET. Repository rules and existing architecture always override this fallback pack.

## Implementation

- Respects solution/project boundaries, target framework, nullable context, analyzers, editorconfig, DI lifetime, and whatever architecture is already there (vertical slice, layered, DDD, Clean Architecture, or otherwise).
- Prefers async end to end for I/O, propagating `CancellationToken`; avoids sync-over-async.
- Validates at the existing boundary; keeps authorization server-side and resource-specific.
- Preserves API contracts and `ProblemDetails`/error conventions; never exposes exception details.
- Uses EF Core projections and bounded queries, avoids accidental client evaluation or N+1 loading, wraps multi-write invariants in transactions, and reviews migrations/indexes.
- Avoids static mutable state, service locators, broad repository abstractions, and premature interfaces.

## WPF / Windows Forms

Preserves UI-thread affinity and existing MVVM/event patterns, keeps business logic outside code-behind where the repository already separates it, and disposes components/timers/subscriptions/handles.

## Testing

Follows whichever of xUnit/NUnit/MSTest the repository already uses, reusing builders/fixtures and `WebApplicationFactory`/test hosts. Unit-tests domain rules and validators; integration-tests routes, auth, serialization, persistence, and external contracts.

## Candidate quality gates

Discovered from the repository's own solution/project references. Per head, DeliveryIQ runs targeted checks: the test projects that reference the changed projects (from `verification-registry.mjs affected`), filtered to the changed namespaces, after one build in the configuration the tests use:

```bash
dotnet build <changed-or-test-project> --no-restore
dotnet test <affected-test-project> --no-build --filter "FullyQualifiedName~<changed namespace>"
```

The solution-wide run is the final gate (register it with `"final": true`), once on the final PR head, never per task:

```bash
dotnet restore <solution>
dotnet build <solution> --no-restore
dotnet test <solution> --no-build
dotnet format <solution> --verify-no-changes
```

`--no-restore`/`--no-build` are only added when the corresponding prior step actually completed for the same inputs and configuration.
