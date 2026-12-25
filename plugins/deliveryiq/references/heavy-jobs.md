# Heavy jobs

A heavy job is a build, a test suite, a full gate, or anything else that saturates memory or CPU. Two at once on one machine slow each other and cause memory kills and load timeouts. DeliveryIQ runs them through one machine-wide lock.

```bash
node "<plugin>/scripts/heavy-job.mjs" run [--label "<text>"] [--wait <seconds>] -- <command> [args...]
node "<plugin>/scripts/heavy-job.mjs" status
```

- The lock is atomic, recovers a stale lock by PID or expiry, waits a bounded time, and is re-entrant for nested calls. Its directory is machine-wide (`DELIVERYIQ_HEAVY_LOCK_DIR` moves it), so every checkout and session on the machine shares it.
- `verification-registry.mjs run` takes the lock automatically for each check, and waits for it up to the longer of `waitSeconds` and the check's own timeout; a busy lock leaves the check queued, never failed. Do not wrap it again, and do not write a retry wrapper around it. Call it by the plugin root (`node "<plugin>/scripts/verification-registry.mjs" ...`), never a copied or version-pinned path.
- Wrap the repository's own gates and hooks that build or test with `heavy-job.mjs run -- ...`. Recommend that change to the repository; never edit its hooks or scripts silently (see [execution ownership](execution-ownership.md)).
- Adapter `heavyJobs: { enabled, maxConcurrent, memoryPerJobGb, waitSeconds }` sets the concurrency (default one job at a time), the memory each job needs, and how long to wait.
- While a job holds the lock, builders keep writing code and build after it. Never kill unrelated processes or containers to free memory; report what is in the way.

## Keep runs fast

- Choose targeted tests with `verification-registry.mjs affected`; the broad suite runs once, in the final gate ([testing policy](testing.md#prove-a-change-once)).
- Record each gate step's duration, and copy test result files before a gate deletes them. Compare durations with the previous run (`delivery-metrics.mjs report`) and profile the slowest step before changing anything.
- A test that fails only under load is fixed (a realistic timeout, less work), not rerun forever.
