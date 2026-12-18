# ORAC pilot release checker (lane 06)

Read-only and preview-default. Run from `orac-backend/`. Nothing here deploys, writes data, changes flags, posts, emails or touches a password.

    node scripts/verify-pilot-release.mjs --target staging|production --candidate-sha <40-hex> --evidence <file.json> \
         [--matrix <role-matrix.json> [--evidence-dir <dir>]] [--check-git] [--json] \
         [--probe [--frontend-url <https://portal>]] [--require-provenance] [--require-full-workflows]

Exit codes: 0 PASS, 1 FAIL, 2 BLOCKED (evidence missing), 64 usage error. Missing evidence is BLOCKED, never PASS.

Print-only helpers: `--rollback-plan`, `--admin-runbook`, `--print-capture-commands`, `--print-evidence-template`, `--fingerprint-env NAME`.

## What is matched
Candidate SHA (CI, running API, served bundle, optional git HEAD), Fly app/image/release/health/machines, bundle API target vs the environment, staging vs production database fingerprints (hashes only), provider snapshot + restore evidence (both `store` and `stored_files`), both rollback references, production Admin onboarding (role `Admin`; there is no Super Admin), and the 12-role matrix.

## What this tool cannot see
Evidence is supplied by an operator. The tool does not observe which database a Fly app uses, whether a snapshot exists, or whether an invitation was sent. `--probe` makes GET requests only (it can wake an auto-stopped Fly machine).

## Fixtures
`fixtures/*.synthetic.json` are fictional. `production.pass` is a tooling fixture, not a statement about real production. Regenerate with
`node scripts/release-verification/make-synthetic-fixtures.mjs --out scripts/release-verification/fixtures` (a test fails if they drift).

Role matrix, checklist and screenshot provenance: see `scripts/staging-acceptance/role-evidence.mjs --help`.
