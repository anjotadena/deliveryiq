#!/usr/bin/env node

// Deprecated alias: `asterweave` is now `deliveryiq`. Prints one line to stderr, then runs the same entrypoint
// (arguments, stdout and the exit code are untouched).

import { main } from "./deliveryiq.mjs";

process.stderr.write("`asterweave` is now `deliveryiq`; this alias will be removed in a future release.\n");
await main();
