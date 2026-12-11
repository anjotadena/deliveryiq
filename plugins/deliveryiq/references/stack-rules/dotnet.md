# .NET, ASP.NET Core, WPF, and Windows Forms

Use only after detecting .NET. Repository rules and existing architecture override this fallback.

## Implementation

- Respect solution/project boundaries, target framework, nullable context, analyzers, editorconfig, DI lifetime, and existing architecture (vertical slice, layered, DDD, Clean Architecture, or otherwise).
- Prefer async end to end for I/O and propagate `CancellationToken`. Avoid sync-over-async.
- Validate at the existing boundary; keep authorization server-side and resource-specific.
- Preserve API contracts and ProblemDetails/error conventions. Do not expose exception details.
- Use EF Core projections, bounded queries, no accidental client evaluation or N+1 loading, transactions for multi-write invariants, and reviewed migrations/indexes.
- Avoid static mutable state, service locator, broad repositories, unnecessary interfaces, and premature abstractions.
- Use structured logging without secrets/PII and existing telemetry/activity conventions.

## Web/API testing

- Follow xUnit/NUnit/MSTest already used. Reuse builders/fixtures and WebApplicationFactory/test hosts.
- Unit-test domain rules and validators; integration-test routes, auth, serialization, persistence, middleware, and external contracts.
- Verify status codes, headers, ProblemDetails, tenant/object authorization, idempotency, and cancellation/timeouts.

## WPF/Windows Forms

- Preserve UI-thread affinity and existing MVVM/event patterns. Avoid blocking the UI thread.
- Keep business logic outside code-behind/event handlers where the repository already separates it.
- Dispose components, timers, subscriptions, handles, and cancellation sources.
- Test view models/presenters/services; add UI automation only where the existing harness supports it.
- Verify DPI/scaling, keyboard focus/navigation, localization, long-running operations, cancellation, and error display.

## Candidate gates

Use the solution or project selected by repository docs or CI. Follow the [testing policy](../testing.md#prove-a-change-once): targeted per head, broad once in the final gate.

Per head (targeted):

```text
dotnet build <changed-or-test-project> --no-restore
dotnet test <affected-test-project> --no-build --filter "FullyQualifiedName~<changed namespace>"
dotnet format <project> --verify-no-changes --include <changed files>
```

- Pick test projects that reference the changed projects (`verification-registry.mjs affected` lists them) and filter to the changed namespaces; prefer one `dotnet test` call per test project over several overlapping filters.
- Build once in the configuration the tests use, then run tests with `--no-build`. A separate Release-only build gate does not warm the test build; drop it or build the test configuration.
- Allow build-server and node reuse when memory allows; run builds and tests through the heavy-job lock.

Final gate only (once, on the final PR head; register it with `"final": true`):

```text
dotnet restore <solution>
dotnet build <solution> --no-restore
dotnet test <solution> --no-build
```

Never use the solution-wide `dotnet test` as a per-task or per-head gate. Do not add `--no-restore` or `--no-build` unless the corresponding prior step completed for the same inputs and configuration.
