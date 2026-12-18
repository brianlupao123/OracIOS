#!/usr/bin/env node
// Read-only, preview-default pilot release checker. See scripts/release-verification/README.md.
import { main } from "../../scripts/release-verification/lib/cli.mjs";

process.exitCode = await main(process.argv.slice(2));
