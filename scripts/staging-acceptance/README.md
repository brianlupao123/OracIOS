# Staging role evidence (lane 06)

    node scripts/staging-acceptance/role-evidence.mjs template  [--candidate-sha <sha>]
    node scripts/staging-acceptance/role-evidence.mjs validate  --matrix <file> --candidate-sha <sha> [--evidence-dir <dir>] [--json]
    node scripts/staging-acceptance/role-evidence.mjs checklist --matrix <file> --candidate-sha <sha> [--evidence-dir <dir>] [--write <new.md> [--force]]

Sign-in / one permitted read / one refusal is recorded separately from full workflow completion. Workflow is defined only for the six roles named in HANDOFF.md (Management, Sales, Operations, Supervisor, Finance, Client Viewer); the other six need a company decision.
A screenshot is "hash-verified" only when `--evidence-dir` holds the image and its SHA-256 matches; otherwise it is "declared". An attestation has no artefact. The checklist leaves every box unticked for the supervisor.
`fixtures/role-matrix.handoff-baseline.json` transcribes HANDOFF.md as attested-only (no screenshots were supplied).
